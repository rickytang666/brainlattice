import type { CliConfig } from './config.js';

export type Provider = 'anthropic' | 'openai' | 'gemini' | 'openrouter';

export interface LLMKey {
  provider: Provider;
  apiKey: string;
}

interface ProviderInfo {
  id: Provider;
  label: string;
  prefixes: string[];
  keysUrl: string;
}

export const PROVIDERS: ProviderInfo[] = [
  { id: 'anthropic', label: 'Anthropic', prefixes: ['sk-ant-'], keysUrl: 'https://platform.claude.com/settings/keys' },
  { id: 'openai', label: 'OpenAI', prefixes: ['sk-'], keysUrl: 'https://platform.openai.com/api-keys' },
  // google issues both formats
  { id: 'gemini', label: 'Gemini', prefixes: ['AIza', 'AQ.'], keysUrl: 'https://aistudio.google.com/apikey' },
  { id: 'openrouter', label: 'OpenRouter', prefixes: ['sk-or-'], keysUrl: 'https://openrouter.ai/settings/keys' },
];

export function providerInfo(id: Provider): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id)!;
}

// pasted keys can carry invisible characters, which are invalid in a header and fail every request
export function cleanKey(value: string | undefined): string {
  return (value ?? '').replace(/[^\x21-\x7e]/g, '');
}

export function readLLMKey(config: CliConfig): LLMKey | null {
  const provider = PROVIDERS.find((p) => p.id === config.llm_provider)?.id;
  const apiKey = cleanKey(config.llm_api_key);
  if (provider && apiKey) return { provider, apiKey };

  // config files from older versions hold one key per provider
  const oldOpenRouter = cleanKey(config.openrouter_key);
  if (oldOpenRouter) return { provider: 'openrouter', apiKey: oldOpenRouter };
  const oldGemini = cleanKey(config.gemini_key);
  if (oldGemini) return { provider: 'gemini', apiKey: oldGemini };
  return null;
}

export function requireLLMKey(config: CliConfig): LLMKey {
  const llm = readLLMKey(config);
  if (!llm) throw new Error('no API key is set. Run `brainlattice config` to add one.');
  return llm;
}

export function keyMismatch(provider: Provider, key: string): string | null {
  // the longest matching prefix wins, since openai's "sk-" also starts anthropic and openrouter keys
  const match = PROVIDERS.flatMap((p) => p.prefixes.map((prefix) => ({ id: p.id, label: p.label, prefix })))
    .filter(({ prefix }) => key.startsWith(prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];

  const { label, prefixes } = providerInfo(provider);
  if (!match)
    return `${label} keys usually start with ${prefixes.join(' or ')}, so check that you copied the whole key.`;
  if (match.id !== provider) return `This key looks like it is from ${match.label}, but ${label} is selected.`;
  return null;
}
