# StudioFlow AI

StudioFlow AI is a local-first creative workspace built with Next.js. It combines Ollama or Gemini text assistance with fal media workflows in one responsive chat-style interface.

Repository: [Jeeva484/Studioflow-ai](https://github.com/Jeeva484/Studioflow-ai)

## What it supports

| Area | Provider or feature |
| --- | --- |
| Local chat | Ollama streaming chat with multi-turn context |
| Optional cloud chat | Gemini Interactions API |
| Native media workflow | Official fal Agent SDK |
| Standard media API | FLUX.1 Schnell, Fibo 2.0 Edit, Muse Video 2, H3 Max |
| Creation types | Text-to-image, text-to-video, image editing, image-to-video |
| Session history | Browser local storage |
| Security | Provider credentials remain server-side |

In Create mode:

- **Native fal Agent** uses `FAL_KEY` and the official `@fal-ai/client` Agent SDK.
- **Ollama or Gemini** prepares a prompt and submits a standard fal Model API request using `FAL_MODEL_API_KEY`.
- An explicit fallback can be selected after a supported fal Agent HTTP 403 response.
- Prompt preparation failures expose a separate action that submits the original prompt directly to fal.
- Paid Agent and fallback submissions require an explicit confirmation in the UI.

## Features

- Ollama streaming chat and follow-up context.
- Optional Gemini cloud chat and prompt preparation.
- fal Agent clarification, approval, operation progress, and reference-image workflows.
- Standard fal image and video model fallbacks after Agent HTTP 403.
- Browser-local conversation history, media previews, and download links.
- No provider key is exposed through `NEXT_PUBLIC_` environment variables.

fal handles media generation through its existing official Agent SDK or standard Model API. Ollama handles local conversational and prompt-preparation tasks; it does not claim to generate media.

## Requirements and setup

- Node.js 22.22 or later
- npm
- Ollama running locally with the `llama3.2` model already available
- A server-side fal API key authorized to call fal Agent for the selected account
- (Optional) a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey)
- (Optional) a fal API key with the **API** preset for the standard-model fallback

```bash
npm install
cp .env.example .env.local
```

Set the server-side configuration in `.env.local`:

```text
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=llama3.2
FAL_KEY=your_fal_server_key_authorized_for_agent_sdk
# Optional cloud provider.
GEMINI_API_KEY=your_gemini_api_key
# Optional. Used by standard fal Model API creation and fallback, never by fal Agent.
FAL_MODEL_API_KEY=your_fal_model_api_key_with_model_access
```

`OLLAMA_BASE_URL` and `OLLAMA_MODEL` default to the values above. The server checks Ollama connectivity, installed model, and tool-calling capability; the UI shows connection status. Ollama must be reachable from the machine running the Next.js server. `GEMINI_API_KEY` is optional; Gemini requests require it and return a clear configuration error when it is missing. `FAL_MODEL_API_KEY` is optional; without it, Ollama/Gemini fal Model API creation and the standard-model fallback are unavailable. Keep each key server-side. Do not use `NEXT_PUBLIC_` prefixes, commit `.env.local`, or paste keys into chat. Restart the Next.js server after changing the file.

The app uses the official `ollama` JavaScript SDK, pins the official Agent-enabled `@fal-ai/client` alpha SDK, and uses the official `@google/genai` SDK. fal's Agent SDK guide currently says to use an **AGENT** preset, while the dashboard may not expose that preset. The key-permissions documentation describes custom permission lists but does not document an Agent-specific permission name. Do not guess a custom permission: ask fal to confirm the required key permissions for the account. fal documents Agent as Early Access, enabled by default for signed-in accounts, while noting account and organization restrictions can still apply. A model API key does not by itself prove Agent access.

References: [Agent SDK authentication](https://fal.ai/docs/documentation/agent/sdk/index#authentication), [Agent Early Access](https://fal.ai/docs/documentation/agent/access-and-pricing), and [key permissions/custom policies](https://fal.ai/docs/documentation/model-apis/authentication/key-based#permissions).

The explicit fallback uses `FAL_MODEL_API_KEY` and the standard fal Model API; fal documents the **API** preset for model requests. Model access and credits are separate requirements. The fal MCP connection in VS Code is a separate authentication path from the app's keys.

## Run and validate

```bash
npm run dev
npm run lint
npm run typecheck
npm run build
```

Open [http://localhost:3000](http://localhost:3000). Ollama chat and prompt enhancement are selected by default. In Create mode, choose Ollama/Gemini to use the standard fal Model API or Native fal Agent to use the Agent SDK. Creating media submits work to fal only after an explicit confirmation and may incur model charges. The fallback is offered after a supported Agent HTTP 403 and also requires confirmation; it uses the selected prompt provider or the original prompt if prompt enhancement is skipped. The button displays the public base rate for the chosen model; actual charges depend on output and model settings.

## Architecture

- `GET /api/ollama` checks local API connectivity, installed model, and tool support. `POST /api/ollama` streams context-aware Ollama chat or uses its supported prompt-preparation tool for creative prompts and clarification questions.
- `POST /api/gemini` streams Gemini Interactions API text. Completed Gemini interaction IDs are stored with local conversation history and sent back for follow-up turns.
- `POST /api/agent` validates prompts and reference images, uploads images through fal storage, and calls `agent.responses.create()` with an idempotency key. `GET /api/agent?responseId=...&stream=true` streams official Agent response snapshots; `PATCH /api/agent` answers Agent clarifications and approvals.
- `POST /api/fallback` asks the selected Ollama/Gemini provider to prepare the media prompt via a constrained function call, then submits one standard fal Model API request after confirmation. It serves direct Create-mode requests and the separately selected 403 fallback. If preparation fails, the user can explicitly choose to submit the original prompt directly; there are no automatic provider retries. `FAL_MODEL_API_KEY` is isolated from the Agent client. The returned queue request ID is saved locally and `GET /api/fallback?requestId=...&mediaType=...` resumes status checks without submitting another job. Model queue retries are disabled for the explicit fallback request.
- Generated artifact URLs and conversation text are stored in browser local storage. Reference uploads are sent from the server to fal storage and configured to expire after seven days.

Ollama handles local chat and prompt preparation by default; Gemini uses `gemini-4-hydrogen` through the Interactions API when selected. fal Agent selects the media workflow based on the user's chosen creation type, prompt, and optional reference image. If Agent permission is unavailable, the separate standard Model API fallback supports FLUX.1 Schnell text-to-image, Fibo 2.0 Edit, Muse Video 2 text-to-video, and H3 Max image-to-video. This fallback does not replace or satisfy the fal Agent SDK integration.

The fallback shows public base-rate labels ($0.003/MP for FLUX.1 Schnell, $0.04/image for Fibo 2.0 Edit, $0.04/sec for Muse Video 2, and $0.05/sec for H3 Max). Prices can change, and actual charges depend on model options and output. Review fal pricing before use.

## Deployment notes

Vercel can deploy the app with its standard Next.js project detection, but the deployment must have network access to an Ollama server; `localhost` refers to the deployment host, not the user's Mac. Configure `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, and `FAL_KEY` for the target environment; `GEMINI_API_KEY` and `FAL_MODEL_API_KEY` are optional. No key should be exposed to the browser. The fal account must have Agent/model access and available credits for generation.

This assignment MVP has no end-user authentication, persistent cloud history, or durable rate limiting. Do not expose it as a public paid-generation service until access control, abuse protection, and usage limits are added. GitHub Actions workflows are not included; use the lint, type-check, and build commands above as deployment gates.

## Verification limitations

The configured fal Agent key was tested using the SDK's read-only `responses.retrieve()` with a random nonexistent ID; fal returned HTTP 403 with `This API key requires the AGENT preset permissions`. This confirms the current `FAL_KEY` lacks the Agent permission fal expects. The message is returned upstream, although StudioFlow previously also hardcoded similar AGENT-preset guidance. No public doc found names a custom permission alternative, and the dashboard doesn't offer that preset, so fal must clarify/enable the key permission. A separate read-only model queue lookup using `FAL_MODEL_API_KEY` returned 404 for a nonexistent request, not 403. A later read-only status check of the connected fal MCP account reported an exhausted balance and disabled generation/upload; that OAuth account is not proof of the `FAL_MODEL_API_KEY` balance and does not explain the Agent permission 403. No generation or upload was submitted; the expanded fallback has only been build-validated, not paid-generation tested.
