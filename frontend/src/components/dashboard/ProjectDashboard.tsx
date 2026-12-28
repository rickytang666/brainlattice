import { useState, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { useParams, useNavigate } from "react-router-dom";
import KnowledgeGraph, { type KnowledgeGraphHandle } from "../graph/KnowledgeGraph";
import { NO_SEARCH } from "../../types/graph";
import { IconBook } from "@tabler/icons-react";
import { useProject } from "../../hooks/useProject";
import { useVaultExport } from "../../hooks/useVaultExport";
import { CommandMenuButton } from "./CommandMenuButton";
import { ProjectCommandPalette } from "./ProjectCommandPalette";
import { ProjectCrumb } from "./ProjectCrumb";
import { ProjectToolbar, BAR_BUTTON } from "./ProjectToolbar";
import { NotePane } from "./NotePane";
import { ErrorMessage, LoadingMessage } from "../Message";

// waits for the render that shows the target, since a hidden element can't take focus
const focusNext = (target: () => HTMLElement | null | undefined) => {
  requestAnimationFrame(() => target()?.focus());
};

interface ProjectDashboardProps {
  crumbSlot: HTMLElement | null;
  menuSlot: HTMLElement | null;
}

export default function ProjectDashboard({ crumbSlot, menuSlot }: ProjectDashboardProps) {
  const { projectId: projectIdFromUrl } = useParams<{ projectId?: string }>();
  const navigate = useNavigate();

  const selectedProjectId = projectIdFromUrl ?? null;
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

  const resetView = useCallback(() => {
    setSelectedNodeId(null);
    setFocusNodeId(null);
    setSearch(NO_SEARCH);
    setNoteHidden(false);
    setError(null);
  }, []);
  // one error line for both, so starting anything clears the last failure
  const { exportStatus, exportLoading, startExport, downloadVault } = useVaultExport(projectIdFromUrl, setError);
  const { currentProject, projectGraph, graphLoading, renameProject } = useProject(
    projectIdFromUrl,
    setError,
    resetView,
  );

  // any selection empties the search field, so the graph never stays faded behind a note
  const openConcept = useCallback((id: string | null) => {
    setSelectedNodeId(id);
    setFocusNodeId(id);
    setSearch(NO_SEARCH);
    setNoteHidden(false);
  }, []);

  const clearFocusNodeId = useCallback(() => setFocusNodeId(null), []);

  // the note skips a render only while its functions stay the same, and typing in the search renders this page
  const closeNote = useCallback(() => {
    setSelectedNodeId(null);
    focusNext(() => fitButtonRef.current);
  }, []);
  const showGraph = useCallback(() => {
    setNoteHidden(true);
    focusNext(() => backButtonRef.current);
  }, []);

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
          <section
            className={`flex-1 min-w-0 flex flex-col ${selectedNodeId && !noteHidden ? "max-md:invisible" : ""}`}
          >
            {projectGraph && (
              <ProjectToolbar
                graph={projectGraph}
                search={search}
                onSearch={setSearch}
                onSelectNode={openConcept}
                searchInputRef={searchInputRef}
                fitButtonRef={fitButtonRef}
                onFit={() => graphRef.current?.fit()}
                exportStatus={exportStatus}
                exportLoading={exportLoading}
                onExport={startExport}
                onDownload={downloadVault}
              />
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
                  className={`${BAR_BUTTON} md:hidden absolute bottom-4 left-1/2 -translate-x-1/2 max-w-[calc(100%-2rem)] bg-card`}
                >
                  <IconBook className="w-4 h-4 shrink-0 text-muted-foreground" stroke={1.75} />
                  <span className="truncate">Back to {selectedNodeId}</span>
                </button>
              )}
            </div>
          </section>

          {selectedNodeId && (
            <NotePane
              ref={noteRef}
              projectId={selectedProjectId}
              conceptId={selectedNodeId}
              graph={projectGraph}
              hidden={noteHidden}
              onClose={closeNote}
              onShowGraph={showGraph}
              onNodeSelect={openConcept}
            />
          )}
        </div>
      )}

      {crumbSlot &&
        currentProject &&
        createPortal(
          <ProjectCrumb
            title={currentProject.title}
            editing={editingTitle}
            onEditingChange={setEditingTitle}
            onRename={renameProject}
          />,
          crumbSlot,
        )}

      <CommandMenuButton slot={menuSlot} onOpen={() => setCmdOpen(true)} />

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
        onExport={startExport}
        onDownload={downloadVault}
        exportStatus={exportStatus}
        exportLoading={exportLoading}
      />
    </div>
  );
}
