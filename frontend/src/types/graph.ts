export interface Node {
  id: string;
  aliases: string[];
  outbound_links: string[];
  inbound_links: string[];
  description?: string;
  metadata?: Record<string, unknown>;
}

export interface GraphData {
  nodes: Node[];
}

export interface ConceptSearch {
  query: string;
  // ids of every matching concept, best first
  matches: string[];
}

export const NO_SEARCH: ConceptSearch = { query: "", matches: [] };

export interface ForceGraphNode extends Node {
  x?: number;
  y?: number;
  z?: number;
}

export interface ForceGraphLink {
  source: string;
  target: string;
}
