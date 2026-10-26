import {
  OpenAIVisionProvider,
  type OpenAIVisionProviderOptions,
} from "./openai-provider";
import type { VisionProvider } from "./types";
import { VIP_GEMMA_MODEL } from "@/src/ai/model-policy";
import { DeepInfraVisionProvider } from "./deepinfra-provider";

export function createVisionProvider(
  options: OpenAIVisionProviderOptions = {},
): VisionProvider {
  if (options.model === VIP_GEMMA_MODEL) return new DeepInfraVisionProvider(options);
  const provider = (process.env.VISION_PROVIDER ?? "openai").toLowerCase();

  switch (provider) {
    case "openai":
      return new OpenAIVisionProvider(options);
    default:
      throw new Error(`VISION_PROVIDER não suportado: ${provider}`);
  }
}
