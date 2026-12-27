import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { IconAlertCircle, IconCircleCheck, IconDots, IconLoader2, IconSearch } from "@tabler/icons-react";
import type { Project } from "../../hooks/useProjectList";
import { sentenceCase } from "../../sentenceCase";

const ROW =
  "relative grid grid-cols-[16px_minmax(0,1fr)_70px_30px] sm:grid-cols-[16px_minmax(0,1fr)_90px_130px_70px_30px] items-center gap-x-3.5 px-2 text-muted-foreground tabular-nums";

const STEP_NAMES: Record<string, string> = {
  reading_pdf: "reading the PDF",
  finding_concepts: "finding concepts",
  linking_concepts: "linking concepts",
};

function progressLine(p: Project): string {
  if (p.status === "uploading") return "Uploading";
  // the only message the server sends says the job is waiting on a retry, so the step isn't moving
  if (p.message) return sentenceCase(p.message);
  const step = p.step;
  if (!step) return "Processing";
  const name = STEP_NAMES[step.name];
  let line = `Step ${step.number} of ${step.of}${name ? `: ${name}` : ""}`;
  if (step.parts_done != null && step.parts_total) {
    // parts_done counts finished parts, so the one being worked on is the next
    line += `, part ${Math.min(step.parts_done + 1, step.parts_total)} of ${step.parts_total}`;
  }
  return line;
}

function vaultLabel(vault: Project["vault"]): string {
  if (!vault) return "";
  if (vault.state === "ready" && vault.failed_notes > 0) {
    return `${vault.failed_notes} ${vault.failed_notes === 1 ? "note" : "notes"} failed`;
  }
  return { ready: "Ready", exporting: "Exporting", failed: "Failed", not_exported: "Not exported" }[vault.state] ?? "";
}

function addedLabel(createdAt: string): string {
  const added = new Date(createdAt);
  if (added.toDateString() === new Date().toDateString()) return "Today";
  return added.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

interface ListStatusProps {
  slow: boolean;
  loadFailed: boolean;
  retrying: boolean;
  retry: () => void;
}

export function ListStatus({ slow, loadFailed, retrying, retry }: ListStatusProps) {
  // checked first, so the button keeps keyboard focus during a retry
  if (loadFailed) {
    return (
      <div className="flex items-center gap-3 px-2 py-2 text-muted-foreground">
        <span role="alert">Couldn't load your projects.</span>
        <button onClick={retry} className="font-medium text-foreground underline underline-offset-[3px]">
          {retrying ? "Trying..." : "Try again"}
        </button>
      </div>
    );
  }
  if (slow) {
    return (
      <p role="status" className="px-2 py-2 text-muted-foreground">
        Waking the server, this can take a few seconds.
      </p>
    );
  }
  return null;
}

interface ProjectListProps extends ListStatusProps {
  rows: Project[];
  // no reply yet, so gray rows stand in
  loading: boolean;
  canUpload: boolean;
  onReplace: (id: string) => void;
  // resolves to what went wrong, or null once the project is gone
  onDelete: (id: string) => Promise<string | null>;
}

export function ProjectList({ rows, loading, canUpload, onReplace, onDelete, ...status }: ProjectListProps) {
  const [query, setQuery] = useState("");
  // one value for the whole list, so only one menu or confirmation is open at a time
  const [open, setOpen] = useState<{ id: string; kind: "menu" | "confirm" } | null>(null);
  const [deleteError, setDeleteError] = useState<{ id: string; reason: string } | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const moreButtons = useRef(new Map<string, HTMLButtonElement>());
  const menuId = open?.kind === "menu" ? open.id : null;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        searchInput.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (!menuId) return;
    const closeOutside = (e: PointerEvent) => {
      if (!(e.target as Element).closest("[data-row-menu]")) setOpen(null);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [menuId]);

  const closeTo = (id: string) => {
    setOpen(null);
    moreButtons.current.get(id)?.focus();
  };

  const confirmDelete = async (id: string) => {
    // closed first, so a double click can't send a second delete
    closeTo(id);
    setDeleteError(null);
    const reason = await onDelete(id);
    if (reason) setDeleteError({ id, reason });
    // the row is gone, and scrolling to the search field would jump a long list to the top
    else searchInput.current?.focus({ preventScroll: true });
  };

  const visible = rows.filter((p) => p.title.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    // leaves room for the last row's menu above the footer
    <section className="pb-7">
      <div className="mb-3 flex items-center justify-between gap-4">
        <h2 className="text-[15px] font-semibold">Projects</h2>
        <label className="flex h-[30px] w-[220px] min-w-0 items-center gap-2 rounded-md border border-border bg-card px-2.5 text-muted-foreground focus-within:border-primary">
          <IconSearch className="h-4 w-4 shrink-0" stroke={1.75} />
          <input
            ref={searchInput}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects"
            aria-label="Search projects"
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
      </div>

      <div aria-hidden="true" className={`${ROW} min-h-8`}>
        <span />
        <span>Name</span>
        <span className="max-sm:hidden">Concepts</span>
        <span className="max-sm:hidden">Vault</span>
        <span className="text-right">Added</span>
        <span />
      </div>

      <ListStatus {...status} />

      {loading &&
        ["w-1/3", "w-1/2", "w-1/4"].map((width) => (
          <div key={width} className={`${ROW} min-h-11 border-t border-border`}>
            <span />
            <span className={`h-3 rounded bg-muted ${width}`} />
          </div>
        ))}

      {rows.length > 0 && visible.length === 0 && (
        <p className="border-t border-border px-2 py-3 text-muted-foreground">No projects match.</p>
      )}

      {visible.map((p) => {
        const complete = p.status === "complete";
        const failed = p.status === "failed";
        return (
          <div
            key={p.id}
            className={`${ROW} min-h-11 border-t border-border py-1.5 ${complete ? "hover:bg-muted" : ""}`}
          >
            {complete ? (
              <IconCircleCheck className="h-4 w-4" stroke={1.75} />
            ) : failed ? (
              <IconAlertCircle className="h-4 w-4 text-destructive" stroke={1.75} />
            ) : (
              <IconLoader2 className="h-4 w-4 animate-spin text-primary" stroke={1.75} />
            )}

            <div className="min-w-0">
              <h3 className="truncate font-medium text-foreground">
                {complete ? (
                  // the ::after covers the row, so other controls in the row need `relative` to stay clickable
                  <Link
                    to={`/${p.id}`}
                    className="outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                  >
                    {p.title}
                  </Link>
                ) : (
                  p.title
                )}
              </h3>
              {failed && (
                <p className="text-destructive">
                  {sentenceCase(p.error ?? "processing failed. please try again.")}{" "}
                  <button
                    onClick={() => onReplace(p.id)}
                    disabled={!canUpload}
                    className="font-medium text-foreground underline underline-offset-[3px] disabled:cursor-not-allowed disabled:text-muted-foreground disabled:no-underline"
                  >
                    Choose another PDF
                  </button>
                </p>
              )}
              {!complete && !failed && <p className="text-primary">{progressLine(p)}</p>}
              {deleteError?.id === p.id && (
                <p role="alert" className="text-destructive">
                  {deleteError.reason}
                </p>
              )}
            </div>

            <span className="max-sm:hidden">
              {complete && p.concept_count != null && (
                <>
                  {p.concept_count}
                  <span className="sr-only"> concepts</span>
                </>
              )}
            </span>
            <span className="max-sm:hidden">
              {complete && p.vault && (
                <>
                  <span className="sr-only">Vault: </span>
                  {vaultLabel(p.vault)}
                </>
              )}
            </span>
            <span className="text-right">{addedLabel(p.created_at)}</span>

            {complete || failed ? (
              <div data-row-menu className="relative">
                <button
                  ref={(button) => {
                    if (button) moreButtons.current.set(p.id, button);
                    else moreButtons.current.delete(p.id);
                  }}
                  onClick={() => setOpen(menuId === p.id ? null : { id: p.id, kind: "menu" })}
                  aria-label={`More for ${p.title}`}
                  aria-haspopup="menu"
                  aria-expanded={menuId === p.id}
                  title="More"
                  className="flex h-[30px] w-[30px] items-center justify-center rounded-md transition-colors hover:bg-border hover:text-foreground"
                >
                  <IconDots className="h-4 w-4" stroke={1.75} />
                </button>
                {menuId === p.id && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full z-10 mt-1 min-w-[120px] rounded-md border border-border bg-card p-1"
                    onKeyDown={(e) => {
                      if (e.key === "Escape") closeTo(p.id);
                      // tab moves on by itself, the menu only has to close
                      if (e.key === "Tab") setOpen(null);
                      if (e.key === "ArrowDown" || e.key === "ArrowUp") e.preventDefault();
                    }}
                  >
                    <button
                      role="menuitem"
                      autoFocus
                      onClick={() => setOpen({ id: p.id, kind: "confirm" })}
                      className="w-full rounded px-2.5 py-1.5 text-left text-foreground hover:bg-muted focus-visible:bg-muted"
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <span />
            )}

            {open?.kind === "confirm" && open.id === p.id && (
              <div
                role="group"
                aria-label={`Delete ${p.title} forever?`}
                className="absolute inset-0 z-10 flex items-center justify-end gap-4 bg-card px-3"
                onKeyDown={(e) => {
                  if (e.key === "Escape") closeTo(p.id);
                }}
                // Safari doesn't focus a clicked button, and the blur would close this before the click lands
                onMouseDown={(e) => e.preventDefault()}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) setOpen(null);
                }}
              >
                <span className="text-muted-foreground">Delete forever?</span>
                <button
                  autoFocus
                  onClick={() => closeTo(p.id)}
                  className="rounded-md px-2 py-1 font-medium text-muted-foreground hover:text-foreground"
                >
                  Cancel
                </button>
                <button
                  onClick={() => confirmDelete(p.id)}
                  className="rounded-md bg-destructive px-2.5 py-1 font-medium text-background"
                >
                  Delete
                </button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
