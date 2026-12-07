import os
import uuid
import tempfile
from typing import Optional
from fastapi import APIRouter, UploadFile, File, Form, HTTPException

from app.core.config import settings
from app.services.document.cleaner import clean_text, has_meaningful_text
from app.services.document.pipeline import (
    is_supported_pdf,
    extract_and_clean_pdf_text,
    index_extracted_document,
)
from app.services.extraction.jd_extractor import JDExtractor
from app.services.processing.chunker import jd_to_documents

router = APIRouter(prefix="/jd", tags=["JD"])


@router.post("/extract")
async def extract_jd(
    file: Optional[UploadFile] = File(None),
    text: Optional[str] = Form(None),
    user_id: Optional[str] = Form(None),
    document_id: Optional[str] = Form(None),
    index_document: bool = Form(False),
):
    if text and text.strip():
        jd_text = clean_text(text)
    elif file:
        if not is_supported_pdf(file):
            raise HTTPException(
                status_code=400,
                detail="Only PDF files (.pdf) are supported.",
            )

        with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as temp_file:
            temp_file.write(await file.read())
            temp_path = temp_file.name

        try:
            jd_text, _ = extract_and_clean_pdf_text(temp_path)
        finally:
            if os.path.exists(temp_path):
                os.remove(temp_path)
    else:
        raise HTTPException(
            status_code=400,
            detail="Provide either JD text or a PDF file.",
        )

    if not has_meaningful_text(jd_text):
        raise HTTPException(
            status_code=400,
            detail="Could not extract meaningful JD content.",
        )

    if not settings.groq_api_key:
        raise HTTPException(
            status_code=503,
            detail="Job description extraction requires GROQ_API_KEY. Add a valid key to AIService/.env or backend/.env, then restart the AI service.",
        )

    try:
        result = JDExtractor().extract(jd_text)
    except Exception as extract_err:
        raise HTTPException(
            status_code=502,
            detail=f"Job description text was extracted, but AI parsing failed. ({extract_err})",
        ) from extract_err

    doc_id = document_id or str(uuid.uuid4())
    indexed, chunks_count, computed_chunks = (
        index_extracted_document(result, jd_to_documents, user_id, doc_id, "jd")
        if index_document
        else (False, 0, [])
    )

    return {
        "success": True,
        "jd": result.model_dump() if hasattr(result, "model_dump") else result,
        "indexed": indexed,
        "chunks_count": chunks_count,
        "chunks": computed_chunks,
        "document_id": doc_id if indexed else document_id,
        "user_id": user_id,
    }
