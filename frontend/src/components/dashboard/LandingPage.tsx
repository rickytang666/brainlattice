import { useState, useEffect, useRef, useCallback } from "react";
import { Link } from "react-router-dom";
import {
  IconLoader2,
  IconUpload,
  IconRefresh,
  IconTrash,
  IconSearch,
  IconCopy,
  IconCheck,
} from "@tabler/icons-react";
import { useSafeAuth } from "../../hooks/useSafeAuth";
import { API_BASE, CLI_COPY_COUNTED_KEY, apiFetch, apiFetchWithLLMKey } from "../../config";
import { ObsidianLogo } from "../Logo";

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

// an error whose message is written for the user, unlike a failed fetch
class UploadError extends Error {}

async function failureReason(res: Response, fallback: string): Promise<string> {
  const data = await res.json().catch(() => null);
  // validation errors carry a list instead of a message
  return typeof data?.detail === "string" ? data.detail : fallback;
}

async function uploadError(res: Response): Promise<UploadError> {
  return new UploadError(await failureReason(res, "upload failed: server error"));
}

interface Project {
  id: string;
  title: string;
  status: string;
  progress?: number;
  message?: string;
  created_at: string;
}

interface ProjectListStatusProps {
  loading: boolean;
  failed: boolean;
  empty: boolean;
  onRetry: () => void;
}

function ProjectListStatus({ loading, failed, empty, onRetry }: ProjectListStatusProps) {
  // checked before loading, so the button keeps keyboard focus during a retry
  if (failed) {
    return (
      <div className="py-2 px-3 flex items-center gap-3 text-sm text-muted-foreground">
        <span role="alert">Couldn't load your projects.</span>
        <button
          onClick={onRetry}
          className="font-medium text-foreground hover:text-primary transition-colors"
        >
          {loading ? "Trying..." : "Try again"}
        </button>
      </div>
    );
  }
  if (loading) {
    return (
      <div className="py-4 flex flex-col gap-2 px-3">
        <div className="h-8 bg-muted/20 rounded-lg w-full animate-pulse" />
        <div className="h-8 bg-muted/10 rounded-lg w-3/4 animate-pulse" />
      </div>
    );
  }
  if (empty) {
    return (
      <div className="py-8 text-center text-muted-foreground/30 text-sm font-medium">
        No projects yet.
      </div>
    );
  }
  return null;
}

export default function LandingPage() {
  const { userId, isLoaded } = useSafeAuth();

  const [projects, setProjects] = useState<Project[]>([]);
  // lets the poll interval read the latest projects without a side-effecting state updater
  const projectsRef = useRef<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const listRequests = useRef({ sent: 0, shown: 0 });
  const [searchQuery, setSearchQuery] = useState("");
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // typewritter effect
  const [heroText, setHeroText] = useState("");
  const [isTypingComplete, setIsTypingComplete] = useState(() => {
    return !!sessionStorage.getItem("heroTyped");
  });
  const [isFirstLoad] = useState(() => !sessionStorage.getItem("heroTyped"));
  const fullText = "turn pdfs into living knowledge networks.";

  useEffect(() => {
    if (!isFirstLoad) {
      setHeroText(fullText);
      setIsTypingComplete(true);
      return;
    }

    let index = 0;
    setHeroText(""); // reset on mount
    setIsTypingComplete(false);
    const intervalId = setInterval(() => {
      setHeroText(fullText.slice(0, index + 1));
      index++;
      if (index === fullText.length) {
        clearInterval(intervalId);
        sessionStorage.setItem("heroTyped", "true");
      }
    }, 35); // typing speed

    return () => clearInterval(intervalId);
  }, [isFirstLoad, fullText]);

  useEffect(() => {
    if (!isFirstLoad || heroText !== fullText) return;
    const timeoutId = setTimeout(() => setIsTypingComplete(true), 300); // slight pause before dropping the badge
    return () => clearTimeout(timeoutId);
  }, [isFirstLoad, heroText, fullText]);

  // cmd+k shortcut listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const fetchProjects = useCallback(() => {
    if (!isLoaded) return;
    const request = ++listRequests.current.sent;
    // replies can arrive out of order, and an old one must not replace a newer list
    const isOutdated = () => request < listRequests.current.shown;
    apiFetch(`${API_BASE}/projects/list`, undefined, userId)
      .then((res) => {
        if (!res.ok) throw new Error(`http error! status: ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (isOutdated()) return;
        listRequests.current.shown = request;
        setProjects(data);
        setLoadFailed(false);
        setLoading(false);
      })
      .catch((err) => {
        console.error(err);
        if (isOutdated()) return;
        setLoadFailed(true);
        setLoading(false);
      });
  }, [userId, isLoaded]);

  const retryLoad = () => {
    setLoading(true);
    fetchProjects();
  };

  useEffect(() => {
    if (!isLoaded) return;
    fetchProjects();
    const interval = setInterval(() => {
      // also fetch if actively uploading, in case backend hasn't saved project yet
      if (uploading || projectsRef.current.some((p) => p.status === "processing")) {
        fetchProjects();
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [fetchProjects, isLoaded, uploading]);

  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);

    // immediately add a temporary project to the list
    const tempId = `temp-${Date.now()}`;
    const tempProject = {
      id: tempId,
      title: file.name,
      status: "uploading",
      created_at: new Date().toISOString(),
    };

    setProjects((prev) => [tempProject, ...prev]);

    try {
      // request pre-signed url and pre-allocate project
      const requestRes = await apiFetchWithLLMKey(
        `${API_BASE}/ingest/request-upload`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: file.name }),
        },
        userId,
      );

      if (!requestRes.ok) throw await uploadError(requestRes);
      const { upload_url, s3_key, project_id } = await requestRes.json();

      // direct upload to r2 (bypasses lambda 6mb limit)
      const uploadRes = await fetch(upload_url, {
        method: "PUT",
        headers: { "Content-Type": file.type },
        body: file,
      });

      if (!uploadRes.ok)
        throw new Error("failed to upload file to processing engine");

      // finalize and trigger worker
      const res = await apiFetchWithLLMKey(
        `${API_BASE}/ingest/finalize-upload`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project_id,
            s3_key,
            filename: file.name,
          }),
        },
        userId,
      );

      if (!res.ok) throw await uploadError(res);
      fetchProjects();
    } catch (err) {
      console.error(err);
      // remove temporary project if it failed
      setProjects((prev) => prev.filter((p) => p.id !== tempId));
      alert(
        err instanceof UploadError
          ? err.message
          : "network error. could not connect to the processing engine.",
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleDeleteProject = async (id: string) => {
    // closed first, so a double click can't send a second delete
    setDeletingId(null);
    try {
      const res = await apiFetch(
        `${API_BASE}/project/${id}`,
        {
          method: "DELETE",
        },
        userId,
      );
      if (res.ok) {
        setProjects((prev) => prev.filter((p) => p.id !== id));
      } else {
        alert(await failureReason(res, "delete failed: server error"));
      }
    } catch (err) {
      console.error(err);
      alert("network error. refresh to see whether the project was deleted.");
    }
  };

  const [copied, setCopied] = useState(false);
  const [totalDownloads, setTotalDownloads] = useState<number | null>(null);

  useEffect(() => {
    const fetchStats = async () => {
      try {
        const res = await apiFetch(`${API_BASE}/stats/downloads`);
        const data = await res.json();
        if (data && typeof data.total === "number") setTotalDownloads(data.total);
      } catch (err) {
        console.error("failed to fetch download stats:", err);
      }
    };
    fetchStats();
  }, []);

  const copyCli = () => {
    navigator.clipboard.writeText("npm i -g brainlattice\nbrainlattice");
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);

    if (!claimCopyCount()) return;

    // instant local update
    setTotalDownloads(prev => (prev !== null ? prev + 1 : 1));

    // fire and forget tracking
    apiFetch(`${API_BASE}/stats/copy`, { method: "POST" }).catch((err) =>
      console.error("failed to track copy:", err),
    );
  };

  return (
    <div
      className="flex flex-col items-center justify-start pt-[15vh] w-full h-full relative overflow-hidden bg-background"
      onDragOver={(e) => {
        e.preventDefault();
        e.currentTarget.classList.add("bg-primary/5");
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        e.currentTarget.classList.remove("bg-primary/5");
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.currentTarget.classList.remove("bg-primary/5");
        const file = e.dataTransfer.files?.[0];
        if (file && file.type === "application/pdf") {
          const dT = new DataTransfer();
          dT.items.add(file);
          if (fileInputRef.current) {
            fileInputRef.current.files = dT.files;
            handleUpload({
              target: { files: dT.files },
            } as unknown as React.ChangeEvent<HTMLInputElement>);
          }
        }
      }}
    >
      {/* Subtle Ambient Background */}
      <div
        className="absolute inset-0 pointer-events-none opacity-[0.3]"
        style={{
          background:
            "radial-gradient(circle at 50% -20%, hsl(var(--primary)/0.15), transparent 60%), radial-gradient(circle at 50% 120%, hsl(var(--primary)/0.05), transparent 50%)",
        }}
      />
      <div
        className="absolute inset-0 pointer-events-none opacity-[0.015]"
        style={{
          backgroundImage:
            "radial-gradient(circle at 1px 1px, currentColor 1px, transparent 0)",
          backgroundSize: "48px 48px",
        }}
      />

      <div
        className={`z-10 w-full max-w-2xl px-4 sm:px-6 flex flex-col items-center ${isFirstLoad ? "animate-in fade-in slide-in-from-bottom-4 duration-1000" : ""}`}
      >
        {/* Hero Typewriter & Badge */}
        <div className="mb-8 flex flex-col items-center justify-center min-h-[60px]">
          <h1 className="text-lg sm:text-2xl font-semibold tracking-tight text-foreground/90 font-serif lowercase text-center">
            {heroText}
            <span className="animate-pulse text-primary ml-0.5">_</span>
          </h1>

          <div
            className={`mt-3 flex items-center gap-1.5 px-3 py-1 rounded-full border border-border/50 bg-muted/30 ${isFirstLoad ? "transition-all duration-700" : ""} ${
              isTypingComplete
                ? "opacity-100 translate-y-0"
                : "opacity-0 -translate-y-2 pointer-events-none"
            }`}
          >
            <div
              className={`w-4 h-4 ${isFirstLoad ? "transition-colors duration-1000 delay-300" : ""} ${isTypingComplete ? "text-obsidian" : "text-muted-foreground"}`}
            >
              <ObsidianLogo />
            </div>
            <span className="text-xs font-medium tracking-wide text-muted-foreground/80">
              native obsidian vault export
            </span>
          </div>

          {/* Minimal CLI Snippet */}
          <div
            className={`mt-4 w-full max-w-[220px] rounded-xs relative flex items-start justify-between px-3 py-1.5 border border-border/40 bg-muted backdrop-blur-sm transition-all hover:bg-muted hover:border-border ${
              isTypingComplete ? "opacity-100" : "opacity-0 pointer-events-none"
            }`}
          >
            <div className="flex flex-col gap-0.5">
              <code className="text-xs font-mono flex items-center gap-2 tracking-tight">
                npm i -g brainlattice
              </code>
              <code className="text-xs font-mono flex items-center gap-2 tracking-tight">
                brainlattice
              </code>
            </div>

            <button
              onClick={copyCli}
              className="p-1 text-muted-foreground/60 hover:text-foreground transition-colors"
              title="Copy to clipboard"
            >
              {copied ? (
                <IconCheck className="w-3.5 h-3.5 text-primary" />
              ) : (
                <IconCopy className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {totalDownloads !== null && totalDownloads > 0 && (
            <div
              className={`mt-2 flex items-center justify-center gap-1.5 transition-all duration-1000 delay-500 ${
                isTypingComplete ? "opacity-100" : "opacity-0"
              }`}
            >
              <span className="text-xs font-medium tracking-wide text-muted-foreground/80">
                <span className="font-bold text-primary/90">{totalDownloads.toLocaleString()}</span> installs
              </span>
            </div>
          )}
        </div>

        {/* The Omnibar */}
        <div className="w-full relative group">
          {/* Static ambient glow that intensifies on focus */}
          <div className="absolute -inset-1.5 bg-gradient-to-r from-primary/10 via-primary/5 to-transparent rounded-[24px] blur-lg opacity-0 group-hover:opacity-60 group-focus-within:opacity-100 transition duration-1000" />

          {/* The actual input container */}
          <div className="relative flex items-center w-full bg-card/60 backdrop-blur-2xl border border-border/40 shadow-[0_8px_32px_-8px_rgba(0,0,0,0.1)] rounded-[20px] overflow-hidden transition-all duration-500 after:absolute after:bottom-0 after:left-0 after:h-[2px] after:w-full after:bg-primary/50 after:-translate-x-full after:transition-transform after:duration-500 after:ease-out group-focus-within:after:translate-x-0 group-focus-within:bg-card/80">
            <div className="pl-6 pr-3 text-muted-foreground group-focus-within:text-primary transition-colors duration-500">
              {uploading ? (
                <IconLoader2 className="w-5 h-5 animate-spin" />
              ) : (
                <IconSearch className="w-5 h-5 opacity-70" />
              )}
            </div>
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  searchQuery.trim().toLowerCase() === "upload"
                ) {
                  fileInputRef.current?.click();
                  setSearchQuery("");
                }
              }}
              placeholder="Search past projects, or type 'upload' and hit enter..."
              className="w-full bg-transparent border-none py-3 sm:py-4 text-sm sm:text-base tracking-wide text-foreground placeholder-muted-foreground/40 focus:outline-none focus:ring-0 font-sans"
              autoFocus
            />
            <div className="pr-4 flex items-center gap-3">
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="p-1.5 sm:p-2 rounded-xl bg-primary/5 text-primary/80 hover:text-primary hover:bg-primary/10 hover:scale-[1.02] active:scale-[0.98] transition-all duration-300"
                title="Upload PDF"
              >
                <IconUpload className="w-4 h-4" />
              </button>
              <div className="h-5 w-px bg-border/40 max-sm:hidden" />
              <kbd className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded bg-muted/40 text-xs font-medium tracking-widest text-muted-foreground border border-border/30">
                <span className="text-base">⌘</span>K
              </kbd>
            </div>
          </div>
        </div>

        <input
          type="file"
          ref={fileInputRef}
          onChange={handleUpload}
          accept=".pdf"
          className="hidden"
        />

        {/* Demo Example Links */}
        <div className="flex items-center gap-3 mt-4 text-xs">
          <span className="text-muted-foreground/60 font-medium">
            try an example:
          </span>
          <Link
            to="/scratchpad?example=calculus"
            className="px-2.5 py-1 rounded bg-muted/40 text-muted-foreground hover:text-primary border border-border/30 transition-all"
          >
            calculus
          </Link>
          <Link
            to="/scratchpad?example=linearAlgebra"
            className="px-2.5 py-1 rounded bg-muted/40 text-muted-foreground hover:text-primary border border-border/30 transition-all"
          >
            linear algebra
          </Link>
        </div>

        {/* Recent Projects Minimal List */}
        <div className="w-full max-w-xl mt-10 flex flex-col transition-opacity duration-500">
          <div className="flex items-center justify-between mb-2 px-3">
            <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground">
              Recent History
            </span>
            <button
              onClick={fetchProjects}
              aria-label="Refresh projects"
              className="p-1 text-muted-foreground/40 hover:text-foreground transition-colors"
            >
              <IconRefresh className="w-3 h-3" />
            </button>
          </div>

          <ProjectListStatus
            loading={loading}
            failed={loadFailed}
            empty={projects.length === 0}
            onRetry={retryLoad}
          />

          {projects.length > 0 && (
            <div className="flex flex-col gap-0.5 max-h-[320px] overflow-y-auto pr-1 hover:pr-1 transition-all custom-scrollbar">
              {projects
                .filter((p) =>
                  p.title.toLowerCase().includes(searchQuery.toLowerCase()),
                )
                .map((p) => (
                  <div
                    key={p.id}
                    className={`group relative flex items-center justify-between py-2 px-3 rounded-lg transition-all ${
                      p.status === "complete"
                        ? "hover:bg-muted/30"
                        : "cursor-default"
                    }`}
                  >
                    <div className="flex items-center gap-4 overflow-hidden pr-4 w-full">
                      <span className="text-muted-foreground/60 text-[11px] w-12 shrink-0 tabular-nums">
                        {new Date(p.created_at).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                        })}
                      </span>
                      <h3 className="font-medium text-sm text-foreground/70 group-hover:text-foreground transition-colors truncate">
                        {p.status === "complete" ? (
                          // the ::after covers the row, so other controls in the row need `relative` to stay clickable
                          <Link
                            to={`/${p.id}`}
                            className="outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                          >
                            {p.title}
                          </Link>
                        ) : (
                          p.title
                        )}
                      </h3>
                    </div>

                    <div className="flex items-center gap-4">
                      {p.status !== "complete" && (
                        <div className="flex items-center gap-2.5 px-3 py-1 bg-muted/20 rounded-full border border-border/10">
                          {p.status === "failed" ? (
                            <>
                              <div className="w-1.5 h-1.5 rounded-full bg-destructive animate-pulse" />
                              <span className="text-[10px] uppercase font-bold tracking-widest text-destructive">
                                Failed
                              </span>
                            </>
                          ) : (
                            <>
                              <IconLoader2 className="w-3 h-3 animate-spin text-muted-foreground/50" />
                              <div className="flex flex-col min-w-[120px] justify-center ml-1">
                                <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground/80 mb-1.5">
                                  <span>
                                    {p.status === "uploading"
                                      ? "uploading"
                                      : p.status === "processing"
                                        ? (p.message ?? "synthesizing")
                                        : p.status}
                                  </span>
                                  {p.progress !== undefined &&
                                    p.status !== "uploading" && (
                                      <span className="tabular-nums">
                                        {p.progress}%
                                      </span>
                                    )}
                                </div>
                                {p.progress !== undefined &&
                                  p.status !== "uploading" && (
                                    <div className="h-[2px] w-full bg-border/50 overflow-hidden rounded-full">
                                      <div
                                        className="h-full bg-foreground/40 transition-all duration-500 ease-out rounded-full"
                                        style={{ width: `${p.progress}%` }}
                                      />
                                    </div>
                                  )}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                      {p.status !== "processing" &&
                        p.status !== "uploading" && (
                          <button
                            onClick={() => setDeletingId(p.id)}
                            className={`${
                              p.status !== "complete"
                                ? "opacity-0 group-hover:opacity-100"
                                : "opacity-0 group-hover:opacity-100"
                            } relative text-muted-foreground/40 hover:text-destructive transition-colors shrink-0`}
                            title="Delete Project"
                          >
                            <IconTrash className="w-4 h-4" />
                          </button>
                        )}
                    </div>

                    {/* Inline Delete Confirmation */}
                    {deletingId === p.id && (
                      <div className="absolute inset-0 bg-card/95 backdrop-blur-sm flex items-center justify-end gap-4 z-10 px-4 rounded-lg border border-border/20">
                        <span className="text-xs font-medium text-muted-foreground">
                          Delete forever?
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => setDeletingId(null)}
                            className="text-xs px-2 py-1 text-muted-foreground hover:text-foreground font-medium transition-colors"
                          >
                            Cancel
                          </button>
                          <button
                            onClick={() => handleDeleteProject(p.id)}
                            className="text-xs px-2 py-1 bg-destructive/10 text-destructive hover:bg-destructive hover:text-destructive-foreground rounded font-semibold transition-colors"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
