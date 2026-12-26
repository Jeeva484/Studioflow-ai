import { GoogleGenAI } from "@google/genai";

export const GEMINI_MODEL = "gemini-4-hydrogen";

export function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  return apiKey ? new GoogleGenAI({ apiKey }) : null;
}

export function safeGeminiError(error: unknown) {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? error.status
      : undefined;
  if (status === 401) return "Gemini rejected GEMINI_API_KEY. Check that the key is active.";
  if (status === 403) return "Gemini denied access. Check the project and model permissions.";
  if (status === 429) return "Gemini is rate limiting requests. Wait before trying again.";
  return "Gemini could not complete this request.";
}
