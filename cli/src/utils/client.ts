import { getConfig } from './config.js';
import { readLLMKey } from './llmKey.js';

// BRAINLATTICE_API_URL is read at runtime, so self-hosters can point the cli at their own backend
const rawUrl =
  process.env.BRAINLATTICE_API_URL ||
  process.env.BRAINLATTICE_DEFAULT_API_URL ||
  'https://api.brainlattice.rickytang.dev/api';
export const BACKEND_URL = rawUrl.endsWith('/') ? rawUrl : `${rawUrl}/`;

export interface ApiClient {
  get(path: string): Promise<any>;
  post(path: string, body?: unknown): Promise<any>;
  delete(path: string): Promise<any>;
}

export function createApiClient(): ApiClient {
  const config = getConfig();
  const llm = readLLMKey(config);

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.user_id) headers['X-User-Id'] = config.user_id;
  if (config.session_token) headers['Authorization'] = `Bearer ${config.session_token}`;
  if (llm) {
    headers['X-LLM-Provider'] = llm.provider;
    headers['X-LLM-API-Key'] = llm.apiKey;
  }

  async function request(method: string, path: string, body?: unknown): Promise<any> {
    let res: Response;
    let text: string;
    try {
      res = await fetch(BACKEND_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      text = await res.text();
    } catch {
      throw new Error(`could not connect to the backend at ${BACKEND_URL}`);
    }

    const data = parseJson(text);
    if (!res.ok) throw new Error(describeFailure(res.status, data?.detail));
    if (data === undefined) throw new Error('the backend sent a reply the cli could not read');
    return data;
  }

  return {
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body),
    delete: (path) => request('DELETE', path),
  };
}

function parseJson(text: string): any {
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
  const hint = isAuthFailure ? '\nyour session may have expired. try running `brainlattice login` again.' : '';
  return `${reason} (http ${status})${hint}`;
}
