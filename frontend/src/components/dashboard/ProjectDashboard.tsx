import { useState, useEffect, useRef, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import KnowledgeGraph from "../graph/KnowledgeGraph";
import NoteSidebar from "./NoteSidebar";
import SearchBar from "./SearchBar";
import { NO_SEARCH, type GraphData } from "../../types/graph";
import {
  IconLoader2,
  IconArrowLeft,
  IconPencil,
  IconCheck,
  IconX,
  IconDownload,
} from "@tabler/icons-react";
import { ObsidianLogo } from "../Logo";
import { useSafeAuth } from "../../hooks/useSafeAuth";
import { ProjectCommandPalette } from "./ProjectCommandPalette";

import { API_BASE, apiFetch, apiFetchWithLLMKey } from "../../config";


interface Project {
  id: string;
  title: string;
  status: string;
  created_at: string;
}

export default function ProjectDashboard() {
  const { userId, isLoaded } = useSafeAuth();
  const { projectId: projectIdFromUrl } = useParams<{ projectId?: string }>();
  const navigate = useNavigate();

  const selectedProjectId = projectIdFromUrl ?? null;
  const [projectGraph, setProjectGraph] = useState<GraphData | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [search, setSearch] = useState(NO_SEARCH);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // any selection empties the search field, so the graph never stays faded behind a note
  const openConcept = useCallback((id: string | null) => {
    setSelectedNodeId(id);
    setFocusNodeId(id);
    setSearch(NO_SEARCH);
  }, []);

  // project data for the header title
  const [currentProject, setCurrentProject] = useState<Project | null>(null);

  // obsidian export state
  const [exportLoading, setExportLoading] = useState(false);
  const [exportStatus, setExportStatus] = useState<{
    status: string;
    progress: number;
    message: string;
    download_url?: string;
    failed_notes?: number;
    retrying?: boolean;
  } | null>(null);
  const exportPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startExportPolling = useCallback(() => {
    if (exportPollRef.current) clearInterval(exportPollRef.current);
    exportPollRef.current = setInterval(async () => {
      try {
        const res = await apiFetch(
          `${API_BASE}/project/${projectIdFromUrl}/export/status`,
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
  }, [projectIdFromUrl, userId]);

  const handleExport = async () => {
    if (!projectIdFromUrl) return;
    setExportLoading(true);
    setExportStatus(prev => ({ 
      status: "pending", 
      progress: 0, 
      message: "Exporting...",
      download_url: prev?.download_url 
    }));

    try {
      const res = await apiFetchWithLLMKey(
        `${API_BASE}/project/${projectIdFromUrl}/export/obsidian`,
        { method: "POST" },
        userId
      );
      if (res.ok) {
        startExportPolling();
      } else {
        throw new Error("Failed to trigger export");
      }
    } catch (err) {
      console.error(err);
      setError("Failed to start export.");
      setExportLoading(false);
      setExportStatus(null);
    }
  };

  const handleDownloadVault = async () => {
    if (!projectIdFromUrl) return;
    try {
      const res = await apiFetch(
        `${API_BASE}/project/${projectIdFromUrl}/export/download`,
        undefined,
        userId
      );
      if (res.ok) {
        const { download_url } = await res.json();
        // if local dev, prefix with api_base
        const fullUrl = download_url.startsWith("http") ? download_url : `${API_BASE}${download_url}`;
        window.open(fullUrl, "_blank", "noopener");
      }
    } catch (err) {
      console.error(err);
      setError("Failed to download vault.");
    }
  };

  // check export status on load
  useEffect(() => {
    if (!projectIdFromUrl) {
      setExportStatus(null);
      return;
    }

    apiFetch(`${API_BASE}/project/${projectIdFromUrl}/export/status`, undefined, userId)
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
  }, [projectIdFromUrl, userId, startExportPolling]);

  useEffect(() => {
    return () => {
      if (exportPollRef.current) clearInterval(exportPollRef.current);
    };
  }, []);

  const panelsContainerRef = useRef<HTMLDivElement>(null);
  const [graphWidthPercent, setGraphWidthPercent] = useState(60);
  const [isResizing, setIsResizing] = useState(false);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 640);

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 640);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const clearFocusNodeId = useCallback(() => setFocusNodeId(null), []);

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
  }, []);

  useEffect(() => {
    if (!isResizing) return;
    const container = panelsContainerRef.current;
    if (!container) return;

    const handleMove = (e: MouseEvent) => {
      const rect = container.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const pct = (x / rect.width) * 100;
      const minGraph = 25;
      const maxGraph = Math.max(minGraph, 100 - (280 / rect.width) * 100);
      setGraphWidthPercent(Math.max(minGraph, Math.min(maxGraph, pct)));
    };
    const handleEnd = () => setIsResizing(false);

    document.addEventListener("mousemove", handleMove);
    document.addEventListener("mouseup", handleEnd);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.removeEventListener("mousemove", handleMove);
      document.removeEventListener("mouseup", handleEnd);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [isResizing]);

  // fetch single project info for title
  useEffect(() => {
    if (!isLoaded || !projectIdFromUrl) return;
    apiFetch(`${API_BASE}/projects/list`, undefined, userId)
      .then((res) => res.json())
      .then((data) => {
        const p = data.find((x: Project) => x.id === projectIdFromUrl);
        if (p) {
          setCurrentProject(p);
        } else {
          navigate("/");
        }
      })
      .catch((err) => console.error(err));
  }, [userId, isLoaded, navigate, projectIdFromUrl]);

  // when projectid from url changes, fetch graph and reset selection
  useEffect(() => {
    if (!isLoaded) return;
    setSelectedNodeId(null);
    setFocusNodeId(null);
    if (!projectIdFromUrl) {
      setProjectGraph(null);
      setGraphLoading(false);
      return;
    }
    setGraphLoading(true);
    apiFetch(`${API_BASE}/project/${projectIdFromUrl}/graph`, undefined, userId)
      .then((res) => {
        if (!res.ok) throw new Error(`http error! status: ${res.status}`);
        return res.json();
      })
      .then((data) => {
        setProjectGraph(data);
        setGraphLoading(false);
      })
      .catch((err) => {
        console.error("failed to fetch graph:", err);
        setProjectGraph(null);
        setGraphLoading(false);
      });
  }, [projectIdFromUrl, userId, isLoaded]);

  const handleRename = async () => {
    if (
      !selectedProjectId ||
      !newTitle.trim() ||
      newTitle === currentProject?.title
    ) {
      setEditingTitle(false);
      return;
    }

    try {
      const res = await apiFetch(
        `${API_BASE}/project/${selectedProjectId}/title`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: newTitle }),
        },
        userId
      );
      if (res.ok) {
        if (currentProject) {
          setCurrentProject({ ...currentProject, title: newTitle });
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setEditingTitle(false);
    }
  };

  return (
    <div className="flex h-full w-full bg-background overflow-hidden text-foreground font-sans relative pt-[60px]">
      {error && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-[100] w-full max-w-xl px-4 animate-in fade-in slide-in-from-top-4 duration-300">
          <div className="bg-destructive/10 border border-destructive/30 rounded-xl p-4 flex items-start gap-4">
            <div className="bg-destructive/20 p-2 rounded-lg">
              <IconX className="w-5 h-5 text-destructive" />
            </div>
            <div className="flex-1 pt-0.5">
              <h4 className="text-sm font-semibold text-destructive mb-1">Attention required</h4>
              <p className="text-sm text-destructive leading-relaxed font-medium">
                {error}
              </p>
            </div>
            <button 
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="p-1 text-destructive hover:bg-destructive/20 rounded transition-colors"
            >
              <IconX className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}


      {/* Main Area: Graph + Note as separate panels */}
      {selectedProjectId && (
        <div
          ref={panelsContainerRef}
          className="flex-1 flex flex-col sm:flex-row w-full min-w-0 overflow-hidden relative"
        >
          {/* Graph Panel - resizable */}
          <div
            className="min-w-0 flex flex-col relative overflow-hidden bg-background shrink-0"
            style={isMobile ? { width: '100%', height: '50%' } : { width: `${graphWidthPercent}%`, height: '100%' }}
          >
             {/* Header overlay - scoped to graph panel only */}
            <div className="absolute top-4 left-4 z-10 flex flex-wrap items-center gap-2">
              <button
                onClick={() => navigate("/")}
                className="shrink-0 p-2 bg-card border border-border/50 shadow-sm rounded-full hover:bg-muted transition-colors"
                title="Back to home"
              >
                <IconArrowLeft className="w-4 h-4 text-muted-foreground" />
              </button>
              
              <div className="shrink-0 px-3 py-1.5 bg-card border border-border/50 shadow-sm rounded-full flex items-center gap-2">
                {editingTitle ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      aria-label="Project title"
                      className="w-32 bg-muted border border-border rounded px-2 py-0.5 text-xs text-foreground outline-none focus:border-foreground font-sans normal-case"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleRename();
                        if (e.key === "Escape") setEditingTitle(false);
                      }}
                    />
                    <button
                      onClick={handleRename}
                      aria-label="Save title"
                      className="text-foreground hover:text-muted-foreground"
                    >
                      <IconCheck className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setEditingTitle(false)}
                      aria-label="Cancel rename"
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <IconX className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 group">
                    <span className="text-xs font-semibold text-foreground tracking-wide">
                      {currentProject?.title}
                    </span>
                    <button
                      onClick={() => {
                        setNewTitle(currentProject?.title || "");
                        setEditingTitle(true);
                      }}
                      aria-label="Rename project"
                      className="opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-foreground"
                    >
                      <IconPencil className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              {projectGraph && (
                <>
                  <div className="shrink-0 px-2 py-1 bg-card border border-border/50 shadow-sm rounded-full flex items-center gap-3">
                    {/* Obsidian Export Actions */}
                    <div className="flex items-center gap-1.5">
                      {exportStatus?.download_url && (
                        <button
                          onClick={handleDownloadVault}
                          disabled={exportLoading || exportStatus?.status === "generating"}
                          className="flex items-center gap-1.5 px-2.5 py-1 bg-muted text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed text-[11px] font-medium rounded-md border border-border/50 transition-all"
                        >
                          <IconDownload className="w-3 h-3" />
                          Download
                        </button>
                      )}
                      
                      <button
                        onClick={handleExport}
                        disabled={exportLoading && (!exportStatus || exportStatus.status === "pending")}
                        className={`flex items-center gap-1.5 px-2.5 py-1 bg-muted text-muted-foreground hover:text-foreground text-[11px] font-medium rounded-md border border-border transition-all group ${
                          (exportLoading || exportStatus?.status === "generating") ? "animate-pulse border-obsidian/30" : ""
                        }`}
                        title={exportStatus?.status === "generating" ? "Click to force retry if stuck" : "Export this graph to Obsidian"}
                      >
                        <ObsidianLogo className="w-3.5 h-3.5 text-obsidian" />
                        {(exportStatus?.status === "generating" || exportStatus?.status === "pending")
                          ? (exportStatus?.download_url ? "Updating" : `Generating ${exportStatus?.progress || 0}%`)
                          : exportStatus?.status === "complete"
                            ? "Update"
                            : exportStatus?.status === "failed"
                              ? "Retry"
                              : "Export"}
                      </button>

                      {(exportStatus?.status === "generating" || exportStatus?.status === "pending") && exportStatus.retrying && (
                        <span className="text-[11px] text-muted-foreground">{exportStatus.message}</span>
                      )}

                      {exportStatus?.status === "complete" && !!exportStatus.failed_notes && (
                        <span className="text-[11px] text-destructive" title={exportStatus.message}>
                          {exportStatus.failed_notes} {exportStatus.failed_notes === 1 ? "note" : "notes"} failed
                        </span>
                      )}
                    </div>
                  </div>
                  
                  {/* Search Bar & Cmd Menu */}
                  <div className="shrink-0 flex items-center gap-2">
                    <div className="w-[220px]">
                      <SearchBar
                        data={projectGraph}
                        search={search}
                        onSearch={setSearch}
                        onSelectNode={openConcept}
                        inputRef={searchInputRef}
                      />
                    </div>
                    <button
                      onClick={() => setCmdOpen(true)}
                      className="px-3 py-1.5 bg-card border border-border/50 shadow-sm rounded-full text-xs font-mono font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors hidden sm:block"
                      title="Open command menu"
                    >
                      Cmd + K
                    </button>
                  </div>
                </>
              )}
            </div>

             {/* Graph Section - fills panel, explicit bounds for canvas */}
             <div className="flex-1 min-h-0 relative w-full overflow-hidden">
               {graphLoading ? (
                <div className="w-full h-full flex items-center justify-center">
                  <IconLoader2 className="w-8 h-8 animate-spin text-muted-foreground" />
                </div>
              ) : projectGraph ? (
                <KnowledgeGraph
                  data={projectGraph}
                  onNodeSelect={openConcept}
                  selectedId={selectedNodeId}
                  matchIds={search.query ? search.matches : null}
                  focusNodeId={focusNodeId}
                  onFocusComplete={clearFocusNodeId}
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                  Failed to load graph.
                </div>
              )}

              {/* overlay info */}
              {projectGraph && (
                <div className="absolute bottom-6 right-6 flex items-center gap-4 text-xs font-medium text-muted-foreground bg-card px-4 py-2 rounded-full border border-border shadow-sm z-10 pointer-events-none">
                  <span>{projectGraph.nodes.length} concepts</span>
                </div>
              )}
            </div>
          </div>

          {/* Resize handle */}
          {!isMobile && (
            <div
              onMouseDown={handleResizeStart}
              className="absolute top-0 bottom-0 w-1.5 cursor-col-resize z-30 shrink-0 select-none flex justify-center"
              style={{ left: `calc(${graphWidthPercent}% - 3px)` }}
              title="Drag to resize"
            >
              <div
                className={`h-full w-px transition-colors ${isResizing ? "bg-muted-foreground" : "bg-border hover:bg-muted-foreground"}`}
              />
            </div>
          )}

          {/* Note Panel - resizable */}
          <div
            className="sm:min-w-[280px] shrink-0 flex flex-col overflow-hidden border-t sm:border-t-0 sm:border-l border-border/50 bg-card"
            style={isMobile ? { width: '100%', height: '50%' } : { width: `${100 - graphWidthPercent}%`, height: '100%' }}
          >
            <NoteSidebar
              projectId={selectedProjectId}
              conceptId={selectedNodeId}
              aliases={
                projectGraph?.nodes.find((n) => n.id === selectedNodeId)
                  ?.aliases ?? []
              }
              nodeIdsByLowercase={
                projectGraph
                  ? new Map(projectGraph.nodes.map((n) => [n.id.toLowerCase(), n.id]))
                  : undefined
              }
              onClose={() => setSelectedNodeId(null)}
              onNodeSelect={openConcept}
            />
          </div>
        </div>
      )}

      {/* Command Palette Overlay */}
      <ProjectCommandPalette
        open={cmdOpen}
        setOpen={setCmdOpen}
        onHome={() => navigate("/")}
        onRename={() => {
          setNewTitle(currentProject?.title || "");
          setEditingTitle(true);
        }}
        onFocusSearch={() => searchInputRef.current?.focus()}
        onExport={handleExport}
        onDownload={handleDownloadVault}
        exportStatus={exportStatus}
        exportLoading={exportLoading}
      />
    </div>
  );
}
