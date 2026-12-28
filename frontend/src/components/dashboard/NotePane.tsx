import { useMemo, type Ref } from "react";
import NoteSidebar from "./NoteSidebar";
import type { GraphData } from "../../types/graph";

interface NotePaneProps {
  ref: Ref<HTMLElement>;
  projectId: string;
  conceptId: string;
  graph: GraphData | null;
  hidden: boolean;
  onClose: () => void;
  onShowGraph: () => void;
  onNodeSelect: (id: string) => void;
}

export function NotePane({
  ref,
  projectId,
  conceptId,
  graph,
  hidden,
  onClose,
  onShowGraph,
  onNodeSelect,
}: NotePaneProps) {
  // the note's props keep their identity, so typing in the search doesn't parse the note again
  const nodeIdsByLowercase = useMemo(
    () => (graph ? new Map(graph.nodes.map((n) => [n.id.toLowerCase(), n.id])) : undefined),
    [graph],
  );
  const aliases = useMemo(
    () => graph?.nodes.find((n) => n.id === conceptId)?.aliases ?? [],
    [graph, conceptId],
  );

  return (
    <aside
      ref={ref}
      className={`absolute inset-0 z-20 md:relative md:inset-auto md:shrink-0 md:w-[min(520px,50%)] md:border-l border-border bg-card ${
        hidden ? "max-md:invisible" : ""
      }`}
    >
      <NoteSidebar
        key={conceptId}
        projectId={projectId}
        conceptId={conceptId}
        aliases={aliases}
        nodeIdsByLowercase={nodeIdsByLowercase}
        onClose={onClose}
        onShowGraph={onShowGraph}
        onNodeSelect={onNodeSelect}
      />
    </aside>
  );
}
