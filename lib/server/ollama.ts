import { Ollama, type Tool } from "ollama";
import type { MediaType } from "@/lib/types";

export const OLLAMA_MODEL = process.env.OLLAMA_MODEL?.trim() || "llama3.2";

export function getOllamaClient() {
  const host = process.env.OLLAMA_BASE_URL?.trim() || "http://localhost:11434";
  return new Ollama({ host: host.replace(/\/+$/, "") });
}

export class OllamaToolUnsupportedError extends Error {}

export class OllamaToolCallError extends Error {}

const promptPreparationTool: Tool = {
  type: "function",
  function: {
    name: "prepare_media_prompt",
    description:
      "Improve a media prompt faithfully, or ask one concise clarification question if an essential creative choice is missing.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "The refined prompt, or an empty string when asking a question.",
        },
        clarification_question: {
          type: "string",
          description: "One concise question, or an empty string when no question is needed.",
        },
      },
      required: ["prompt", "clarification_question"],
    },
  },
};

export type PreparedCreativePrompt = {
  prompt: string;
  clarificationQuestion: string;
};

export async function prepareCreativePrompt(input: {
  prompt: string;
  mediaType: MediaType;
  hasReferenceImage: boolean;
  context: string;
}): Promise<PreparedCreativePrompt> {
  const client = getOllamaClient();
  const model = await client.show({ model: OLLAMA_MODEL });
  if (!model.capabilities.includes("tools")) {
    throw new OllamaToolUnsupportedError(
      "The selected Ollama model does not advertise tool-calling support. Choose Gemini for prompt enhancement or use the original prompt.",
    );
  }

  const response = await client.chat({
    model: OLLAMA_MODEL,
    stream: false,
    tools: [promptPreparationTool],
    options: { temperature: 0.2 },
    messages: [
      {
        role: "system",
        content:
          "You prepare prompts for a creative production workflow. Preserve the user's intent. Use prior turns only as context; the current request takes precedence. Do not change the selected operation. The reference image is not visible to you, so do not claim or infer its contents. Ask one concise question only when an essential choice is genuinely missing. Do not claim media has been generated.",
      },
      {
        role: "user",
        content: [
          input.context ? `Prior creative context:\n${input.context}` : "",
          `Selected operation: ${input.mediaType}`,
          `Reference image attached: ${input.hasReferenceImage ? "yes" : "no"}`,
          `Current user request: ${input.prompt}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
  });

  const call = response.message.tool_calls?.find(
    (item) => item.function.name === "prepare_media_prompt",
  );
  if (!call) {
    throw new OllamaToolCallError(
      "Ollama did not return the supported prompt-preparation tool call. Retry or choose Gemini; no fal generation was submitted.",
    );
  }

  const prompt = call.function.arguments.prompt;
  const clarificationQuestion = call.function.arguments.clarification_question;
  if (
    typeof prompt !== "string" ||
    typeof clarificationQuestion !== "string" ||
    prompt.length > 10_000 ||
    clarificationQuestion.length > 300 ||
    (!prompt.trim() && !clarificationQuestion.trim())
  ) {
    throw new OllamaToolCallError(
      "Ollama returned an invalid prompt-preparation result. Retry or choose Gemini; no fal generation was submitted.",
    );
  }

  return { prompt: prompt.trim(), clarificationQuestion: clarificationQuestion.trim() };
}

export function safeOllamaError() {
  return "Could not reach Ollama. Confirm it is running locally and that OLLAMA_BASE_URL is correct.";
}
