-- chunks move to a local 384-dim model; the 1536-dim column stays until scripts/reembed_chunks.py has filled this one
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS embedding_384 vector(384);
-- the model that wrote embedding_384; null means the chunk still needs re-embedding
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS embedding_model VARCHAR;
CREATE INDEX IF NOT EXISTS idx_chunk_embedding_384 ON chunks USING hnsw (embedding_384 vector_cosine_ops);
