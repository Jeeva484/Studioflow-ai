export type GeneratedArtifact = {
  id: string;
  mediaType?: "image" | "video" | "audio" | "3d";
  files: Array<{
    role: string;
    url: string;
    mimeType: string;
  }>;
};

export type AgentPendingInput =
  | {
      id: string;
      kind: "clarification";
      prompt: string;
      questions: Array<{
        id: string;
        text: string;
        multiple: boolean;
        allowText: boolean;
        options: Array<{ id: string; label: string; description?: string }>;
      }>;
    }
  | {
      id: string;
      kind: "approval";
      prompt: string;
    };

export type AgentOperationProgress = {
  id: string;
  name: string;
  status: string;
  progress?: {
    completed: number;
    total?: number;
    message?: string;
  };
};

export type MediaType =
  | "text-to-image"
  | "text-to-video"
  | "image-to-image"
  | "image-to-video";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  artifacts?: GeneratedArtifact[];
  status?: "generating" | "streaming" | "waiting" | "complete" | "error";
  error?: string;
  retryPrompt?: string;
  providerResponseId?: string;
  submissionKey?: string;
  retryable?: boolean;
  providerRequestId?: string;
  provider?: "fal-agent" | "ollama" | "gemini" | "fallback";
  fallbackPromptProvider?: "ollama" | "gemini" | "none";
  mediaType?: MediaType;
  attachmentName?: string;
  fallbackAvailable?: boolean;
  fallbackConfigured?: boolean;
  geminiBypassAvailable?: boolean;
  fallbackUsedGemini?: boolean;
  pendingInputs?: AgentPendingInput[];
  operations?: AgentOperationProgress[];
  activity?: string;
};

export type Conversation = {
  id: string;
  title: string;
  conversationId?: string;
  geminiInteractionId?: string;
  messages: ChatMessage[];
  updatedAt: number;
};
