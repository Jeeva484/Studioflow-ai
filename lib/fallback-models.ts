import type { MediaType } from "@/lib/types";

export const fallbackModels: Record<
  MediaType,
  { endpointId: string; label: string; baseRate: string }
> = {
  "text-to-image": {
    endpointId: "fal-ai/flux/schnell",
    label: "FLUX.1 Schnell",
    baseRate: "$0.003/MP",
  },
  "image-to-image": {
    endpointId: "bria/fibo-2/edit",
    label: "Fibo 2.0 Edit",
    baseRate: "$0.04/image",
  },
  "text-to-video": {
    endpointId: "meta/muse-video-2/text-to-video",
    label: "Muse Video 2",
    baseRate: "$0.04/sec",
  },
  "image-to-video": {
    endpointId: "minimax/h3-max/image-to-video",
    label: "H3 Max",
    baseRate: "$0.05/sec",
  },
};
