-- kept out of migrations/ until scripts/reembed_chunks.py has run (see README); one block, so plain psql (which doesn't stop on errors) can't drop past the check
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM chunks WHERE embedding_384 IS NULL) THEN
        RAISE EXCEPTION 'some chunks have no embedding_384 yet; run scripts/reembed_chunks.py first';
    END IF;
    ALTER TABLE chunks DROP COLUMN IF EXISTS embedding;
    ALTER TABLE chunks DROP COLUMN IF EXISTS embedding_provider;
END $$;
