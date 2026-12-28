import type { Ref } from "react";
import { IconDownload, IconMaximize } from "@tabler/icons-react";
import SearchBar from "./SearchBar";
import { ObsidianLogo } from "../Logo";
import type { ExportStatus } from "../../hooks/useVaultExport";
import type { ConceptSearch, GraphData } from "../../types/graph";

// beside an open note or on a very small phone the bar is too narrow for words on both buttons
const ICON_ONLY = "max-[359px]:w-[30px] max-[359px]:px-0 md:@max-[630px]:w-[30px] md:@max-[630px]:px-0";
export const BAR_BUTTON =
  "flex items-center justify-center gap-[7px] h-[30px] px-3 shrink-0 border border-border rounded-md font-medium whitespace-nowrap hover:bg-muted transition-colors";

const isExporting = (exportStatus: ExportStatus | null) =>
  exportStatus?.status === "generating" || exportStatus?.status === "pending";

function vaultLabel(exportStatus: ExportStatus | null) {
  if (isExporting(exportStatus)) {
    return exportStatus?.download_url ? "Updating" : `Generating ${exportStatus?.progress || 0}%`;
  }
  if (exportStatus?.status === "complete") return "Update vault";
  return exportStatus?.status === "failed" ? "Retry" : "Export vault";
}

function vaultStatus(exportStatus: ExportStatus | null) {
  if (isExporting(exportStatus) && exportStatus?.retrying) return { text: exportStatus.message, failed: false };
  const failedNotes = exportStatus?.status === "complete" ? (exportStatus.failed_notes ?? 0) : 0;
  return failedNotes ? { text: `${failedNotes} ${failedNotes === 1 ? "note" : "notes"} failed`, failed: true } : null;
}

interface ProjectToolbarProps {
  graph: GraphData;
  search: ConceptSearch;
  onSearch: (search: ConceptSearch) => void;
  onSelectNode: (id: string) => void;
  searchInputRef: Ref<HTMLInputElement>;
  fitButtonRef: Ref<HTMLButtonElement>;
  onFit: () => void;
  exportStatus: ExportStatus | null;
  exportLoading: boolean;
  onExport: () => void;
  onDownload: () => void;
}

export function ProjectToolbar({
  graph,
  search,
  onSearch,
  onSelectNode,
  searchInputRef,
  fitButtonRef,
  onFit,
  exportStatus,
  exportLoading,
  onExport,
  onDownload,
}: ProjectToolbarProps) {
  const label = vaultLabel(exportStatus);
  const status = vaultStatus(exportStatus);

  return (
    <div className="@container flex flex-wrap md:flex-nowrap items-center gap-2 min-h-14 px-4 py-2">
      <div className="w-full md:w-[220px] md:min-w-[110px]">
        <SearchBar
          data={graph}
          search={search}
          onSearch={onSearch}
          onSelectNode={onSelectNode}
          inputRef={searchInputRef}
        />
      </div>
      <span className="pl-1 shrink-0 md:@max-[400px]:hidden text-muted-foreground whitespace-nowrap">
        {graph.nodes.length} {graph.nodes.length === 1 ? "concept" : "concepts"}
      </span>

      {/* takes the free space, so the buttons stay at the right; on a phone a status gets its own row */}
      <div
        className={`flex-1 min-w-0 flex justify-end ${status ? "max-md:order-last max-md:basis-full max-md:justify-start" : ""}`}
      >
        {status && (
          <span
            className={`truncate ${status.failed ? "text-destructive" : "text-muted-foreground"}`}
            title={exportStatus?.message}
          >
            {status.text}
          </span>
        )}
      </div>

      <button
        ref={fitButtonRef}
        onClick={onFit}
        aria-label="Show the whole graph"
        title="Show the whole graph"
        className="flex items-center justify-center w-[30px] h-[30px] shrink-0 max-md:ml-auto rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      >
        <IconMaximize className="w-4 h-4" stroke={1.75} />
      </button>

      <button
        onClick={onExport}
        disabled={exportLoading && (!exportStatus || exportStatus.status === "pending")}
        aria-label={label}
        className={`${BAR_BUTTON} ${ICON_ONLY} ${exportLoading || exportStatus?.status === "generating" ? "animate-pulse" : ""}`}
        title={
          exportStatus?.status === "generating" ? "Click to force retry if stuck" : "Export this graph to Obsidian"
        }
      >
        <ObsidianLogo className="w-4 h-4 text-obsidian" />
        <span className="max-[359px]:hidden md:@max-[630px]:hidden">{label}</span>
      </button>

      {exportStatus?.download_url && (
        <button
          onClick={onDownload}
          disabled={exportLoading || exportStatus?.status === "generating"}
          aria-label="Download"
          title="Download the vault"
          className={`${BAR_BUTTON} ${ICON_ONLY} max-md:px-0 max-md:w-[30px] disabled:text-muted-foreground disabled:cursor-not-allowed disabled:hover:bg-transparent`}
        >
          <IconDownload className="w-4 h-4" stroke={1.75} />
          <span className="max-md:hidden md:@max-[630px]:hidden">Download</span>
        </button>
      )}
    </div>
  );
}
