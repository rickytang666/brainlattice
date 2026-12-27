import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE, apiFetch, getSessionId } from "../config";
import { awaitsTransfer, peekSessionId, readHint, writeHint } from "../homeView";
import { useSafeAuth } from "./useSafeAuth";

// the fields after created_at are missing from a backend that hasn't been updated yet
export interface Project {
  id: string;
  title: string;
  status: string;
  progress?: number;
  message?: string;
  created_at: string;
  concept_count?: number | null;
  vault?: { state: string; failed_notes: number } | null;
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
  const who = isLoaded ? (userId ?? "anonymous") : null;

  // kept with the id they were loaded for, so another account's rows are never shown
  const [loaded, setLoaded] = useState<{ who: string; projects: Project[] } | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [slow, setSlow] = useState(false);
  const requests = useRef({ sent: 0, shown: 0 });
  const transferPolls = useRef(0);
  // lets the poll interval read the latest projects without restarting
  const keepPolling = useRef(false);

  const projects = who !== null && loaded?.who === who ? loaded.projects : null;
  const loadFailed = who !== null && failedFor === who;

  const refresh = useCallback(async (): Promise<Project[] | null> => {
    if (who === null) return null;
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
      setLoaded({ who, projects: data });
      setFailedFor((failed) => (failed === who ? null : failed));
      return data;
    } catch (err) {
      console.error(err);
      if (!isOutdated()) setFailedFor(who);
      return null;
    }
  }, [who, userId]);

  useEffect(() => {
    if (who === null) return;
    refresh();
    const interval = setInterval(() => {
      // also while uploading, since the project row appears before the upload ends
      if (uploading || keepPolling.current) refresh();
    }, 2000);
    return () => clearInterval(interval);
  }, [refresh, who, uploading]);

  // follows the shown list, so deleting the last project counts too
  useEffect(() => {
    if (!loaded || loaded.who !== who) return;
    writeHint({ id: userId ?? getSessionId(), some: loaded.projects.length > 0 });
  }, [loaded, who, userId]);

  const waiting = who !== null && projects === null && !loadFailed;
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
  };

  return {
    userId,
    isLoaded,
    projects,
    refresh,
    removeProject,
    status: { loadFailed, retrying, slow: waiting && slow, retry },
  };
}
