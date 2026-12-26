import { NextRequest, NextResponse } from "next/server";
import { encodeSse, sseResponse } from "@/lib/server/events";
import {
  GEMINI_MODEL,
  getGeminiClient,
  safeGeminiError,
} from "@/lib/server/gemini";

export const maxDuration = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(request: NextRequest) {
  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const mode = body.mode === "refine" ? "refine" : body.mode === "chat" ? "chat" : null;
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const previousInteractionId =
    typeof body.previousInteractionId === "string"
      ? body.previousInteractionId.trim()
      : "";
  if (!mode || !message || message.length > 10_000) {
    return NextResponse.json(
      { error: "A valid mode and message of at most 10,000 characters are required." },
      { status: 400 },
    );
  }
  if (previousInteractionId.length > 200) {
    return NextResponse.json({ error: "Invalid Gemini conversation ID." }, { status: 400 });
  }
  const client = getGeminiClient();
  if (!client) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY is not configured on the server." },
      { status: 503 },
    );
  }

  try {
    const stream = await client.interactions.create({
      model: GEMINI_MODEL,
      input: message,
      previous_interaction_id:
        mode === "chat" && previousInteractionId
          ? previousInteractionId
          : undefined,
      system_instruction:
        mode === "chat"
          ? "You are StudioFlow AI's creative director. Help users brainstorm, clarify visual ideas, and give practical creative guidance. Ask concise clarifying questions when they would materially improve a result. Be honest: chat does not generate media."
          : "You refine image or video prompts for a creative production workflow. Preserve the user's intent and add only useful visual details. If a key creative choice is genuinely unclear, return one concise clarification question instead of inventing a preference. Return only the refined prompt or that question.",
      generation_config: { max_output_tokens: 1200, thinking_level: "low" },
      store: mode === "chat",
      stream: true,
    }, { signal: request.signal });

    let cancelled = false;
    const responseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: unknown) => {
          if (!cancelled && !request.signal.aborted) {
            controller.enqueue(encodeSse(event));
          }
        };
        void (async () => {
          let interactionId: string | undefined;
          try {
            for await (const event of stream) {
              if (event.event_type === "interaction.created") {
                interactionId = event.interaction.id;
                send({ type: "id", interactionId });
              } else if (
                event.event_type === "step.delta" &&
                event.delta.type === "text"
              ) {
                send({ type: "delta", text: event.delta.text });
              } else if (event.event_type === "interaction.completed") {
                interactionId = event.interaction.id;
                send({
                  type: "done",
                  interactionId,
                  status: event.interaction.status,
                });
              } else if (event.event_type === "error") {
                send({ type: "error", error: "Gemini could not complete this request." });
              }
            }
          } catch (error) {
            send({ type: "error", error: safeGeminiError(error) });
          } finally {
            if (!interactionId && !cancelled && !request.signal.aborted) {
              send({ type: "error", error: "Gemini did not return an interaction ID." });
            }
            if (!cancelled && !request.signal.aborted) {
              controller.close();
            }
          }
        })();
      },
      cancel() {
        cancelled = true;
      },
    });
    return sseResponse(responseStream);
  } catch (error) {
    return NextResponse.json(
      { error: safeGeminiError(error) },
      { status: 502 },
    );
  }
}
