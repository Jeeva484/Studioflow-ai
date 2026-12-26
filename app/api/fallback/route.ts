import { AgentRequestError, createFalClient } from "@fal-ai/client";
import { NextRequest, NextResponse } from "next/server";
import {
  GEMINI_MODEL,
  getGeminiClient,
  safeGeminiError,
} from "@/lib/server/gemini";
import {
  OllamaToolCallError,
  OllamaToolUnsupportedError,
  prepareCreativePrompt,
  safeOllamaError,
} from "@/lib/server/ollama";
import { fallbackModels } from "@/lib/fallback-models";
import type { MediaType } from "@/lib/types";

export const maxDuration = 120;

const MAX_PROMPT_LENGTH = 10_000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_IMAGE_BYTES + 64 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const PREPARE_FUNCTION = "prepare_fal_media_request";

type PreparedRequest = {
  prompt: string;
  clarificationQuestion: string;
};

class GeminiPreparationError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMediaType(value: unknown): value is MediaType {
  return (
    value === "text-to-image" ||
    value === "text-to-video" ||
    value === "image-to-image" ||
    value === "image-to-video"
  );
}

function getFalModelClient() {
  const credentials = process.env.FAL_MODEL_API_KEY?.trim();
  return credentials ? createFalClient({ credentials }) : null;
}

type FalModelClient = NonNullable<ReturnType<typeof getFalModelClient>>;

function safeFalModelError(error: unknown) {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? error.status
      : undefined;
  if (status === 401 || status === 403) {
    return "fal denied access to the standard model API. Confirm FAL_MODEL_API_KEY and the account have model API access.";
  }
  if (status === 402) {
    return "The fal account does not have credits available for this request.";
  }
  if (status === 429) {
    return "fal is rate limiting model requests. Wait before trying again.";
  }
  if (
    error instanceof AgentRequestError &&
    (error.message.toLowerCase().includes("credit") ||
      error.message.toLowerCase().includes("balance"))
  ) {
    return "The fal account does not have credits available for this request.";
  }
  return "fal's standard model could not complete this request.";
}

function safeFallbackGeminiError(error: unknown) {
  const status =
    isRecord(error) && typeof error.status === "number"
      ? error.status
      : undefined;
  if (status === 401 || status === 403 || status === 429) {
    return `${safeGeminiError(error)} No fal generation was submitted.`;
  }
  if (status !== undefined) {
    return `Gemini returned HTTP ${status} during fallback prompt preparation. No fal generation was submitted.`;
  }
  return "Gemini could not complete fallback prompt preparation. No fal generation was submitted.";
}

function isRetryable(error: unknown) {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? error.status
      : undefined;
  return status !== 401 && status !== 403;
}

function parseFormData(formData: FormData) {
  const image = formData.get("image");
  return {
    body: {
      prompt: formData.get("prompt"),
      mediaType: formData.get("mediaType"),
      context: formData.get("context"),
      skipGemini: formData.get("skipGemini"),
      provider: formData.get("provider"),
    },
    image: image instanceof File ? image : null,
    invalidImage: image !== null && !(image instanceof File),
  };
}

function prepareFunction() {
  return {
    type: "function" as const,
    name: PREPARE_FUNCTION,
    description:
      "Prepare a faithful, production-ready prompt for the selected creative media operation. Ask one concise clarification only when an essential choice is missing.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "The refined, faithful prompt for the selected media operation. Empty only when clarification is needed.",
        },
        clarification_question: {
          type: "string",
          description:
            "One brief question if an essential detail is missing; otherwise an empty string.",
        },
      },
      required: ["prompt", "clarification_question"],
      additionalProperties: false,
    },
  };
}

async function prepareWithGemini(
  mediaType: MediaType,
  prompt: string,
  hasReferenceImage: boolean,
  context: string,
): Promise<PreparedRequest> {
  const gemini = getGeminiClient();
  if (!gemini) {
    throw new GeminiPreparationError(
      "GEMINI_API_KEY is not configured on the server.",
    );
  }

  const inputParts = [
    context ? `Prior user turns for creative context:\n${context}` : "",
    `Selected operation: ${mediaType}`,
    `Reference image attached: ${hasReferenceImage ? "yes" : "no"}`,
    `Current user request: ${prompt}`,
  ].filter(Boolean);
  const interaction = await gemini.interactions.create({
    model: GEMINI_MODEL,
    input: inputParts.join("\n\n"),
    system_instruction:
      "Prepare the selected media request using the declared function. Preserve the current request and use prior user turns only as context; the current request takes precedence. Do not change the selected operation. The reference image is not visible to you, so do not claim or infer its contents. Ask one concise question only if an essential choice is genuinely missing; otherwise apply conservative creative defaults. Do not claim that media has already been generated.",
    tools: [prepareFunction()],
    generation_config: {
      max_output_tokens: 500,
      thinking_level: "low",
      tool_choice: "any",
    },
    store: false,
  });
  let functionArguments: unknown;
  for (const step of interaction.steps) {
    if (step.type === "function_call" && step.name === PREPARE_FUNCTION) {
      functionArguments = step.arguments;
      break;
    }
  }
  if (!isRecord(functionArguments)) {
    throw new GeminiPreparationError(
      "Gemini did not return a valid media preparation function call. No fal generation was submitted.",
    );
  }

  const preparedPrompt =
    typeof functionArguments.prompt === "string"
      ? functionArguments.prompt.trim()
      : "";
  const clarificationQuestion =
    typeof functionArguments.clarification_question === "string"
      ? functionArguments.clarification_question.trim()
      : "";
  if (clarificationQuestion.length > 300) {
    throw new GeminiPreparationError(
      "Gemini returned an invalid clarification question. No fal generation was submitted.",
    );
  }
  if (!clarificationQuestion && !preparedPrompt) {
    throw new GeminiPreparationError(
      "Gemini returned an empty media prompt. No fal generation was submitted.",
    );
  }
  if (preparedPrompt.length > MAX_PROMPT_LENGTH) {
    throw new GeminiPreparationError(
      "Gemini returned a prompt that is too long. No fal generation was submitted.",
    );
  }
  return { prompt: preparedPrompt, clarificationQuestion };
}

async function prepareWithOllama(
  mediaType: MediaType,
  prompt: string,
  hasReferenceImage: boolean,
  context: string,
): Promise<PreparedRequest> {
  try {
    return await prepareCreativePrompt({
      mediaType,
      prompt,
      hasReferenceImage,
      context,
    });
  } catch (error) {
    if (
      error instanceof OllamaToolUnsupportedError ||
      error instanceof OllamaToolCallError
    ) {
      throw error;
    }
    throw new Error(`${safeOllamaError()} No fal generation was submitted.`);
  }
}

async function uploadReferenceImage(
  fal: FalModelClient,
  image: File,
) {
  const extension =
    image.type === "image/jpeg" ? "jpg" : image.type === "image/png" ? "png" : "webp";
  const uploadFile = new File(
    [await image.arrayBuffer()],
    `studioflow-reference.${extension}`,
    {
    type: image.type,
    },
  );
  return fal.storage.upload(uploadFile, {
    lifecycle: { expiresIn: "7d" },
  });
}

async function submitFallback(
  fal: FalModelClient,
  mediaType: MediaType,
  prompt: string,
  imageUrl?: string,
) {
  const requestOptions = {
    headers: {
      "X-Fal-No-Retry": "1",
      "X-Fal-Store-IO": "0",
    },
  };
  switch (mediaType) {
    case "text-to-image":
      return fal.queue.submit("fal-ai/flux/schnell", {
        ...requestOptions,
        input: {
          prompt,
          num_images: 1,
          output_format: "jpeg",
          enable_safety_checker: true,
        },
      });
    case "image-to-image":
      if (!imageUrl) throw new Error("A reference image is required for image editing.");
      return fal.queue.submit("bria/fibo-2/edit", {
        ...requestOptions,
        input: { image_urls: [imageUrl], instruction: prompt },
      });
    case "text-to-video":
      return fal.queue.submit("meta/muse-video-2/text-to-video", {
        ...requestOptions,
        input: {
          prompt,
          duration: 5,
          resolution: "720p",
          aspect_ratio: "16:9",
        },
      });
    case "image-to-video":
      if (!imageUrl) throw new Error("A reference image is required for image animation.");
      return fal.queue.submit("minimax/h3-max/image-to-video", {
        ...requestOptions,
        input: {
          prompt,
          image_url: imageUrl,
          duration: 5,
          resolution: "768P",
          generate_audio: false,
        },
      });
  }
}

function mapArtifacts(data: unknown, requestId: string, mediaType: MediaType) {
  if (!isRecord(data)) return [];
  const isVideo =
    mediaType === "text-to-video" || mediaType === "image-to-video";
  const candidates = isVideo
    ? [data.video]
    : Array.isArray(data.images)
      ? data.images
      : [data.image];

  return candidates.flatMap((candidate, index) => {
    if (!isRecord(candidate) || typeof candidate.url !== "string") return [];
    return [
      {
        id: `${requestId}-${index}`,
        mediaType: isVideo ? ("video" as const) : ("image" as const),
        files: [
          {
            role: "output",
            url: candidate.url,
            mimeType:
              typeof candidate.content_type === "string"
                ? candidate.content_type
                : isVideo
                  ? "video/mp4"
                  : "image/jpeg",
          },
        ],
      },
    ];
  });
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
  if (!prompt || prompt.length > MAX_PROMPT_LENGTH) {
    return NextResponse.json(
      { error: `Prompt must contain between 1 and ${MAX_PROMPT_LENGTH.toLocaleString()} characters.` },
      { status: 400 },
    );
  }
  const mediaType = body.mediaType ?? "text-to-image";
  if (!isMediaType(mediaType)) {
    return NextResponse.json({ error: "Unsupported creation type." }, { status: 400 });
  }
  const context = typeof body.context === "string" ? body.context.trim() : "";
  if (context.length > 6_000) {
    return NextResponse.json(
      { error: "Conversation context must be no longer than 6,000 characters." },
      { status: 400 },
    );
  }
  const rawSkipGemini = body.skipGemini;
  if (
    rawSkipGemini !== undefined &&
    rawSkipGemini !== null &&
    typeof rawSkipGemini !== "boolean" &&
    rawSkipGemini !== "true" &&
    rawSkipGemini !== "false"
  ) {
    return NextResponse.json(
      { error: "skipGemini must be a boolean." },
      { status: 400 },
    );
  }
  const skipGemini = rawSkipGemini === true || rawSkipGemini === "true";
  const provider = body.provider === "gemini" ? "gemini" : "ollama";
  if (body.provider !== undefined && body.provider !== "ollama" && body.provider !== "gemini") {
    return NextResponse.json({ error: "Unsupported prompt provider." }, { status: 400 });
  }
  const requiresImage =
    mediaType === "image-to-image" || mediaType === "image-to-video";
  if (requiresImage && !image) {
    return NextResponse.json(
      { error: "Choose a reference image for this creation type." },
      { status: 400 },
    );
  }
  if (!requiresImage && image) {
    return NextResponse.json(
      { error: "Reference images are supported only for image editing or animation." },
      { status: 400 },
    );
  }
  if (
    image &&
    (!IMAGE_TYPES.has(image.type) || image.size > MAX_IMAGE_BYTES || image.size < 1)
  ) {
    return NextResponse.json(
      { error: "Reference images must be JPEG, PNG, or WebP and no larger than 4 MB." },
      { status: 400 },
    );
  }

  const fal = getFalModelClient();
  if (!fal) {
    return NextResponse.json(
      {
        error: "FAL_MODEL_API_KEY is not configured. Set it to a fal key with standard model API access.",
        retryable: false,
      },
      { status: 503 },
    );
  }

  let prepared: PreparedRequest;
  if (skipGemini) {
    prepared = { prompt, clarificationQuestion: "" };
  } else {
    try {
      prepared =
        provider === "ollama"
          ? await prepareWithOllama(mediaType, prompt, Boolean(image), context)
          : await prepareWithGemini(mediaType, prompt, Boolean(image), context);
    } catch (error) {
      const detail =
        error instanceof GeminiPreparationError
          ? error.message
          : error instanceof OllamaToolUnsupportedError ||
              error instanceof OllamaToolCallError ||
              (error instanceof Error && error.message.includes("No fal generation"))
            ? error.message
          : safeFallbackGeminiError(error);
      const message = detail.includes("No fal generation was submitted.")
        ? detail
        : `${detail} No fal generation was submitted.`;
      return NextResponse.json(
        {
          error: message,
          retryable: false,
          geminiBypassAvailable: true,
          falSubmitted: false,
        },
        { status: 502 },
      );
    }
  }
  if (prepared.clarificationQuestion) {
    return NextResponse.json({
      status: "NEEDS_CLARIFICATION",
      question: prepared.clarificationQuestion,
      model: fallbackModels[mediaType].label,
    });
  }

  try {
    const imageUrl = image ? await uploadReferenceImage(fal, image) : undefined;
    const queued = await submitFallback(fal, mediaType, prepared.prompt, imageUrl);
    return NextResponse.json({
      provider: "fallback",
      model: fallbackModels[mediaType].label,
      baseRate: fallbackModels[mediaType].baseRate,
      requestId: queued.request_id,
      status: queued.status,
      enhancedPrompt: prepared.prompt,
      geminiUsed: !skipGemini && provider === "gemini",
      promptProvider: skipGemini ? "none" : provider,
    });
  } catch (error) {
    return NextResponse.json(
      { error: safeFalModelError(error), retryable: isRetryable(error) },
      { status: 502 },
    );
  }
}

export async function GET(request: NextRequest) {
  const requestId = request.nextUrl.searchParams.get("requestId")?.trim();
  const requestedMediaType = request.nextUrl.searchParams.get("mediaType");
  const mediaType = requestedMediaType ?? "text-to-image";
  if (!requestId || requestId.length > 200) {
    return NextResponse.json({ error: "A valid requestId is required." }, { status: 400 });
  }
  if (!isMediaType(mediaType)) {
    return NextResponse.json({ error: "Unsupported creation type." }, { status: 400 });
  }

  const fal = getFalModelClient();
  if (!fal) {
    return NextResponse.json(
      {
        error: "FAL_MODEL_API_KEY is not configured. Set it to a fal key with standard model API access.",
        retryable: false,
      },
      { status: 503 },
    );
  }
  const endpointId = fallbackModels[mediaType].endpointId;
  try {
    const status = await fal.queue.status(endpointId, {
      requestId,
      logs: false,
    });
    if (status.status !== "COMPLETED") {
      return NextResponse.json({
        requestId,
        status: status.status,
        queuePosition: status.status === "IN_QUEUE" ? status.queue_position : undefined,
      });
    }
    const result = await fal.queue.result(endpointId, { requestId });
    const artifacts = mapArtifacts(result.data, requestId, mediaType);
    if (artifacts.length === 0) {
      return NextResponse.json(
        { error: "fal completed the fallback without returning the expected media artifact.", retryable: false },
        { status: 502 },
      );
    }
    return NextResponse.json({
      requestId,
      status: "COMPLETED",
      artifacts,
    });
  } catch (error) {
    return NextResponse.json(
      { error: safeFalModelError(error), retryable: isRetryable(error) },
      { status: 502 },
    );
  }
}
