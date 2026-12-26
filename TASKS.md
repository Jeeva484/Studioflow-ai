# StudioFlow AI Tasks

- [x] Inspect the existing app and installed SDKs
- [x] Verify all three provider key variables load server-side without displaying values
- [x] Compare fal Agent auth docs with the dashboard presets; do not invent a custom permission name
- [x] Pin the Agent-enabled `@fal-ai/client` alpha because stable 1.11.0 lacks `client.agent`
- [x] Preserve fal Agent as the primary media workflow
- [x] Add Gemini streaming chat, prompt enhancement, clarification support, and multi-turn context
- [x] Add image upload, image/video workflow selection, Agent status streaming, and clarification/approval answers
- [x] Add an explicit Gemini + standard fal text-to-image fallback after Agent HTTP 403
- [x] Use `FAL_MODEL_API_KEY` for the optional standard-model fallback
- [x] Update `.env.example`, README, and product write-up
- [x] Pass TypeScript check, changed-file lint, full lint, and production build
- [x] Probe all API routes with invalid input; each returns 400 before provider access
- [x] Diagnose Agent 403 with an SDK read-only retrieve; fal says the key requires AGENT preset permissions
- [ ] Obtain fal-confirmed Agent key permissions; no custom scope was guessed
- [ ] Run a paid generation smoke test only after explicit user approval and a ready fal account
