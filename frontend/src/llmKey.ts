import { readStored, removeStored, writeStored } from "./safeStorage";

export type Provider = "anthropic" | "openai" | "gemini" | "openrouter";

export interface LLMKey {
  provider: Provider;
  apiKey: string;
}

interface ProviderInfo {
  id: Provider;
  label: string;
  prefixes: string[];
  placeholder: string;
  keysUrl: string;
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    prefixes: ["sk-ant-"],
    placeholder: "sk-ant-...",
    keysUrl: "https://platform.claude.com/settings/keys",
  },
  {
    id: "openai",
    label: "OpenAI",
    prefixes: ["sk-"],
    placeholder: "sk-proj-...",
    keysUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "gemini",
    label: "Gemini",
    // google has issued both, so neither alone means a wrong key
    prefixes: ["AIza", "AQ."],
    placeholder: "AIza...",
    keysUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    prefixes: ["sk-or-"],
    placeholder: "sk-or-...",
    keysUrl: "https://openrouter.ai/settings/keys",
  },
];

const PROVIDER_STORAGE = "brainlattice_llm_provider";
const KEY_STORAGE = "brainlattice_llm_key";

// written by versions that asked for one key per provider
const OLD_GEMINI_STORAGE = "brainlattice_gemini_key";
const OLD_OPENAI_STORAGE = "brainlattice_openai_key";
const OLD_OPENROUTER_STORAGE = "brainlattice_openrouter_key";

export function providerInfo(id: Provider): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id)!;
}

// pasted keys can carry invisible characters, and Headers.set throws on non-latin ones, failing every request that carries the key
export function cleanKey(value: string | null): string {
  return (value ?? "").replace(/[^\x21-\x7e]/g, "");
}

export function readLLMKey(): LLMKey | null {
  const provider = PROVIDERS.find((p) => p.id === readStored(PROVIDER_STORAGE))?.id;
  const apiKey = cleanKey(readStored(KEY_STORAGE));
  if (provider && apiKey) return { provider, apiKey };

  const oldOpenRouter = cleanKey(readStored(OLD_OPENROUTER_STORAGE));
  if (oldOpenRouter) return { provider: "openrouter", apiKey: oldOpenRouter };
  const oldGemini = cleanKey(readStored(OLD_GEMINI_STORAGE));
  if (oldGemini) return { provider: "gemini", apiKey: oldGemini };
  return null;
}

/** saving an empty key clears it; returns false and keeps the old key when the browser blocks the write */
export function saveLLMKey(provider: Provider | null, value: string): boolean {
  const apiKey = cleanKey(value);
  if (provider && apiKey) {
    const oldProvider = readStored(PROVIDER_STORAGE);
    if (!writeStored(PROVIDER_STORAGE, provider)) return false;
    if (!writeStored(KEY_STORAGE, apiKey)) {
      // otherwise the old key would be sent to the new provider
      if (oldProvider) writeStored(PROVIDER_STORAGE, oldProvider);
      else removeStored(PROVIDER_STORAGE);
      return false;
    }
  } else {
    removeStored(PROVIDER_STORAGE);
    removeStored(KEY_STORAGE);
  }
  // otherwise a cleared key would fall back to an old one the user can no longer see
  for (const key of [OLD_GEMINI_STORAGE, OLD_OPENAI_STORAGE, OLD_OPENROUTER_STORAGE]) {
    removeStored(key);
  }
  return true;
}

/** a warning when the key looks like it belongs to another provider; never blocks saving */
export function keyMismatch(provider: Provider, key: string): string | null {
  if (!key) return null;

  // the longest matching prefix wins, since openai's "sk-" also starts anthropic and openrouter keys
  const match = PROVIDERS.flatMap((p) => p.prefixes.map((prefix) => ({ id: p.id, label: p.label, prefix })))
    .filter(({ prefix }) => key.startsWith(prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];

  const { label, prefixes } = providerInfo(provider);
  if (!match) return `${label} keys usually start with ${prefixes.join(" or ")}, so check that you copied the whole key.`;
  if (match.id !== provider) return `This key looks like it is from ${match.label}, but ${label} is selected.`;
  return null;
}
