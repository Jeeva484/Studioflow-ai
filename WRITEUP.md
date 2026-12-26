# StudioFlow AI — Product Engineering Write-up

## V1 — Implemented

- Responsive creative workspace with browser-local chat history, follow-ups, media previews, and download links.
- Gemini creative chat, streaming, prompt preparation with constrained function calling, clarification questions, and multi-turn context through the official `@google/genai` Interactions API.
- fal Agent remains the primary workflow through the official `@fal-ai/client` SDK: text-to-image, text-to-video, image editing, and image-to-video prompts, plus reference uploads and live Agent progress.
- After Agent HTTP 403, the user may explicitly choose the separate standard fal Model API fallback: FLUX.1 Schnell, Fibo 2.0 Edit, Muse Video 2, or H3 Max. It displays base-rate labels, disables queue retries, and may incur charges.
- If Gemini prompt preparation fails, the user can explicitly continue with the original prompt and fal model; Gemini is not automatically retried, and the user action may incur charges.
- All provider keys remain server-side; the UI has no `NEXT_PUBLIC_` credential path.
- **Assignment limitation:** the configured Agent key is rejected upstream for missing Agent permissions. The standard API fallback does not satisfy or replace the mandatory fal Agent SDK requirement.

## V2 — Deferred

- User authentication, durable cloud history, usage metering, durable rate limiting, multiple reference files, and configurable video controls.
- Public paid-generation deployment should wait for access controls, abuse protection, and usage limits.

## Languages and stack

- **TypeScript/TSX** is the main implementation language for the API routes, shared types, and React UI.
- **CSS with Tailwind CSS** styles the interface.
- **JavaScript** is used for the ESLint configuration; **JSON** for package and TypeScript configuration; **Markdown** for documentation.
- Runtime stack: Node.js, Next.js 16, and React 19. Provider SDKs are Ollama, Google GenAI, and fal.

## Run and deployment

For local development, use Node.js 22.22 or later, install dependencies with `npm ci`, copy `.env.example` to `.env.local`, configure the provider keys, start Ollama and pull `llama3.2` if using local chat, then run `npm run dev` and open `http://localhost:3000`. See [README.md](./README.md) for the full setup and validation steps.

For a hosted demo, the recommended starting point is a Railway Node.js service running the Next.js server (`npm ci && npm run build`, then `npm run start`). This is not a static site: it needs server-side routes and secret environment variables. Hosted Ollama must run separately at an endpoint the app can securely reach; a deployed `localhost` is not the developer's computer. Gemini can be used instead of hosting Ollama. Confirm the host's streaming/request-duration limits for the fal Agent route. Keep the app private or limited to a trusted demo until authentication, rate limiting, and paid-usage protections exist.

## Design and verification

Gemini provides creative conversation and prompt reasoning; fal Agent remains the primary media workflow. Gemini uses the official `gemini-4-hydrogen` Interactions API, including a constrained `prepare_fal_media_request` function call for fallback prompt preparation. If Gemini preparation is unavailable, the UI offers a separate user-initiated path that submits the original prompt without another Gemini call. Agent uses server-side `FAL_KEY`; the standard model fallback uses a separate `FAL_MODEL_API_KEY` client. Agent response IDs and fallback queue request IDs are retained so status checks resume existing work rather than submitting duplicates. History is local to the browser and is not synchronized. fal's `X-Fal-No-Retry` request header disables automatic queue retries for paid fallback requests.

StudioFlow's previous “Use an API key with the AGENT permission preset” message was hardcoded, but a read-only `responses.retrieve()` probe with the corrected Agent SDK independently returned upstream HTTP 403: `This API key requires the AGENT preset permissions`. The current `FAL_KEY` therefore lacks the permission fal says Agent needs. The SDK guide still specifies an **AGENT** preset, but the dashboard may not expose it; fal's public custom-permission docs do not name a replacement Agent permission. fal says Early Access is enabled by default for signed-in accounts, subject to account/organization restrictions, so this response identifies a key-permission failure but does not prove whether an additional account restriction also exists. The app now pins the Agent-enabled SDK alpha. A separate read-only lookup using `FAL_MODEL_API_KEY` returned 404 for a random nonexistent model request, not 403. No generation or upload was submitted.

Environment verification confirmed `FAL_KEY`, `FAL_MODEL_API_KEY`, and `GEMINI_API_KEY` load on the server and none is exposed through a `NEXT_PUBLIC_` variable. Agent media output remains blocked pending fal's key-permission clarification. A separate read-only status check found the connected fal MCP account has no credits and cannot generate or upload; that OAuth status does not establish the balance or permissions of the app's standard-model key. The fallback models were not invoked because no paid test was approved. Authentication, cloud persistence, and durable rate limiting remain necessary before public deployment.
