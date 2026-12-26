# StudioFlow AI — Product Engineering Write-up
**Jeeva Sugin | GoStudio.ai Product Engineering Intern Assignment**

## Version 1 — Implemented prototype

- Responsive creative chat with streaming responses, follow-up context, local conversation history, media previews and downloads.
- Ollama Llama 3.2 and Gemini for conversational intelligence and prompt preparation.
- Official fal Agent SDK integration with clarification, approval, reference images and task progress.
- Optional standard fal Model API fallback for image generation, editing and video generation, with explicit spending confirmation.

## Version 2 — Prioritized improvements

- Authentication and usage limits to prevent uncontrolled API spending.
- Cloud conversation storage for cross-device access.
- Multiple reference files and advanced creative controls.
- Saved workflows and model selection for repeat creative tasks.

## User problems and product decisions
Creators should be able to describe an idea, refine it through conversation and receive media without learning multiple generation tools. I prioritized a familiar chat interface, visible task status, conversation history and explicit approval before paid generation.

## Implementation and trade-offs
The application uses Next.js, React, TypeScript, Tailwind CSS, Ollama, Gemini and the official fal SDK. Provider credentials remain server-side. Browser-based storage reduces infrastructure complexity but limits cross-device access.

## Verification and lessons learned
The project task log reports passing lint, TypeScript checks, production build and invalid-input API checks.

Native fal Agent authentication returned HTTP 403 because the required Agent permission was unavailable. I implemented a separate standard fal Model API fallback, but paid media generation remains unverified. The fallback does not replace the mandatory Agent SDK requirement.

This project taught me the importance of validating external SDK access early, prioritizing user experience, handling API failures gracefully and distinguishing implementation from verified functionality.

Repository: [https://github.com/Jeeva484/Studioflow-ai](https://github.com/Jeeva484/Studioflow-ai)
