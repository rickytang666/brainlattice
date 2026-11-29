import pytest
import sys
import os

# fix path
sys.path.append(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from services.chunking_service import RecursiveMarkdownSplitter

@pytest.fixture
def splitter():
    return RecursiveMarkdownSplitter(chunk_size=50, chunk_overlap=0)

def test_split_by_headers(splitter):
    """test header parsing and metadata"""
    text = """# Header 1
Some content.

## Header 2
More content.

# Header 3
Final content.
"""
    chunks = splitter.split_text(text)
    
    # header 1 context
    assert "Header 1" in chunks[0].text
    assert chunks[0].metadata['headers'] == ['Header 1']
    
    # header 2 nested under header 1
    assert "Header 2" in chunks[1].text
    assert chunks[1].metadata['headers'] == ['Header 1', 'Header 2']
    
    # header 3 resets context
    assert "Header 3" in chunks[2].text
    assert chunks[2].metadata['headers'] == ['Header 3']

def test_recursive_split_blocks():
    """test splitting of large text blocks"""
    splitter = RecursiveMarkdownSplitter(chunk_size=20, chunk_overlap=0)
    text = "# Title\n\nThis paragraph is long. It should get split. It exceeds twenty chars."
    
    chunks = splitter.split_text(text)
    
    assert len(chunks) > 1
    for chunk in chunks:
        assert len(chunk.text) > 0
        assert chunk.metadata['headers'] == ['Title']

def test_hierarchy_preservation():
    """test deep hierarchy tracking"""
    text = """
# Root
## Child A
Content A.
### Grandchild A1
Content A1.
## Child B
Content B.
    """
    splitter = RecursiveMarkdownSplitter(chunk_size=1000)
    chunks = splitter.split_text(text)
    
    # verify grandchild context
    a1_chunk = next(c for c in chunks if "Content A1" in c.text)
    assert a1_chunk.metadata['headers'] == ['Root', 'Child A', 'Grandchild A1']
    
    # verify sibling context resets previous child
    b_chunk = next(c for c in chunks if "Content B" in c.text)
    assert b_chunk.metadata['headers'] == ['Root', 'Child B']


def _assert_no_heading_only(chunks):
    for chunk in chunks:
        body = [line for line in chunk.text.split('\n') if line.strip() and not line.startswith('#')]
        assert body, f"heading-only chunk: {chunk.text!r}"


def test_heading_followed_by_subheading_merges():
    """a heading with no body joins the subheading's chunk"""
    text = "## Light reactions\n### Photosystem II\nPhotosystem II absorbs light and splits water."
    chunks = RecursiveMarkdownSplitter().split_text(text)

    assert len(chunks) == 1
    assert chunks[0].text == text
    assert chunks[0].metadata['headers'] == ['Light reactions', 'Photosystem II']


def test_heading_not_flushed_alone_in_long_section():
    """heading paragraph is carried into the next chunk when the next paragraph overflows"""
    splitter = RecursiveMarkdownSplitter(chunk_size=50, chunk_overlap=0)
    body = "Chlorophyll absorbs mostly blue and red light."
    text = f"# Pigments\n\n{body}\n\n{body}"
    chunks = splitter.split_text(text)

    _assert_no_heading_only(chunks)
    assert chunks[0].text.startswith("# Pigments\n")
    assert body in chunks[0].text
    assert all(c.metadata['headers'] == ['Pigments'] for c in chunks)


def test_heading_carried_into_oversized_paragraph_split():
    """heading before a sentence-split paragraph lands in the first sentence chunk"""
    splitter = RecursiveMarkdownSplitter(chunk_size=40, chunk_overlap=0)
    text = "# Calvin cycle\n\nRubisco fixes carbon dioxide. The cycle makes sugar. It needs ATP and NADPH."
    chunks = splitter.split_text(text)

    _assert_no_heading_only(chunks)
    assert chunks[0].text.startswith("# Calvin cycle\n")


def test_chained_headings_carry_through():
    """several bodiless headings in a row all land in the first chunk with text"""
    text = "# Biology\n\n## Plants\n\n### Leaves\nLeaves host chloroplasts."
    chunks = RecursiveMarkdownSplitter().split_text(text)

    assert len(chunks) == 1
    assert "# Biology" in chunks[0].text and "## Plants" in chunks[0].text
    assert chunks[0].metadata['headers'] == ['Biology', 'Plants', 'Leaves']


def test_empty_chunk_dropped_without_stray_newline():
    """a near-full first paragraph flushes an empty buffer, which must not leak into the next chunk"""
    splitter = RecursiveMarkdownSplitter(chunk_size=20, chunk_overlap=0)
    first = "a" * 19
    chunks = splitter.split_text(f"{first}\n\nmore text")

    assert [c.text for c in chunks] == [first, "more text"]


def test_trailing_headings_dropped():
    """headings with no body after them produce no chunk"""
    chunks = RecursiveMarkdownSplitter().split_text("Intro text.\n\n# Appendix\n## Empty")

    assert [c.text for c in chunks] == ["Intro text."]
