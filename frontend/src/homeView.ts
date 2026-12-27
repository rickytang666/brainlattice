import { HOME_HINT_KEY, SESSION_ID_KEY } from "./config";

// whether an id had projects at its last reply, so a returning user's first paint is the list
export interface HomeHint {
  id: string;
  some: boolean;
}

export type HomeView = "new" | "list" | "list-loading" | "neutral";

interface Visitor {
  clerkLoaded: boolean;
  userId: string | null | undefined;
  // read when the page opened, before any request could create one
  sessionId: string | null;
  hint: HomeHint | null;
  // projects in the reply for the current id, null before it arrives
  count: number | null;
}

export function homeView({ clerkLoaded, userId, sessionId, hint, count }: Visitor): HomeView {
  if (count !== null) return count > 0 ? "list" : "new";
  // an anonymous id lives only in this browser, so its "none" can't be out of date
  const anonymousNone = !!hint && !hint.some && hint.id === sessionId;
  if (!clerkLoaded) {
    if (hint?.some) return "list-loading";
    return anonymousNone ? "new" : "neutral";
  }
  if (hint?.some && hint.id === (userId ?? sessionId)) return "list-loading";
  if (!userId && (!sessionId || anonymousNone)) return "new";
  return "neutral";
}

// signing in moves the anonymous projects over, and the first signed-in list can arrive before that
export function awaitsTransfer(
  userId: string | null | undefined,
  sessionId: string | null,
  hint: HomeHint | null,
): boolean {
  return !!userId && !!sessionId && !!hint?.some && hint.id === sessionId;
}

export function peekSessionId(): string | null {
  try {
    return localStorage.getItem(SESSION_ID_KEY);
  } catch {
    return null;
  }
}

export function readHint(): HomeHint | null {
  try {
    const hint = JSON.parse(localStorage.getItem(HOME_HINT_KEY) ?? "null");
    return typeof hint?.id === "string" && typeof hint.some === "boolean" ? hint : null;
  } catch {
    return null;
  }
}

export function writeHint(hint: HomeHint) {
  try {
    localStorage.setItem(HOME_HINT_KEY, JSON.stringify(hint));
  } catch {
    /* storage unavailable */
  }
}
