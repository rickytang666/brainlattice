import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";

interface ProjectCrumbProps {
  title: string;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  onRename: (title: string) => void;
}

function RenameField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  // Enter and Escape remove the field, and the blur that follows must not save again
  const done = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };

  return (
    <input
      ref={inputRef}
      type="text"
      defaultValue={title}
      aria-label="Project title"
      className="min-w-0 flex-1 sm:flex-none sm:w-80 h-[30px] px-2 -mx-2 bg-card border border-primary rounded-md text-foreground font-[550] outline-none"
      onFocus={(e) => e.target.select()}
      onBlur={(e) => finish(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        // otherwise the same key press reaches the name button, which gets focus next, and reopens the field
        e.preventDefault();
        finish(e.key === "Enter" ? e.currentTarget.value : null);
      }}
    />
  );
}

export function ProjectCrumb({ title, editing, onEditingChange, onRename }: ProjectCrumbProps) {
  const nameRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);

  // back on the name after the field closes, unless the click that closed it took focus elsewhere
  useEffect(() => {
    if (wasEditing.current && !editing && document.activeElement === document.body) nameRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  return (
    <div data-crumb className="flex items-center gap-2 min-w-0 flex-1 text-muted-foreground">
      {/* a phone has no room for these, and the logo goes home too */}
      <Link to="/" className="max-sm:hidden hover:text-foreground">
        Projects
      </Link>
      <span aria-hidden className="max-sm:hidden">/</span>
      {editing ? (
        <RenameField
          title={title}
          onDone={(next) => {
            onEditingChange(false);
            if (next !== null) onRename(next);
          }}
        />
      ) : (
        <button
          ref={nameRef}
          onClick={() => onEditingChange(true)}
          title="Rename project"
          aria-label={`Rename project, ${title}`}
          className="min-w-0 truncate rounded-md px-2 -mx-2 h-[30px] text-foreground font-[550] hover:bg-muted"
        >
          {title}
        </button>
      )}
    </div>
  );
}
