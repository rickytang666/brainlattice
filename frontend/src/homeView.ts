import { SAVED_PROJECTS_KEY, peekSessionId } from "./config";
import type { Project } from "./hooks/useProjectList";
import { readStored, removeStored, writeStored } from "./safeStorage";

// the last list reply, kept in the browser with the id it was requested for
export interface SavedList {
  id: string;
  projects: Project[];
}

// whether an id had projects at its last reply, read from the saved list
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

const SAVED_VERSION = 1;

// step and message are left out, since they are out of date within seconds
function savedFields(project: Project): Project {
  const { id, title, status, created_at, concept_count, vault, failed_parts, total_parts, error } = project;
  return {
    id,
    title,
    status,
    created_at,
    concept_count,
    vault: vault && { state: vault.state, failed_notes: vault.failed_notes },
    failed_parts,
    total_parts,
    error,
  };
}

function isRow(row: Partial<Project> | null): boolean {
  return (
    typeof row?.id === "string" &&
    typeof row.title === "string" &&
    typeof row.status === "string" &&
    typeof row.created_at === "string" &&
    (row.concept_count == null || typeof row.concept_count === "number") &&
    (row.vault == null || (typeof row.vault.state === "string" && typeof row.vault.failed_notes === "number")) &&
    (row.failed_parts == null || typeof row.failed_parts === "number") &&
    (row.total_parts == null || typeof row.total_parts === "number") &&
    (row.error == null || typeof row.error === "string")
  );
}

export function readSaved(): SavedList | null {
  try {
    const saved = JSON.parse(readStored(SAVED_PROJECTS_KEY) ?? "null");
    if (saved?.v !== SAVED_VERSION || typeof saved.id !== "string" || !Array.isArray(saved.projects)) return null;
    if (!saved.projects.every(isRow)) return null;
    return { id: saved.id, projects: saved.projects.map(savedFields) };
  } catch {
    return null;
  }
}

export function writeSaved({ id, projects }: SavedList) {
  const record = JSON.stringify({ v: SAVED_VERSION, id, projects: projects.map(savedFields) });
  // a failed write must not leave the older list behind, or a deleted project would come back
  if (!writeStored(SAVED_PROJECTS_KEY, record)) removeStored(SAVED_PROJECTS_KEY);
}

export function readHint(): HomeHint | null {
  const saved = readSaved();
  return saved && { id: saved.id, some: saved.projects.length > 0 };
}

// the anonymous id's list is kept after signing in, since the transfer check reads it and those rows move to the account
export function dropSavedForOthers(userId: string | null | undefined) {
  const id = readSaved()?.id;
  if (!id || (id !== userId && id !== peekSessionId())) removeStored(SAVED_PROJECTS_KEY);
}

// like renameSaved, only changes a list that already holds the project
export function forgetSaved(projectId: string) {
  const saved = readSaved();
  if (!saved?.projects.some((p) => p.id === projectId)) return;
  writeSaved({ ...saved, projects: saved.projects.filter((p) => p.id !== projectId) });
}

// only changes a row that is already saved, so a late reply can't create or retag a list
export function renameSaved(projectId: string, title: string) {
  const saved = readSaved();
  if (!saved?.projects.some((p) => p.id === projectId)) return;
  writeSaved({ ...saved, projects: saved.projects.map((p) => (p.id === projectId ? { ...p, title } : p)) });
}
