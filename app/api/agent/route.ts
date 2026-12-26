import {
  AgentRequestError,
  createFalClient,
  type AgentAnswer,
  type AgentArtifact,
  type AgentInputRequest,
  type AgentRequest,
  type AgentResponseView,
} from "@fal-ai/client";
import { NextRequest, NextResponse } from "next/server";
import { encodeSse, sseResponse } from "@/lib/server/events";
import type { AgentPendingInput } from "@/lib/types";

export const maxDuration = 300;

const MAX_PROMPT_LENGTH = 10_000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_IMAGE_BYTES + 64 * 1024;
const imageTypes = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);
const mediaTypes = new Set([
  "text-to-image",
  "text-to-video",
  "image-to-image",
  "image-to-video",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeFalMessage(message: string) {
  const normalized = message.toLowerCase();
  if (normalized.includes("account is locked")) {
    return "The fal account associated with FAL_KEY is locked. Contact the account administrator or fal support.";
  }
  if (
    (normalized.includes("insufficient") || normalized.includes("out of")) &&
    normalized.includes("credit")
  ) {
    return "The fal account does not have enough credits for this request.";
  }
  if (normalized.includes("agent preset")) {
    return "fal rejected FAL_KEY because its Agent API requires the AGENT preset permissions. If that preset is unavailable in your dashboard, ask fal to enable Agent access or identify the exact supported custom permissions; the standard API preset is not a substitute.";
  }
  if (normalized.includes("permission") || normalized.includes("forbidden")) {
    return "fal denied this Agent request. Confirm FAL_KEY belongs to the intended account and ask fal to verify Agent access, organization restrictions, and any required custom permissions.";
  }
  return "fal Agent could not complete this request.";
}

function requestError(error: unknown) {
  if (error instanceof AgentRequestError) {
    if (error.status === 401) {
      return "fal rejected FAL_KEY. Check that it is active, belongs to the intended account, and is authorized for Agent SDK requests. The dashboard's API preset is for standard model requests and may not grant Agent access.";
    }
    if (error.status === 402) {
      return "The fal account does not have credits available for this request.";
    }
    if (error.status === 403) {
      const message = safeFalMessage(error.message);
      return message === "fal Agent could not complete this request."
        ? "fal Agent returned HTTP 403. Its SDK guide refers to an AGENT preset, but that preset may not be available in your dashboard. Ask fal to confirm Agent access, organization restrictions, and the required key permissions."
        : message;
    }
    if (error.status === 429) {
      return "fal Agent is rate limiting requests. Wait before trying again.";
    }
    if (error.status === 400 || error.status === 422) {
      return "fal Agent rejected the request. Review the prompt and try again.";
    }
  }
  return "Could not reach fal Agent. Check the server connection and retry.";
}

function executionError(response: AgentResponseView) {
  if (response.error) return safeFalMessage(response.error.message);
  if (response.fal.phase === "waiting_for_input") {
    return "fal Agent needs your clarification or approval.";
  }
  if (response.status === "cancelled") {
    return "The fal Agent task was cancelled.";
  }
  return "fal Agent stopped before completing the request.";
}

function mapArtifact(artifact: AgentArtifact) {
  return {
    id: artifact.id,
    mediaType: artifact.media_type,
    files: (artifact.files ?? []).map((file) => ({
      role: file.role,
      url: file.url,
      mimeType: file.mime_type,
      urlExpiresAt: file.url_expires_at ?? null,
    })),
  };
}

function mapPendingInput(input: AgentInputRequest): AgentPendingInput {
  if (input.kind === "approval") {
    return { id: input.id, kind: "approval", prompt: input.prompt };
  }
  return {
    id: input.id,
    kind: "clarification",
    prompt: input.prompt,
    questions: input.questions.map((question) => ({
      id: question.id,
      text: question.text,
      multiple: question.multiple,
      allowText: question.allow_text,
      options: question.options.map((option) => ({
        id: option.id,
        label: option.label,
        description: option.description,
      })),
    })),
  };
}

function mapResponse(response: AgentResponseView) {
  const stoppedWithoutCompletion =
    response.status === "incomplete" ||
    response.status === "failed" ||
    response.status === "cancelled" ||
    response.fal.phase === "waiting_for_input";
  return {
    responseId: response.id,
    conversationId: response.fal.conversation_id,
    status: response.status,
    phase: response.fal.phase,
    outputText: response.output_text,
    artifacts: response.artifacts.map(mapArtifact),
    operations: response.output
      .filter((item) => item.type === "fal.operation")
      .map((operation) => ({
        id: operation.id,
        name: operation.name,
        status: operation.status,
        progress: operation.progress,
      })),
    pendingInputs: response.pending_inputs.map(mapPendingInput),
    activity: response.fal.activities
      ?.filter((activity) => activity.kind === "tool")
      .map((activity) => ({
        label: activity.label,
        status: activity.status,
        durationMs: activity.duration_ms,
      })),
    error: response.error
      ? safeFalMessage(response.error.message)
      : stoppedWithoutCompletion
        ? executionError(response)
        : null,
    hasPendingInput: response.pending_inputs.length > 0,
  };
}

function getFalAgentClient() {
  const credentials = process.env.FAL_KEY?.trim();
  return credentials ? createFalClient({ credentials }) : null;
}

function isRetryableAgentError(error: unknown) {
  return !(
    error instanceof AgentRequestError &&
    (error.status === 401 || error.status === 403)
  );
}

function isAgentAnswer(value: unknown): value is AgentAnswer {
  if (!isRecord(value)) return false;
  if (value.kind === "approval") {
    return value.decision === "approve" || value.decision === "reject";
  }
  if (value.kind !== "answers" || !Array.isArray(value.answers)) return false;
  return value.answers.every(
    (answer) =>
      isRecord(answer) &&
      typeof answer.question_id === "string" &&
      Array.isArray(answer.selected_option_ids) &&
      answer.selected_option_ids.every((id) => typeof id === "string") &&
      (answer.text === undefined || typeof answer.text === "string"),
  );
}

function parseFormData(formData: FormData) {
  const image = formData.get("image");
  return {
    body: {
      prompt: formData.get("prompt"),
      conversation: formData.get("conversation"),
      idempotencyKey: formData.get("idempotencyKey"),
      mediaType: formData.get("mediaType"),
    },
    image: image instanceof File ? image : null,
    invalidImage: image !== null && !(image instanceof File),
  };
}

export async function POST(request: NextRequest) {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return NextResponse.json(
      { error: "Request must be smaller than 4.1 MB." },
      { status: 413 },
    );
  }

  let body: unknown;
  let image: File | null = null;
  if (request.headers.get("content-type")?.includes("multipart/form-data")) {
    try {
      const parsed = parseFormData(await request.formData());
      body = parsed.body;
      image = parsed.image;
      if (parsed.invalidImage) {
        return NextResponse.json({ error: "Invalid reference image." }, { status: 400 });
      }
    } catch {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }
  } else {
    body = await request.json().catch(() => null);
  }

  if (!isRecord(body)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (prompt.length < 1 || prompt.length > MAX_PROMPT_LENGTH) {
    return NextResponse.json(
      { error: `Prompt must contain between 1 and ${MAX_PROMPT_LENGTH.toLocaleString()} characters.` },
      { status: 400 },
    );
  }
  const conversation =
    typeof body.conversation === "string" && body.conversation.trim()
      ? body.conversation.trim()
      : undefined;
  const idempotencyKey =
    typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  if (!idempotencyKey || idempotencyKey.length > 200 || /[\r\n]/.test(idempotencyKey)) {
    return NextResponse.json(
      { error: "A valid idempotency key is required." },
      { status: 400 },
    );
  }
  const mediaType =
    typeof body.mediaType === "string" ? body.mediaType : "text-to-image";
  if (!mediaTypes.has(mediaType)) {
    return NextResponse.json({ error: "Unsupported creation type." }, { status: 400 });
  }
  if (
    (mediaType === "image-to-image" || mediaType === "image-to-video") &&
    !image
  ) {
    return NextResponse.json(
      { error: "Choose a reference image for this creation type." },
      { status: 400 },
    );
  }
  if (image && (!imageTypes.has(image.type) || image.size > MAX_IMAGE_BYTES || image.size < 1)) {
    return NextResponse.json(
      { error: "Reference images must be JPEG, PNG, or WebP and no larger than 4 MB." },
      { status: 400 },
    );
  }

  const client = getFalAgentClient();
  if (!client) {
    return NextResponse.json(
      { error: "FAL_KEY is not configured on the server." },
      { status: 503 },
    );
  }

  try {
    let imageUrl: string | undefined;
    if (image) {
      const extension = imageTypes.get(image.type)!;
      const uploadFile = new File([await image.arrayBuffer()], `studioflow-reference.${extension}`, {
        type: image.type,
      });
      imageUrl = await client.storage.upload(uploadFile, {
        lifecycle: { expiresIn: "7d" },
      });
    }
    const workflowInstructions: Record<string, string> = {
      "text-to-image": "Create a single image from the text prompt.",
      "text-to-video": "Create a video from the text prompt.",
      "image-to-image": "Edit the attached reference image according to the user's instruction.",
      "image-to-video": "Animate the attached reference image according to the user's instruction.",
    };
    const agentPrompt =
      `${workflowInstructions[mediaType]}\n\nUser instruction:\n${prompt}`;
    const input: AgentRequest["input"] = imageUrl
      ? [
          {
            role: "user",
            content: [
              { type: "input_text", text: agentPrompt },
              { type: "input_image", image_url: imageUrl },
            ],
          },
        ]
      : agentPrompt;
    const agentRequest: AgentRequest = conversation
      ? { input, conversation, fal: { on_ambiguity: "ask" } }
      : { input, fal: { on_ambiguity: "ask" } };
    const response = await client.agent.responses.create(agentRequest, {
      idempotencyKey,
      timeoutMs: 30_000,
    });
    return NextResponse.json({
      ...mapResponse(response),
      mediaType,
    });
  } catch (error) {
    const forbidden =
      error instanceof AgentRequestError && error.status === 403;
    const fallbackSupported =
      (mediaType === "text-to-image" && !image) ||
      (mediaType === "text-to-video" && !image) ||
      ((mediaType === "image-to-image" || mediaType === "image-to-video") &&
        Boolean(image));
    return NextResponse.json(
      {
        error: requestError(error),
        fallbackAvailable: forbidden && fallbackSupported,
        fallbackConfigured: Boolean(process.env.FAL_MODEL_API_KEY?.trim()),
        retryable: isRetryableAgentError(error),
      },
      { status: 502 },
    );
  }
}

export async function PATCH(request: NextRequest) {
  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const responseId = typeof body.responseId === "string" ? body.responseId.trim() : "";
  const inputRequestId =
    typeof body.inputRequestId === "string" ? body.inputRequestId.trim() : "";
  const idempotencyKey =
    typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  if (
    !responseId ||
    !inputRequestId ||
    !idempotencyKey ||
    !isAgentAnswer(body.answer)
  ) {
    return NextResponse.json({ error: "Invalid Agent answer." }, { status: 400 });
  }
  const client = getFalAgentClient();
  if (!client) {
    return NextResponse.json(
      { error: "FAL_KEY is not configured on the server." },
      { status: 503 },
    );
  }
  try {
    const response = await client.agent.responses.answer(
      responseId,
      { input_request_id: inputRequestId, answer: body.answer },
      { idempotencyKey },
    );
    return NextResponse.json(mapResponse(response));
  } catch (error) {
    return NextResponse.json(
      { error: requestError(error), retryable: isRetryableAgentError(error) },
      { status: 502 },
    );
  }
}

export async function GET(request: NextRequest) {
  const responseId = request.nextUrl.searchParams.get("responseId")?.trim();
  if (!responseId || responseId.length > 200) {
    return NextResponse.json({ error: "A valid responseId is required." }, { status: 400 });
  }

  const client = getFalAgentClient();
  if (!client) {
    return NextResponse.json(
      { error: "FAL_KEY is not configured on the server." },
      { status: 503 },
    );
  }

  if (request.nextUrl.searchParams.get("stream") !== "true") {
    try {
      const response = await client.agent.responses.retrieve(responseId, {
        timeoutMs: 30_000,
      });
      return NextResponse.json(mapResponse(response));
    } catch (error) {
      return NextResponse.json(
        { error: requestError(error), retryable: isRetryableAgentError(error) },
        { status: 502 },
      );
    }
  }

  const abortController = new AbortController();
  const abortObservation = () => abortController.abort();
  request.signal.addEventListener("abort", abortObservation, { once: true });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: unknown) => {
        if (!abortController.signal.aborted) {
          controller.enqueue(encodeSse(event));
        }
      };
      void (async () => {
        try {
          for await (const response of client.agent.responses.stream(responseId, {
            signal: abortController.signal,
            timeoutMs: 300_000,
          })) {
            const mapped = mapResponse(response);
            send({ type: "snapshot", response: mapped });
            if (
              response.status === "completed" ||
              response.status === "incomplete" ||
              response.status === "failed" ||
              response.status === "cancelled" ||
              response.fal.phase === "waiting_for_input"
            ) {
              break;
            }
          }
        } catch (error) {
          send({
            type: "error",
            error: requestError(error),
            retryable: isRetryableAgentError(error),
          });
        } finally {
          request.signal.removeEventListener("abort", abortObservation);
          if (!abortController.signal.aborted) {
            controller.close();
          }
        }
      })();
    },
    cancel() {
      abortController.abort();
    },
  });
  return sseResponse(stream);
}
