import logging
from typing import Any, Callable, Dict, List, Optional, Tuple
from fastapi import HTTPException, UploadFile

from app.services.document.pdf_parser import extract_pdf_text
from app.services.document.ocr import ocr_pdf
from app.services.document.cleaner import clean_text, has_meaningful_text
from app.services.vectorstore.chroma_store import ChromaStore

logger = logging.getLogger(__name__)


def is_supported_pdf(file: UploadFile) -> bool:
    """Checks whether an uploaded file is a PDF by extension or MIME content type."""
    has_pdf_ext = bool(file.filename and file.filename.lower().endswith(".pdf"))
    has_pdf_mime = bool(file.content_type and "pdf" in file.content_type.lower())
    return has_pdf_ext or has_pdf_mime


def extract_and_clean_pdf_text(file_path: str) -> Tuple[str, str]:
    """
    Extracts text from a PDF file on disk, falling back to OCR if embedded text
    is insufficient. Returns (cleaned_text, extraction_method).
    """
    try:
        text = extract_pdf_text(file_path)
        extraction_method = "pdf_text"

        if not has_meaningful_text(text):
            try:
                text = ocr_pdf(file_path)
                extraction_method = "ocr"
            except Exception as ocr_err:
                logger.debug(f"OCR fallback failed for {file_path}: {ocr_err}")
                if not text:
                    raise HTTPException(
                        status_code=422,
                        detail=f"Could not extract usable text from scanned PDF: {ocr_err}. Please upload a text-based PDF.",
                    )
        return clean_text(text), extraction_method
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve)) from ve


def index_extracted_document(
    parsed_doc: Any,
    to_documents_fn: Callable[[Any], list],
    user_id: Optional[str],
    document_id: str,
    document_type: str,
) -> Tuple[bool, int, List[Dict[str, Any]]]:
    """
    Chunks and embeds an extracted Resume or JD into ChromaStore when indexing is requested.
    Returns (indexed, chunks_count, computed_chunks).
    """
    if not user_id:
        return False, 0, []

    documents = to_documents_fn(parsed_doc)
    if not documents:
        return False, 0, []

    store = ChromaStore()
    computed_chunks = store.add_documents(
        documents=documents,
        user_id=user_id,
        document_id=document_id,
        document_type=document_type,
    )
    return True, len(documents), computed_chunks
# Document ingestion pipeline and RAG schema alignment
