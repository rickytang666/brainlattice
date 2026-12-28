import { useEffect, useRef } from "react";
import { Command } from "cmdk";
import { IconArrowLeft, IconPencil, IconDownload, IconSearch } from "@tabler/icons-react";
import { ObsidianLogo } from "../Logo";

interface ExportStatus {
  status: string;
  progress: number;
  message: string;
  download_url?: string;
}

const GROUP =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-muted-foreground";
const ITEM =
  "flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer text-foreground aria-selected:bg-muted data-[disabled=true]:cursor-default data-[disabled=true]:text-muted-foreground";

// cmdk's own filter matches scattered letters, so typing "delete" would select the export command
function matchesEveryWord(value: string, search: string): number {
  const words = search.toLowerCase().match(/[a-z]+/g);
  return words?.every((word) => value.includes(word)) ? 1 : 0;
}

interface ProjectCommandPaletteProps {
  open: boolean;
  setOpen: (open: boolean) => void;
  onHome: () => void;
  onRename: () => void;
  onFocusSearch: () => void;
  onExport: () => void;
  onDownload: () => void;
  exportStatus: ExportStatus | null;
  exportLoading: boolean;
}

export function ProjectCommandPalette({
  open,
  setOpen,
  onHome,
  onRename,
  onFocusSearch,
  onExport,
  onDownload,
  exportStatus,
  exportLoading,
}: ProjectCommandPaletteProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const focusedBefore = document.activeElement;
    const timeoutId = setTimeout(() => inputRef.current?.focus(), 50);
    return () => {
      clearTimeout(timeoutId);
      // closing leaves focus on the body; a command that moves focus does it after this
      if (document.activeElement === document.body && focusedBefore instanceof HTMLElement) focusedBefore.focus();
    };
  }, [open]);

  // focus moves when the menu opens or closes, so a held Enter would press whatever gets it next
  useEffect(() => {
    const ignoreHeldEnter = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !e.repeat) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("keydown", ignoreHeldEnter, true);
    return () => document.removeEventListener("keydown", ignoreHeldEnter, true);
  }, []);

  // toggle state of the menu
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen(!open);
      }
      if (e.key === "Escape" && open) {
        e.preventDefault();
        setOpen(false);
      }
    };

    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, [open, setOpen]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      {/* backdrop */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        className="absolute inset-0 h-full w-full bg-[color-mix(in_srgb,var(--background)_88%,transparent)]"
        onClick={() => setOpen(false)}
      />

      {/* command palette */}
      <div className="relative w-full max-w-lg overflow-hidden rounded-lg border border-border bg-card">
        <Command label="Command menu" filter={matchesEveryWord} className="w-full flex flex-col">
          <Command.Input
            ref={inputRef}
            placeholder="Type a command or search..."
            className="w-full h-11 px-3.5 bg-transparent border-b border-border text-foreground placeholder:text-muted-foreground outline-none"
          />
          <Command.List className="max-h-[min(300px,calc(100dvh-80px))] overflow-y-auto p-2">
            <Command.Empty className="px-2 py-3 text-muted-foreground">No commands match.</Command.Empty>

            {/* search only looks at the value, so it needs every word of the visible label */}
            <Command.Group heading="Navigation" className={GROUP}>
              <Command.Item
                onSelect={() => {
                  onHome();
                  setOpen(false);
                }}
                className={ITEM}
                value="back to home dashboard return"
              >
                <IconArrowLeft className="w-4 h-4 text-muted-foreground" />
                <span>Back to home</span>
              </Command.Item>

              <Command.Item
                onSelect={() => {
                  setOpen(false);
                  // slight delay to allow palette to close before focusing another input
                  setTimeout(onFocusSearch, 50);
                }}
                className={ITEM}
                value="find a concept search graph nodes focus"
              >
                <IconSearch className="w-4 h-4 text-muted-foreground" />
                <span>Find a concept</span>
              </Command.Item>
            </Command.Group>

            <Command.Group heading="Project actions" className={`${GROUP} mt-2`}>
              <Command.Item
                onSelect={() => {
                  onRename();
                  setOpen(false);
                }}
                className={ITEM}
                value="rename project edit title"
              >
                <IconPencil className="w-4 h-4 text-muted-foreground" />
                <span>Rename project</span>
              </Command.Item>
            </Command.Group>

            <Command.Group heading="Integrations" className={`${GROUP} mt-2`}>
              <Command.Item
                onSelect={() => {
                  if (!exportLoading && exportStatus?.status !== "generating") {
                    onExport();
                    setOpen(false);
                  }
                }}
                disabled={exportLoading || exportStatus?.status === "generating"}
                className={ITEM}
                value="export to obsidian update updating generating vault sync trigger"
              >
                <ObsidianLogo className="w-4 h-4 text-obsidian" />
                <span>
                  {exportStatus?.status === "generating" || exportStatus?.status === "pending"
                    ? exportStatus?.download_url
                      ? "Updating vault..."
                      : `Generating vault (${exportStatus?.progress || 0}%)`
                    : exportStatus?.status === "complete"
                      ? "Update Obsidian vault"
                      : "Export to Obsidian"}
                </span>
              </Command.Item>

              {exportStatus?.download_url && (
                <Command.Item
                  onSelect={() => {
                    onDownload();
                    setOpen(false);
                  }}
                  className={ITEM}
                  value="download obsidian vault zip save local"
                >
                  <IconDownload className="w-4 h-4 text-muted-foreground" />
                  <span>Download Obsidian vault (.zip)</span>
                </Command.Item>
              )}
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
