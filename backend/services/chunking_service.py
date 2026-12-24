import re
from typing import List, Dict, Any
from dataclasses import dataclass

HEADING = re.compile(r'(#{1,6})\s+(.+)')
CODE_FENCE = re.compile(r'\s*(`{3,}|~{3,})([^`]*)')


def create_extraction_chunks(
    text: str,
    chunk_size: int = 8000,
    overlap: int = 200,
) -> List["Chunk"]:
    """
    Sliding-window chunker for per-chunk graph extraction.
    Produces larger chunks (~8k chars) to reduce LLM call count.
    """
    if not text.strip():
        return []
    chunks = []
    start = 0
    text_len = len(text)
    while start < text_len:
        end = min(start + chunk_size, text_len)
        chunk_text = text[start:end]
        chunks.append(Chunk(text=chunk_text, metadata={"start": start, "end": end}))
        if end >= text_len:
            break
        start = end - overlap
    return chunks


@dataclass
class Chunk:
    text: str
    metadata: Dict[str, Any]

    @property
    def page_content(self) -> str:
        """langchain-compatible alias for text"""
        return self.text

class RecursiveMarkdownSplitter:
    """recursive markdown splitter respecting headers and structure"""
    
    def __init__(self, chunk_size: int = 1000, chunk_overlap: int = 200):
        self.chunk_size = chunk_size
        self.chunk_overlap = chunk_overlap

    def split_text(self, text: str) -> List[Chunk]:
        """split text into chunks preserving hierarchy"""
        # split by headers first
        sections = self._split_by_headers(text)
        
        final_chunks = []
        for section in sections:
            # keep small sections as-is
            if len(section['text']) <= self.chunk_size:
                final_chunks.append(Chunk(
                    text=section['text'], 
                    metadata=section['metadata']
                ))
            else:
                # recursively split large sections
                sub_chunks = self._recursive_split(
                    section['text'], 
                    section['metadata']
                )
                final_chunks.extend(sub_chunks)
                
        return self._carry_headings_forward(final_chunks)

    @staticmethod
    def _is_heading_only(chunk: Chunk) -> bool:
        # a piece of a long code block can be all comments, so the line must also be its section's heading
        heading = HEADING.fullmatch(chunk.text.strip())
        # startswith, since a long paragraph is split after "1." in a title like "1. Introduction"
        return heading is not None and any(title.startswith(heading.group(2)) for title in chunk.metadata['headers'][-1:])

    def _carry_headings_forward(self, chunks: List[Chunk]) -> List[Chunk]:
        """merge heading-only chunks into the next chunk so every chunk has body text"""
        merged = []
        pending = []
        for chunk in chunks:
            # _recursive_split can emit an empty chunk when the first paragraph nearly fills chunk_size
            if not chunk.text.strip():
                continue
            if self._is_heading_only(chunk):
                pending.append(chunk.text)
                continue
            if pending:
                # keeps the next chunk's metadata, which holds the deepest header path
                chunk = Chunk(text='\n'.join(pending + [chunk.text]), metadata=chunk.metadata)
                pending = []
            merged.append(chunk)
        # trailing headings with no body anywhere after them carry nothing worth embedding
        return merged

    @staticmethod
    def _fenced_lines(lines: List[str]) -> set[int]:
        """line numbers inside fenced code blocks, where a # starts a comment"""
        fences = [(number, *fence.groups()) for number, line in enumerate(lines) if (fence := CODE_FENCE.fullmatch(line))]
        fenced = set()
        never_closed = set()
        block_end = -1
        for position, (start, opening, _) in enumerate(fences):
            if start <= block_end or opening in never_closed:
                continue
            for later in range(position + 1, len(fences)):
                end, closing, info = fences[later]
                if closing.startswith(opening) and not info.strip():
                    fenced.update(range(start, end + 1))
                    block_end = end
                    break
            else:
                # a stray fence is skipped, or it would hide every later heading
                never_closed.add(opening)
        return fenced

    def _split_by_headers(self, text: str) -> List[Dict[str, Any]]:
        """parse content into sections based on markdown headers"""
        lines = text.split('\n')
        sections = []
        current_headers = [] 
        current_buffer = []
        
        fenced_lines = self._fenced_lines(lines)
        for number, line in enumerate(lines):
            header_match = None if number in fenced_lines else HEADING.fullmatch(line)
            
            if header_match:
                # flush previous section
                if current_buffer:
                    content = '\n'.join(current_buffer).strip()
                    if content:
                        sections.append({
                            'text': content,
                            'metadata': {'headers': list(current_headers)}
                        })
                    current_buffer = []
                
                # update header hierarchy
                level = len(header_match.group(1))
                title = header_match.group(2).strip()
                
                # truncate deeper levels to maintain hierarchy
                if len(current_headers) >= level:
                    current_headers = current_headers[:level-1]
                
                current_headers.append(title)
                current_buffer.append(line)
            else:
                current_buffer.append(line)
        
        # flush final section
        if current_buffer:
            content = '\n'.join(current_buffer).strip()
            if content:
                sections.append({
                    'text': content,
                    'metadata': {'headers': list(current_headers)}
                })
                
        return sections

    def _recursive_split(self, text: str, metadata: Dict[str, Any]) -> List[Chunk]:
        """split large text blocks by paragraph then sentence"""
        chunks = []
        paragraphs = re.split(r'\n\n+', text)
        
        current_chunk = []
        current_len = 0
        
        for para in paragraphs:
            para_len = len(para)
            
            # handle oversized paragraphs
            if para_len > self.chunk_size:
                # flush current chunk
                if current_chunk:
                    chunks.append(Chunk(
                        text='\n\n'.join(current_chunk),
                        metadata=metadata
                    ))
                    current_chunk = []
                    current_len = 0
                
                # split by sentences
                sentences = re.split(r'(?<=[.!?])\s+', para)
                sent_buffer = []
                sent_len = 0
                
                for sent in sentences:
                    if sent_len + len(sent) > self.chunk_size:
                        if sent_buffer:
                            chunks.append(Chunk(
                                text=' '.join(sent_buffer),
                                metadata=metadata
                            ))
                        sent_buffer = [sent]
                        sent_len = len(sent)
                    else:
                        sent_buffer.append(sent)
                        sent_len += len(sent)
                
                if sent_buffer:
                    chunks.append(Chunk(
                        text=' '.join(sent_buffer),
                        metadata=metadata
                    ))
            
            # aggregate normal-sized paragraphs
            elif current_len + para_len + 2 > self.chunk_size:
                chunks.append(Chunk(
                    text='\n\n'.join(current_chunk),
                    metadata=metadata
                ))
                current_chunk = [para]
                current_len = para_len
            else:
                current_chunk.append(para)
                current_len += para_len + 2
        
        # flush final chunk
        if current_chunk:
            chunks.append(Chunk(
                text='\n\n'.join(current_chunk),
                metadata=metadata
            ))
            
        return chunks
