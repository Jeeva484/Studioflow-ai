# StudioFlow AI

StudioFlow AI is a local-first creative workspace built with Next.js. It combines Ollama or Gemini text assistance with fal media workflows in one responsive chat-style interface.

Repository: [Jeeva484/Studioflow-ai](https://github.com/Jeeva484/Studioflow-ai)

## Version 1 — Implemented prototype

- Responsive creative chat with streaming responses, follow-up context, local conversation history, media previews, and downloads.
- Ollama Llama 3.2 and Gemini for conversational intelligence and prompt preparation.
- Official fal Agent SDK integration for clarification, approval, reference images, and task progress; the configured Agent key currently returns HTTP 403 for missing Agent permissions.
- Optional standard fal Model API fallback for image generation, editing, and video generation, with explicit spending confirmation; paid media generation remains unverified.

## Version 2 — Prioritized improvements

- Authentication and usage limits to prevent uncontrolled API spending.
- Cloud conversation storage for cross-device access.
- Multiple reference files and advanced creative controls.
- Saved workflows and model selection for repeat creative tasks.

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

## Languages and technology

- **TypeScript and TSX:** primary application language for the Next.js server routes, React interface, and shared types.
- **CSS:** app styling with Tailwind CSS.
- **JavaScript:** ESLint configuration (`eslint.config.mjs`).
- **JSON:** npm and TypeScript configuration.
- **Markdown:** project documentation.

The app uses Next.js 16, React 19, the official Ollama JavaScript SDK, `@google/genai`, and the Agent-enabled `@fal-ai/client` SDK. See [package.json](./package.json) for exact dependency versions.

## Requirements and setup

- Node.js 22.22 or later
- npm
- Ollama running locally with the `llama3.2` model available (optional if you use Gemini for chat and prompt preparation)
- A server-side fal API key authorized to call fal Agent for the selected account
- (Optional) a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey)
- (Optional) a fal API key with the **API** preset for the standard-model fallback

```bash
npm ci
cp .env.example .env.local
```

Install Ollama from [ollama.com](https://ollama.com), start its local service, then download the model:

```bash
ollama pull llama3.2
```

Edit `.env.local` and set the server-side configuration:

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

Start Ollama if it is not already running. In the project directory, start Next.js:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The app checks the configured Ollama server; if you are using Gemini instead, configure `GEMINI_API_KEY` and select Gemini in the interface.

Run the project checks before sharing or deploying:

```bash
npm run lint
npm run typecheck
npm run build
```

In Create mode, choose Ollama/Gemini to use the standard fal Model API or Native fal Agent to use the Agent SDK. Creating media submits work to fal only after an explicit confirmation and may incur model charges. The fallback is offered after a supported Agent HTTP 403 and also requires confirmation; it uses the selected prompt provider or the original prompt if prompt enhancement is skipped. The button displays the public base rate for the chosen model; actual charges depend on output and model settings.

## Architecture

- `GET /api/ollama` checks local API connectivity, installed model, and tool support. `POST /api/ollama` streams context-aware Ollama chat or uses its supported prompt-preparation tool for creative prompts and clarification questions.
- `POST /api/gemini` streams Gemini Interactions API text. Completed Gemini interaction IDs are stored with local conversation history and sent back for follow-up turns.
- `POST /api/agent` validates prompts and reference images, uploads images through fal storage, and calls `agent.responses.create()` with an idempotency key. `GET /api/agent?responseId=...&stream=true` streams official Agent response snapshots; `PATCH /api/agent` answers Agent clarifications and approvals.
- `POST /api/fallback` asks the selected Ollama/Gemini provider to prepare the media prompt via a constrained function call, then submits one standard fal Model API request after confirmation. It serves direct Create-mode requests and the separately selected 403 fallback. If preparation fails, the user can explicitly choose to submit the original prompt directly; there are no automatic provider retries. `FAL_MODEL_API_KEY` is isolated from the Agent client. The returned queue request ID is saved locally and `GET /api/fallback?requestId=...&mediaType=...` resumes status checks without submitting another job. Model queue retries are disabled for the explicit fallback request.
- Generated artifact URLs and conversation text are stored in browser local storage. Reference uploads are sent from the server to fal storage and configured to expire after seven days.

Ollama handles local chat and prompt preparation by default; Gemini uses `gemini-4-hydrogen` through the Interactions API when selected. fal Agent selects the media workflow based on the user's chosen creation type, prompt, and optional reference image. If Agent permission is unavailable, the separate standard Model API fallback supports FLUX.1 Schnell text-to-image, Fibo 2.0 Edit, Muse Video 2 text-to-video, and H3 Max image-to-video. This fallback does not replace or satisfy the fal Agent SDK integration.

The fallback shows public base-rate labels ($0.003/MP for FLUX.1 Schnell, $0.04/image for Fibo 2.0 Edit, $0.04/sec for Muse Video 2, and $0.05/sec for H3 Max). Prices can change, and actual charges depend on model options and output. Review fal pricing before use.

## Deployment notes

### Recommended: Railway Node.js service

For a straightforward hosted demo, deploy this as a **server-rendered Next.js/Node.js service** on Railway (not as a static site). Connect the GitHub repository and use:

- Build command: `npm ci && npm run build`
- Start command: `npm run start`
- Node.js: 22.22 or later

Set the app's environment variables in the host's service settings: `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, and the provider keys you need (`FAL_KEY`, `GEMINI_API_KEY`, and/or `FAL_MODEL_API_KEY`). Keep them server-side; never add secrets to the repository or prefix them with `NEXT_PUBLIC_`.

**Important:** in a hosted app, `localhost` points to the app container, not your computer. If you want Ollama chat in production, run Ollama on a separate machine/service the app can securely reach, and set `OLLAMA_BASE_URL` to that private/restricted endpoint. Do not expose Ollama's unauthenticated API directly to the public internet. If you do not want to host Ollama, configure Gemini and choose it in the app; Ollama will remain unavailable in the hosted environment.

The app uses streaming API routes, and the Agent route declares a maximum duration of 300 seconds. Confirm the selected hosting plan supports the needed request duration and streaming behavior. Vercel is also an option for a Next.js deployment, especially when using Gemini instead of a local Ollama server, but verify its function duration limits for your plan. Static hosting is not suitable because this app requires server-side API routes and secret credentials.

The configured fal Agent key has previously returned HTTP 403 because fal requires Agent permissions. Resolve that with fal before expecting Native fal Agent media generation to work. Standard fal Model API fallback requires a separately authorized `FAL_MODEL_API_KEY` and available credits.

This assignment MVP has no end-user authentication, persistent cloud history, or durable rate limiting. Keep a deployment private or for a limited demo; do not expose it as a public paid-generation service until access control, abuse protection, and usage limits are added. GitHub Actions workflows are not included; use the lint, type-check, and build commands above as deployment gates.

## Verification limitations

The configured fal Agent key was tested using the SDK's read-only `responses.retrieve()` with a random nonexistent ID; fal returned HTTP 403 with `This API key requires the AGENT preset permissions`. This confirms the current `FAL_KEY` lacks the Agent permission fal expects. The message is returned upstream, although StudioFlow previously also hardcoded similar AGENT-preset guidance. No public doc found names a custom permission alternative, and the dashboard doesn't offer that preset, so fal must clarify/enable the key permission. A separate read-only model queue lookup using `FAL_MODEL_API_KEY` returned 404 for a nonexistent request, not 403. A later read-only status check of the connected fal MCP account reported an exhausted balance and disabled generation/upload; that OAuth account is not proof of the `FAL_MODEL_API_KEY` balance and does not explain the Agent permission 403. No generation or upload was submitted; the expanded fallback has only been build-validated, not paid-generation tested.
