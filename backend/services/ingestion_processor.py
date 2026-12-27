import re
import json
import asyncio
import contextvars
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, List, Optional, Tuple

from core.errors import EMPTY_PDF_MESSAGE, RETRYING_MESSAGE, describe_error, is_transient
from core.llm_key import LLMKey, require_llm_key

from services.storage_service import get_storage_service
from services.pdf_service import PDFService
from services.chunking_service import RecursiveMarkdownSplitter, create_extraction_chunks
from services.embedding_service import EmbeddingService
from services.job_service import get_job_service
from services.llm.seed_extractor import SeedExtractor
from services.llm.chunk_extractor import ChunkExtractor
from services.llm.orphan_link_service import OrphanLinkService
from services.llm.concept_validator import ConceptValidator
from services.llm.model_resolver import text_agent
from services.graph.builder import GraphBuilder
from services.graph.connector import GraphConnector
from services.graph.node_filter import get_date_like_ids, filter_invalid_nodes
from services.graph.persistence_service import GraphPersistenceService
from db.session import SessionLocal
from db import models

logger = logging.getLogger(__name__)

EXTRACTION_STAT_KEYS = ("extraction_chunks", "failed_chunks")

# one thread for all ingests: pymupdf can crash when used from several at once, and parallel embedding could run out of memory
_heavy_thread = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ingest-heavy")


async def _run_heavy(step: Callable, *args) -> Any:
    """runs a slow local step off the event loop, so the server keeps answering requests"""
    # carries the job's log fields into the thread
    context = contextvars.copy_context()
    return await asyncio.get_running_loop().run_in_executor(_heavy_thread, context.run, step, *args)


def extract_headers_for_seed(text: str) -> str:
    """extracts h1/h2/h3 headers for seed extraction. pure function, no side effects."""
    headers = []
    for line in text.split("\n"):
        if re.match(r"^#{1,3}\s+(.+)$", line):
            headers.append(line.strip())
    return "\n".join(headers)

class IngestionProcessor:
    """
    orchestrates multi-step ingestion pipeline:
    download -> parse -> chunk -> embed -> extract graph -> resolve concepts
    """

    def __init__(
        self,
        job_id: str,
        file_key: str,
        llm: Optional[LLMKey] = None,
        user_id: str = None,
        retry_pending: bool = False,
    ):
        self.job_id = job_id
        # true when the queue will redeliver this job after a transient failure
        self.retry_pending = retry_pending
        self.file_key = file_key
        self.llm = llm
        self.user_id = user_id
        
        self.storage = get_storage_service()
        self.pdf_service = PDFService()
        self.splitter = RecursiveMarkdownSplitter()
        self.jobs = get_job_service()
        self.builder = GraphBuilder()
        self.connector = GraphConnector() # lazily uses self.embedder in process()
        
    async def process(self) -> Dict[str, Any]:
        """runs the full pipeline asynchronously"""
        db = SessionLocal()
        self.timings = {}
        pipeline_start = time.time()
        project_id = None  # bound early so the except block can always read it
        
        try:
            self.jobs.update_progress(self.job_id, "processing", 10)
            
            job_info = self.jobs.get_job(self.job_id)
            metadata = job_info.get("metadata", {})
            # read before anything can fail, so the except block can mark the project failed
            project_id = metadata.get("project_id")
            # failed earlier, and now running again: a retry, or a job that started after the cleanup gave up on it
            project = db.query(models.Project).filter(models.Project.id == project_id).first() if project_id else None
            if project and project.status == "failed":
                project.status = "processing"
                db.commit()

            # download file from storage
            logger.info(f"downloading the pdf of project {project_id}")
            file_bytes = await asyncio.to_thread(self.storage.download_file, self.file_key)
            self.jobs.update_progress(self.job_id, "processing", 20)
            
            if metadata.get("message"):
                # a new attempt is running, so the previous attempt's retry notice no longer applies
                self.jobs.update_metadata(self.job_id, {"message": None})
            
            filename = metadata.get("filename", "unknown.pdf")
            
            # the key comes only from the queue payload; it is never persisted.
            llm = require_llm_key(self.llm)
            user_id = self.user_id or metadata.get("user_id")

            self.embedder = EmbeddingService()

            # project embedder into connector and builder's resolver for lazy use
            self.connector._embeddings = self.embedder
            if self.builder.resolver:
                self.builder.resolver._embedder = self.embedder
            
            if not project_id:
                raise ValueError(f"No project_id found in metadata for job {self.job_id}. Cannot process file without a parent project.")
            
            # check if file already exists to avoid duplicates on retry
            db_file = db.query(models.File).filter(
                models.File.project_id == project_id,
                models.File.s3_path == self.file_key
            ).first()
            
            if not db_file:
                db_file = models.File(
                    project_id=project_id,
                    filename=filename,
                    s3_path=self.file_key,
                    content=""
                )
                db.add(db_file)
                db.flush()
            else:
                logger.info(f"file {db_file.id} already exists in project {project_id}, skipping duplicate creation.")

            # another ingest can hold the heavy thread for minutes, too long to keep a transaction and its connection
            db.commit()

            # parse pdf to markdown
            logger.info("parsing pdf...")
            parse_start = time.time()
            markdown_content = await _run_heavy(self.pdf_service.extract_content, file_bytes)
            
            if not markdown_content.strip():
                raise ValueError(EMPTY_PDF_MESSAGE)
                
            db_file.content = markdown_content
            db.commit()
            self.timings['pdf_parsing'] = time.time() - parse_start
            self.jobs.update_progress(self.job_id, "processing", 40)

            # chunk text and generate embeddings
            logger.info("chunking and embedding...")
            embed_start = time.time()
            chunks = self.splitter.split_text(markdown_content)
            await self._save_chunks(db, db_file.id, chunks)
            self.timings['chunking_and_embedding'] = time.time() - embed_start
            # before progress reaches 60, where the project list starts showing counts: a retry still holds the last attempt's
            self.jobs.update_metadata(self.job_id, {"extraction_done": None})
            self.jobs.update_progress(self.job_id, "processing", 60)

            # extract conceptual graph (stateful windowing)
            logger.info("extracting conceptual graph...")
            extract_start = time.time()
            # the first client for a provider loads its library, which takes seconds; the steps below then build theirs at once
            await asyncio.to_thread(text_agent, llm)
            
            # check for cached results first
            cached_extraction = self.jobs.get_extraction_cache(self.job_id)
            if cached_extraction:
                logger.info(f"using cached extraction results for job {self.job_id}")
                # reconstruct pydantic objects from cached dicts
                from schemas.graph import GraphData
                graph_data = [GraphData(**g) for g in cached_extraction]
                extraction_stats = {k: metadata.get(k, 0) for k in EXTRACTION_STAT_KEYS}
            else:
                graph_data, extraction_stats = await self._run_graph_extraction(markdown_content, llm)
                # stats live in metadata so a retry that reuses the cache still reports them
                self.jobs.update_metadata(self.job_id, extraction_stats)
                # cache the results for potential retries
                self.jobs.set_extraction_cache(self.job_id, [g.model_dump() for g in graph_data])
                
            self.timings['total_extraction'] = time.time() - extract_start
            self.jobs.update_progress(self.job_id, "processing", 80)
            
            # resolve and merge concepts
            logger.info("resolving concepts...")
            resolved_graph = await _run_heavy(self.builder.build, graph_data)

            # filter invalid nodes (date regex + llm validation)
            logger.info("filtering invalid concepts...")
            filter_start = time.time()
            date_invalid = get_date_like_ids(resolved_graph)
            remaining_ids = [n.id for n in resolved_graph.nodes if n.id not in date_invalid]
            validator = ConceptValidator(llm)
            llm_invalid = await validator.get_invalid_concepts(remaining_ids)
            all_invalid = date_invalid | llm_invalid
            filtered_graph = filter_invalid_nodes(resolved_graph, all_invalid)
            self.timings['concept_validation'] = time.time() - filter_start

            # connectivity phase: ensure graph is a single connected component
            logger.info("connecting orphan components...")
            connected_graph = await _run_heavy(self.connector.connect_orphans, filtered_graph)

            # fix degree-0 nodes
            logger.info("fixing degree-0 nodes...")
            orphan_svc = OrphanLinkService(llm)
            connected_graph = await orphan_svc.fix_degree_zero_nodes(connected_graph)

            graph_dump = connected_graph.model_dump()
            
            # persist graph to db
            logger.info("persisting graph to database...")
            persistence = GraphPersistenceService(db)
            persistence.save_graph(str(project_id), connected_graph)

            self.timings['total_pipeline'] = time.time() - pipeline_start

            # finalize job
            self.jobs.update_progress(self.job_id, "completed", 100, {
                "chunks_count": len(chunks),
                "graph_nodes": len(connected_graph.nodes),
                "graph_preview": graph_dump,
                "timings": self.timings,
                **extraction_stats,
            })
            
            # update project status to complete
            project = db.query(models.Project).filter(models.Project.id == project_id).first()
            if project:
                project.status = "complete"
                db.commit()
            
            failed_chunks = extraction_stats.get("failed_chunks")
            if failed_chunks:
                logger.warning(
                    f"pipeline complete with parts missing: project {project_id}, "
                    f"{failed_chunks} of {extraction_stats['extraction_chunks']} chunks failed"
                )
            else:
                logger.success(f"pipeline complete: project {project_id} is now live")
            
            return {
                "project_id": str(project_id),
                "file_id": str(db_file.id),
                "chunks": len(chunks),
                "graph": graph_dump,
                **extraction_stats,
            }

        except Exception as e:
            if is_transient(e) and self.retry_pending:
                # job and project stay "processing" so the ui keeps polling; the worker's 500 makes the queue retry
                self.jobs.update_metadata(self.job_id, {"message": RETRYING_MESSAGE})
                raise
            self.jobs.update_progress(self.job_id, "failed", details={"error": describe_error(e)})
            
            # update project status to failed
            try:
                if project_id:
                    # after a failed save, the session refuses every query until it's rolled back
                    db.rollback()
                    project = db.query(models.Project).filter(models.Project.id == project_id).first()
                    if project:
                        project.status = "failed"
                        db.commit()
            except Exception as db_err:
                logger.exception(f"failed to update project status: {db_err}")
                
            raise e
        finally:
            db.close()

    async def _save_chunks(self, db, file_id, chunks) -> None:
        """embeds and stores chunks unless a previous attempt already saved this exact set"""
        chunk_texts = [c.page_content for c in chunks]
        chunk_filter = models.Chunk.file_id == file_id
        stored = db.query(models.Chunk.content, models.Chunk.embedding_model).filter(chunk_filter).all()

        if stored and sorted(content for content, _ in stored) == sorted(chunk_texts) and all(
            model == self.embedder.model_name for _, model in stored
        ):
            logger.info(f"reusing {len(stored)} saved chunks for file {file_id}")
            return

        # same reason as before parsing: the wait for the heavy thread can be long
        db.commit()
        vectors = await _run_heavy(self.embedder.get_embeddings, chunk_texts)

        if stored:
            logger.warning(f"replacing {len(stored)} stale chunks for file {file_id}")
        # even when none were stored above: another run of this job may have saved its own during the wait
        # same transaction as the insert, so a failed attempt never leaves a partial or mixed set
        db.query(models.Chunk).filter(chunk_filter).delete(synchronize_session=False)

        db.add_all([
            models.Chunk(
                file_id=file_id,
                content=chunk.page_content,
                embedding_384=vectors[i],
                embedding_model=self.embedder.model_name,
                chunk_metadata=chunk.metadata
            ) for i, chunk in enumerate(chunks)
        ])
        db.commit()

    async def _run_graph_extraction(
        self,
        text: str,
        llm: LLMKey,
    ) -> Tuple[List[Any], Dict[str, int]]:
        """runs per-chunk extraction (step 1 seed + step 2 map). returns graphs and chunk counts."""

        extraction_chunks = create_extraction_chunks(text, chunk_size=8000, overlap=200)
        # before the seed call, so the list shows 0 of the total while the seed is found
        self._save_parts_done(0, len(extraction_chunks))

        # step 1: global seed from headers (h1/h2/h3)
        header_text = self._extract_headers(text)
        seed_ids: List[str] = []
        if header_text:
            logger.info("extracting global seed from headers...")
            seed_start = time.time()
            try:
                seed_extractor = SeedExtractor(llm)
                seed_ids = await seed_extractor.extract_seed_from_headers(header_text)
                if hasattr(self, "timings"):
                    self.timings["global_seed"] = time.time() - seed_start
                logger.info(f"extracted {len(seed_ids)} seed concept IDs from headers")
            except Exception as e:
                logger.warning(f"seed extraction failed, continuing without seed: {describe_error(e)}")

        # step 2: extract from each chunk (~8k chars)
        logger.info(f"extracting graph from {len(extraction_chunks)} chunks...")

        chunk_extractor = ChunkExtractor(llm)
        sem = asyncio.Semaphore(5)  # limit concurrent provider calls

        failures: List[Exception] = []
        done = 0

        async def extract_one(chunk_obj, idx: int):
            nonlocal done
            async with sem:
                logger.info(f"extracting chunk {idx + 1}/{len(extraction_chunks)}...")
                try:
                    return await chunk_extractor.extract_from_chunk(
                        chunk_obj.page_content,
                        seed_list=seed_ids if seed_ids else None,
                    )
                except Exception as e:
                    logger.warning(
                        f"chunk {idx + 1}/{len(extraction_chunks)} extraction failed: {describe_error(e)}"
                    )
                    failures.append(e)
                    return None
                finally:
                    done += 1
                    self._save_parts_done(done, len(extraction_chunks))

        extracted_graphs = await asyncio.gather(
            *(
                extract_one(c, i)
                for i, c in enumerate(extraction_chunks)
            )
        )

        # nothing extracted means an empty graph; surface the cause (e.g. a bad key) instead
        if extraction_chunks and len(failures) == len(extraction_chunks):
            raise failures[0]

        stats = {"extraction_chunks": len(extraction_chunks), "failed_chunks": len(failures)}
        return [g for g in extracted_graphs if g and g.nodes], stats

    def _save_parts_done(self, done: int, total: int) -> None:
        """progress the project list shows; a failed part counts as done"""
        # called on the event loop, never from a thread: the write replaces the whole metadata, so a late one would undo newer values
        try:
            self.jobs.update_metadata(self.job_id, {"extraction_chunks": total, "extraction_done": done})
        except Exception as e:
            logger.warning(f"could not save extraction progress: {describe_error(e)}")

    def _extract_headers(self, text: str) -> str:
        """extracts h1/h2/h3 headers for seed extraction (regex)"""
        return extract_headers_for_seed(text)
