"""headings and code comments in a pdf must stay distinguishable all the way to the chunks."""

import fitz

from services.chunking_service import RecursiveMarkdownSplitter
from services.pdf_service import extract_text_from_pdf

BODY = [("Plain body text that sets the most common font size in the file.", "body")] * 4
CODE = [("# a comment", "code"), ("run(x)", "code")]
FONTS = {"title": (20, "hebo"), "section": (15, "hebo"), "body": (11, "helv"), "code": (10, "cour")}


def extract(lines):
    doc = fitz.open()
    page = doc.new_page()
    y = 60
    for text, kind in lines:
        size, font = FONTS[kind]
        y += size * 1.6
        page.insert_text((60, y), text, fontsize=size, fontname=font)
    return extract_text_from_pdf(doc.tobytes())


def section_titles(markdown):
    return [c.metadata["headers"][-1].strip("*") for c in RecursiveMarkdownSplitter().split_text(markdown)]


def test_heading_after_code_starts_its_own_section():
    markdown = extract([("Intro", "title"), *BODY, *CODE, ("Usage", "section"), *BODY, *CODE, ("End", "title"), *BODY])

    assert section_titles(markdown) == ["Intro", "Usage", "End"]
    assert markdown.count("```") == 4


def test_heading_between_two_code_blocks_splits_them():
    markdown = extract([("Intro", "title"), *BODY, *CODE, ("Usage", "section"), *CODE, *BODY])

    assert section_titles(markdown) == ["Intro", "Usage"]
    assert markdown.count("```\n# a comment\nrun(x)\n") == 2
    assert markdown.count("```") == 4


def test_heading_that_ends_the_page_after_code():
    markdown = extract([("Intro", "title"), *BODY, *CODE, ("Usage", "section")])

    assert markdown.endswith("```\n## **Usage**")
    assert markdown.count("```") == 2


def test_comment_banner_in_code_is_not_a_heading():
    markdown = extract([("Intro", "title"), *BODY, ("#" * 60 + " setup", "code"), ("run(x)", "code"), *BODY])

    assert section_titles(markdown) == ["Intro"]
    assert "#" * 60 + " setup" in markdown
