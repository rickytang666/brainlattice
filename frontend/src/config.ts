import { readLLMKey } from "./llmKey";
import { readStored, removeStored, writeStored } from "./safeStorage";

export const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000/api";

export const SESSION_ID_KEY = "brainlattice_session_id";
export const SPOTLIGHT_DISMISSED_KEY = "bl_spotlight_dismissed";
export const CLI_COPY_COUNTED_KEY = "bl_cli_copy_counted";
export const SAVED_PROJECTS_KEY = "bl_saved_projects";
export const DOWNLOADS_KEY = "bl_downloads";

// used when storage can't keep the id, so one visit's requests still share one
let unsavedSessionId: string | null = null;

export function peekSessionId(): string | null {
  return readStored(SESSION_ID_KEY) ?? unsavedSessionId;
}

// once the anonymous projects have moved to an account, the id must not come back after a sign-out
export function forgetSessionId() {
  removeStored(SESSION_ID_KEY);
  unsavedSessionId = null;
}

export function getSessionId(): string {
  let sessionId = peekSessionId();
  if (!sessionId) {
    sessionId = crypto.randomUUID();
    if (!writeStored(SESSION_ID_KEY, sessionId)) unsavedSessionId = sessionId;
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

export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  clerkUserId?: string | null,
): Promise<Response> {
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
    headers,
  });
}

// only for routes that check or may use the key, so it isn't exposed on any other
export async function apiFetchWithLLMKey(
  input: RequestInfo | URL,
  init?: RequestInit,
  clerkUserId?: string | null,
): Promise<Response> {
  const headers = new Headers(init?.headers);

  const llmKey = readLLMKey();
  if (llmKey) {
    headers.set("X-LLM-Provider", llmKey.provider);
    headers.set("X-LLM-API-Key", llmKey.apiKey);
  }

  return apiFetch(input, { ...init, headers }, clerkUserId);
}

// asks for a write first: a browser that can't remember the dismissal would show it on every visit
export function shouldShowSpotlight(): boolean {
  return !readStored(SPOTLIGHT_DISMISSED_KEY) && writeStored(SPOTLIGHT_DISMISSED_KEY, "");
}
