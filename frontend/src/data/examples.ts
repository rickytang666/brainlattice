import type { GraphData } from "../types/graph";
import calculus from "./json/calculus.json";
import linearAlgebra from "./json/linear-algebra.json";

export const EXAMPLES: Record<string, GraphData> = {
  calculus: ((calculus as Record<string, unknown>).graph_preview || calculus) as unknown as GraphData,
  "linear-algebra": ((linearAlgebra as Record<string, unknown>).graph_preview || linearAlgebra) as unknown as GraphData,
};
