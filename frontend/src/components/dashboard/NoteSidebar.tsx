import { memo, useState, useEffect, useMemo } from "react";

function decodeConceptId(id: string | null): string | null {
  if (!id) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}
import ReactMarkdown from "react-markdown";
import remarkMath from "remark-math";
import remarkGfm from "remark-gfm";
import rehypeKatex from "rehype-katex";
import {
  IconLoader2,
  IconX,
  IconArrowLeft,
  IconHash,
  IconRefresh,
} from "@tabler/icons-react";
import { useSafeAuth } from "../../hooks/useSafeAuth";
import "katex/dist/katex.min.css";
import { API_BASE, apiFetchWithLLMKey } from "../../config";

interface NoteSidebarProps {
  projectId: string;
  conceptId: string;
  aliases?: string[];
  nodeIdsByLowercase?: Map<string, string>;
  onClose: () => void;
  onShowGraph: () => void;
  onNodeSelect?: (id: string) => void;
}

function NoteSidebar({
  projectId,
  conceptId,
  aliases = [],
  nodeIdsByLowercase,
  onClose,
  onShowGraph,
  onNodeSelect,
}: NoteSidebarProps) {
  const { userId } = useSafeAuth();
  const [content, setContent] = useState<string | null>(null);
  // the panel only exists while a concept is open, so it always starts by loading
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // process content to handle [[obsidian-links]] -> markdown links
  // use angle brackets <href> so concepts with spaces parse correctly
  const processedContent = useMemo(() => {
    if (!content) return null;
    let md = content.replace(
      /\[\[([^\]]+)\]\]/g,
      (_, concept) => `[${concept}](<${concept}>)`,
    );

    // normalize block math: ensure $$ starts on its own line and has padding
    // use a function as replacement to avoid the js '$$' string literal trap
    md = md.replace(/\s*\$\$\s*/g, () => "\n\n$$\n\n");
    // also collapse unnecessary multiple newlines created by the above
    md = md.replace(/\n{3,}/g, "\n\n");

    return md;
  }, [content]);

  // sync state with props during render to avoid cascading effect renders
  const [prevProps, setPrevProps] = useState({ projectId, conceptId });
  if (prevProps.conceptId !== conceptId || prevProps.projectId !== projectId) {
    setPrevProps({ projectId, conceptId });
    setContent(null);
    setError(null);
    setLoading(!!conceptId && !!projectId);
  }

  const fetchNote = (regenerate = false) => {
    if (!conceptId || !projectId) return;
    setError(null);
    setLoading(true);

    const enc = encodeURIComponent(conceptId);
    const url = regenerate
      ? `${API_BASE}/project/${projectId}/node/${enc}/note?regenerate=true`
      : `${API_BASE}/project/${projectId}/node/${enc}/note`;

    apiFetchWithLLMKey(url, undefined, userId)
      .then((res) => {
        if (!res.ok) throw new Error("failed to load note");
        return res.json();
      })
      .then((data) => {
        setContent(data.content);
        setLoading(false);
      })
      .catch((err) => {
        console.error(`[Interaction] fetch_note_failed: ${conceptId}`, err);
        setError("Failed to generate note.");
        setLoading(false);
      });
  };

  useEffect(() => {
    if (!conceptId || !projectId) return;
    console.log(`[Interaction] fetch_note: ${conceptId}`);
    let ignore = false;

    apiFetchWithLLMKey(
      `${API_BASE}/project/${projectId}/node/${encodeURIComponent(conceptId)}/note`,
      undefined,
      userId,
    )
      .then((res) => {
        if (!res.ok) throw new Error("failed to load note");
        return res.json();
      })
      .then((data) => {
        if (!ignore) {
          console.log(`[Interaction] fetch_note_success: ${conceptId}`);
          setContent(data.content);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!ignore) {
          console.error(`[Interaction] fetch_note_failed: ${conceptId}`, err);
          setError("Failed to generate note.");
          setLoading(false);
        }
      });

    return () => {
      ignore = true;
    };
  }, [conceptId, projectId, userId]);

  const iconButton = "flex items-center justify-center w-[30px] h-[30px] rounded-md bg-card text-muted-foreground hover:bg-muted hover:text-foreground transition-colors";

  return (
    // a new element per concept, so every note starts at the top
    <div key={conceptId} className="absolute inset-0 overflow-y-auto bg-card">
      {/* no height from md up, so the buttons float over the corner and the title starts at the top */}
      <div className="sticky top-0 z-10 flex items-start gap-1 h-[52px] md:h-0 px-3.5 max-md:bg-card max-md:border-b max-md:border-border">
        <button
          onClick={onShowGraph}
          className="md:hidden flex items-center gap-1.5 h-[30px] mt-[11px] px-2 rounded-md font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <IconArrowLeft className="w-4 h-4" stroke={1.75} />
          Graph
        </button>
        <button
          onClick={() => fetchNote(true)}
          disabled={loading}
          aria-label="Write this note again"
          title="Write this note again"
          className={`${iconButton} ml-auto mt-[11px] md:mt-3.5 disabled:cursor-not-allowed`}
        >
          <IconRefresh className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} stroke={1.75} />
        </button>
        <button
          onClick={onClose}
          aria-label="Close note"
          title="Close note"
          className={`${iconButton} mt-[11px] md:mt-3.5`}
        >
          <IconX className="w-4 h-4" stroke={1.75} />
        </button>
      </div>

      <article className="note px-5 pt-5 pb-16 md:px-11 md:pt-11 text-[17px] leading-7 text-foreground break-words">
        <h1 className="font-serif font-medium text-[30px] leading-9 tracking-[-0.018em] mb-3.5 md:pr-10">
          {decodeConceptId(conceptId)}
        </h1>

        {loading ? (
          <div className="space-y-4 pt-2 animate-pulse">
            <div className="h-3 bg-muted rounded w-full" />
            <div className="h-3 bg-muted rounded w-[95%]" />
            <div className="h-3 bg-muted rounded w-[90%]" />
            <div className="h-3 bg-muted rounded w-[85%]" />
            <div className="flex items-center gap-2 pt-4 text-sm text-muted-foreground">
              <IconLoader2 className="w-4 h-4 animate-spin" />
              Synthesizing notes...
            </div>
          </div>
        ) : error ? (
          <div className="text-destructive text-sm p-4 border border-destructive rounded-lg">
            {error}
          </div>
        ) : content ? (
          <>
            <ReactMarkdown
              remarkPlugins={[remarkMath, remarkGfm]}
              rehypePlugins={[rehypeKatex]}
              components={{
                h1: ({ children }) => (
                  <h2 className="text-xl font-semibold mt-[34px] mb-1.5">
                    {children}
                  </h2>
                ),
                h2: ({ children }) => (
                  <h2 className="font-semibold mt-[34px] mb-1.5">
                    {children}
                  </h2>
                ),
                h3: ({ children }) => (
                  <h3 className="font-medium mt-6 mb-1.5">
                    {children}
                  </h3>
                ),
                // removed 'p' component to allow rehype-katex display blocks to render correctly without nesting issues
                ul: ({ children }) => (
                  <ul className="list-disc list-outside ml-[18px] mb-3.5">
                    {children}
                  </ul>
                ),
                ol: ({ children }) => (
                  <ol className="list-decimal list-outside ml-[22px] mb-3.5">
                    {children}
                  </ol>
                ),
                li: ({ children }) => <li className="mb-2.5">{children}</li>,
                blockquote: ({ children }) => (
                  <blockquote className="border-l-2 border-border pl-4 my-4 text-muted-foreground">
                    {children}
                  </blockquote>
                ),
                table: ({ children }) => (
                  <div className="overflow-x-auto mb-6 border border-border rounded-lg">
                    <table className="w-full text-sm text-left text-muted-foreground border-collapse">
                      {children}
                    </table>
                  </div>
                ),
                thead: ({ children }) => (
                  <thead className="bg-muted">{children}</thead>
                ),
                th: ({ children }) => (
                  <th className="px-4 py-2.5 font-semibold border-b border-border">
                    {children}
                  </th>
                ),
                td: ({ children }) => (
                  <td className="px-4 py-2.5 border-b border-border">
                    {children}
                  </td>
                ),
                pre: ({ children }) => (
                  <pre className="bg-muted p-3 rounded-lg overflow-x-auto mb-4 border border-border">
                    {children}
                  </pre>
                ),
                code: ({ className, children }) => {
                  const isInline = !className;
                  return (
                    <code
                      className={`text-sm font-mono font-normal ${isInline ? "bg-muted px-1.5 py-0.5 rounded border border-border" : ""}`}
                    >
                      {children}
                    </code>
                  );
                },
                a: ({ href, children }) => {
                  const raw = (href || "").replace(/^<|>$/g, "").trim();
                  const targetId = decodeConceptId(raw) ?? raw;
                  // a link's casing follows its sentence, but the api needs the exact id
                  const nodeId = nodeIdsByLowercase
                    ? nodeIdsByLowercase.get(targetId.toLowerCase())
                    : targetId;
                  if (!nodeId) {
                    return (
                      <span className="text-muted-foreground">
                        {children}
                      </span>
                    );
                  }
                  return (
                    <button
                      onClick={() => onNodeSelect?.(nodeId)}
                      className="text-primary font-medium text-left hover:underline underline-offset-4"
                    >
                      {children}
                    </button>
                  );
                },
              }}
            >
              {processedContent || ""}
            </ReactMarkdown>

            {aliases.length > 0 && (
              <div className="mt-8 pt-6 border-t border-border text-sm">
                <div className="flex items-center gap-2 text-muted-foreground mb-3">
                  <IconHash className="w-3.5 h-3.5" />
                  <span className="font-medium">Aliases</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {aliases.map((a) => (
                    <span
                      key={a}
                      className="text-muted-foreground bg-muted px-2 py-0.5 rounded-md border border-border"
                    >
                      {a}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : null}
      </article>
    </div>
  );
}

export default memo(NoteSidebar);
