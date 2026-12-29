import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { IconAlertCircle, IconCircleCheck, IconDots, IconLoader2, IconSearch } from "@tabler/icons-react";
import type { Project } from "../../hooks/useProjectList";
import { ErrorMessage, LoadingMessage } from "../Message";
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

interface SelectAllProps {
  checked: boolean;
  partly: boolean;
  disabled: boolean;
  onChange: () => void;
}

function SelectAll({ checked, partly, disabled, onChange }: SelectAllProps) {
  return (
    <input
      type="checkbox"
      ref={(box) => {
        // the half-checked look has no HTML attribute
        if (box) box.indeterminate = partly;
      }}
      checked={checked}
      disabled={disabled}
      onChange={onChange}
      aria-label="Select all"
      className="h-4 w-4 accent-primary"
    />
  );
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
      <ErrorMessage className="px-2 py-2" action={retrying ? "Trying..." : "Try again"} onAction={retry}>
        Couldn't load your projects.
      </ErrorMessage>
    );
  }
  if (slow) {
    return <LoadingMessage className="px-2 py-2">Waking the server, this can take a few seconds.</LoadingMessage>;
  }
  return null;
}

interface SelectionBarProps {
  count: number;
  total: number;
  confirming: boolean;
  setConfirming: (confirming: boolean) => void;
  onToggleAll: () => void;
  onDelete: () => void;
}

function SelectionBar({ count, total, confirming, setConfirming, onToggleAll, onDelete }: SelectionBarProps) {
  return (
    <div className="flex min-h-8 items-center gap-3.5 px-2 text-muted-foreground tabular-nums">
      <SelectAll
        checked={count > 0 && count === total}
        partly={count > 0 && count < total}
        disabled={total === 0}
        onChange={onToggleAll}
      />
      <span aria-live="polite">
        {confirming ? `Delete ${count} forever?` : count > 0 ? `${count} selected` : "Select all"}
      </span>
      {count > 0 && !confirming && (
        <button
          onClick={() => setConfirming(true)}
          className="rounded-md px-2 py-1 font-medium text-destructive hover:bg-muted"
        >
          Delete
        </button>
      )}
      {/* at the other end of the bar, so a double click on Delete can't confirm it */}
      {confirming && (
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <button
            autoFocus
            onClick={() => setConfirming(false)}
            className="rounded-md px-2 py-1 font-medium text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
          <button onClick={onDelete} className="rounded-md bg-destructive px-2.5 py-1 font-medium text-background">
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

interface RowIconProps {
  project: Project;
  isDeleting: boolean;
  // null when the row can't be selected
  picked: boolean | null;
  onToggle: () => void;
}

function RowIcon({ project, isDeleting, picked, onToggle }: RowIconProps) {
  if (isDeleting) return <IconLoader2 className="h-4 w-4 animate-spin" stroke={1.75} />;
  if (picked !== null) {
    return (
      // the ::after covers the row, so a click anywhere on it selects the project
      <label className="flex after:absolute after:inset-0 after:cursor-pointer">
        <input
          type="checkbox"
          checked={picked}
          onChange={onToggle}
          aria-label={project.title}
          className="h-4 w-4 accent-primary"
        />
      </label>
    );
  }
  if (project.status === "complete") return <IconCircleCheck className="h-4 w-4" stroke={1.75} />;
  if (project.status === "failed") return <IconAlertCircle className="h-4 w-4 text-destructive" stroke={1.75} />;
  return <IconLoader2 className="h-4 w-4 animate-spin text-primary" stroke={1.75} />;
}

interface RowDetailsProps {
  project: Project;
  // selecting or deleting, so the row can't be opened or replaced
  locked: boolean;
  canReplace: boolean;
  onReplace: () => void;
  deleteError: string | undefined;
}

function RowDetails({ project, locked, canReplace, onReplace, deleteError }: RowDetailsProps) {
  const complete = project.status === "complete";
  const failed = project.status === "failed";
  return (
    <div className="min-w-0">
      <h3 className="truncate font-medium text-foreground">
        {complete && !locked ? (
          // the ::after covers the row, so other controls in the row need `relative` to stay clickable
          <Link
            to={`/${project.id}`}
            className="outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          >
            {project.title}
          </Link>
        ) : (
          project.title
        )}
      </h3>
      {failed && (
        <p className="text-destructive">
          {sentenceCase(project.error ?? "processing failed. please try again.")}{" "}
          <button
            onClick={onReplace}
            disabled={!canReplace || locked}
            className="font-medium text-foreground underline underline-offset-[3px] disabled:cursor-not-allowed disabled:text-muted-foreground disabled:no-underline"
          >
            Choose another PDF
          </button>
        </p>
      )}
      {complete && !!project.failed_parts && (
        <p>
          {project.failed_parts} of {project.total_parts} parts couldn't be read. Upload the PDF again to retry.
        </p>
      )}
      {!complete && !failed && <p className="text-primary">{progressLine(project)}</p>}
      {deleteError && <ErrorMessage>{deleteError}</ErrorMessage>}
    </div>
  );
}

interface RowMenuProps {
  title: string;
  isOpen: boolean;
  isDeleting: boolean;
  buttonRef: (button: HTMLButtonElement | null) => void;
  onToggle: () => void;
  onEscape: () => void;
  onLeave: () => void;
  onDelete: () => void;
}

function RowMenu({ title, isOpen, isDeleting, buttonRef, onToggle, onEscape, onLeave, onDelete }: RowMenuProps) {
  return (
    <div data-row-menu className="relative">
      <button
        ref={buttonRef}
        onClick={() => !isDeleting && onToggle()}
        // not `disabled`, which would drop keyboard focus while the delete runs
        aria-disabled={isDeleting}
        aria-label={`More for ${title}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title="More"
        className="flex h-[30px] w-[30px] items-center justify-center rounded-md transition-colors hover:bg-border hover:text-foreground aria-disabled:pointer-events-none"
      >
        <IconDots className="h-4 w-4" stroke={1.75} />
      </button>
      {isOpen && (
        <div
          role="menu"
          className="absolute right-0 top-full z-10 mt-1 min-w-[120px] rounded-md border border-border bg-card p-1"
          onKeyDown={(e) => {
            if (e.key === "Escape") onEscape();
            // tab moves on by itself, the menu only has to close
            if (e.key === "Tab") onLeave();
            if (e.key === "ArrowDown" || e.key === "ArrowUp") e.preventDefault();
          }}
        >
          <button
            role="menuitem"
            autoFocus
            onClick={onDelete}
            className="w-full rounded px-2.5 py-1.5 text-left text-foreground hover:bg-muted focus-visible:bg-muted"
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

interface RowConfirmProps {
  title: string;
  isOpen: boolean;
  onCancel: () => void;
  onLeave: () => void;
  onDelete: () => void;
}

function RowConfirm({ title, isOpen, onCancel, onLeave, onDelete }: RowConfirmProps) {
  return (
    isOpen && (
      <div
        role="group"
        aria-label={`Delete ${title} forever?`}
        className="absolute inset-0 z-10 flex items-center justify-end gap-4 bg-card px-3"
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
        }}
        // Safari doesn't focus a clicked button, and the blur would close this before the click lands
        onMouseDown={(e) => e.preventDefault()}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) onLeave();
        }}
      >
        <span className="text-muted-foreground">Delete forever?</span>
        <button
          autoFocus
          onClick={onCancel}
          className="rounded-md px-2 py-1 font-medium text-muted-foreground hover:text-foreground"
        >
          Cancel
        </button>
        <button onClick={onDelete} className="rounded-md bg-destructive px-2.5 py-1 font-medium text-background">
          Delete
        </button>
      </div>
    )
  );
}

interface ProjectListProps extends ListStatusProps {
  rows: Project[];
  // no reply yet, so gray rows stand in
  loading: boolean;
  // saved rows shown before the reply: they can be opened, not deleted or replaced
  stale: boolean;
  canUpload: boolean;
  onReplace: (id: string) => void;
  deleting: ReadonlySet<string>;
  // what went wrong, by project id
  deleteErrors: Record<string, string>;
  // resolves to whether every project is gone
  onDelete: (ids: string[]) => Promise<boolean>;
}

export function ProjectList({
  rows,
  loading,
  stale,
  canUpload,
  onReplace,
  deleting,
  deleteErrors,
  onDelete,
  ...status
}: ProjectListProps) {
  const [query, setQuery] = useState("");
  // one value for the whole list, so only one menu or confirmation is open at a time
  const [open, setOpen] = useState<{ id: string; kind: "menu" | "confirm" } | null>(null);
  // null outside select mode
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [confirmingSelected, setConfirmingSelected] = useState(false);
  const selectButton = useRef<HTMLButtonElement>(null);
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
    const deleted = await onDelete([id]);
    // the row takes the focus with it, and scrolling to the search field would jump a long list to the top
    if (deleted && document.activeElement === moreButtons.current.get(id)) {
      searchInput.current?.focus({ preventScroll: true });
    }
  };

  const canDelete = (p: Project) => (p.status === "complete" || p.status === "failed") && !stale && !deleting.has(p.id);
  const visible = rows.filter((p) => p.title.toLowerCase().includes(query.trim().toLowerCase()));
  const selectable = visible.filter(canDelete);
  // a selected row hidden by the search isn't counted or deleted, so nothing unseen is removed
  const chosen = selectable.filter((p) => selected?.has(p.id)).map((p) => p.id);

  const stopSelecting = () => {
    setSelected(null);
    setConfirmingSelected(false);
    selectButton.current?.focus();
  };

  const changeSelection = (ids: string[]) => {
    setSelected(new Set(ids));
    setConfirmingSelected(false);
  };

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    changeSelection([...next]);
  };

  const deleteChosen = () => {
    stopSelecting();
    onDelete(chosen);
  };

  return (
    // leaves room for the last row's menu above the footer
    <section
      className="pb-7"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !selected) return;
        if (confirmingSelected) setConfirmingSelected(false);
        else stopSelecting();
      }}
    >
      <div className="mb-3 flex items-center gap-2">
        <h2 className="mr-auto text-[15px] font-semibold">Projects</h2>
        {(selected || selectable.length > 1) && (
          <button
            ref={selectButton}
            onClick={() => (selected ? stopSelecting() : changeSelection([]))}
            className="h-[30px] shrink-0 rounded-md px-3 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {selected ? "Cancel" : "Select"}
          </button>
        )}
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

      {selected ? (
        <SelectionBar
          count={chosen.length}
          total={selectable.length}
          confirming={confirmingSelected}
          setConfirming={setConfirmingSelected}
          onToggleAll={() => changeSelection(chosen.length === selectable.length ? [] : selectable.map((p) => p.id))}
          onDelete={deleteChosen}
        />
      ) : (
        <div aria-hidden="true" className={`${ROW} min-h-8`}>
          <span />
          <span>Name</span>
          <span className="max-sm:hidden">Concepts</span>
          <span className="max-sm:hidden">Vault</span>
          <span className="text-right">Added</span>
          <span />
        </div>
      )}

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
        const isDeleting = deleting.has(p.id);
        const picked = selected && canDelete(p) ? selected.has(p.id) : null;
        const hover = complete || picked !== null ? "hover:bg-muted" : "";
        return (
          <div
            key={p.id}
            className={`${ROW} min-h-11 border-t border-border py-1.5 ${isDeleting ? "opacity-60" : hover}`}
          >
            <RowIcon project={p} isDeleting={isDeleting} picked={picked} onToggle={() => toggle(p.id)} />
            <RowDetails
              project={p}
              locked={isDeleting || selected !== null}
              canReplace={canUpload && !stale}
              onReplace={() => onReplace(p.id)}
              deleteError={deleteErrors[p.id]}
            />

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
            <span className="text-right">{isDeleting ? "Deleting" : addedLabel(p.created_at)}</span>

            {(complete || p.status === "failed") && !stale && !selected ? (
              <RowMenu
                title={p.title}
                isOpen={menuId === p.id}
                isDeleting={isDeleting}
                buttonRef={(button) => {
                  if (button) moreButtons.current.set(p.id, button);
                  else moreButtons.current.delete(p.id);
                }}
                onToggle={() => setOpen(menuId === p.id ? null : { id: p.id, kind: "menu" })}
                onEscape={() => closeTo(p.id)}
                onLeave={() => setOpen(null)}
                onDelete={() => setOpen({ id: p.id, kind: "confirm" })}
              />
            ) : (
              <span />
            )}

            <RowConfirm
              title={p.title}
              isOpen={open?.kind === "confirm" && open.id === p.id}
              onCancel={() => closeTo(p.id)}
              onLeave={() => setOpen(null)}
              onDelete={() => confirmDelete(p.id)}
            />
          </div>
        );
      })}
    </section>
  );
}
