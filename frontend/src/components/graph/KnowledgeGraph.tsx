import { useRef, useCallback, useMemo, useState, useEffect, useImperativeHandle, useReducer, type Ref } from "react";
import ForceGraph2D, { type ForceGraphMethods } from "react-force-graph-2d";
import type { GraphData, ForceGraphNode, ForceGraphLink } from "../../types/graph";
import { useTheme } from "../ThemeProvider";
import { LABEL_SIZE, REST_MS, placeLabels, type LabelCandidate } from "./labels";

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

export interface KnowledgeGraphHandle {
  fit: () => void;
}

interface KnowledgeGraphProps {
  data: GraphData;
  onNodeSelect?: (nodeId: string | null) => void;
  focusNodeId?: string | null;
  onFocusComplete?: () => void;
  selectedId?: string | null;
  // search matches, best first; null when nothing is being searched
  matchIds?: string[] | null;
  ref?: Ref<KnowledgeGraphHandle>;
}

// the canvas can't read CSS variables, so these must match index.css
const THEME_COLORS = {
  light: {
    background: "#f3f5f5",
    foreground: "#1b2427",
    primary: "#06768b",
    mutedForeground: "#5a676b",
    graphLine: "#dbe1e2",
    graphLineNear: "#7fc3d0",
    graphDot: "#a9b4b7",
    graphDotNear: "#4f5d61",
  },
  dark: {
    background: "#161a1b",
    foreground: "#e5eaeb",
    primary: "#4cc3da",
    mutedForeground: "#96a3a7",
    graphLine: "#293032",
    graphLineNear: "#2c6f7e",
    graphDot: "#566367",
    graphDotNear: "#b6c1c4",
  },
};

// a solid blend with the page, so faded links and arrows don't stack where they cross
function fade(color: string, background: string, amount: number) {
  const channel = (i: number) => {
    const from = parseInt(background.slice(i, i + 2), 16);
    const to = parseInt(color.slice(i, i + 2), 16);
    return Math.round(from + (to - from) * amount)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

type GraphNode = ForceGraphNode & { degree: number; radius: number; order: number };
type GraphLinkType = ForceGraphLink | { source: ForceGraphNode; target: ForceGraphNode };
type NodeState = "open" | "hovered" | "strong" | "plain" | "faded";

const NODE_R_BASE = 3;
const NODE_R_EXTRA = 5; // more connected = bigger (range 3 to 8)
const OPEN_R_EXTRA = 2;
const MAX_LABELS = 30;
const LABEL_MIN_DEGREE = 3;
const ZOOM_ALL_LABELS = 2;
// closer than this, a concept with one near neighbor or none becomes a giant dot
const MAX_ZOOM = 2.5;
const FRAME_PAD = 60;

const endId = (end: string | ForceGraphNode) => (typeof end === "object" ? end.id : end);

function buildGraph(data: GraphData) {
  const neighbors = new Map<string, Set<string>>(data.nodes.map((n) => [n.id, new Set()]));
  const links: ForceGraphLink[] = [];

  data.nodes.forEach((node) => {
    node.outbound_links.forEach((targetId) => {
      if (neighbors.has(targetId)) {
        links.push({ source: node.id, target: targetId });
        neighbors.get(node.id)?.add(targetId);
        neighbors.get(targetId)?.add(node.id);
      }
    });
  });

  const linkCount = new Map<string, number>();
  links.forEach((l) => {
    linkCount.set(l.source, (linkCount.get(l.source) ?? 0) + 1);
    linkCount.set(l.target, (linkCount.get(l.target) ?? 0) + 1);
  });
  const maxLinks = Math.max(1, ...linkCount.values());
  const nodes: GraphNode[] = data.nodes.map((n, order) => {
    const degree = linkCount.get(n.id) ?? 0;
    // radius by connectivity (sqrt for subtle spread)
    return { ...n, degree, order, radius: NODE_R_BASE + NODE_R_EXTRA * Math.sqrt(degree / maxLinks) };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const ranked = [...nodes].sort((a, b) => b.degree - a.degree);
  const minDegree = Math.min(LABEL_MIN_DEGREE, ranked[0]?.degree ?? 0);

  return { data: { nodes, links }, neighbors, byId, ranked, minDegree };
}

export default function KnowledgeGraph({
  data,
  onNodeSelect,
  focusNodeId,
  onFocusComplete,
  selectedId = null,
  matchIds = null,
  ref,
}: KnowledgeGraphProps) {
  const { containerRef, width, height } = useContainerSize();
  const fgRef = useRef<ForceGraphMethods | undefined>(undefined);
  const [hoverId, setHoverId] = useState<string | null>(null);
  // a settled graph is only drawn again after a render
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const labelWidths = useRef(new Map<string, number>());
  const lastSpots = useRef(new Map<string, number>());
  const restTimer = useRef<number | undefined>(undefined);
  // reused every frame: x, y, radius per dot on screen, and each concept's slot in that list or -1
  const dotBuffer = useRef({ dots: new Float64Array(0), slots: new Int32Array(0) });

  const { theme } = useTheme();

  const isDark = theme === "dark";
  const palette = useMemo(() => {
    const colors = isDark ? THEME_COLORS.dark : THEME_COLORS.light;
    return {
      ...colors,
      dotFaded: fade(colors.graphDot, colors.background, 0.18),
      lineFaded: fade(colors.graphLine, colors.background, 0.25),
      labelFaded: fade(colors.mutedForeground, colors.background, 0.25),
    };
  }, [isDark]);

  const graph = useMemo(() => buildGraph(data), [data]);

  // widths measured before the real font loads are wrong, so the cache starts over then
  useEffect(() => {
    let ignore = false;
    document.fonts.ready.then(() => {
      if (ignore) return;
      labelWidths.current.clear();
      redraw();
    });
    return () => {
      ignore = true;
    };
  }, []);

  const matchSet = useMemo(() => (matchIds ? new Set(matchIds) : null), [matchIds]);

  // resting is for labels pushed out by movement; one hidden by a hover, a search or a note comes straight back
  const endLabelRests = useCallback(() => {
    lastSpots.current.forEach((spot, id) => {
      if (spot < 0) lastSpots.current.delete(id);
    });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the extra values are what should trigger it
  useEffect(endLabelRests, [endLabelRests, selectedId, hoverId, matchIds]);

  const stateOf = (id: string): NodeState => {
    if (id === selectedId) return "open";
    if (id === hoverId) return "hovered";
    if (hoverId) return graph.neighbors.get(hoverId)?.has(id) ? "strong" : "faded";
    if (matchSet) return matchSet.has(id) ? "strong" : "faded";
    if (selectedId && graph.neighbors.get(selectedId)?.has(id)) return "strong";
    return "plain";
  };

  const handleNodeClick = useCallback(
    (node: ForceGraphNode) => {
      onNodeSelect?.(node.id);
    },
    [onNodeSelect],
  );

  // a settled graph redraws only when linkColor or drawNode is a new function, so neither is memoized
  const linkColor = (link: GraphLinkType) => {
    const source = endId(link.source);
    const target = endId(link.target);
    if (hoverId) return source === hoverId || target === hoverId ? palette.primary : palette.lineFaded;
    if (matchSet) return palette.lineFaded;
    if (selectedId && (source === selectedId || target === selectedId)) return palette.graphLineNear;
    return palette.graphLine;
  };

  const drawNode = (node: GraphNode, ctx: CanvasRenderingContext2D) => {
    if (node.x == null || node.y == null) return;
    const state = stateOf(node.id);
    ctx.beginPath();
    ctx.arc(node.x, node.y, node.radius + (state === "open" ? OPEN_R_EXTRA : 0), 0, 2 * Math.PI, false);
    ctx.fillStyle =
      state === "open" || state === "hovered"
        ? palette.primary
        : state === "strong"
          ? palette.graphDotNear
          : state === "faded"
            ? palette.dotFaded
            : palette.graphDot;
    ctx.fill();
  };

  // labels are drawn after every dot, so none sits under a dot or another label
  const drawLabels = (ctx: CanvasRenderingContext2D, scale: number) => {
    const fg = fgRef.current;
    if (!fg) return;
    const topLeft = fg.screen2GraphCoords(0, 0);
    const view = {
      left: topLeft.x * scale,
      top: topLeft.y * scale,
      right: topLeft.x * scale + width,
      bottom: topLeft.y * scale + height,
    };

    const nodes = graph.data.nodes;
    if (dotBuffer.current.slots.length < nodes.length) {
      dotBuffer.current = { dots: new Float64Array(nodes.length * 3), slots: new Int32Array(nodes.length) };
    }
    const { dots, slots } = dotBuffer.current;
    let dotCount = 0;
    for (const node of nodes) {
      slots[node.order] = -1;
      if (node.x == null || node.y == null) continue;
      const x = node.x * scale,
        y = node.y * scale;
      const r = (node.radius + (node.id === selectedId ? OPEN_R_EXTRA : 0)) * scale;
      if (x + r < view.left || x - r > view.right || y + r < view.top || y - r > view.bottom) continue;
      dots[dotCount * 3] = x;
      dots[dotCount * 3 + 1] = y;
      dots[dotCount * 3 + 2] = stateOf(node.id) === "faded" ? -r : r;
      slots[node.order] = dotCount++;
    }

    const candidates: LabelCandidate[] = [];
    const seen = new Set<string>();
    const add = (id: string | null, forced: boolean) => {
      if (!id || seen.has(id)) return;
      const node = graph.byId.get(id);
      const dot = node ? slots[node.order] : -1;
      if (dot < 0) return;
      seen.add(id);
      let labelWidth = labelWidths.current.get(id);
      if (labelWidth === undefined) {
        ctx.font = `500 ${LABEL_SIZE}px Geist, sans-serif`;
        labelWidth = ctx.measureText(id).width;
        labelWidths.current.set(id, labelWidth);
      }
      candidates.push({
        id,
        dot,
        width: id === selectedId ? labelWidth * 1.06 : labelWidth,
        forced,
        overFaded: stateOf(id) !== "faded",
      });
    };
    add(selectedId, true);
    add(hoverId, true);
    if (hoverId) graph.neighbors.get(hoverId)?.forEach((id) => add(id, false));
    else if (matchIds) matchIds.forEach((id) => add(id, false));
    else if (selectedId) graph.neighbors.get(selectedId)?.forEach((id) => add(id, false));
    const minDegree = scale >= ZOOM_ALL_LABELS ? 0 : graph.minDegree;
    for (const node of graph.ranked) {
      if (node.degree < minDegree) break;
      add(node.id, false);
    }

    const size = LABEL_SIZE / scale;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3.5 / scale;
    ctx.strokeStyle = palette.background;
    const labels = placeLabels(candidates, dots, dotCount, view, lastSpots.current, MAX_LABELS, performance.now());
    // a settled graph draws no more frames, so a label still resting would stay hidden
    let resting = false;
    lastSpots.current.forEach((spot) => {
      if (spot < 0) resting = true;
    });
    if (resting && restTimer.current === undefined) {
      restTimer.current = window.setTimeout(() => {
        restTimer.current = undefined;
        redraw();
      }, REST_MS + 20);
    }
    for (const label of labels) {
      const state = stateOf(label.id);
      ctx.font = `${state === "open" ? 600 : 500} ${size}px Geist, sans-serif`;
      ctx.fillStyle =
        state === "plain" ? palette.mutedForeground : state === "faded" ? palette.labelFaded : palette.foreground;
      ctx.strokeText(label.id, label.x / scale, label.y / scale);
      ctx.fillText(label.id, label.x / scale, label.y / scale);
    }
  };

  // centers on a point and zooms until the given reach around it fits
  const frame = useCallback(
    (x: number, y: number, reachX: number, reachY: number, minZoom: number) => {
      const box = containerRef.current;
      if (!box || !fgRef.current) return;
      // read from the page, since the size in state is a render behind when a note opens beside the graph
      const fit = Math.min((box.clientWidth / 2 - FRAME_PAD) / reachX, (box.clientHeight / 2 - FRAME_PAD) / reachY);
      fgRef.current.centerAt(x, y, 400);
      fgRef.current.zoom(Math.max(minZoom, Math.min(MAX_ZOOM, fit)), 400);
    },
    [containerRef],
  );

  useImperativeHandle(ref, () => ({
    fit: () => {
      const box = fgRef.current?.getGraphBbox();
      if (box)
        frame(
          (box.x[0] + box.x[1]) / 2,
          (box.y[0] + box.y[1]) / 2,
          (box.x[1] - box.x[0]) / 2,
          (box.y[1] - box.y[0]) / 2,
          0,
        );
    },
  }));

  useEffect(() => () => window.clearTimeout(restTimer.current), []);

  useEffect(() => {
    if (fgRef.current) {
      fgRef.current.d3Force("charge")?.strength(-100); // stronger repulsion for spacing
      fgRef.current.d3Force("link")?.distance(60); // longer links
    }
  }, []);

  // an opened concept is shown with its neighbors around it
  useEffect(() => {
    if (!focusNodeId) return;
    const node = graph.byId.get(focusNodeId);
    if (!node || node.x == null || node.y == null) return;
    const { x, y } = node;

    let reachX = 0,
      reachY = 0;
    graph.neighbors.get(focusNodeId)?.forEach((id) => {
      const near = graph.byId.get(id);
      if (near?.x == null || near.y == null) return;
      reachX = Math.max(reachX, Math.abs(near.x - x));
      reachY = Math.max(reachY, Math.abs(near.y - y));
    });
    // never so far out that the concept itself is hard to see, even if a neighbor then falls outside
    frame(x, y, reachX, reachY, 1);
    onFocusComplete?.();
  }, [focusNodeId, graph, onFocusComplete, frame]);

  return (
    <div ref={containerRef} className="absolute inset-0 w-full h-full bg-background">
      <ForceGraph2D
        // @ts-expect-error third-party package type mismatch
        ref={fgRef}
        width={width}
        height={height}
        graphData={graph.data}
        nodeLabel={() => ""}
        linkColor={linkColor}
        backgroundColor={palette.background}
        linkDirectionalArrowLength={4.5}
        linkDirectionalArrowRelPos={1}
        nodeCanvasObject={drawNode}
        onRenderFramePost={drawLabels}
        onNodeHover={(node: ForceGraphNode | null) => setHoverId(node?.id ?? null)}
        onNodeClick={handleNodeClick}
        d3AlphaDecay={0.05} // higher decay = settles faster (less jitter)
        d3VelocityDecay={0.4} // more friction
        cooldownTicks={100} // stop simulation after 100 ticks to freeze layout
        onEngineStop={() => {
          endLabelRests();
          redraw();
        }}
      />
    </div>
  );
}
