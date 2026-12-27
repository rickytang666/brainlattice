import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconMaximize } from '@tabler/icons-react';
import KnowledgeGraph, { type KnowledgeGraphHandle } from '../graph/KnowledgeGraph';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { EXAMPLES } from '../../data/examples';
import SearchBar from './SearchBar';
import { NO_SEARCH } from '../../types/graph';

const EXAMPLE_NAMES: Record<string, string> = {
  calculus: 'Calculus',
  'linear-algebra': 'Linear algebra',
};

const OLD_EXAMPLE_IDS: Record<string, string> = {
  calculus: 'calculus',
  linearAlgebra: 'linear-algebra',
};

export function OldExampleRedirect() {
  const [searchParams] = useSearchParams();
  const oldId = searchParams.get('example') ?? '';
  const to = Object.hasOwn(OLD_EXAMPLE_IDS, oldId) ? `/examples/${OLD_EXAMPLE_IDS[oldId]}` : '/';
  return <Navigate to={to} replace />;
}

export default function ExampleGraph({ crumbSlot }: { crumbSlot: HTMLElement | null }) {
  const { exampleId = '' } = useParams<{ exampleId: string }>();
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [search, setSearch] = useState(NO_SEARCH);
  // the route keeps this component between examples, so the last example's search would stay
  const [shownId, setShownId] = useState(exampleId);
  if (shownId !== exampleId) {
    setShownId(exampleId);
    setSearch(NO_SEARCH);
  }
  const graphRef = useRef<KnowledgeGraphHandle>(null);

  // hasOwn keeps inherited names like "constructor" from passing as an example
  if (!Object.hasOwn(EXAMPLES, exampleId)) return <Navigate to="/" replace />;
  const graphData = EXAMPLES[exampleId];
  const focusConcept = (nodeId: string | null) => {
    setFocusNodeId(nodeId);
    setSearch(NO_SEARCH);
  };

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-background pt-[60px]">
      <div className="flex flex-wrap items-center gap-2 min-h-14 px-4 py-2">
        <div className="w-full md:w-[220px]">
          <SearchBar
            data={graphData}
            search={search}
            onSearch={setSearch}
            onSelectNode={focusConcept}
          />
        </div>
        <span className="pl-1 text-muted-foreground whitespace-nowrap">{graphData.nodes.length} concepts</span>
        <button
          onClick={() => graphRef.current?.fit()}
          aria-label="Show the whole graph"
          title="Show the whole graph"
          className="flex items-center justify-center w-[30px] h-[30px] shrink-0 ml-auto rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <IconMaximize className="w-4 h-4" stroke={1.75} />
        </button>
      </div>

      <div className="flex-1 min-h-0 relative">
        <KnowledgeGraph
          ref={graphRef}
          data={graphData}
          onNodeSelect={focusConcept}
          matchIds={search.query ? search.matches : null}
          focusNodeId={focusNodeId}
          onFocusComplete={() => setFocusNodeId(null)}
        />
      </div>

      {crumbSlot && createPortal(
        <div data-crumb className="flex items-center gap-2 min-w-0 flex-1 text-muted-foreground">
          <Link to="/" className="hover:text-foreground">Home</Link>
          <span aria-hidden>/</span>
          <span className="min-w-0 truncate font-[550] text-foreground">{EXAMPLE_NAMES[exampleId]}</span>
        </div>,
        crumbSlot,
      )}
    </div>
  );
}
