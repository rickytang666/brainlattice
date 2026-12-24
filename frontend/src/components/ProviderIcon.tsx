import { SiAnthropic, SiGoogle, SiOpenai } from "react-icons/si";
import type { Provider } from "../llmKey";
import { OpenRouterIcon } from "./OpenRouterIcon";

const ICONS = {
  anthropic: SiAnthropic,
  openai: SiOpenai,
  gemini: SiGoogle,
  openrouter: OpenRouterIcon,
};

export function ProviderIcon({ provider }: { provider: Provider }) {
  const Icon = ICONS[provider];
  return <Icon className="w-4 h-4 shrink-0 text-foreground" aria-hidden="true" />;
}
