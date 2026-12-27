import { useState, useMemo, useEffect, useRef, type Ref } from "react";
import Fuse from "fuse.js";
import { IconSearch, IconX } from "@tabler/icons-react";
import { NO_SEARCH, type ConceptSearch, type GraphData } from "../../types/graph";

interface SearchBarProps {
  data: GraphData | null;
  search: ConceptSearch;
  onSearch: (search: ConceptSearch) => void;
  onSelectNode: (nodeId: string) => void;
  inputRef?: Ref<HTMLInputElement>;
}

export default function SearchBar({ data, search, onSearch, onSelectNode, inputRef }: SearchBarProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { query } = search;

  // init fuse.js with node data
  const fuse = useMemo(() => {
    if (!data?.nodes) return null;
    return new Fuse(data.nodes, {
      keys: ["id", "aliases"],
      threshold: 0.3, // fuzzy matching threshold
      distance: 100,
    });
  }, [data]);

  const results = useMemo(() => {
    const byId = new Map(data?.nodes.map((n) => [n.id, n]));
    return search.matches.slice(0, 8).flatMap((id) => byId.get(id) ?? []);
  }, [data, search.matches]);

  // handle outside click to close dropdown
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        wrapperRef.current &&
        !wrapperRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  if (!data?.nodes || data.nodes.length === 0) return null;

  const pick = (id: string) => {
    setIsOpen(false);
    onSelectNode(id);
  };

  return (
    <div ref={wrapperRef} className="relative w-full">
      <label className="flex items-center gap-2 h-[30px] px-2.5 bg-card border border-border rounded-md text-muted-foreground focus-within:border-primary">
        <IconSearch className="w-[15px] h-[15px] shrink-0" stroke={1.75} />
        <input
          ref={inputRef}
          type="text"
          className="flex-1 min-w-0 bg-transparent text-foreground placeholder:text-muted-foreground outline-none"
          placeholder="Find a concept"
          aria-label="Find a concept"
          value={query}
          onChange={(e) => {
            const next = e.target.value;
            onSearch({ query: next, matches: next && fuse ? fuse.search(next).map((r) => r.item.id) : [] });
            setIsOpen(true);
            setSelectedIndex(-1);
          }}
          onFocus={() => {
            if (query) setIsOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setIsOpen(false);
              onSearch(NO_SEARCH);
              return;
            }
            if (!isOpen || results.length === 0) return;

            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSelectedIndex((prev) => Math.min(prev + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSelectedIndex((prev) => Math.max(prev - 1, -1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              // default to first if none explicitly selected
              pick(results[Math.max(selectedIndex, 0)].id);
            }
          }}
        />
        {query && (
          <button
            onClick={() => {
              setIsOpen(false);
              onSearch(NO_SEARCH);
            }}
            aria-label="Clear search"
            className="flex items-center hover:text-foreground"
          >
            <IconX className="w-[15px] h-[15px]" stroke={1.75} />
          </button>
        )}
      </label>

      {/* dropdown results */}
      {isOpen && query && results.length > 0 && (
        <div className="absolute top-full left-0 right-0 min-w-[220px] mt-1.5 z-30 bg-card border border-border rounded-md overflow-hidden max-h-96 overflow-y-auto">
          {results.map((result, index) => (
            <button
              key={result.id}
              onClick={() => pick(result.id)}
              onMouseEnter={() => setSelectedIndex(index)}
              className={`w-full text-left px-3 py-2 border-b border-border last:border-0 flex flex-col ${
                selectedIndex === index ? "bg-muted" : ""
              }`}
            >
              <span className="text-foreground font-medium truncate">
                {result.id}
              </span>
              {result.aliases && result.aliases.length > 0 && (
                <span className="text-muted-foreground text-xs truncate">
                  Also known as: {result.aliases.join(", ")}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {isOpen && query && results.length === 0 && (
        <div className="absolute top-full left-0 right-0 min-w-[220px] mt-1.5 z-30 bg-card border border-border rounded-md px-3 py-2 text-muted-foreground">
          No concepts match.
        </div>
      )}
    </div>
  );
}
