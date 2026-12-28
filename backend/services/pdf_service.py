import io
import logging
import re

import fitz

# must run before the next import, which otherwise prints an ad for another package
fitz.no_recommend_layout()
import pymupdf4llm

from core.errors import UNREADABLE_PDF_MESSAGE, UserFacingError

logger = logging.getLogger(__name__)

# far longer than any comment banner, so a marked heading can't be confused with a line of code
HEADING_MARK = "#" * 100

def heading_marker(doc):
    """classify headings as the converter does by default, but mark each one"""
    headers = pymupdf4llm.IdentifyHeaders(doc)

    def prefix(span, page=None):
        header = headers.get_header_id(span, page=page)
        return HEADING_MARK + header if header else ""

    return prefix

def lift_headings_out_of_code(marked: str) -> str:
    """end a code block before a heading: the converter writes one that follows code inside the block"""
    lines = []
    in_code = False
    interrupted = False
    for line in marked.split("\n"):
        if line.startswith(HEADING_MARK):
            if in_code:
                lines.append("```")
                in_code = False
                interrupted = True
            lines.append(line.removeprefix(HEADING_MARK))
        elif interrupted and line.strip():
            interrupted = False
            # the converter's closing fence is dropped, since the block already ended
            if line != "```":
                lines += ["```", line]
                in_code = True
        else:
            if line == "```":
                in_code = not in_code
            lines.append(line)
    return "\n".join(lines)

def clean_markdown(text: str) -> str:
    """post-process markdown to fix common extraction issues"""
    # fix hyphenated words at line breaks
    text = re.sub(r'(\w+)-\n(\w+)', r'\1\2', text)
    
    # normalize multiple spaces
    text = re.sub(r' +', ' ', text)
    
    # limit excessive newlines (max 2 consecutive)
    text = re.sub(r'\n{3,}', '\n\n', text)
    
    # normalize bullet points
    text = text.replace('• ', '- ')
    
    # remove replacement characters
    text = text.replace('\ufffd', '')
    
    return text.strip()

def extract_text_from_pdf(pdf_content: bytes) -> str:
    """extract and clean markdown from pdf bytes"""
    pdf_file = io.BytesIO(pdf_content)
    try:
        doc = fitz.open(stream=pdf_file, filetype="pdf")
        # some damaged pdfs open fine and only fail here
        md_text = pymupdf4llm.to_markdown(doc, hdr_info=heading_marker(doc))
    # pymupdf raises plain RuntimeErrors for some damaged files
    except (RuntimeError, fitz.mupdf.FzErrorBase) as e:
        raise UserFacingError(UNREADABLE_PDF_MESSAGE) from e
    return clean_markdown(lift_headings_out_of_code(md_text))

class PDFService:
    """service wrapper for pdf extraction"""

    def extract_content(self, pdf: bytes) -> str:
        return extract_text_from_pdf(pdf)
