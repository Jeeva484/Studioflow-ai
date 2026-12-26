import { NextRequest, NextResponse } from "next/server";
import { encodeSse, sseResponse } from "@/lib/server/events";
import {
  getOllamaClient,
  OLLAMA_MODEL,
  OllamaToolCallError,
  OllamaToolUnsupportedError,
  prepareCreativePrompt,
  safeOllamaError,
} from "@/lib/server/ollama";

export const maxDuration = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getUserHistory(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 40) return null;
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [];
  let totalLength = 0;
  for (const item of value) {
    if (
      !isRecord(item) ||
      (item.role !== "user" && item.role !== "assistant") ||
      typeof item.content !== "string" ||
      item.content.length > 10_000
    ) {
      return null;
    }
    totalLength += item.content.length;
    if (totalLength > 30_000) return null;
    messages.push({ role: item.role, content: item.content });
  }
  return messages;
}

export async function GET() {
  try {
    const client = getOllamaClient();
    const result = await client.list();
    const availableModel = result.models.find(
      (model: { name: string }) =>
        model.name.split(":")[0] === OLLAMA_MODEL.split(":")[0],
    );
    const toolModel = availableModel
      ? await client.show({ model: availableModel.name })
      : null;
    return NextResponse.json({
      connected: true,
      model: OLLAMA_MODEL,
      installedModel: availableModel?.name ?? null,
      modelAvailable: Boolean(availableModel),
      toolsSupported: toolModel?.capabilities.includes("tools") ?? false,
    });
  } catch {
    return NextResponse.json({
      connected: false,
      model: OLLAMA_MODEL,
      installedModel: null,
      modelAvailable: false,
      toolsSupported: false,
      error: safeOllamaError(),
    });
  }
}

export async function POST(request: NextRequest) {
  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const mode = body.mode === "chat" || body.mode === "refine" ? body.mode : null;
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!mode || !message || message.length > 10_000) {
    return NextResponse.json(
      { error: "A valid mode and message of at most 10,000 characters are required." },
      { status: 400 },
    );
  }

  if (mode === "refine") {
    const mediaType = body.mediaType;
    if (
      mediaType !== "text-to-image" &&
      mediaType !== "text-to-video" &&
      mediaType !== "image-to-image" &&
      mediaType !== "image-to-video"
    ) {
      return NextResponse.json({ error: "Unsupported creation type." }, { status: 400 });
    }
    if (body.hasReferenceImage !== undefined && typeof body.hasReferenceImage !== "boolean") {
      return NextResponse.json({ error: "Invalid reference-image flag." }, { status: 400 });
    }
    const context = typeof body.context === "string" ? body.context.trim() : "";
    if (context.length > 6_000) {
      return NextResponse.json(
        { error: "Conversation context must be no longer than 6,000 characters." },
        { status: 400 },
      );
    }
    try {
      const prepared = await prepareCreativePrompt({
        prompt: message,
        mediaType,
        hasReferenceImage: body.hasReferenceImage === true,
        context,
      });
      const content = prepared.clarificationQuestion || prepared.prompt;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encodeSse({
              type: "kind",
              kind: prepared.clarificationQuestion ? "clarification" : "suggestion",
            }),
          );
          controller.enqueue(encodeSse({ type: "delta", text: content }));
          controller.enqueue(encodeSse({ type: "done" }));
          controller.close();
        },
      });
      return sseResponse(stream);
    } catch (error) {
      const unsupported = error instanceof OllamaToolUnsupportedError;
      const toolCallFailure = error instanceof OllamaToolCallError;
      return NextResponse.json(
        {
          error:
            unsupported || toolCallFailure
              ? error.message
              : safeOllamaError(),
        },
        { status: unsupported ? 422 : toolCallFailure ? 502 : 503 },
      );
    }
  }

  const history = getUserHistory(body.history);
  if (!history) {
    return NextResponse.json({ error: "Invalid conversation history." }, { status: 400 });
  }

  try {
    const client = getOllamaClient();
    const stream = await client.chat({
      model: OLLAMA_MODEL,
      stream: true,
      messages: [
        {
          role: "system",
          content:
            "You are StudioFlow AI's creative director. Help users brainstorm, clarify visual ideas, and give practical creative guidance. Ask concise clarifying questions when they would materially improve a result. Chat does not generate media; never claim to have created an image or video.",
        },
        ...history,
        { role: "user", content: message },
      ],
    });

    let cancelled = false;
    const abortStream = () => stream.abort();
    request.signal.addEventListener("abort", abortStream, { once: true });
    const responseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: unknown) => {
          if (!cancelled && !request.signal.aborted) {
            controller.enqueue(encodeSse(event));
          }
        };
        void (async () => {
          let contentLength = 0;
          try {
            for await (const chunk of stream) {
              const content = chunk.message.content;
              if (!content) continue;
              contentLength += content.length;
              if (contentLength > 30_000) {
                send({ type: "error", error: "Ollama returned a response that was too long." });
                break;
              }
              send({ type: "delta", text: content });
            }
            send({ type: "done" });
          } catch {
            send({ type: "error", error: safeOllamaError() });
          } finally {
            request.signal.removeEventListener("abort", abortStream);
            if (!cancelled && !request.signal.aborted) controller.close();
          }
        })();
      },
      cancel() {
        cancelled = true;
        stream.abort();
      },
    });
    return sseResponse(responseStream);
  } catch {
    return NextResponse.json({ error: safeOllamaError() }, { status: 503 });
  }
}
