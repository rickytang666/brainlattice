import { useState } from 'react';
import KnowledgeGraph from '../graph/KnowledgeGraph';
import { ArrowLeft } from 'lucide-react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { EXAMPLES } from '../../data/examples';
import SearchBar from './SearchBar';
import { NO_SEARCH } from '../../types/graph';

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

export default function ExampleGraph() {
  const { exampleId = '' } = useParams<{ exampleId: string }>();
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [search, setSearch] = useState(NO_SEARCH);
  // the route keeps this component between examples, so the last example's search would stay
  const [shownId, setShownId] = useState(exampleId);
  if (shownId !== exampleId) {
    setShownId(exampleId);
    setSearch(NO_SEARCH);
  }

  // hasOwn keeps inherited names like "constructor" from passing as an example
  if (!Object.hasOwn(EXAMPLES, exampleId)) return <Navigate to="/" replace />;
  const graphData = EXAMPLES[exampleId];
  const focusConcept = (nodeId: string | null) => {
    setFocusNodeId(nodeId);
    setSearch(NO_SEARCH);
  };

  return (
    <div className="flex h-screen w-full bg-background overflow-hidden pt-[60px]">
      <div className="flex-1 relative">
        <KnowledgeGraph 
          data={graphData} 
          onNodeSelect={focusConcept}
          matchIds={search.query ? search.matches : null}
          focusNodeId={focusNodeId}
          onFocusComplete={() => setFocusNodeId(null)}
        />
        
        {/* Search Bar Overlay */}
        <div className="absolute top-6 left-1/2 -translate-x-1/2 z-10 w-64">
          <SearchBar
            data={graphData}
            search={search}
            onSearch={setSearch}
            onSelectNode={focusConcept}
          />
        </div>

        <div className="absolute bottom-6 right-6 flex items-center gap-4 text-xs font-medium text-muted-foreground bg-card px-4 py-2 rounded-full border border-border shadow-sm">
          <span>{graphData.nodes.length} concepts</span>
        </div>

        <Link 
          to="/" 
          className="absolute top-6 left-6 flex items-center gap-2 px-4 py-2 bg-card text-muted-foreground hover:text-foreground border border-border rounded-full shadow-sm hover:shadow transition-[color,box-shadow]"
        >
          <ArrowLeft className="w-4 h-4" />
          <span className="text-sm font-medium">Back to home</span>
        </Link>
      </div>
    </div>
  );
}
