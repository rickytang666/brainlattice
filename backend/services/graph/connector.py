from typing import List, Set, Dict, Any
import networkx as nx
import numpy as np
from sklearn.metrics.pairwise import cosine_similarity
from schemas.graph import GraphData, GraphNode
from services.embedding_service import EmbeddingService
import logging

logger = logging.getLogger(__name__)

class GraphConnector:
    """
    links each group cut off from the main graph to the closest of that graph's best connected concepts.
    a group with no close enough match stays unlinked.
    """

    def __init__(self, embeddings: EmbeddingService):
        self.embeddings = embeddings

    def connect_orphans(self, graph_data: GraphData) -> GraphData:
        # build networkx graph (undirected for component analysis)
        G = nx.Graph()
        node_map = {n.id: n for n in graph_data.nodes}
        G.add_nodes_from(node_map.keys())
        
        for n in graph_data.nodes:
            for target in n.outbound_links:
                if target in node_map:
                    G.add_edge(n.id, target)
        
        # identify components
        components = list(nx.connected_components(G))
        if len(components) <= 1:
            logger.info("graph is already fully connected.")
            return graph_data
            
        # sort by size (largest is main)
        components.sort(key=len, reverse=True)
        main_component = components[0]
        orphans = components[1:]
        
        logger.info(f"dimensions: main component={len(main_component)} nodes. orphans={len(orphans)}.")
        
        # get embeddings for main component representatives (top nodes by degree)
        main_reps = self._get_representatives(G, main_component, limit=50)
        if not main_reps:
            return graph_data
            
        try:
            main_emb = self.embeddings.get_embeddings(main_reps)
        except Exception:
            logger.warning("failed to get embeddings for the main component", exc_info=True)
            return graph_data

        # link each orphan
        for orphan in orphans:
            orphan_reps = self._get_representatives(G, orphan, limit=10)
            if not orphan_reps:
                continue
                
            try:
                orphan_emb = self.embeddings.get_embeddings(orphan_reps)
                
                # compute similarity matrix (orphans x main)
                sim_matrix = cosine_similarity(orphan_emb, main_emb)
                
                # find best pair
                i, j = np.unravel_index(sim_matrix.argmax(), sim_matrix.shape)
                best_orphan_node = orphan_reps[i]
                best_main_node = main_reps[j]
                score = sim_matrix[i, j]
                
                if score > 0.25:  # lenient, so few groups stay unlinked
                    logger.info(f"bridging orphan '{best_orphan_node}' -> main '{best_main_node}' (score: {score:.2f})")
                    
                    # update graph data objects
                    orphan_obj = node_map[best_orphan_node]
                    main_obj = node_map[best_main_node]
                    
                    # one link, which both ends record
                    if best_main_node not in orphan_obj.outbound_links:
                        orphan_obj.outbound_links.append(best_main_node)
                    
                    if best_orphan_node not in main_obj.inbound_links:
                        main_obj.inbound_links.append(best_orphan_node)
                else:
                    logger.warning(f"orphan {orphan_reps[0]}... has no close semantic match (max: {score:.2f})")
                    
            except Exception:
                logger.warning(f"failed to bridge an orphan component of {len(orphan)} nodes", exc_info=True)
                continue

        return graph_data

    def _get_representatives(self, G: nx.Graph, component: Set[str], limit: int = 5) -> List[str]:
        """selects high-degree nodes to represent a cluster"""
        subgraph = G.subgraph(component)
        # sort by degree (descending)
        nodes_by_degree = sorted(subgraph.degree, key=lambda x: x[1], reverse=True)
        # return ids
        return [n for n, d in nodes_by_degree[:limit]]
