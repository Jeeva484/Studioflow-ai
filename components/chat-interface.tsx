"use client";

import {
  Check,
  ImagePlus,
  Download,
  Menu,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  Paperclip,
  Send,
  Sparkles,
  Trash2,
  WandSparkles,
  X,
} from "lucide-react";
import {
  FormEvent,
  KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  AgentPendingInput,
  AgentOperationProgress,
  ChatMessage,
  Conversation,
  GeneratedArtifact,
  MediaType,
} from "@/lib/types";
import { fallbackModels } from "@/lib/fallback-models";

const STORAGE_KEY = "studioflow-conversations-v1";
const POLL_INTERVAL_MS = 2000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const examples = [
  "Create a cinematic photograph of a futuristic sports car.",
  "Design a luxury perfume product advertisement.",
  "Generate a short video of ocean waves at sunset.",
  "Create a watercolor illustration of a quiet mountain village.",
];

type StudioMode = "create" | "chat";
type ChatProvider = "ollama" | "gemini";
type RetryRequest = {
  messageId: string;
  prompt: string;
  responseId?: string;
  submissionKey?: string;
  providerRequestId?: string;
  provider?: ChatMessage["provider"];
  mediaType?: MediaType;
};

class ApiError extends Error {
  fallbackAvailable: boolean;
  fallbackConfigured: boolean;
  retryable: boolean;
  geminiBypassAvailable: boolean;

  constructor(
    message: string,
    fallbackAvailable = false,
    fallbackConfigured = false,
    retryable = true,
    geminiBypassAvailable = false,
  ) {
    super(message);
    this.fallbackAvailable = fallbackAvailable;
    this.fallbackConfigured = fallbackConfigured;
    this.retryable = retryable;
    this.geminiBypassAvailable = geminiBypassAvailable;
  }
}

function makeId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGeneratedArtifact(value: unknown): value is GeneratedArtifact {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    Array.isArray(value.files) &&
    value.files.every(
      (file) =>
        isRecord(file) &&
        typeof file.role === "string" &&
        typeof file.url === "string" &&
        typeof file.mimeType === "string",
    )
  );
}

function isResponseStopped(response: Record<string, unknown>) {
  return (
    response.phase === "waiting_for_input" ||
    response.status === "completed" ||
    response.status === "incomplete" ||
    response.status === "failed" ||
    response.status === "cancelled"
  );
}

function isAgentPendingInput(value: unknown): value is AgentPendingInput {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.prompt !== "string") {
    return false;
  }
  if (value.kind === "approval") return true;
  return (
    value.kind === "clarification" &&
    Array.isArray(value.questions) &&
    value.questions.every(
      (question) =>
        isRecord(question) &&
        typeof question.id === "string" &&
        typeof question.text === "string" &&
        typeof question.multiple === "boolean" &&
        typeof question.allowText === "boolean" &&
        Array.isArray(question.options),
    )
  );
}

function isAgentOperation(value: unknown): value is AgentOperationProgress {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.status === "string"
  );
}

function isMediaType(value: string): value is MediaType {
  return (
    value === "text-to-image" ||
    value === "text-to-video" ||
    value === "image-to-image" ||
    value === "image-to-video"
  );
}

async function readJson(response: Response) {
  const data: unknown = await response.json().catch(() => null);
  if (!isRecord(data)) throw new Error("The server returned an invalid response.");
  if (!response.ok) {
    throw new ApiError(
      typeof data.error === "string" ? data.error : "The request failed.",
      data.fallbackAvailable === true,
      data.fallbackConfigured === true,
      data.retryable !== false,
      data.geminiBypassAvailable === true,
    );
  }
  return data;
}

async function readEventStream(
  response: Response,
  onEvent: (event: Record<string, unknown>) => void,
) {
  if (!response.ok) {
    await readJson(response);
    return;
  }
  if (!response.body) throw new Error("The server did not return a response stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  function dispatch(block: string) {
    const dataLine = block
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"));
    if (!dataLine) return;
    const event: unknown = JSON.parse(dataLine.slice(5).trim());
    if (!isRecord(event)) return;
    if (event.type === "error") {
      throw new ApiError(
        typeof event.error === "string" ? event.error : "The stream failed.",
        false,
        false,
        event.retryable !== false,
      );
    }
    onEvent(event);
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        dispatch(block);
        boundary = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatch(buffer);
  } finally {
    reader.releaseLock();
  }
}

export function ChatInterface() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [mode, setMode] = useState<StudioMode>("chat");
  const [chatProvider, setChatProvider] = useState<ChatProvider>("ollama");
  const [createProvider, setCreateProvider] = useState<ChatProvider | "fal-agent">("fal-agent");
  const [mediaType, setMediaType] = useState<MediaType>("text-to-image");
  const [selectedImage, setSelectedImage] = useState<File | null>(null);
  const [refinedPrompt, setRefinedPrompt] = useState("");
  const [refinedPromptKind, setRefinedPromptKind] = useState<"suggestion" | "clarification">("suggestion");
  const [ollamaStatus, setOllamaStatus] = useState<{
    connected: boolean;
    modelAvailable: boolean;
    model: string;
    installedModel: string | null;
    toolsSupported: boolean;
    error?: string;
  } | null>(null);
  const [refining, setRefining] = useState(false);
  const [formError, setFormError] = useState("");
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({});
  const [answerChoices, setAnswerChoices] = useState<Record<string, string[]>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const fallbackImagesRef = useRef(new Map<string, File>());

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Conversation[];
        const recovered = parsed.map((conversation) => ({
          ...conversation,
          messages: conversation.messages.map((message) =>
            message.status === "generating" || message.status === "streaming"
              ? {
                  ...message,
                  status: "error" as const,
                  error: "This response was interrupted. Retry to resume it.",
                  retryable: true,
                }
              : message,
          ),
        }));
        setConversations(recovered);
        if (recovered[0]) setActiveId(recovered[0].id);
      }
    } catch {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
  }, [conversations]);

  useEffect(() => {
    let cancelled = false;
    async function checkOllama() {
      try {
        const response = await fetch("/api/ollama", { cache: "no-store" });
        const result: unknown = await response.json();
        if (!cancelled && isRecord(result)) {
          setOllamaStatus({
            connected: result.connected === true,
            modelAvailable: result.modelAvailable === true,
            model: typeof result.model === "string" ? result.model : "llama3.2",
            installedModel:
              typeof result.installedModel === "string" ? result.installedModel : null,
            toolsSupported: result.toolsSupported === true,
            error: typeof result.error === "string" ? result.error : undefined,
          });
        }
      } catch {
        if (!cancelled) {
          setOllamaStatus({
            connected: false,
            modelAvailable: false,
            model: "llama3.2",
            installedModel: null,
            toolsSupported: false,
            error: "Could not check the local Ollama connection.",
          });
        }
      }
    }
    void checkOllama();
    const interval = window.setInterval(() => void checkOllama(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight });
  }, [conversations, activeId, submitting]);

  const active = conversations.find((item) => item.id === activeId) ?? null;

  function saveConversation(next: Conversation) {
    setConversations((current) => {
      const exists = current.some((item) => item.id === next.id);
      const updated = exists
        ? current.map((item) => (item.id === next.id ? next : item))
        : [next, ...current];
      return [...updated].sort((a, b) => b.updatedAt - a.updatedAt);
    });
  }

  function newConversation() {
    const conversation: Conversation = {
      id: makeId(),
      title: "New creation",
      messages: [],
      updatedAt: Date.now(),
    };
    setConversations((current) => [conversation, ...current]);
    setActiveId(conversation.id);
    setSidebarOpen(false);
  }

  function deleteConversation(id: string) {
    setConversations((current) => {
      const remaining = current.filter((item) => item.id !== id);
      if (activeId === id) setActiveId(remaining[0]?.id ?? null);
      return remaining;
    });
  }

  function renameConversation(id: string) {
    const name = window.prompt("Rename conversation");
    if (!name?.trim()) return;
    setConversations((current) =>
      current.map((item) =>
        item.id === id ? { ...item, title: name.trim(), updatedAt: Date.now() } : item,
      ),
    );
  }

  function updateMessage(
    conversationId: string,
    messageId: string,
    update: (message: ChatMessage) => ChatMessage,
  ) {
    setConversations((current) =>
      current.map((conversation) =>
        conversation.id === conversationId
          ? {
              ...conversation,
              messages: conversation.messages.map((message) =>
                message.id === messageId ? update(message) : message,
              ),
              updatedAt: Date.now(),
            }
          : conversation,
      ),
    );
  }

  function applyAgentSnapshot(
    conversationId: string,
    messageId: string,
    response: Record<string, unknown>,
  ) {
    const pendingInputs = Array.isArray(response.pendingInputs)
      ? response.pendingInputs.filter(isAgentPendingInput)
      : [];
    const operations = Array.isArray(response.operations)
      ? response.operations.filter(isAgentOperation)
      : [];
    const artifacts = Array.isArray(response.artifacts)
      ? response.artifacts.filter(isGeneratedArtifact)
      : [];
    const activeOperation = operations.find(
      (operation) =>
        operation.status === "queued" || operation.status === "in_progress",
    );
    const activity =
      activeOperation?.progress?.message ??
      (activeOperation
        ? `${activeOperation.name}: ${activeOperation.status.replace("_", " ")}`
        : undefined);
    const waiting =
      response.phase === "waiting_for_input" || pendingInputs.length > 0;
    const completed = response.status === "completed" && !waiting;
    const content =
      typeof response.outputText === "string"
        ? response.outputText
        : undefined;

    updateMessage(conversationId, messageId, (message) => ({
      ...message,
      content:
        completed && !content
          ? artifacts.length
            ? "Your creation is ready."
            : "fal Agent completed without returning a media artifact."
          : content ?? message.content,
      status: waiting ? "waiting" : completed ? "complete" : "generating",
      artifacts,
      pendingInputs,
      operations,
      activity,
      error: typeof response.error === "string" ? response.error : undefined,
      fallbackAvailable: message.fallbackAvailable,
    }));

    if (typeof response.conversationId === "string") {
      setConversations((current) =>
        current.map((conversation) =>
          conversation.id === conversationId
            ? { ...conversation, conversationId: response.conversationId as string }
            : conversation,
        ),
      );
    }
  }

  async function readAgentStream(
    conversationId: string,
    messageId: string,
    responseId: string,
  ) {
    const response = await fetch(
      `/api/agent?responseId=${encodeURIComponent(responseId)}&stream=true`,
      { cache: "no-store" },
    );
    let latest: Record<string, unknown> | null = null;
    await readEventStream(response, (event) => {
      if (event.type !== "snapshot" || !isRecord(event.response)) return;
      latest = event.response;
      applyAgentSnapshot(conversationId, messageId, event.response);
    });
    if (!latest) throw new Error("fal Agent did not return a status update.");
    return latest;
  }

  function completeAgentResponse(
    conversationId: string,
    messageId: string,
    response: Record<string, unknown>,
  ) {
    if (
      response.phase === "waiting_for_input" ||
      response.hasPendingInput === true
    ) {
      applyAgentSnapshot(conversationId, messageId, response);
      return;
    }
    if (response.status !== "completed") {
      throw new Error(
        typeof response.error === "string" && response.error
          ? response.error
          : "fal Agent did not complete this request.",
      );
    }
    applyAgentSnapshot(conversationId, messageId, response);
  }

  async function streamAssistant(
    provider: ChatProvider,
    streamMode: "chat" | "refine",
    submittedPrompt: string,
    conversation?: Conversation,
    messageId?: string,
  ) {
    const priorHistory = conversation?.messages
      .filter(
        (message) =>
          message.id !== messageId &&
          (message.role === "user" || message.role === "assistant"),
      )
      .map((message) => ({ role: message.role, content: message.content }));
    if (
      priorHistory?.at(-1)?.role === "user" &&
      priorHistory.at(-1)?.content === submittedPrompt
    ) {
      priorHistory.pop();
    }
    const previousTurns = conversation?.messages
      .filter((message) => message.role === "user")
      .slice(-4)
      .map((message) => message.content.slice(0, 1_500))
      .join("\n\n")
      .slice(-6_000);
    const response = await fetch(`/api/${provider}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: streamMode,
        message: submittedPrompt,
        history: streamMode === "chat" && provider === "ollama" ? priorHistory : undefined,
        previousInteractionId:
          streamMode === "chat" && provider === "gemini"
            ? conversation?.geminiInteractionId
            : undefined,
        mediaType: streamMode === "refine" ? mediaType : undefined,
        hasReferenceImage: streamMode === "refine" ? Boolean(selectedImage) : undefined,
        context: streamMode === "refine" ? previousTurns : undefined,
      }),
    });
    let content = "";
    let interactionId: string | undefined;
    let finalStatus: string | undefined;
    await readEventStream(response, (event) => {
      if (event.type === "id" && typeof event.interactionId === "string") {
        interactionId = event.interactionId;
      } else if (event.type === "kind") {
        setRefinedPromptKind(event.kind === "clarification" ? "clarification" : "suggestion");
      } else if (event.type === "delta" && typeof event.text === "string") {
        content += event.text;
        if (streamMode === "chat" && conversation && messageId) {
          updateMessage(conversation.id, messageId, (message) => ({
            ...message,
            content,
          }));
        } else {
          setRefinedPrompt(content);
        }
      } else if (event.type === "done") {
        if (typeof event.interactionId === "string") {
          interactionId = event.interactionId;
        }
        finalStatus = typeof event.status === "string" ? event.status : undefined;
      }
    });
    if (finalStatus && finalStatus !== "completed") {
      throw new Error(`${provider === "ollama" ? "Ollama" : "Gemini"} did not complete this response.`);
    }
    if (!content.trim()) throw new Error(`${provider === "ollama" ? "Ollama" : "Gemini"} returned an empty response.`);
    if (streamMode === "chat") {
      if (!conversation || !messageId) {
        throw new Error("The Gemini conversation could not be updated.");
      }
      if (interactionId) {
        setConversations((current) =>
          current.map((item) =>
            item.id === conversation.id
              ? { ...item, geminiInteractionId: interactionId }
              : item,
          ),
        );
      }
      updateMessage(conversation.id, messageId, (message) => ({
        ...message,
        status: "complete",
        content,
      }));
    } else {
      setRefinedPrompt(content);
    }
  }

  async function submit(event?: FormEvent, retry?: RetryRequest) {
    event?.preventDefault();
    const submittedPrompt = (retry?.prompt ?? prompt).trim();
    if (!submittedPrompt || submitting || refining) return;
    const activeMediaType = retry?.mediaType ?? mediaType;
    const image = retry ? null : selectedImage;
    if (
      mode === "create" &&
      (activeMediaType === "image-to-image" ||
        activeMediaType === "image-to-video") &&
      !image &&
      !retry?.responseId
    ) {
      setFormError("Attach a reference image for this creation type.");
      return;
    }
    if (
      mode === "create" &&
      createProvider === "fal-agent" &&
      !retry?.responseId &&
      !window.confirm(
        `Submit this request to fal Agent for ${activeMediaType.replaceAll("-", " ")}? fal media generation may incur charges.`,
      )
    ) {
      return;
    }
    setFormError("");
    setRefinedPrompt("");
    setRefinedPromptKind("suggestion");

    let targetConversation = active;
    if (!targetConversation) {
      targetConversation = {
        id: makeId(),
        title: submittedPrompt.slice(0, 42),
        messages: [],
        updatedAt: Date.now(),
      };
      setConversations((current) => [targetConversation!, ...current]);
      setActiveId(targetConversation.id);
    }

    const provider =
      retry?.provider ??
      (mode === "chat"
        ? chatProvider
        : createProvider === "fal-agent"
          ? "fal-agent"
          : "fallback");
    const userMessage = retry
      ? undefined
      : {
          id: makeId(),
          role: "user" as const,
          content: submittedPrompt,
          createdAt: Date.now(),
          attachmentName: image?.name,
        };
    const messageId = retry?.messageId ?? makeId();
    const submissionKey = retry?.submissionKey ?? makeId();
    if (image && !retry) fallbackImagesRef.current.set(messageId, image);
    const placeholder: ChatMessage = {
      id: messageId,
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      status: provider === "gemini" || provider === "ollama" ? "streaming" : "generating",
      provider,
      retryPrompt: submittedPrompt,
      providerResponseId: retry?.responseId,
      providerRequestId: retry?.providerRequestId,
      submissionKey,
      retryable: true,
      mediaType: activeMediaType,
      attachmentName: image?.name,
      fallbackPromptProvider:
        provider === "fallback"
          ? createProvider === "gemini"
            ? "gemini"
            : "ollama"
          : undefined,
    };
    const optimistic: Conversation = {
      ...targetConversation,
      title:
        !retry && targetConversation.messages.length === 0
          ? submittedPrompt.slice(0, 42)
          : targetConversation.title,
      messages: retry
        ? targetConversation.messages.map((message) =>
            message.id === messageId ? placeholder : message,
          )
        : [...targetConversation.messages, userMessage!, placeholder],
      updatedAt: Date.now(),
    };
    saveConversation(optimistic);
    if (!retry) {
      setPrompt("");
      setSelectedImage(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
    setSubmitting(true);

    let responseId = retry?.responseId;
    let accepted = Boolean(responseId);
    try {
      if (provider === "fallback") {
        await runFallback(
          messageId,
          submittedPrompt,
          activeMediaType,
          retry?.providerRequestId,
          false,
          optimistic,
          createProvider === "gemini" ? "gemini" : "ollama",
          true,
        );
        return;
      }
      if (provider === "gemini" || provider === "ollama") {
        await streamAssistant(provider, "chat", submittedPrompt, targetConversation, messageId);
        return;
      }

      let latest: Record<string, unknown>;
      if (responseId) {
        const response = await fetch(
          `/api/agent?responseId=${encodeURIComponent(responseId)}`,
          { cache: "no-store" },
        );
        latest = await readJson(response);
      } else {
        let response: Response;
        if (image) {
          const form = new FormData();
          form.set("prompt", submittedPrompt);
          form.set("conversation", targetConversation.conversationId ?? "");
          form.set("idempotencyKey", submissionKey);
          form.set("mediaType", activeMediaType);
          form.set("image", image, image.name);
          response = await fetch("/api/agent", { method: "POST", body: form });
        } else {
          response = await fetch("/api/agent", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              prompt: submittedPrompt,
              conversation: targetConversation.conversationId,
              idempotencyKey: submissionKey,
              mediaType: activeMediaType,
            }),
          });
        }
        latest = await readJson(response);
        if (typeof latest.responseId !== "string") {
          throw new Error("fal Agent did not return a response ID.");
        }
        responseId = latest.responseId;
        accepted = true;
        if (typeof latest.conversationId === "string") {
          setConversations((current) =>
            current.map((item) =>
              item.id === targetConversation!.id
                ? { ...item, conversationId: latest.conversationId as string }
                : item,
            ),
          );
        }
        updateMessage(targetConversation.id, messageId, (message) => ({
          ...message,
          providerResponseId: responseId,
        }));
      }

      applyAgentSnapshot(targetConversation.id, messageId, latest);
      if (!isResponseStopped(latest)) {
        latest = await readAgentStream(
          targetConversation.id,
          messageId,
          responseId!,
        );
      }
      if (!isResponseStopped(latest)) {
        throw new Error("fal Agent is still working. Retry to resume this response.");
      }
      completeAgentResponse(targetConversation.id, messageId, latest);
      fallbackImagesRef.current.delete(messageId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The request failed.";
      updateMessage(targetConversation.id, messageId, (entry) => ({
        ...entry,
        status: "error",
        error: message,
        providerResponseId: responseId,
        fallbackAvailable:
          error instanceof ApiError && error.fallbackAvailable,
        fallbackConfigured:
          error instanceof ApiError && error.fallbackConfigured,
        retryable:
          error instanceof ApiError
            ? error.retryable
            : accepted ||
              (!image && provider === "fal-agent") ||
              provider === "gemini" ||
              provider === "ollama",
      }));
    } finally {
      setSubmitting(false);
    }
  }

  async function enhancePrompt() {
    const submittedPrompt = prompt.trim();
    if (!submittedPrompt || refining || submitting) return;
    setFormError("");
    setRefinedPrompt("");
    setRefinedPromptKind("suggestion");
    setRefining(true);
    try {
      await streamAssistant(
        mode === "create" && createProvider !== "fal-agent"
          ? createProvider
          : chatProvider,
        "refine",
        submittedPrompt,
        active ?? undefined,
      );
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : `${chatProvider === "ollama" ? "Ollama" : "Gemini"} could not refine the prompt.`,
      );
    } finally {
      setRefining(false);
    }
  }

  async function runFallback(
    messageId: string,
    submittedPrompt: string,
    selectedMediaType: MediaType,
    existingRequestId?: string,
    skipGemini = false,
    fallbackConversation?: Conversation,
    promptProvider: ChatProvider = chatProvider,
    alreadySubmitting = false,
  ) {
    const conversation = fallbackConversation ?? active;
    if (!conversation || (submitting && !alreadySubmitting)) return;
    if (
      !existingRequestId &&
      !window.confirm(
        `Submit this request to fal ${fallbackModels[selectedMediaType].label}? This paid media generation uses your ${skipGemini ? "original" : promptProvider === "ollama" ? "Ollama-enhanced" : "Gemini-enhanced"} prompt.`,
      )
    ) {
      return;
    }
    const conversationId = conversation.id;
    setSubmitting(true);
    setFormError("");
    updateMessage(conversationId, messageId, (message) => ({
      ...message,
      provider: "fallback",
      status: "generating",
      error: undefined,
      fallbackAvailable: false,
      geminiBypassAvailable: false,
      retryable: false,
      activity: skipGemini
        ? "Using your prompt as written; fal generation starts only after this choice"
        : `${promptProvider === "ollama" ? "Ollama" : "Gemini"} prompt preparation and fal model fallback`,
    }));

    let requestId = existingRequestId;
    try {
      if (!requestId) {
        const previousUserTurns = conversation.messages
          .filter((message) => message.role === "user")
          .slice(0, -1)
          .slice(-4)
          .map((message) => message.content.slice(0, 1_500));
        const context = previousUserTurns.join("\n\n").slice(-6_000);
        const requiresImage =
          selectedMediaType === "image-to-image" ||
          selectedMediaType === "image-to-video";
        const referenceImage = requiresImage
          ? fallbackImagesRef.current.get(messageId)
          : undefined;
        if (requiresImage && !referenceImage) {
          throw new Error(
            "The reference image is no longer available. Start a new request and attach it again.",
          );
        }
        let fallbackResponse: Response;
        if (referenceImage) {
          const form = new FormData();
          form.set("prompt", submittedPrompt);
          form.set("mediaType", selectedMediaType);
          form.set("context", context);
          form.set("skipGemini", String(skipGemini));
          form.set("provider", promptProvider);
          form.set("image", referenceImage, referenceImage.name);
          fallbackResponse = await fetch("/api/fallback", {
            method: "POST",
            body: form,
          });
        } else {
          fallbackResponse = await fetch("/api/fallback", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              prompt: submittedPrompt,
              mediaType: selectedMediaType,
              context,
              skipGemini,
              provider: promptProvider,
            }),
          });
        }
        const queued = await readJson(
          fallbackResponse,
        );
        if (queued.status === "NEEDS_CLARIFICATION") {
          fallbackImagesRef.current.delete(messageId);
          updateMessage(conversationId, messageId, (message) => ({
            ...message,
            status: "complete",
            content:
              typeof queued.question === "string"
              ? `${promptProvider === "ollama" ? "Ollama" : "Gemini"} asks: ${queued.question}\n\nAdd that detail to a new request before starting the paid fallback.`
              : `${promptProvider === "ollama" ? "Ollama" : "Gemini"} needs clarification before the fallback can start.`,
            activity: undefined,
            fallbackAvailable: false,
            retryable: false,
          }));
          return;
        }
        if (typeof queued.requestId !== "string") {
          throw new Error("fal did not return a fallback request ID.");
        }
        requestId = queued.requestId;
        fallbackImagesRef.current.delete(messageId);
        const modelLabel =
          typeof queued.model === "string"
            ? queued.model
            : fallbackModels[selectedMediaType].label;
        const usedPromptProvider =
          queued.promptProvider === "ollama" || queued.promptProvider === "gemini"
            ? queued.promptProvider
            : "none";
        updateMessage(conversationId, messageId, (message) => ({
          ...message,
          providerRequestId: requestId,
          fallbackUsedGemini: usedPromptProvider === "gemini",
          fallbackPromptProvider: usedPromptProvider,
          content:
            usedPromptProvider !== "none"
              ? `Fallback: ${usedPromptProvider === "ollama" ? "Ollama" : "Gemini"} prepared the prompt; fal ${modelLabel} is generating the media.\n\nPrompt: ${typeof queued.enhancedPrompt === "string" ? queued.enhancedPrompt : submittedPrompt}`
              : `Fallback: using your prompt as written; fal ${modelLabel} is generating the media.\n\nPrompt: ${submittedPrompt}`,
        }));
      }

      const deadline = Date.now() + 5 * 60 * 1000;
      while (Date.now() < deadline) {
        const result = await readJson(
          await fetch(
            `/api/fallback?requestId=${encodeURIComponent(requestId)}&mediaType=${encodeURIComponent(selectedMediaType)}`,
            { cache: "no-store" },
          ),
        );
        if (result.status === "COMPLETED") {
          const artifacts = Array.isArray(result.artifacts)
            ? result.artifacts.filter(isGeneratedArtifact)
            : [];
          updateMessage(conversationId, messageId, (message) => ({
            ...message,
            status: "complete",
            content: message.fallbackPromptProvider === "ollama"
              ? `Fallback result · Ollama + fal ${fallbackModels[selectedMediaType].label}`
              : message.fallbackUsedGemini
                ? `Fallback result · Gemini + fal ${fallbackModels[selectedMediaType].label}`
                : `Fallback result · prompt used as written + fal ${fallbackModels[selectedMediaType].label}`,
            artifacts,
            activity: undefined,
            providerRequestId: requestId,
          }));
          return;
        }
        const activity =
          result.status === "IN_QUEUE" &&
          typeof result.queuePosition === "number"
            ? `fal queue position ${result.queuePosition}`
            : result.status === "IN_PROGRESS"
              ? `fal ${fallbackModels[selectedMediaType].label} is processing your media`
              : "Waiting for fal queue status";
        updateMessage(conversationId, messageId, (message) => ({
          ...message,
          providerRequestId: requestId,
          activity,
        }));
        await new Promise((resolve) => window.setTimeout(resolve, POLL_INTERVAL_MS));
      }
      throw new Error("The fal model is still working. Retry to resume the same request.");
    } catch (error) {
      updateMessage(conversationId, messageId, (message) => ({
        ...message,
        status: "error",
        error: error instanceof Error ? error.message : "Fallback request failed.",
        providerRequestId: requestId,
        geminiBypassAvailable:
          error instanceof ApiError && error.geminiBypassAvailable,
        retryable:
          Boolean(requestId) &&
          (!(error instanceof ApiError) || error.retryable),
      }));
    } finally {
      setSubmitting(false);
    }
  }

  async function answerFalInput(
    messageId: string,
    responseId: string,
    input: AgentPendingInput,
    answer: { kind: "answers"; answers: Array<{ question_id: string; selected_option_ids: string[]; text?: string }> } | { kind: "approval"; decision: "approve" | "reject" },
  ) {
    if (!active || submitting) return;
    const conversationId = active.id;
    setSubmitting(true);
    updateMessage(conversationId, messageId, (message) => ({
      ...message,
      status: "generating",
      pendingInputs: [],
      error: undefined,
      activity: "Submitting your response to fal Agent",
    }));
    try {
      const response = await fetch("/api/agent", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          responseId,
          inputRequestId: input.id,
          answer,
          idempotencyKey: makeId(),
        }),
      });
      let latest = await readJson(response);
      applyAgentSnapshot(conversationId, messageId, latest);
      if (!isResponseStopped(latest)) {
        latest = await readAgentStream(conversationId, messageId, responseId);
      }
      if (!isResponseStopped(latest)) {
        throw new Error("fal Agent is still working. Retry to resume this response.");
      }
      completeAgentResponse(conversationId, messageId, latest);
    } catch (error) {
      updateMessage(conversationId, messageId, (message) => ({
        ...message,
        status: "error",
        error: error instanceof Error ? error.message : "Could not answer fal Agent.",
        providerResponseId: responseId,
        retryable: false,
      }));
    } finally {
      setSubmitting(false);
    }
  }

  function submitClarification(
    messageId: string,
    responseId: string,
    input: Extract<AgentPendingInput, { kind: "clarification" }>,
  ) {
    const answers = input.questions.map((question) => {
      const key = `${messageId}:${question.id}`;
      const text = answerDrafts[key]?.trim();
      const selectedOptionIds = answerChoices[key] ?? [];
      return {
        question_id: question.id,
        selected_option_ids: selectedOptionIds,
        ...(text ? { text } : {}),
      };
    });
    if (
      answers.some(
        (answer) =>
          answer.selected_option_ids.length > 0 || Boolean(answer.text),
      )
    ) {
      void answerFalInput(messageId, responseId, input, {
        kind: "answers",
        answers,
      });
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <div className="h-dvh overflow-hidden bg-[#09090b] text-zinc-100">
      {sidebarOpen && (
        <button
          aria-label="Close sidebar"
          className="fixed inset-0 z-40 bg-black/60 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[280px] flex-col border-r border-white/[0.07] bg-[#0d0d10] transition-transform md:relative md:z-auto md:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-16 items-center justify-between px-5">
          <div className="flex items-center gap-2.5">
            <div className="grid size-8 place-items-center rounded-lg bg-violet-600">
              <Sparkles size={16} />
            </div>
            <span className="font-semibold tracking-tight">StudioFlow AI</span>
          </div>
          <button
            className="rounded-md p-1.5 text-zinc-500 hover:bg-white/[0.06] md:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
          >
            <X size={18} />
          </button>
        </div>
        <div className="px-3">
          <button
            onClick={newConversation}
            className="flex h-10 w-full items-center gap-2.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 text-sm text-zinc-200 hover:bg-white/[0.07]"
          >
            <MessageSquarePlus size={17} className="text-violet-400" />
            New conversation
          </button>
        </div>
        <div className="mt-5 px-3 text-[11px] font-medium uppercase tracking-[0.14em] text-zinc-600">
          Recent
        </div>
        <nav className="mt-2 flex-1 space-y-1 overflow-y-auto px-3">
          {conversations.map((conversation) => (
            <div
              key={conversation.id}
              className={`group flex items-center rounded-lg ${
                activeId === conversation.id ? "bg-white/[0.07]" : "hover:bg-white/[0.04]"
              }`}
            >
              <button
                className="min-w-0 flex-1 truncate px-3 py-2.5 text-left text-sm text-zinc-400"
                onClick={() => {
                  setActiveId(conversation.id);
                  setSidebarOpen(false);
                }}
              >
                {conversation.title}
              </button>
              <button
                className="mr-1 hidden rounded p-1.5 text-zinc-500 hover:text-zinc-200 group-hover:block"
                onClick={() => renameConversation(conversation.id)}
                aria-label="Rename conversation"
              >
                <MoreHorizontal size={15} />
              </button>
              <button
                className="mr-2 hidden rounded p-1.5 text-zinc-500 hover:text-red-400 group-hover:block"
                onClick={() => deleteConversation(conversation.id)}
                aria-label="Delete conversation"
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </nav>
      </aside>

      <main className="absolute inset-y-0 left-0 right-0 flex flex-col md:left-[280px]">
        <header className="flex h-16 items-center border-b border-white/[0.07] px-4 md:px-6">
          <button
            className="mr-3 rounded-md p-2 text-zinc-400 hover:bg-white/[0.06] md:hidden"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open sidebar"
          >
            <Menu size={19} />
          </button>
          <div className="text-sm font-medium text-zinc-300">
            {active?.title ?? (mode === "create" ? "Create" : "New conversation")}
          </div>
          <div className="ml-auto flex items-center gap-3 text-[11px]">
            <span
              className={`flex items-center gap-1.5 ${
                ollamaStatus?.connected && ollamaStatus.modelAvailable
                  ? "text-emerald-400"
                  : ollamaStatus
                    ? "text-amber-400"
                    : "text-zinc-500"
              }`}
              title={
                ollamaStatus?.connected && !ollamaStatus.modelAvailable
                  ? `Ollama is running but ${ollamaStatus.model} is not installed.`
                  : ollamaStatus?.error
              }
            >
              <span
                className={`size-1.5 rounded-full ${
                  ollamaStatus?.connected && ollamaStatus.modelAvailable
                    ? "bg-emerald-400"
                    : ollamaStatus
                      ? "bg-amber-400"
                      : "bg-zinc-500"
                }`}
              />
              {ollamaStatus?.connected && ollamaStatus.modelAvailable
                ? `Ollama · ${ollamaStatus.installedModel}`
                : ollamaStatus
                  ? ollamaStatus.connected
                    ? `${ollamaStatus.model} not installed`
                    : "Ollama unavailable"
                  : "Checking Ollama…"}
            </span>
            <span className="hidden items-center gap-1.5 text-zinc-600 sm:flex">
              <Sparkles size={13} className="text-violet-400" />
              Gemini + fal Agent
            </span>
          </div>
        </header>

        <div ref={threadRef} className="flex-1 overflow-y-auto">
          {!active || active.messages.length === 0 ? (
            <section className="mx-auto flex min-h-full max-w-3xl flex-col items-center justify-start px-5 pb-64 pt-10 text-center sm:justify-center sm:pb-48">
              <div className="mb-5 grid size-12 place-items-center rounded-2xl border border-violet-400/20 bg-violet-500/10 text-violet-400">
                {mode === "create" ? <Sparkles size={22} /> : <MessageSquare size={22} />}
              </div>
              <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
                {mode === "create" ? "What would you like to create?" : "Let’s think it through."}
              </h1>
              <p className="mt-3 max-w-lg text-sm leading-6 text-zinc-500">
                {mode === "create"
                  ? "Describe an image or video, then let the fal creative agent bring it to life."
                  : `Brainstorm, clarify an idea, or ask ${chatProvider === "ollama" ? "Ollama" : "Gemini"} for creative direction.`}
              </p>
              <div className="mt-8 grid w-full gap-2 sm:grid-cols-2">
                {examples.map((example) => (
                  <button
                    key={example}
                    onClick={() => {
                      setPrompt(example);
                      if (example.toLowerCase().includes("video")) {
                        setMediaType("text-to-video");
                      }
                    }}
                    className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-4 py-3 text-left text-sm text-zinc-400 transition hover:border-violet-400/30 hover:bg-violet-500/[0.05] hover:text-zinc-200"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </section>
          ) : (
            <div className="mx-auto max-w-3xl space-y-7 px-5 py-8 pb-64 sm:pb-48">
              {active.messages.map((message) => (
                <div key={message.id}>
                  {message.role === "user" ? (
                    <div className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-violet-600 px-4 py-3 text-sm leading-6 text-white">
                        {message.content}
                        {message.attachmentName && (
                          <div className="mt-2 flex items-center gap-1.5 border-t border-white/15 pt-2 text-xs text-violet-100">
                            <ImagePlus size={13} />
                            {message.attachmentName}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="flex gap-3">
                      <div className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-violet-600/15 text-violet-400">
                        <Sparkles size={15} />
                      </div>
                      <div className="min-w-0 flex-1">
                        {message.status === "generating" && (
                          <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-4 py-3">
                            <div className="flex items-center gap-2 text-sm text-zinc-400">
                              <span className="size-2 animate-pulse rounded-full bg-violet-400" />
                              {message.activity ??
                                (message.provider === "fallback"
                                  ? "Waiting for fal model status"
                                  : "Waiting for fal Agent status")}
                            </div>
                          </div>
                        )}
                        {message.status === "streaming" && !message.content && (
                          <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-4 py-3 text-sm text-zinc-400">
                            {message.provider === "ollama" ? "Ollama" : "Gemini"} is responding…
                          </div>
                        )}
                        {(message.status === "generating" ||
                          message.status === "streaming") &&
                          message.content && (
                            <p className="mb-3 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                              {message.content}
                            </p>
                          )}
                        {message.status === "error" && (
                          <div className="rounded-xl border border-red-400/20 bg-red-400/[0.06] px-4 py-3 text-sm text-red-300">
                            {message.error}
                            {message.retryable !== false && (
                              <button
                                disabled={submitting}
                                className="ml-3 underline underline-offset-2"
                                onClick={() => {
                                  const messageIndex = active.messages.findIndex(
                                    (entry) => entry.id === message.id,
                                  );
                                  const previousUserPrompt = active.messages
                                    .slice(0, messageIndex)
                                    .reverse()
                                    .find((entry) => entry.role === "user")?.content;
                                  const retryPrompt = message.retryPrompt ?? previousUserPrompt;
                                  if (retryPrompt) {
                                    if (message.provider === "fallback") {
                                      void runFallback(
                                        message.id,
                                        retryPrompt,
                                        message.mediaType ?? "text-to-image",
                                        message.providerRequestId,
                                        false,
                                        undefined,
                                        message.fallbackPromptProvider === "gemini"
                                          ? "gemini"
                                          : "ollama",
                                      );
                                    } else {
                                      void submit(undefined, {
                                        messageId: message.id,
                                        prompt: retryPrompt,
                                        responseId: message.providerResponseId,
                                        submissionKey: message.submissionKey,
                                        provider: message.provider,
                                        mediaType: message.mediaType,
                                      });
                                    }
                                  }
                                }}
                              >
                                Retry
                              </button>
                            )}
                            {message.fallbackAvailable &&
                              message.fallbackConfigured &&
                              (!(message.mediaType === "image-to-image" ||
                                message.mediaType === "image-to-video") ||
                                fallbackImagesRef.current.has(message.id)) && (
                              <button
                                disabled={submitting}
                                className="ml-3 rounded-lg border border-amber-300/25 bg-amber-300/10 px-3 py-1.5 text-xs text-amber-200 hover:bg-amber-300/15 disabled:opacity-50"
                                onClick={() => {
                                  const messageIndex = active.messages.findIndex(
                                    (entry) => entry.id === message.id,
                                  );
                                  const previousUserPrompt = active.messages
                                    .slice(0, messageIndex)
                                    .reverse()
                                    .find((entry) => entry.role === "user")?.content;
                                  const retryPrompt = message.retryPrompt ?? previousUserPrompt;
                                  if (retryPrompt) {
                                    const selectedMediaType =
                                      message.mediaType ?? "text-to-image";
                                    void runFallback(
                                      message.id,
                                      retryPrompt,
                                      selectedMediaType,
                                    );
                                  }
                                }}
                              >
                                Use paid fallback · {chatProvider === "ollama" ? "Ollama" : "Gemini"} +{" "}
                                {fallbackModels[message.mediaType ?? "text-to-image"].label}{" "}
                                · base {fallbackModels[message.mediaType ?? "text-to-image"].baseRate}
                              </button>
                            )}
                            {message.geminiBypassAvailable &&
                              (!(message.mediaType === "image-to-image" ||
                                message.mediaType === "image-to-video") ||
                                fallbackImagesRef.current.has(message.id)) && (
                              <button
                                disabled={submitting}
                                className="ml-3 rounded-lg border border-amber-300/25 bg-amber-300/10 px-3 py-1.5 text-xs text-amber-200 hover:bg-amber-300/15 disabled:opacity-50"
                                onClick={() => {
                                  const messageIndex = active.messages.findIndex(
                                    (entry) => entry.id === message.id,
                                  );
                                  const previousUserPrompt = active.messages
                                    .slice(0, messageIndex)
                                    .reverse()
                                    .find((entry) => entry.role === "user")?.content;
                                  const retryPrompt =
                                    message.retryPrompt ?? previousUserPrompt;
                                  if (retryPrompt) {
                                    void runFallback(
                                      message.id,
                                      retryPrompt,
                                      message.mediaType ?? "text-to-image",
                                      undefined,
                                      true,
                                    );
                                  }
                                }}
                              >
                                Continue without AI prompt enhancement · fal{" "}
                                {fallbackModels[message.mediaType ?? "text-to-image"].label}{" "}
                                · base {fallbackModels[message.mediaType ?? "text-to-image"].baseRate}
                              </button>
                            )}
                            {message.fallbackAvailable &&
                              message.fallbackConfigured &&
                              (message.mediaType === "image-to-image" ||
                                message.mediaType === "image-to-video") &&
                              !fallbackImagesRef.current.has(message.id) && (
                                <p className="mt-2 text-xs text-amber-200/80">
                                  The reference image is no longer available. Start a new request and attach it again to use the fallback.
                                </p>
                              )}
                            {message.geminiBypassAvailable &&
                              (message.mediaType === "image-to-image" ||
                                message.mediaType === "image-to-video") &&
                              !fallbackImagesRef.current.has(message.id) && (
                                <p className="mt-2 text-xs text-amber-200/80">
                                  The reference image is no longer available. Start a new request and attach it again to continue without AI prompt enhancement.
                                </p>
                              )}
                            {message.fallbackAvailable &&
                              message.fallbackConfigured && (
                                <p className="mt-2 text-xs text-amber-200/70">
                                  fal base rates; actual charges depend on output and model settings.
                                </p>
                              )}
                            {message.geminiBypassAvailable && (
                              <p className="mt-2 text-xs text-amber-200/70">
                                This sends your original prompt directly to fal. It starts only when selected and may incur charges.
                              </p>
                            )}
                            {message.fallbackAvailable &&
                              !message.fallbackConfigured && (
                                <p className="mt-2 text-xs text-amber-200/80">
                                  Fallback needs FAL_MODEL_API_KEY with the fal API preset (or combined model permissions).
                                </p>
                              )}
                          </div>
                        )}
                        {message.status === "waiting" && (
                          <div className="mb-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-4">
                            <p className="mb-3 text-sm text-amber-100">
                              fal Agent needs your input before continuing.
                            </p>
                            {message.pendingInputs?.map((input) => (
                              <div
                                key={input.id}
                                className="mb-3 rounded-lg border border-white/10 bg-black/20 p-3 last:mb-0"
                              >
                                <p className="mb-3 text-sm text-zinc-200">
                                  {input.prompt}
                                </p>
                                {input.kind === "approval" ? (
                                  <div className="flex gap-2">
                                    <button
                                      disabled={submitting}
                                      className="rounded-lg bg-violet-600 px-3 py-2 text-xs text-white disabled:opacity-50"
                                      onClick={() =>
                                        void answerFalInput(
                                          message.id,
                                          message.providerResponseId ?? "",
                                          input,
                                          { kind: "approval", decision: "approve" },
                                        )
                                      }
                                    >
                                      Approve
                                    </button>
                                    <button
                                      disabled={submitting}
                                      className="rounded-lg border border-white/10 px-3 py-2 text-xs text-zinc-300 disabled:opacity-50"
                                      onClick={() =>
                                        void answerFalInput(
                                          message.id,
                                          message.providerResponseId ?? "",
                                          input,
                                          { kind: "approval", decision: "reject" },
                                        )
                                      }
                                    >
                                      Reject
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    {input.questions.map((question) => {
                                      const key = `${message.id}:${question.id}`;
                                      return (
                                        <div key={question.id} className="mb-3 last:mb-0">
                                          <label
                                            htmlFor={key}
                                            className="mb-1.5 block text-xs text-zinc-400"
                                          >
                                            {question.text}
                                          </label>
                                          {question.options.length > 0 && (
                                            <select
                                              id={key}
                                              multiple={question.multiple}
                                              value={answerChoices[key] ?? []}
                                              onChange={(event) => {
                                                const values = Array.from(
                                                  event.currentTarget.selectedOptions,
                                                  (option) => option.value,
                                                );
                                                setAnswerChoices((current) => ({
                                                  ...current,
                                                  [key]: values,
                                                }));
                                              }}
                                              className="mb-2 min-h-10 w-full rounded-lg border border-white/10 bg-[#151518] px-3 py-2 text-xs text-zinc-200"
                                            >
                                              {!question.multiple && (
                                                <option value="">Choose an option…</option>
                                              )}
                                              {question.options.map((option) => (
                                                <option key={option.id} value={option.id}>
                                                  {option.label}
                                                </option>
                                              ))}
                                            </select>
                                          )}
                                          {question.allowText && (
                                            <input
                                              value={answerDrafts[key] ?? ""}
                                              onChange={(event) =>
                                                setAnswerDrafts((current) => ({
                                                  ...current,
                                                  [key]: event.target.value,
                                                }))
                                              }
                                              placeholder="Or type a response"
                                              className="w-full rounded-lg border border-white/10 bg-[#151518] px-3 py-2 text-xs text-zinc-200 outline-none placeholder:text-zinc-600"
                                            />
                                          )}
                                        </div>
                                      );
                                    })}
                                    <button
                                      disabled={
                                        submitting ||
                                        !input.questions.some((question) => {
                                          const key = `${message.id}:${question.id}`;
                                          return (
                                            Boolean(answerDrafts[key]?.trim()) ||
                                            Boolean(answerChoices[key]?.length)
                                          );
                                        })
                                      }
                                      className="mt-3 rounded-lg bg-violet-600 px-3 py-2 text-xs text-white disabled:cursor-not-allowed disabled:opacity-50"
                                      onClick={() =>
                                        submitClarification(
                                          message.id,
                                          message.providerResponseId ?? "",
                                          input,
                                        )
                                      }
                                    >
                                      Send response
                                    </button>
                                  </>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                        {message.status === "complete" && (
                          <>
                            {message.content && (
                              <p className="mb-3 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                                {message.content}
                              </p>
                            )}
                            {message.artifacts?.some((artifact) => artifact.files.length > 0) ? (
                              <div className="grid gap-3 sm:grid-cols-2">
                                {message.artifacts.flatMap((artifact) =>
                                  artifact.files.map((file) => {
                                    const kind =
                                      artifact.mediaType ?? file.mimeType.split("/")[0];
                                    return (
                                  <div
                                    key={`${artifact.id}-${file.url}`}
                                    className="group relative overflow-hidden rounded-xl border border-white/[0.08] bg-black"
                                  >
                                    {kind === "video" ? (
                                      <video
                                        src={file.url}
                                        controls
                                        className="max-h-[520px] w-full object-contain"
                                      />
                                    ) : kind === "image" ? (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img
                                        src={file.url}
                                        alt="Generated creative result"
                                        className="max-h-[520px] w-full object-contain"
                                      />
                                    ) : kind === "audio" ? (
                                      <audio src={file.url} controls className="w-full p-4" />
                                    ) : (
                                      <a
                                        className="block px-4 py-8 text-sm text-violet-300"
                                        href={file.url}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        Open generated file
                                      </a>
                                    )}
                                    <a
                                      href={file.url}
                                      download
                                      target="_blank"
                                      rel="noreferrer"
                                      className="absolute right-3 top-3 grid size-9 place-items-center rounded-lg border border-white/10 bg-black/70 text-white opacity-0 backdrop-blur transition group-hover:opacity-100"
                                      aria-label="Download generated media"
                                    >
                                      <Download size={16} />
                                    </a>
                                  </div>
                                    );
                                  }),
                                )}
                              </div>
                            ) : message.provider !== "gemini" ? (
                              <div className="rounded-xl border border-white/[0.08] px-4 py-3 text-sm text-zinc-500">
                                fal Agent completed without returning a media artifact.
                              </div>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="absolute bottom-0 left-0 right-0 px-4 pb-4 md:px-6 md:pb-6">
          <div className="mx-auto max-w-3xl">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <div className="flex rounded-lg border border-white/[0.08] bg-[#151518] p-1">
                <button
                  type="button"
                  onClick={() => {
                    setMode("create");
                    setCreateProvider("fal-agent");
                    setFormError("");
                  }}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs ${
                    mode === "create"
                      ? "bg-violet-600 text-white"
                      : "text-zinc-500 hover:text-zinc-200"
                  }`}
                >
                  <ImagePlus size={14} />
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode("chat");
                    setFormError("");
                  }}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs ${
                    mode === "chat"
                      ? "bg-violet-600 text-white"
                      : "text-zinc-500 hover:text-zinc-200"
                  }`}
                >
                  <MessageSquare size={14} />
                  Chat with {chatProvider === "ollama" ? "Ollama" : "Gemini"}
                </button>
              </div>
              <select
                value={mode === "create" ? createProvider : chatProvider}
                onChange={(event) => {
                if (mode === "create") {
                  if (
                    event.target.value === "fal-agent" ||
                    event.target.value === "ollama" ||
                    event.target.value === "gemini"
                  ) {
                    setCreateProvider(event.target.value);
                  }
                } else if (event.target.value === "fal-agent") {
                  setCreateProvider("fal-agent");
                  setMode("create");
                } else if (
                  event.target.value === "ollama" ||
                  event.target.value === "gemini"
                ) {
                  setChatProvider(event.target.value);
                }
                  setFormError("");
                }}
                disabled={submitting}
                aria-label="AI provider"
                className="h-9 rounded-lg border border-white/[0.08] bg-[#151518] px-2.5 text-xs text-zinc-300 outline-none"
              >
                <option value="ollama">Ollama · local</option>
                <option value="gemini">Gemini · cloud</option>
                <option value="fal-agent">Native fal Agent</option>
              </select>
              {mode === "create" && (
                <>
                  <select
                    value={mediaType}
                    onChange={(event) => {
                      if (isMediaType(event.target.value)) {
                        setMediaType(event.target.value);
                      }
                      setFormError("");
                    }}
                    disabled={submitting}
                    aria-label="Creation type"
                    className="h-9 min-w-36 rounded-lg border border-white/[0.08] bg-[#151518] px-2.5 text-xs text-zinc-300 outline-none"
                  >
                    <option value="text-to-image">Text to image</option>
                    <option value="text-to-video">Text to video</option>
                    <option value="image-to-image">Edit an image</option>
                    <option value="image-to-video">Animate an image</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void enhancePrompt()}
                    disabled={!prompt.trim() || refining || submitting}
                    className="flex h-9 items-center gap-1.5 rounded-lg border border-violet-400/20 px-3 text-xs text-violet-300 hover:bg-violet-500/10 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <WandSparkles size={14} />
                    {refining
                      ? "Refining…"
                      : `Enhance with ${
                          (mode === "create" && createProvider !== "fal-agent"
                            ? createProvider
                            : chatProvider) === "ollama"
                            ? "Ollama"
                            : "Gemini"
                        }`}
                  </button>
                </>
              )}
            </div>
            {mode === "create" && selectedImage && (
              <div className="mb-2 flex items-center justify-between rounded-lg border border-white/[0.08] bg-[#151518] px-3 py-2 text-xs text-zinc-300">
                <span className="flex min-w-0 items-center gap-2 truncate">
                  <Paperclip size={14} className="shrink-0 text-violet-300" />
                  <span className="truncate">{selectedImage.name}</span>
                  <span className="shrink-0 text-zinc-600">
                    {(selectedImage.size / (1024 * 1024)).toFixed(1)} MB
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedImage(null);
                    if (fileInputRef.current) fileInputRef.current.value = "";
                  }}
                  className="ml-2 rounded p-1 text-zinc-500 hover:text-zinc-200"
                  aria-label="Remove reference image"
                >
                  <X size={14} />
                </button>
              </div>
            )}
            {refinedPrompt && (
              <div className="mb-2 rounded-xl border border-violet-400/20 bg-violet-500/[0.06] p-3">
                <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-violet-300">
                  <WandSparkles size={13} />
                  {chatProvider === "ollama" ? "Ollama" : "Gemini"}{" "}
                  {refinedPromptKind === "clarification"
                    ? "clarification question"
                    : "suggestion"}{" "}
                  · review before using
                </div>
                <p className="whitespace-pre-wrap text-xs leading-5 text-zinc-300">
                  {refinedPrompt}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setPrompt(refinedPrompt);
                    setRefinedPrompt("");
                  }}
                  className="mt-2 flex items-center gap-1 text-xs text-violet-300 hover:text-violet-200"
                >
                  <Check size={13} />
                  Use suggestion
                </button>
              </div>
            )}
            {formError && (
              <div className="mb-2 rounded-lg border border-red-400/20 bg-red-400/[0.06] px-3 py-2 text-xs text-red-300">
                {formError}
              </div>
            )}
            <form
              onSubmit={(event) => void submit(event)}
              className="flex items-end gap-2 rounded-2xl border border-white/[0.10] bg-[#151518] p-2 shadow-2xl shadow-black/40"
            >
              {mode === "create" && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    aria-label="Choose a reference image"
                    onChange={(event) => {
                      const file = event.target.files?.[0] ?? null;
                      if (!file) return;
                      if (!ALLOWED_IMAGE_TYPES.has(file.type) || file.size > MAX_IMAGE_BYTES) {
                        setFormError("Choose a JPEG, PNG, or WebP image up to 4 MB.");
                        event.target.value = "";
                        return;
                      }
                      setFormError("");
                      setSelectedImage(file);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={submitting}
                    className="mb-0.5 grid size-10 shrink-0 place-items-center rounded-xl text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200 disabled:opacity-40"
                    aria-label="Attach reference image"
                    title="Attach a JPEG, PNG, or WebP image (max 4 MB)"
                  >
                    <Paperclip size={18} />
                  </button>
                </>
              )}
              <textarea
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                onKeyDown={handleKeyDown}
                rows={1}
                maxLength={10000}
                placeholder={
                  mode === "create"
                    ? "Describe what you want to create..."
                    : `Ask ${chatProvider === "ollama" ? "Ollama" : "Gemini"} for creative direction...`
                }
                className="max-h-32 min-h-10 flex-1 resize-none bg-transparent px-1 py-2.5 text-sm leading-5 text-zinc-100 outline-none placeholder:text-zinc-600"
                disabled={submitting}
              />
              <button
                type="submit"
                disabled={submitting || refining || !prompt.trim()}
                className="mb-0.5 grid size-10 shrink-0 place-items-center rounded-xl bg-violet-600 text-white transition hover:bg-violet-500 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-600"
                aria-label={mode === "create" ? "Generate media" : "Send message"}
              >
                <Send size={17} />
              </button>
            </form>
            <p className="mt-2 text-center text-[11px] text-zinc-600">
              {mode === "create"
                ? "fal Agent and standard fal model generation may incur charges. StudioFlow asks you to confirm before submitting paid work."
                : `${chatProvider === "ollama" ? "Ollama" : "Gemini"} responses are streamed. Chat does not generate media.`}
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
