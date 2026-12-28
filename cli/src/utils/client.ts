import { getConfig, type CliConfig } from './config.js';
import { readLLMKey } from './llmKey.js';
import type { ErrorReply } from './replies.js';

// BRAINLATTICE_API_URL is read at runtime, so self-hosters can point the cli at their own backend
const rawUrl =
  process.env.BRAINLATTICE_API_URL ||
  process.env.BRAINLATTICE_DEFAULT_API_URL ||
  'https://api.brainlattice.rickytang.dev/api';
export const BACKEND_URL = rawUrl.endsWith('/') ? rawUrl : `${rawUrl}/`;

export interface ApiClient {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body?: unknown, timeoutMs?: number): Promise<T>;
  postWithLLMKey<T>(path: string, body?: unknown): Promise<T>;
  delete(path: string): Promise<unknown>;
}

/** `signal` stops only reads: a write cut off midway could still have happened on the server */
export function createApiClient(signal?: AbortSignal): ApiClient {
  const config = getConfig();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.user_id) headers['X-User-Id'] = config.user_id;
  if (config.session_token) headers.Authorization = `Bearer ${config.session_token}`;

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
    stop?: AbortSignal,
  ): Promise<T> {
    let res: Response;
    let text: string;
    try {
      res = await fetch(BACKEND_URL + path, {
        method,
        headers: { ...headers, ...extraHeaders },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: stop,
      });
      text = await res.text();
    } catch {
      throw new Error(`could not connect to the backend at ${BACKEND_URL}`);
    }

    const data = parseJson(text);
    if (!res.ok) throw new Error(describeFailure(res.status, (data as ErrorReply | undefined)?.detail));
    if (data === undefined) throw new Error('the backend sent a reply the CLI could not read');
    return data as T;
  }

  return {
    get: (path) => request('GET', path, undefined, undefined, signal),
    post: (path, body, timeoutMs) =>
      request('POST', path, body, undefined, timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)),
    // only for routes that use the key, so it isn't exposed on any other
    postWithLLMKey: (path, body) => request('POST', path, body, llmKeyHeaders(config)),
    delete: (path) => request('DELETE', path),
  };
}

function llmKeyHeaders(config: CliConfig): Record<string, string> {
  const llm = readLLMKey(config);
  return llm ? { 'X-LLM-Provider': llm.provider, 'X-LLM-API-Key': llm.apiKey } : {};
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function describeFailure(status: number, detail: unknown): string {
  // validation errors carry a list of objects instead of a sentence
  const reason = typeof detail === 'string' ? detail : detail ? JSON.stringify(detail) : 'request failed';
  const isAuthFailure = status === 401 || status === 403;
  const hint = isAuthFailure ? '\nYour session may have expired. Try running `brainlattice login` again.' : '';
  return `${reason} (HTTP ${status})${hint}`;
}
