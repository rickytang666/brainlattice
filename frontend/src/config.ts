import { readLLMKey } from "./llmKey";

export const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000/api";

export const SESSION_ID_KEY = "brainlattice_session_id";
export const SPOTLIGHT_DISMISSED_KEY = "bl_spotlight_dismissed";
export const CLI_COPY_COUNTED_KEY = "bl_cli_copy_counted";
export const HOME_HINT_KEY = "bl_home_hint";

export function getSessionId(): string {
  let sessionId = localStorage.getItem(SESSION_ID_KEY);
  if (!sessionId) {
    sessionId = crypto.randomUUID();
    localStorage.setItem(SESSION_ID_KEY, sessionId);
  }
  return sessionId;
}

// apiFetch isn't a hook, so it reads clerk off window instead of calling useAuth()
async function getClerkToken(): Promise<string | null> {
  const clerk = (window as unknown as { Clerk?: { session?: { getToken: () => Promise<string | null> } } }).Clerk;
  if (!clerk?.session) return null;
  try {
    return await clerk.session.getToken();
  } catch {
    return null;
  }
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit, clerkUserId?: string | null): Promise<Response> {
  const headers = new Headers(init?.headers);

  // the backend ignores X-User-Id when a token is present; signed-out users send the uuid
  if (clerkUserId) {
    const token = await getClerkToken();
    // falling back to the anonymous uuid here would silently hide the user's projects
    if (!token) throw new Error("Your session expired. Sign in again.");
    headers.set("Authorization", `Bearer ${token}`);
  } else {
    headers.set("X-User-Id", getSessionId());
  }

  return fetch(input, {
    ...init,
    headers
  });
}

// only for routes that check or may use the key, so it isn't exposed on any other
export async function apiFetchWithLLMKey(input: RequestInfo | URL, init?: RequestInit, clerkUserId?: string | null): Promise<Response> {
  const headers = new Headers(init?.headers);

  const llmKey = readLLMKey();
  if (llmKey) {
    headers.set("X-LLM-Provider", llmKey.provider);
    headers.set("X-LLM-API-Key", llmKey.apiKey);
  }

  return apiFetch(input, { ...init, headers }, clerkUserId);
}

export function shouldShowSpotlight(): boolean {
  return !localStorage.getItem(SPOTLIGHT_DISMISSED_KEY);
}
