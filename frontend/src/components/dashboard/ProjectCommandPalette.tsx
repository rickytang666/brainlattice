import { useEffect, useRef, useState } from "react";
import { Command } from "cmdk";
import { 
  IconArrowLeft, 
  IconPencil, 
  IconDownload, 
  IconSearch
} from "@tabler/icons-react";
import { ObsidianLogo } from "../Logo";

interface ExportStatus {
  status: string;
  progress: number;
  message: string;
  download_url?: string;
}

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
  onExport,
  onDownload,
  exportStatus,
  exportLoading
}: ProjectCommandPaletteProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [searchValue, setSearchValue] = useState("");

  // focus input and clear search when open
  useEffect(() => {
    if (!open) return;
    const timeoutId = setTimeout(() => {
      setSearchValue("");
      inputRef.current?.focus();
    }, 50);
    return () => clearTimeout(timeoutId);
  }, [open]);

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

  return (
    <div className={`fixed inset-0 z-[200] flex items-center justify-center p-4 transition-all duration-300 ${open ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"}`}>
      {/* backdrop */}
      <div 
        className="absolute inset-0 bg-background/50 backdrop-blur-sm"
        onClick={() => setOpen(false)}
      />
      
      {/* command palette */}
      <div className={`relative w-full max-w-lg overflow-hidden rounded-xl border border-border shadow-2xl bg-card transition-all duration-300 ${open ? "translate-y-0 scale-100" : "-translate-y-8 scale-95"}`}>
        <Command label="Command menu" filter={matchesEveryWord} className="w-full flex flex-col">
          <Command.Input 
            ref={inputRef}
            value={searchValue}
            onValueChange={setSearchValue}
            placeholder="Type a command or search..." 
            className="w-full px-4 py-4 text-base bg-transparent border-b border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-0"
          />
          <Command.List className="max-h-[300px] overflow-y-auto p-2 scrollbar-thin">
            <Command.Empty className="p-6 text-center text-sm text-muted-foreground">
              No results found :(
            </Command.Empty>

            {/* search only looks at the value, so it needs every word of the visible label */}
            <Command.Group heading="Navigation" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground">
              <Command.Item 
                onSelect={() => { onHome(); setOpen(false); }}
                className="flex items-center gap-2 px-2 py-2 text-sm rounded-md cursor-pointer text-foreground aria-selected:bg-muted aria-selected:text-foreground transition-colors"
                value="back to home dashboard return"
              >
                <IconArrowLeft className="w-4 h-4 text-muted-foreground" />
                <span>Back to home</span>
              </Command.Item>
              
              <Command.Item 
                onSelect={() => { 
                  setOpen(false); 
                  // slight delay to allow palette to close before focusing another input
                  setTimeout(() => {
                    const searchInput = document.querySelector('input[placeholder="Search graph..."]') as HTMLInputElement;
                    searchInput?.focus();
                  }, 50);
                }}
                className="flex items-center gap-2 px-2 py-2 text-sm rounded-md cursor-pointer text-foreground aria-selected:bg-muted aria-selected:text-foreground transition-colors"
                value="search graph nodes find focus"
              >
                <IconSearch className="w-4 h-4 text-muted-foreground" />
                <span>Search graph nodes</span>
              </Command.Item>
            </Command.Group>

            <Command.Group heading="Project actions" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground mt-2">
              <Command.Item 
                onSelect={() => { onRename(); setOpen(false); }}
                className="flex items-center gap-2 px-2 py-2 text-sm rounded-md cursor-pointer text-foreground aria-selected:bg-muted aria-selected:text-foreground transition-colors"
                value="rename project edit title"
              >
                <IconPencil className="w-4 h-4 text-muted-foreground" />
                <span>Rename project</span>
              </Command.Item>
            </Command.Group>

            <Command.Group heading="Integrations" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground mt-2">
              <Command.Item 
                onSelect={() => { 
                  if (!exportLoading && exportStatus?.status !== "generating") {
                    onExport(); 
                    setOpen(false); 
                  }
                }}
                disabled={exportLoading || exportStatus?.status === "generating"}
                className={`flex items-center gap-2 px-2 py-2 text-sm rounded-md cursor-pointer transition-colors ${
                  exportLoading || exportStatus?.status === "generating" 
                  ? "opacity-50 pointer-events-none text-muted-foreground" 
                  : "text-foreground aria-selected:bg-muted aria-selected:text-foreground"
                }`}
                value="export to obsidian update updating generating vault sync trigger"
              >
                <ObsidianLogo className="w-4 h-4 text-obsidian" />
                <span>
                 {(exportStatus?.status === "generating" || exportStatus?.status === "pending")
                    ? (exportStatus?.download_url ? "Updating vault..." : `Generating vault (${exportStatus?.progress || 0}%)`)
                    : exportStatus?.status === "complete"
                      ? "Update Obsidian vault"
                      : "Export to Obsidian"}
                </span>
                
              </Command.Item>

              {exportStatus?.download_url && (
                <Command.Item 
                  onSelect={() => { onDownload(); setOpen(false); }}
                  className="flex items-center gap-2 px-2 py-2 text-sm rounded-md cursor-pointer text-foreground aria-selected:bg-muted aria-selected:text-foreground transition-colors"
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
