import type { GraphData } from "../types/graph";
import calculus from "./json/calculus.json";
import linearAlgebra from "./json/linear-algebra.json";

export const EXAMPLES: Record<string, GraphData> = {
  calculus,
  "linear-algebra": linearAlgebra,
};
