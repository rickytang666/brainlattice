"""embeddings come from one shared local model, in small batches, and never from a provider api."""

import numpy as np
import pytest

from services import embedding_service
from services.embedding_service import BATCH_SIZE, DIMENSIONS, MODEL_NAME, EmbeddingService


class FakeModel:
    loads = 0

    def __init__(self, model_name):
        FakeModel.loads += 1
        self.model_name = model_name
        self.calls = []

    def embed(self, documents, batch_size=256):
        self.calls.append((documents, batch_size))
        for i, _ in enumerate(documents):
            yield np.full(DIMENSIONS, float(i), dtype=np.float32)


@pytest.fixture
def fake_model(monkeypatch):
    import fastembed

    FakeModel.loads = 0
    monkeypatch.setattr(fastembed, "TextEmbedding", FakeModel)
    monkeypatch.setattr(embedding_service, "_model", None)
    return FakeModel


def test_embeds_with_the_local_model_in_small_batches(fake_model):
    vectors = EmbeddingService().get_embeddings(("light reactions", "calvin cycle"))

    model = embedding_service._model
    assert model.model_name == MODEL_NAME
    assert model.calls == [(["light reactions", "calvin cycle"], BATCH_SIZE)]
    assert BATCH_SIZE <= 8
    assert [len(v) for v in vectors] == [DIMENSIONS, DIMENSIONS]
    assert vectors[1][0] == 1.0
    assert isinstance(vectors[0], list) and isinstance(vectors[0][0], float)


def test_model_loads_once_for_every_service(fake_model):
    EmbeddingService().get_embeddings(["a"])
    EmbeddingService().get_embeddings(["b"])
    assert fake_model.loads == 1


def test_empty_input_does_not_load_the_model(fake_model):
    assert EmbeddingService().get_embeddings([]) == []
    assert fake_model.loads == 0


def test_chunk_column_matches_the_model():
    from db.models import Chunk

    columns = Chunk.__table__.columns
    assert columns["embedding_384"].type.dim == DIMENSIONS
    assert "embedding_model" in columns
