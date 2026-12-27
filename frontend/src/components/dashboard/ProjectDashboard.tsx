import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { useParams, useNavigate } from "react-router-dom";
import KnowledgeGraph, { type KnowledgeGraphHandle } from "../graph/KnowledgeGraph";
import NoteSidebar from "./NoteSidebar";
import SearchBar from "./SearchBar";
import { NO_SEARCH, type GraphData } from "../../types/graph";
import {
  IconDownload,
  IconMaximize,
  IconBook,
} from "@tabler/icons-react";
import { ObsidianLogo } from "../Logo";
import { useSafeAuth } from "../../hooks/useSafeAuth";
import { ProjectCommandPalette } from "./ProjectCommandPalette";
import { ProjectCrumb } from "./ProjectCrumb";
import { ErrorMessage, LoadingMessage } from "../Message";

import { API_BASE, apiFetch, apiFetchWithLLMKey } from "../../config";
import { renameSaved } from "../../homeView";


interface Project {
  id: string;
  title: string;
  status: string;
  created_at: string;
}

// waits for the render that shows the target, since a hidden element can't take focus
const focusNext = (target: () => HTMLElement | null | undefined) => {
  requestAnimationFrame(() => target()?.focus());
};

export default function ProjectDashboard({ crumbSlot }: { crumbSlot: HTMLElement | null }) {
  const { userId, isLoaded } = useSafeAuth();
  const { projectId: projectIdFromUrl } = useParams<{ projectId?: string }>();
  const navigate = useNavigate();

  const selectedProjectId = projectIdFromUrl ?? null;
  const [projectGraph, setProjectGraph] = useState<GraphData | null>(null);
  // starts true, so a failure can't show before the first reply
  const [graphLoading, setGraphLoading] = useState(true);
  const [editingTitle, setEditingTitle] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [search, setSearch] = useState(NO_SEARCH);
  // on a phone the note covers the graph, and this shows the graph again without closing the note
  const [noteHidden, setNoteHidden] = useState(false);
  const graphRef = useRef<KnowledgeGraphHandle>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const fitButtonRef = useRef<HTMLButtonElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLElement>(null);

  // any selection empties the search field, so the graph never stays faded behind a note
  const openConcept = useCallback((id: string | null) => {
    setSelectedNodeId(id);
    setFocusNodeId(id);
    setSearch(NO_SEARCH);
    setNoteHidden(false);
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

  // a reply that arrives after the person moved to another project must not write the old one back
  const openProjectId = useRef(projectIdFromUrl);
  useEffect(() => {
    openProjectId.current = projectIdFromUrl;
  }, [projectIdFromUrl]);

  const handleExport = async () => {
    if (!projectIdFromUrl) return;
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
        `${API_BASE}/project/${projectIdFromUrl}/export/obsidian`,
        { method: "POST" },
        userId
      );
      if (openProjectId.current !== projectIdFromUrl) return;
      if (res.ok) {
        startExportPolling();
      } else {
        throw new Error("Failed to trigger export");
      }
    } catch (err) {
      console.error(err);
      if (openProjectId.current !== projectIdFromUrl) return;
      setError("Couldn't start the export. Try again, and check your API key if it keeps failing.");
      // the server may have dropped the old vault, or finished an export, while the call was failing
      const now = await apiFetch(`${API_BASE}/project/${projectIdFromUrl}/export/status`, undefined, userId)
        .then((res) => (res.ok ? res.json() : before))
        .catch(() => before);
      if (openProjectId.current !== projectIdFromUrl) return;
      setExportStatus(now?.status === "none" ? null : now);
      setExportLoading(now?.status === "pending" || now?.status === "generating");
    }
  };

  const handleDownloadVault = async () => {
    if (!projectIdFromUrl) return;
    setError(null);
    try {
      const res = await apiFetch(
        `${API_BASE}/project/${projectIdFromUrl}/export/download`,
        undefined,
        userId
      );
      if (!res.ok) throw new Error(`download failed: ${res.status}`);
      const { download_url } = await res.json();
      // if local dev, prefix with api_base
      const fullUrl = download_url.startsWith("http") ? download_url : `${API_BASE}${download_url}`;
      window.open(fullUrl, "_blank", "noopener");
    } catch (err) {
      console.error(err);
      setError("Couldn't download the vault. Try again in a moment.");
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

  const clearFocusNodeId = useCallback(() => setFocusNodeId(null), []);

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
    setSearch(NO_SEARCH);
    setNoteHidden(false);
    setError(null);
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

  const handleRename = async (newTitle: string) => {
    if (!currentProject || !newTitle.trim() || newTitle === currentProject.title) return;
    setError(null);
    // shown at once, so the old name doesn't come back while the save is on its way
    setCurrentProject({ ...currentProject, title: newTitle });

    try {
      const res = await apiFetch(
        `${API_BASE}/project/${currentProject.id}/title`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: newTitle }),
        },
        userId
      );
      if (!res.ok) throw new Error(`rename failed: ${res.status}`);
      renameSaved(currentProject.id, newTitle);
    } catch (err) {
      console.error(err);
      if (openProjectId.current !== currentProject.id) return;
      setCurrentProject(currentProject);
      setError("Couldn't rename the project. Try again in a moment.");
    }
  };

  // the note's props keep their identity, so typing in the search doesn't parse the note again
  const nodeIdsByLowercase = useMemo(
    () => (projectGraph ? new Map(projectGraph.nodes.map((n) => [n.id.toLowerCase(), n.id])) : undefined),
    [projectGraph],
  );
  const noteAliases = useMemo(
    () => projectGraph?.nodes.find((n) => n.id === selectedNodeId)?.aliases ?? [],
    [projectGraph, selectedNodeId],
  );
  const closeNote = useCallback(() => {
    setSelectedNodeId(null);
    focusNext(() => fitButtonRef.current);
  }, []);
  const showGraph = useCallback(() => {
    setNoteHidden(true);
    focusNext(() => backButtonRef.current);
  }, []);

  const exporting = exportStatus?.status === "generating" || exportStatus?.status === "pending";
  const vaultLabel = exporting
    ? (exportStatus?.download_url ? "Updating" : `Generating ${exportStatus?.progress || 0}%`)
    : exportStatus?.status === "complete"
      ? "Update vault"
      : exportStatus?.status === "failed"
        ? "Retry"
        : "Export vault";
  const failedNotes = exportStatus?.status === "complete" ? exportStatus.failed_notes ?? 0 : 0;
  const vaultStatus =
    exporting && exportStatus?.retrying ? { text: exportStatus.message, failed: false }
    : failedNotes ? { text: `${failedNotes} ${failedNotes === 1 ? "note" : "notes"} failed`, failed: true }
    : null;
  // beside an open note or on a very small phone the bar is too narrow for words on both buttons
  const iconOnly = "max-[359px]:w-[30px] max-[359px]:px-0 md:@max-[630px]:w-[30px] md:@max-[630px]:px-0";
  const barButton = "flex items-center justify-center gap-[7px] h-[30px] px-3 shrink-0 border border-border rounded-md font-medium whitespace-nowrap hover:bg-muted transition-colors";

  return (
    <div className="flex flex-col h-full w-full bg-background overflow-hidden text-foreground font-sans relative pt-[60px]">
      {/* above the graph and the note, so it shows while the note covers the graph on a phone */}
      {error && (
        <ErrorMessage className="border-b border-border px-4 py-2" action="Dismiss" onAction={() => setError(null)}>
          {error}
        </ErrorMessage>
      )}

      {selectedProjectId && (
        <div className="flex-1 flex min-w-0 min-h-0 relative">
          {/* under the note on a phone, so out of tab order and out of a screen reader's reach there */}
          <section className={`flex-1 min-w-0 flex flex-col ${selectedNodeId && !noteHidden ? "max-md:invisible" : ""}`}>
            {projectGraph && (
              <div className="@container flex flex-wrap md:flex-nowrap items-center gap-2 min-h-14 px-4 py-2">
                <div className="w-full md:w-[220px] md:min-w-[110px]">
                  <SearchBar
                    data={projectGraph}
                    search={search}
                    onSearch={setSearch}
                    onSelectNode={openConcept}
                    inputRef={searchInputRef}
                  />
                </div>
                <span className="pl-1 shrink-0 md:@max-[400px]:hidden text-muted-foreground whitespace-nowrap">
                  {projectGraph.nodes.length} {projectGraph.nodes.length === 1 ? "concept" : "concepts"}
                </span>

                {/* takes the free space, so the buttons stay at the right; on a phone a status gets its own row */}
                <div className={`flex-1 min-w-0 flex justify-end ${vaultStatus ? "max-md:order-last max-md:basis-full max-md:justify-start" : ""}`}>
                  {vaultStatus && (
                    <span className={`truncate ${vaultStatus.failed ? "text-destructive" : "text-muted-foreground"}`} title={exportStatus?.message}>
                      {vaultStatus.text}
                    </span>
                  )}
                </div>

                <button
                  ref={fitButtonRef}
                  onClick={() => graphRef.current?.fit()}
                  aria-label="Show the whole graph"
                  title="Show the whole graph"
                  className="flex items-center justify-center w-[30px] h-[30px] shrink-0 max-md:ml-auto rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                >
                  <IconMaximize className="w-4 h-4" stroke={1.75} />
                </button>

                <button
                  onClick={handleExport}
                  disabled={exportLoading && (!exportStatus || exportStatus.status === "pending")}
                  aria-label={vaultLabel}
                  className={`${barButton} ${iconOnly} ${exportLoading || exportStatus?.status === "generating" ? "animate-pulse" : ""}`}
                  title={exportStatus?.status === "generating" ? "Click to force retry if stuck" : "Export this graph to Obsidian"}
                >
                  <ObsidianLogo className="w-4 h-4 text-obsidian" />
                  <span className="max-[359px]:hidden md:@max-[630px]:hidden">{vaultLabel}</span>
                </button>

                {exportStatus?.download_url && (
                  <button
                    onClick={handleDownloadVault}
                    disabled={exportLoading || exportStatus?.status === "generating"}
                    aria-label="Download"
                    title="Download the vault"
                    className={`${barButton} ${iconOnly} max-md:px-0 max-md:w-[30px] disabled:text-muted-foreground disabled:cursor-not-allowed disabled:hover:bg-transparent`}
                  >
                    <IconDownload className="w-4 h-4" stroke={1.75} />
                    <span className="max-md:hidden md:@max-[630px]:hidden">Download</span>
                  </button>
                )}
              </div>
            )}

            {/* Graph Section - fills panel, explicit bounds for canvas */}
            <div className="flex-1 min-h-0 relative w-full overflow-hidden">
              {graphLoading ? (
                <div className="w-full h-full flex items-center justify-center">
                  <LoadingMessage>Loading the graph</LoadingMessage>
                </div>
              ) : projectGraph ? (
                <KnowledgeGraph
                  ref={graphRef}
                  data={projectGraph}
                  onNodeSelect={openConcept}
                  selectedId={selectedNodeId}
                  matchIds={search.query ? search.matches : null}
                  focusNodeId={focusNodeId}
                  onFocusComplete={clearFocusNodeId}
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center px-4">
                  <ErrorMessage action="Try again" onAction={() => window.location.reload()}>
                    Couldn't load this project's graph.
                  </ErrorMessage>
                </div>
              )}

              {selectedNodeId && noteHidden && (
                <button
                  ref={backButtonRef}
                  onClick={() => {
                    setNoteHidden(false);
                    focusNext(() => noteRef.current?.querySelector("button"));
                  }}
                  className={`${barButton} md:hidden absolute bottom-4 left-1/2 -translate-x-1/2 max-w-[calc(100%-2rem)] bg-card`}
                >
                  <IconBook className="w-4 h-4 shrink-0 text-muted-foreground" stroke={1.75} />
                  <span className="truncate">Back to {selectedNodeId}</span>
                </button>
              )}
            </div>
          </section>

          {selectedNodeId && (
            <aside
              ref={noteRef}
              className={`absolute inset-0 z-20 md:relative md:inset-auto md:shrink-0 md:w-[min(520px,50%)] md:border-l border-border bg-card ${
                noteHidden ? "max-md:invisible" : ""
              }`}
            >
              <NoteSidebar
                key={selectedNodeId}
                projectId={selectedProjectId}
                conceptId={selectedNodeId}
                aliases={noteAliases}
                nodeIdsByLowercase={nodeIdsByLowercase}
                onClose={closeNote}
                onShowGraph={showGraph}
                onNodeSelect={openConcept}
              />
            </aside>
          )}
        </div>
      )}

      {crumbSlot && currentProject && createPortal(
        <ProjectCrumb
          title={currentProject.title}
          editing={editingTitle}
          onEditingChange={setEditingTitle}
          onRename={handleRename}
        />,
        crumbSlot,
      )}

      {/* Command Palette Overlay */}
      <ProjectCommandPalette
        open={cmdOpen}
        setOpen={setCmdOpen}
        onHome={() => navigate("/")}
        onRename={() => setEditingTitle(true)}
        onFocusSearch={() => {
          setNoteHidden(true);
          focusNext(() => searchInputRef.current);
        }}
        onExport={handleExport}
        onDownload={handleDownloadVault}
        exportStatus={exportStatus}
        exportLoading={exportLoading}
      />
    </div>
  );
}
