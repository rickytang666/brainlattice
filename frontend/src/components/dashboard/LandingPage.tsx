import { useEffect, useRef, useState } from "react";
import { ErrorMessage } from "../Message";
import { Link } from "react-router-dom";
import { IconFileUpload, IconLoader2 } from "@tabler/icons-react";
import { API_BASE, apiFetch, apiFetchWithLLMKey, peekSessionId } from "../../config";
import { homeView, readHint } from "../../homeView";
import { useFileDrop } from "../../hooks/useFileDrop";
import { useProjectList, type Project } from "../../hooks/useProjectList";
import { sentenceCase } from "../../sentenceCase";
import { ObsidianLogo } from "../Logo";
import { CliCommand } from "./CliCommand";
import { HomePicture } from "./HomePicture";
import { ListStatus, ProjectList } from "./ProjectList";

const MAX_PDF_BYTES = 25 * 1024 * 1024;
const KEPT_FAILED_PROJECT =
  "Your new upload started, but the failed project wasn't removed. You can delete it from its menu.";
// each delete holds a database connection while its files are removed
const DELETES_AT_ONCE = 3;
const REPORT_RETRY_MS = 5000;
// by then the server marks the project as failed by itself
const SERVER_GIVES_UP_MS = 10 * 60 * 1000;
// longer than the key check the server runs before it starts processing
const LATE_START_MS = 8000;
const EXAMPLE_LINK = "text-foreground underline decoration-logo underline-offset-4";

// an error whose message is written for the user, unlike a failed fetch
class UploadError extends Error {}

async function failureReason(res: Response, fallback: string): Promise<string> {
  const data = await res.json().catch(() => null);
  // validation errors carry a list instead of a message
  return typeof data?.detail === "string" ? sentenceCase(data.detail) : fallback;
}

async function uploadError(res: Response): Promise<UploadError> {
  return new UploadError(await failureReason(res, "Couldn't upload the PDF. Try again in a moment."));
}

function rejection(files: File[]): string | null {
  if (files.length !== 1) return "Drop one PDF at a time.";
  const [file] = files;
  // some systems report no type, and a folder has neither
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) return "That file isn't a PDF.";
  if (file.size > MAX_PDF_BYTES) return "That PDF is over 25 MB. Split it and upload the parts.";
  return null;
}

// resolves once processing has started; onProject reports the row the server made for it
async function sendPdf(file: File, userId: string | null | undefined, onProject: (id: string) => void) {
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
  onProject(project_id);

  // a plain fetch, since this goes to storage, which must not see the login or the API key
  const uploadRes = await fetch(upload_url, {
    method: "PUT",
    // the upload url is signed for this type, and some systems report none for a PDF
    headers: { "Content-Type": "application/pdf" },
    body: file,
  });
  if (!uploadRes.ok) throw new Error("failed to upload file to processing engine");

  const res = await apiFetchWithLLMKey(
    `${API_BASE}/ingest/finalize-upload`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id, s3_key, filename: file.name }),
    },
    userId,
  );
  if (!res.ok) throw await uploadError(res);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// tells the server the file isn't coming; the upload often failed because the connection dropped, so this keeps trying
async function reportFailedUpload(
  projectId: string,
  uploadedAs: string | null | undefined,
  currentUser: () => string | null | undefined,
) {
  const giveUpAt = Date.now() + SERVER_GIVES_UP_MS;
  while (Date.now() < giveUpAt) {
    try {
      const res = await apiFetch(
        `${API_BASE}/ingest/abandon-upload`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ project_id: projectId }),
        },
        currentUser(),
      );
      // after a sign-in the project isn't found until it has moved to the account
      const mayStillMove = res.status === 404 && currentUser() !== uploadedAs;
      if (res.status < 500 && !mayStillMove) return;
    } catch (err) {
      console.error("failed to report the unfinished upload:", err);
    }
    await sleep(REPORT_RETRY_MS);
  }
}

interface PendingUpload {
  id: string | null;
  title: string;
  created_at: string;
}

// the server makes the project row before the file is sent, so the upload must not show as a second row
function withPending(projects: Project[], pending: PendingUpload | null): Project[] {
  if (!pending) return projects;
  if (!projects.some((p) => p.id === pending.id)) {
    return [{ ...pending, id: pending.id ?? "pending", status: "uploading" }, ...projects];
  }
  return projects.map((p) => (p.id === pending.id ? { ...p, status: "uploading" } : p));
}

interface HomeHeroProps {
  isNew: boolean;
  uploading: boolean;
  canUpload: boolean;
  notice: string | null;
  onChoose: () => void;
}

// the same in every view; a new user also gets the picture and the examples
function HomeHero({ isNew, uploading, canUpload, notice, onChoose }: HomeHeroProps) {
  return (
    <div
      className={`flex flex-col items-center text-center ${
        // 122px is the page's top padding plus the footer, so a tall enough window never scrolls
        isNew ? "min-h-[calc(100dvh-122px)] justify-center py-5" : "mb-[52px] pt-7"
      }`}
    >
      <h1
        className={`font-serif text-[34px] font-medium leading-[40px] tracking-[-0.022em] text-balance ${
          isNew ? "md:text-[44px] md:leading-[52px]" : ""
        }`}
      >
        Turn PDFs into living knowledge networks.
      </h1>
      <div className="mt-3 flex items-center gap-[7px] rounded-full border border-border py-1 pl-2.5 pr-[13px] text-[13px] text-muted-foreground">
        <ObsidianLogo className="h-4 w-4 text-obsidian" />
        Native Obsidian vault export
      </div>

      {isNew && <HomePicture />}

      <div
        className={`flex flex-col items-center gap-x-4 gap-y-3 text-muted-foreground sm:flex-row ${isNew ? "" : "mt-6"}`}
      >
        <button
          onClick={onChoose}
          disabled={!canUpload}
          className="flex h-[42px] items-center gap-[7px] whitespace-nowrap rounded-lg bg-primary pl-4 pr-5 text-[15px] font-medium text-primary-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--primary)_88%,var(--foreground))] disabled:cursor-not-allowed"
        >
          {uploading ? (
            <IconLoader2 className="h-[18px] w-[18px] animate-spin" stroke={1.75} />
          ) : (
            <IconFileUpload className="h-[18px] w-[18px]" stroke={1.75} />
          )}
          {uploading ? "Uploading" : "Choose a PDF"}
        </button>
        <span>or drop one anywhere, up to 25 MB</span>
      </div>
      {notice && <ErrorMessage className="mt-3 max-w-[520px]">{notice}</ErrorMessage>}

      {isNew && (
        <p className="mt-[22px] text-muted-foreground">
          Try it with{" "}
          <Link to="/examples/calculus" className={EXAMPLE_LINK}>
            calculus
          </Link>{" "}
          or{" "}
          <Link to="/examples/linear-algebra" className={EXAMPLE_LINK}>
            linear algebra
          </Link>
        </p>
      )}
      <CliCommand className={isNew ? "mt-3.5" : "mt-4"} />
    </div>
  );
}

// owns the one upload that can run at a time, and the only code path that removes a project
function usePdfUpload(
  { userId, isLoaded, refresh, removeProject }: ReturnType<typeof useProjectList>,
  pending: PendingUpload | null,
  setPending: (pending: PendingUpload | null) => void,
) {
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  const [deleteErrors, setDeleteErrors] = useState<Record<string, string>>({});

  // the user can sign in while an upload runs, and its failure must then be handled as the account
  const latest = useRef({ userId, refresh });
  useEffect(() => {
    latest.current = { userId, refresh };
  }, [userId, refresh]);

  const failUpload = async (id: string) => {
    await reportFailedUpload(id, userId, () => latest.current.userId);
    await latest.current.refresh();
    // when only the server's reply was lost, processing can still start after the project showed as failed
    await sleep(LATE_START_MS);
    await latest.current.refresh();
  };

  // returns what went wrong, or null once the project is gone
  const deleteProject = async (id: string): Promise<string | null> => {
    try {
      const res = await apiFetch(`${API_BASE}/project/${id}`, { method: "DELETE" }, userId);
      if (!res.ok && res.status !== 404)
        return await failureReason(res, "Couldn't delete the project. Try again in a moment.");
      removeProject(id);
      return null;
    } catch (err) {
      console.error("failed to delete project:", err);
      return "Couldn't reach the server. Refresh to see whether the project was deleted.";
    }
  };

  // returns whether every project is gone
  const deleteProjects = async (ids: string[]): Promise<boolean> => {
    setDeleteErrors({});
    // all marked at once, so one that is still waiting its turn can't be opened or deleted again
    setDeleting((current) => new Set([...current, ...ids]));
    const waiting = [...ids];
    let allDeleted = true;
    const deleteNext = async () => {
      for (let id = waiting.shift(); id; id = waiting.shift()) {
        const done = id;
        const reason = await deleteProject(done);
        if (reason) {
          allDeleted = false;
          setDeleteErrors((errors) => ({ ...errors, [done]: reason }));
        }
        setDeleting((current) => new Set([...current].filter((other) => other !== done)));
      }
    };
    await Promise.all(Array.from({ length: DELETES_AT_ONCE }, deleteNext));
    return allDeleted;
  };

  // replaces a failed project only when a list fetched after the new upload started still says it failed
  const upload = async (files: File[], replaces: string | null = null) => {
    if (!isLoaded) return setNotice("Still loading. Try again in a moment.");
    if (pending) return setNotice("Wait for the current upload to start.");
    const problem = rejection(files);
    if (problem) return setNotice(problem);

    const [file] = files;
    const row = { id: null, title: file.name, created_at: new Date().toISOString() };
    setNotice(null);
    setPending(row);
    let projectId: string | null = null;
    try {
      await sendPdf(file, userId, (id) => {
        projectId = id;
        setPending({ ...row, id });
      });
    } catch (err) {
      console.error("failed to upload PDF:", err);
      setNotice(
        err instanceof UploadError ? err.message : "Couldn't reach the server. Check your connection and try again.",
      );
      setPending(null);
      if (projectId) failUpload(projectId);
      return;
    }
    const fresh = await refresh();
    setPending(null);
    // a drop made while this upload was starting left its message behind
    setNotice(null);
    if (!replaces) return;
    const stillFailed = fresh?.find((p) => p.id === replaces)?.status === "failed";
    if (fresh && !stillFailed) return;
    if (!fresh || !(await deleteProjects([replaces]))) setNotice(KEPT_FAILED_PROJECT);
  };

  return { notice, upload, deleting, deleteErrors, deleteProjects };
}

export default function LandingPage() {
  const [pending, setPending] = useState<PendingUpload | null>(null);
  const list = useProjectList(pending !== null);
  const { userId, isLoaded, projects, stale, status } = list;
  const { notice, upload, deleting, deleteErrors, deleteProjects } = usePdfUpload(list, pending, setPending);
  const [sessionIdAtOpen] = useState(peekSessionId);
  const fileInput = useRef<HTMLInputElement>(null);
  // the failed project the open file picker is for; only the input's change handler reads it
  const replaceId = useRef<string | null>(null);

  const canUpload = isLoaded && !pending;
  const rows = withPending(projects ?? [], pending);
  const view = homeView({
    clerkLoaded: isLoaded,
    userId,
    sessionId: sessionIdAtOpen,
    hint: readHint(),
    count: projects || pending ? rows.length : null,
  });

  const { dragging, stopDragging } = useFileDrop((files) => upload(files), canUpload);

  const openPicker = (replaces: string | null) => {
    replaceId.current = replaces;
    fileInput.current?.click();
  };

  return (
    <div className={`mx-auto w-full max-w-[960px] px-4 pt-[60px] sm:px-8 ${view === "new" ? "" : "pb-9"}`}>
      <HomeHero
        isNew={view === "new"}
        uploading={pending !== null}
        canUpload={canUpload}
        notice={notice}
        onChoose={() => openPicker(null)}
      />
      <input
        ref={fileInput}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          const replaces = replaceId.current;
          replaceId.current = null;
          e.target.value = "";
          if (files.length > 0) upload(files, replaces);
        }}
      />

      {view === "neutral" && <ListStatus {...status} />}
      {(view === "list" || view === "list-loading") && (
        <ProjectList
          rows={rows}
          loading={view === "list-loading" && !status.loadFailed}
          stale={stale}
          canUpload={canUpload}
          onReplace={openPicker}
          deleting={deleting}
          deleteErrors={deleteErrors}
          onDelete={deleteProjects}
          {...status}
        />
      )}

      {dragging && (
        // covers the window and has no child elements, so its own dragleave means the drag left or was cancelled
        <div
          aria-hidden="true"
          onDragLeave={stopDragging}
          className="fixed inset-0 z-[60] grid place-items-center bg-[color-mix(in_srgb,var(--background)_88%,transparent)] font-serif text-[34px] font-medium leading-[42px]"
        >
          Drop your PDF
        </div>
      )}
    </div>
  );
}
