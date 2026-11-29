import logging
import threading
from typing import List

logger = logging.getLogger(__name__)

MODEL_NAME = "BAAI/bge-small-en-v1.5"
DIMENSIONS = 384
# peak rss: 844 MB at fastembed's default of 256, too close to cloud run's 1 GiB; ~340 MB at 4, no slower than 8
BATCH_SIZE = 4

_model = None
_model_lock = threading.Lock()


def load_model():
    """one model per process; loading costs ~240 MB, so every service shares it"""
    global _model
    if _model is None:
        with _model_lock:
            if _model is None:
                from fastembed import TextEmbedding

                # FASTEMBED_CACHE_PATH points at the copy baked into the docker image
                _model = TextEmbedding(MODEL_NAME)
                logger.info(f"loaded embedding model {MODEL_NAME}")
    return _model


class EmbeddingService:
    """embeds text on the server with a local model, so no provider key is involved"""

    model_name = MODEL_NAME
    dimensions = DIMENSIONS

    def get_embeddings(self, texts: List[str]) -> List[List[float]]:
        if not texts:
            return []
        return [vector.tolist() for vector in load_model().embed(list(texts), batch_size=BATCH_SIZE)]
