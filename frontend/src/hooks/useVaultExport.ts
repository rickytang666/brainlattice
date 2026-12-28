import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE, apiFetch, apiFetchWithLLMKey } from "../config";
import { useSafeAuth } from "./useSafeAuth";

export interface ExportStatus {
  status: string;
  progress: number;
  message: string;
  download_url?: string;
  failed_notes?: number;
  retrying?: boolean;
}

export function useVaultExport(projectId: string | undefined, setError: (error: string | null) => void) {
  const { userId } = useSafeAuth();
  const [exportLoading, setExportLoading] = useState(false);
  const [exportStatus, setExportStatus] = useState<ExportStatus | null>(null);
  const exportPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startExportPolling = useCallback(() => {
    if (exportPollRef.current) clearInterval(exportPollRef.current);
    exportPollRef.current = setInterval(async () => {
      try {
        const res = await apiFetch(
          `${API_BASE}/project/${projectId}/export/status`,
          undefined,
          userId
        );
        if (res.ok) {
          const status = await res.json();
          setExportStatus(status);
          if (status.status === "complete" || status.status === "failed") {
            if (exportPollRef.current) clearInterval(exportPollRef.current);
            setExportLoading(false);
          }
        }
      } catch (err) {
        console.error("poll error:", err);
      }
    }, 2000);
  }, [projectId, userId]);

  // a reply that arrives after the person moved to another project must not write the old one back
  const openProjectId = useRef(projectId);
  useEffect(() => {
    openProjectId.current = projectId;
  }, [projectId]);

  const startExport = async () => {
    if (!projectId) return;
    const before = exportStatus;
    setError(null);
    setExportLoading(true);
    setExportStatus(prev => ({
      status: "pending",
      progress: 0,
      message: "Exporting...",
      download_url: prev?.download_url
    }));

    try {
      const res = await apiFetchWithLLMKey(
        `${API_BASE}/project/${projectId}/export/obsidian`,
        { method: "POST" },
        userId
      );
      if (openProjectId.current !== projectId) return;
      if (res.ok) {
        startExportPolling();
      } else {
        throw new Error("Failed to trigger export");
      }
    } catch (err) {
      console.error("export failed to start:", err);
      if (openProjectId.current !== projectId) return;
      setError("Couldn't start the export. Try again, and check your API key if it keeps failing.");
      // the server may have dropped the old vault, or finished an export, while the call was failing
      const now = await apiFetch(`${API_BASE}/project/${projectId}/export/status`, undefined, userId)
        .then((res) => (res.ok ? res.json() : before))
        .catch(() => before);
      if (openProjectId.current !== projectId) return;
      setExportStatus(now?.status === "none" ? null : now);
      setExportLoading(now?.status === "pending" || now?.status === "generating");
    }
  };

  const downloadVault = async () => {
    if (!projectId) return;
    setError(null);
    try {
      const res = await apiFetch(
        `${API_BASE}/project/${projectId}/export/download`,
        undefined,
        userId
      );
      if (!res.ok) throw new Error(`download failed: ${res.status}`);
      const { download_url } = await res.json();
      window.open(download_url, "_blank", "noopener");
    } catch (err) {
      console.error("vault download failed:", err);
      setError("Couldn't download the vault. Try again in a moment.");
    }
  };

  // check export status on load
  useEffect(() => {
    if (!projectId) {
      // biome-ignore lint/nursery/useReactCompiler: leaving a project has to clear its export status
      setExportStatus(null);
      return;
    }

    apiFetch(`${API_BASE}/project/${projectId}/export/status`, undefined, userId)
      .then(res => res.json())
      .then(status => {
        if (status && status.status !== "none") {
          setExportStatus(status);
          if (status.status === "pending" || status.status === "generating") {
            setExportLoading(true);
            startExportPolling();
          }
        }
      })
      .catch(err => console.error("initial export status check failed:", err));
  }, [projectId, userId, startExportPolling]);

  useEffect(() => {
    return () => {
      if (exportPollRef.current) clearInterval(exportPollRef.current);
    };
  }, []);

  return { exportStatus, exportLoading, startExport, downloadVault };
}
