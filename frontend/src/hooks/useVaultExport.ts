import { useEffect, useState } from "react";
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

export function useVaultExport(projectId: string, setError: (error: string | null) => void) {
  const { userId, isLoaded } = useSafeAuth();
  const [exportLoading, setExportLoading] = useState(false);
  const [exportStatus, setExportStatus] = useState<ExportStatus | null>(null);
  const [polling, setPolling] = useState(false);

  useEffect(() => {
    if (!polling) return;
    let ignore = false;
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch(`${API_BASE}/project/${projectId}/export/status`, undefined, userId);
        if (!res.ok) return;
        const status = await res.json();
        if (ignore) return;
        setExportStatus(status);
        if (status.status === "complete" || status.status === "failed") {
          setPolling(false);
          setExportLoading(false);
        }
      } catch (err) {
        console.error("poll error:", err);
      }
    }, 2000);
    return () => {
      ignore = true;
      clearInterval(timer);
    };
  }, [polling, projectId, userId]);

  const startExport = async () => {
    const before = exportStatus;
    setError(null);
    setExportLoading(true);
    setExportStatus((prev) => ({
      status: "pending",
      progress: 0,
      message: "Exporting...",
      download_url: prev?.download_url,
    }));

    try {
      const res = await apiFetchWithLLMKey(
        `${API_BASE}/project/${projectId}/export/obsidian`,
        { method: "POST" },
        userId,
      );
      if (!res.ok) throw new Error("Failed to trigger export");
      setPolling(true);
    } catch (err) {
      console.error("export failed to start:", err);
      setError("Couldn't start the export. Try again, and check your API key if it keeps failing.");
      // the server may have dropped the old vault, or finished an export, while the call was failing
      const now = await apiFetch(`${API_BASE}/project/${projectId}/export/status`, undefined, userId)
        .then((res) => (res.ok ? res.json() : before))
        .catch(() => before);
      const running = now?.status === "pending" || now?.status === "generating";
      setExportStatus(now?.status === "none" ? null : now);
      setExportLoading(running);
      setPolling(running);
    }
  };

  const downloadVault = async () => {
    setError(null);
    try {
      const res = await apiFetch(`${API_BASE}/project/${projectId}/export/download`, undefined, userId);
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
    if (!isLoaded) return;
    let ignore = false;
    apiFetch(`${API_BASE}/project/${projectId}/export/status`, undefined, userId)
      .then((res) => res.json())
      .then((status) => {
        if (ignore || !status || status.status === "none") return;
        setExportStatus(status);
        if (status.status === "pending" || status.status === "generating") {
          setExportLoading(true);
          setPolling(true);
        }
      })
      .catch((err) => console.error("initial export status check failed:", err));
    return () => {
      ignore = true;
    };
  }, [projectId, userId, isLoaded]);

  return { exportStatus, exportLoading, startExport, downloadVault };
}
