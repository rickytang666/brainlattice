import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE, apiFetch, getSessionId, peekSessionId } from "../config";
import { awaitsTransfer, forgetSaved, readHint, readSaved, writeSaved, type SavedList } from "../homeView";
import { useSafeAuth } from "./useSafeAuth";

// the fields after created_at are missing from a backend that hasn't been updated yet
export interface Project {
  id: string;
  title: string;
  status: string;
  message?: string;
  created_at: string;
  concept_count?: number | null;
  vault?: { state: string; failed_notes: number } | null;
  failed_parts?: number | null;
  total_parts?: number | null;
  step?: {
    number: number;
    of: number;
    name: string;
    parts_done: number | null;
    parts_total: number | null;
  } | null;
  error?: string | null;
}

const TRANSFER_POLLS = 5;
const SLOW_AFTER_MS = 4000;

export function useProjectList(uploading: boolean) {
  const { userId, isLoaded } = useSafeAuth();
  // read on every render: the first signed-out request creates the session id and the sign-in transfer removes it
  const currentId = isLoaded ? (userId ?? peekSessionId()) : null;

  // kept with the id the request was sent for, so rows are never shown or saved under another id
  const [loaded, setLoaded] = useState<(SavedList & { reply: number }) | null>(null);
  const [saved] = useState(readSaved);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [slow, setSlow] = useState(false);
  const requests = useRef({ sent: 0, shown: 0 });
  const transferPolls = useRef(0);
  // lets the poll interval read the latest projects without restarting
  const keepPolling = useRef(false);

  const fresh = currentId !== null && loaded?.id === currentId ? loaded.projects : null;
  // the saved rows stand in only until the first reply of this page load
  const savedRows =
    loaded === null && currentId !== null && saved?.id === currentId && saved.projects.length > 0
      ? saved.projects
      : null;
  const projects = fresh ?? savedRows;
  const loadFailed = currentId !== null && failedFor === currentId;

  const refresh = useCallback(async (): Promise<Project[] | null> => {
    if (!isLoaded) return null;
    // apiFetch sends the request as this same id
    const id = userId ?? getSessionId();
    const request = ++requests.current.sent;
    // replies can arrive out of order, and an old one must not replace a newer list
    const isOutdated = () => request < requests.current.shown;
    // read before the request, since the saved session id is removed once the projects have moved
    const transferPending = awaitsTransfer(userId, peekSessionId(), readHint());
    try {
      const res = await apiFetch(`${API_BASE}/projects/list`, undefined, userId);
      if (!res.ok) throw new Error(`http error! status: ${res.status}`);
      const data: Project[] = await res.json();
      // a newer list is already shown, so this one is only handed back to the caller
      if (isOutdated()) return data;
      requests.current.shown = request;
      if (data.length === 0 && transferPolls.current < TRANSFER_POLLS && transferPending) {
        transferPolls.current++;
        keepPolling.current = true;
        return null;
      }
      keepPolling.current = data.some((p) => p.status === "processing" || p.vault?.state === "exporting");
      setLoaded({ id, projects: data, reply: request });
      setFailedFor((failed) => (failed === id ? null : failed));
      return data;
    } catch (err) {
      console.error("failed to fetch projects:", err);
      if (!isOutdated()) setFailedFor(id);
      return null;
    }
  }, [isLoaded, userId]);

  useEffect(() => {
    if (!isLoaded) return;
    refresh();
    const interval = setInterval(() => {
      // also while uploading, since the project row appears before the upload ends
      if (uploading || keepPolling.current) refresh();
    }, 2000);
    return () => clearInterval(interval);
  }, [refresh, isLoaded, uploading]);

  // only a reply is written whole; a delete edits the saved list by id, so an older list here can't undo a newer one
  const writtenReply = useRef(0);
  useEffect(() => {
    if (!loaded || loaded.id !== currentId || writtenReply.current === loaded.reply) return;
    writtenReply.current = loaded.reply;
    writeSaved(loaded);
  }, [loaded, currentId]);

  const waiting = isLoaded && fresh === null && !loadFailed;
  useEffect(() => {
    if (!waiting) return;
    const timeout = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => {
      clearTimeout(timeout);
      setSlow(false);
    };
  }, [waiting]);

  const retry = async () => {
    setRetrying(true);
    await refresh();
    setRetrying(false);
  };

  const removeProject = (id: string) => {
    // a reply sent before the delete would bring the row back
    requests.current.shown = ++requests.current.sent;
    setLoaded((current) => current && { ...current, projects: current.projects.filter((p) => p.id !== id) });
    // the delete can be answered after the page is left, when the state above no longer reaches the saved list
    forgetSaved(id);
  };

  return {
    userId,
    isLoaded,
    projects,
    // saved rows, not yet confirmed by the server
    stale: fresh === null && savedRows !== null,
    refresh,
    removeProject,
    status: { loadFailed, retrying, slow: waiting && slow, retry },
  };
}
