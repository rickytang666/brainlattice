import re

def strip_code_fence(raw: str) -> str:
    """remove a leading ``` or ```json fence and its closing fence, if present"""
    text = raw.strip()
    opener = re.match(r"^```[\w-]*[ \t]*\n?", text)
    if not opener:
        return text
    text = text[opener.end():].rstrip()
    # models sometimes stop before writing the closing fence
    if text.endswith("```"):
        text = text[:-3]
    return text.strip()


def repair_note_markdown(text: str, valid_concept_ids: set[str] | None = None) -> str:
    """
    repair common llm markdown issues in study notes.
    safe, non-destructive fixes.
    valid_concept_ids: if provided, [[x]] for x not in this set is converted to plain text (prevents broken links).
    """
    if not text or not text.strip():
        return text

    # strip invalid [[concept]] links (hallucinated concepts not in graph)
    if valid_concept_ids is not None:
        valid_lower = {c.lower() for c in valid_concept_ids}

        def replace_invalid_link(match: re.Match) -> str:
            concept = match.group(1).strip()
            return concept if concept.lower() not in valid_lower else match.group(0)

        text = re.sub(r'\[\[([^\]]+)\]\]', replace_invalid_link, text)

    # unwrap if llm wrapped entire output in ```markdown or ``` code block
    text = text.strip()
    for opener in (r'```\s*markdown\s*\n', r'```\s*md\s*\n', r'```\s*\n'):
        if re.match(opener, text, re.IGNORECASE):
            text = re.sub(opener, '', text, count=1, flags=re.IGNORECASE)
            break
    if text.endswith('```'):
        text = text[:-3].rstrip()

    # normalize [text](text) -> [[text]] for frontend link parsing
    text = re.sub(r'\[([^\]]+)\]\(\1\)', r'[[\1]]', text, flags=re.IGNORECASE)

    # convert html superscript/subscript to latex
    # base is any non-whitespace, non-< chars immediately before the tag
    text = re.sub(r'([^<\s]*)<sup>([^<]+)</sup>', r'$\1^{\2}$', text)
    text = re.sub(r'([^<\s]*)<sub>([^<]+)</sub>', r'$\1_{\2}$', text)

    # fix isolated/unpaired delimiters that break rendering
    # odd $ (latex) - remove last stray $
    if text.count('$') % 2 == 1:
        text = text.rsplit('$', 1)[0] + text.rsplit('$', 1)[1]
    # odd number of ``` - remove trailing unclosed fence
    fence_count = text.count('```')
    if fence_count % 2 == 1:
        text = text.rsplit('```', 1)[0] + text.rsplit('```', 1)[1]
    # odd ` (inline code) - remove last stray backtick
    if text.count('`') % 2 == 1:
        text = text.rsplit('`', 1)[0] + text.rsplit('`', 1)[1]
    # odd ** (bold) - remove last stray **
    if text.count('**') % 2 == 1:
        parts = text.rsplit('**', 1)
        text = parts[0] + parts[1]

    # normalize excessive newlines (keep max 2 consecutive)
    text = re.sub(r'\n{3,}', '\n\n', text)

    # fix list items missing space after marker: "-word" or "*word" -> "- word" / "* word"
    text = re.sub(r'^(\s*)([-*])([^\s*\-])', r'\1\2 \3', text, flags=re.MULTILINE)

    # fix numbered list missing space: "1.word" -> "1. word"
    text = re.sub(r'^(\s*)(\d+)\.([^\s\d])', r'\1\2. \3', text, flags=re.MULTILINE)

    # trim each line, remove leading/trailing blank lines
    lines = [line.rstrip() for line in text.split('\n')]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()

    return '\n'.join(lines)
