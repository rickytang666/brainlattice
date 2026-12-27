import { useEffect, useState } from "react";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { API_BASE, CLI_COPY_COUNTED_KEY, DOWNLOADS_KEY, apiFetch } from "../../config";
import { readStored, writeStored } from "../../safeStorage";

const COMMAND = "npm i -g brainlattice";

// a localStorage failure (private mode, blocked storage) counts the copy rather than dropping it
function claimCopyCount(): boolean {
  try {
    if (localStorage.getItem(CLI_COPY_COUNTED_KEY)) return false;
    localStorage.setItem(CLI_COPY_COUNTED_KEY, "1");
  } catch {
    /* storage unavailable */
  }
  return true;
}

// the last count the server sent, shown while it wakes up
function savedDownloads(): number | null {
  const total = Number(readStored(DOWNLOADS_KEY));
  return Number.isSafeInteger(total) && total > 0 ? total : null;
}

export function CliCommand({ className = "" }: { className?: string }) {
  const [copied, setCopied] = useState(false);
  const [totalDownloads, setTotalDownloads] = useState(savedDownloads);

  useEffect(() => {
    const fetchStats = async () => {
      try {
        const res = await apiFetch(`${API_BASE}/stats/downloads`);
        const data = await res.json();
        if (data && typeof data.total === "number") {
          setTotalDownloads(data.total);
          writeStored(DOWNLOADS_KEY, String(data.total));
        }
      } catch (err) {
        console.error("failed to fetch download stats:", err);
      }
    };
    fetchStats();
  }, []);

  const copy = () => {
    navigator.clipboard.writeText(COMMAND);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);

    if (!claimCopyCount()) return;

    setTotalDownloads((prev) => (prev !== null ? prev + 1 : 1));

    apiFetch(`${API_BASE}/stats/copy`, { method: "POST" }).catch((err) =>
      console.error("failed to track copy:", err),
    );
  };

  return (
    <p className={`flex flex-wrap items-center justify-center gap-x-2.5 gap-y-2 text-muted-foreground ${className}`}>
      Prefer the terminal?
      <button
        onClick={copy}
        aria-label={`Copy command: ${COMMAND}`}
        title="Copy command"
        className="inline-flex items-center gap-2 rounded-md bg-muted py-[5px] pl-[11px] pr-[9px] text-foreground transition-colors hover:bg-border"
      >
        <code className="font-mono text-[13px] leading-5">{COMMAND}</code>
        {copied ? (
          <IconCheck className="h-4 w-4 text-primary" stroke={1.75} />
        ) : (
          <IconCopy className="h-4 w-4 text-muted-foreground" stroke={1.75} />
        )}
      </button>
      {totalDownloads !== null && totalDownloads > 0 && (
        <span>
          <span className="font-medium text-foreground">{totalDownloads.toLocaleString()}</span> downloads
        </span>
      )}
    </p>
  );
}
