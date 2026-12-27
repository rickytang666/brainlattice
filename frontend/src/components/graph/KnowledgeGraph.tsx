import { useRef, useCallback, useMemo, useState, useEffect } from "react";
import ForceGraph2D, { type ForceGraphMethods } from "react-force-graph-2d";
import type {
  GraphData,
  ForceGraphNode,
  ForceGraphLink,
} from "../../types/graph";
import { useTheme } from "../ThemeProvider";

// explicit dimensions so graph centers in its panel, not the screen
function useContainerSize() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: rect.width, height: rect.height });
      }
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return { containerRef, ...size };
}

interface KnowledgeGraphProps {
  data: GraphData;
  onNodeSelect?: (nodeId: string | null) => void;
  focusNodeId?: string | null;
  onFocusComplete?: () => void;
}

// the canvas can't read CSS variables, so these must match index.css
const THEME_COLORS = {
  light: {
    background: "#f3f5f5",
    foreground: "#1b2427",
    primary: "#06768b",
    mutedForeground: "#5a676b",
    border: "#d9dfe0",
  },
  dark: {
    background: "#161a1b",
    foreground: "#e5eaeb",
    primary: "#4cc3da",
    mutedForeground: "#96a3a7",
    border: "#2c3335",
  },
};

type GraphLinkType = ForceGraphLink | { source: ForceGraphNode; target: ForceGraphNode };

export default function KnowledgeGraph({
  data,
  onNodeSelect,
  focusNodeId,
  onFocusComplete,
}: KnowledgeGraphProps) {
  const { containerRef, width, height } = useContainerSize();
  const fgRef = useRef<ForceGraphMethods | undefined>(undefined);
  const [highlightNodes, setHighlightNodes] = useState(new Set<string>());
  const [highlightLinks, setHighlightLinks] = useState(new Set<GraphLinkType>());
  const [hoverNode, setHoverNode] = useState<string | null>(null);

  const { theme } = useTheme();

  // determine current active palette (handles "system" preference fallback assuming dark for now)
  const isDark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const palette = isDark ? THEME_COLORS.dark : THEME_COLORS.light;

  const graphData = useMemo(() => {
    const nodes: ForceGraphNode[] = data.nodes.map((n) => ({ ...n }));
    const links: ForceGraphLink[] = [];
    const linkCount: Record<string, number> = {};

    data.nodes.forEach((node) => {
      linkCount[node.id] = 0;
      node.outbound_links.forEach((targetId) => {
        if (data.nodes.find((n) => n.id === targetId)) {
          links.push({ source: node.id, target: targetId });
          linkCount[node.id] = (linkCount[node.id] ?? 0) + 1;
          linkCount[targetId] = (linkCount[targetId] ?? 0) + 1;
        }
      });
    });

    const maxLinks = Math.max(1, ...Object.values(linkCount));
    nodes.forEach((n) => {
      const gNode = n as ForceGraphNode & { connectivity?: number; normConnectivity?: number };
      gNode.connectivity = linkCount[n.id] ?? 0;
      gNode.normConnectivity = (linkCount[n.id] ?? 0) / maxLinks;
    });

    return { nodes, links };
  }, [data]);

   
  const handleNodeClick = useCallback(
    (node: ForceGraphNode) => {
      onNodeSelect?.(node.id);
    },
    [onNodeSelect],
  );

  const updateHighlight = () => {
    setHighlightNodes(highlightNodes);
    setHighlightLinks(highlightLinks);
  };


  const handleNodeHover = (node: ForceGraphNode | null) => {
    // instant update, animation handles the fade
    highlightNodes.clear();
    highlightLinks.clear();

    if (node) {
      highlightNodes.add(node.id);

      graphData.links.forEach((link: GraphLinkType) => {
        const sourceId =
          typeof link.source === "object" ? link.source.id : link.source;
        const targetId =
          typeof link.target === "object" ? link.target.id : link.target;

        if (sourceId === node.id || targetId === node.id) {
          highlightLinks.add(link);
          highlightNodes.add(sourceId);
          highlightNodes.add(targetId);
        }
      });

      setHoverNode(node.id);
    } else {
      setHoverNode(null);
    }
    updateHighlight();
  };

  const NODE_R_BASE = 3;
  const NODE_R_EXTRA = 5; // more connected = bigger (range 3 to ~7)
  const ZOOM_LABEL_BREAKPOINT = 2;

  // colors based on current theme
  const COL_DEFAULT = palette.mutedForeground; 
  const COL_HIGHLIGHT = palette.primary; 
  const COL_DIM = palette.border; 
  const COL_LINK_DEFAULT = palette.border; 
  const COL_LINK_DIM = palette.background; 

  // physics tweaks
  useEffect(() => {
    if (fgRef.current) {
      fgRef.current.d3Force("charge")?.strength(-100); // stronger repulsion for spacing
      fgRef.current.d3Force("link")?.distance(60); // longer links
    }
  }, []);

  // focus on node when focusNodeId is set
  useEffect(() => {
    if (!focusNodeId || !fgRef.current || !graphData.nodes.length) return;
    const node = graphData.nodes.find((n) => n.id === focusNodeId);
    if (!node || node.x == null || node.y == null) return;

    const zoomLevel = 5;
    const duration = 400;
    fgRef.current.centerAt(node.x, node.y, duration);
    fgRef.current.zoom(zoomLevel, duration);
    onFocusComplete?.();
  }, [focusNodeId, graphData.nodes, onFocusComplete]);

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 w-full h-full bg-background"
    >
      <ForceGraph2D
        // @ts-expect-error third-party package type mismatch
        ref={fgRef}
        width={width}
        height={height}
        graphData={graphData}
        nodeLabel={() => ""}
        nodeColor={(node: ForceGraphNode) => {
          let targetColor = COL_DEFAULT;
          if (hoverNode) {
            if (node.id === hoverNode) targetColor = COL_HIGHLIGHT;
            else if (highlightNodes.has(node.id))
              targetColor = COL_DEFAULT; // neighbors stay grey
            else targetColor = COL_DIM; // others dim
          }

          return targetColor;
        }}
        linkColor={(link: GraphLinkType) => {
          let targetColor = COL_LINK_DEFAULT;
          if (hoverNode) {
            if (highlightLinks.has(link)) targetColor = COL_HIGHLIGHT;
            else targetColor = COL_LINK_DIM;
          }
          return targetColor;
        }}
        backgroundColor={palette.background}
        linkDirectionalArrowLength={4.5}
        linkDirectionalArrowRelPos={1}
         
        nodeCanvasObject={(
          node: ForceGraphNode,
          ctx: CanvasRenderingContext2D,
          globalScale: number,
        ) => {
          const label = node.id;
          const fontSize = 10 / globalScale;

          // radius by connectivity (sqrt for subtle spread: base 3, max ~5.5)
          const norm = (node as ForceGraphNode & { normConnectivity?: number }).normConnectivity ?? 0;
          const nodeR =
            NODE_R_BASE + NODE_R_EXTRA * Math.sqrt(Math.min(1, norm));

          // draw node
          ctx.beginPath();
          if (node.x != null && node.y != null) {
            ctx.arc(node.x, node.y, nodeR, 0, 2 * Math.PI, false);
          }
          
          let targetColor = COL_DEFAULT;
          if (hoverNode) {
            if (node.id === hoverNode) targetColor = COL_HIGHLIGHT;
            else if (highlightNodes.has(node.id)) targetColor = COL_DEFAULT;
            else targetColor = COL_DIM;
          }
          ctx.fillStyle = targetColor;

          ctx.fill();

          // draw label (uniform breakpoint: zoomed in = labels + neighbors on hover; zoomed out = only hovered node)
          const zoomedIn = globalScale >= ZOOM_LABEL_BREAKPOINT;
          const isNeighbor = highlightNodes.has(node.id);
          const showLabel = zoomedIn
            ? !hoverNode || node.id === hoverNode || isNeighbor
            : node.id === hoverNode;

          if (showLabel) {
            ctx.font = `${fontSize}px Geist, sans-serif`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";

            // fade text opacity
            const opacity =
              node.id === hoverNode || isNeighbor ? 1 : 0.6;
            
            // text color from palette
            const r = parseInt(palette.foreground.slice(1, 3), 16);
            const g = parseInt(palette.foreground.slice(3, 5), 16);
            const b = parseInt(palette.foreground.slice(5, 7), 16);
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${opacity})`;

            if (node.x != null && node.y != null) {
              ctx.fillText(label, node.x, node.y + nodeR + fontSize * 0.8);
            }
          }
        }}
        onNodeHover={handleNodeHover}
        onNodeClick={handleNodeClick}
        d3AlphaDecay={0.05} // higher decay = settles faster (less jitter)
        d3VelocityDecay={0.4} // more friction
        cooldownTicks={100} // stop simulation after 100 ticks to freeze layout
      />
    </div>
  );
}
