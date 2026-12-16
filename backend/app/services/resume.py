"""Resume PDF -> clean text -> overlapping chunks for RAG."""
import io
import re

from pypdf import PdfReader


class ResumeError(ValueError):
    pass


def extract_text(pdf_bytes: bytes, max_pages: int = 10) -> str:
    try:
        reader = PdfReader(io.BytesIO(pdf_bytes))
    except Exception as exc:  # corrupt / not a PDF
        raise ResumeError("This file could not be read as a PDF.") from exc
    if reader.is_encrypted:
        raise ResumeError("Password-protected PDFs are not supported. Please upload an unlocked copy.")
    if len(reader.pages) > max_pages:
        raise ResumeError(f"Resume is longer than {max_pages} pages.")
    text = "\n".join((page.extract_text() or "") for page in reader.pages)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if len(text) < 80:
        raise ResumeError(
            "We couldn't find readable text in this PDF (it may be a scanned image). "
            "Please upload a text-based PDF."
        )
    return text


def chunk_text(text: str, size: int = 600, overlap: int = 120) -> list[str]:
    """Split on paragraph/line boundaries into ~size-character chunks with overlap."""
    lines = [l.strip() for l in text.split("\n") if l.strip()]
    chunks, current = [], ""
    for line in lines:
        if len(current) + len(line) + 1 > size and current:
            chunks.append(current.strip())
            current = current[-overlap:] + " " + line
        else:
            current += " " + line
    if current.strip():
        chunks.append(current.strip())
    return chunks
