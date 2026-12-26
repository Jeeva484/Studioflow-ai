# StudioFlow AI — Product Engineering Write-up
**Jeeva Sugin | GoStudio.ai Product Engineering Intern Assignment**

## Version 1 — Implemented prototype

- Responsive creative chat with streaming, follow-up context, local history, media previews and downloads.
- Ollama Llama 3.2 and Gemini for conversation and prompt preparation.
- Official fal Agent SDK workflow for clarification, approval, reference images and task progress.
- Optional standard fal Model API fallback, with explicit spending confirmation.

## Version 2 — Prioritized improvements

- Authentication and usage limits to control paid API spending.
- Cloud conversation storage for cross-device access.
- Multiple reference files and advanced creative controls.
- Saved workflows and model selection for repeat tasks.

## User problems and prioritization
Creators need to turn an idea into media without learning several generation tools. I prioritized familiar chat, conversational refinement, visible task status, local history and approval before paid requests. Authentication, cross-device history and advanced controls are Version 2 because the prototype focuses on validating the core workflow.

## Engineering trade-offs
Next.js, React and TypeScript provide a responsive UI and server-side provider integrations; credentials stay on the server. Ollama supports local chat, while Gemini offers an optional hosted provider. Browser storage avoids backend persistence complexity but does not sync conversations across devices.

## Verification and lessons learned
The fal Agent integration is implemented, but the configured key receives HTTP 403 because the required Agent permission is unavailable. The separate standard fal Model API fallback does not replace the Agent SDK requirement, and paid media generation remains unverified. I learned to validate external SDK access early and to distinguish implemented paths from verified behavior, especially when paid APIs and account permissions are involved.

See [README.md](./README.md) for setup, environment variables, architecture and verification details.

Repository: [https://github.com/Jeeva484/Studioflow-ai](https://github.com/Jeeva484/Studioflow-ai)
