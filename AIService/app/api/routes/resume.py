from typing import Optional
import os
import uuid
from fastapi import APIRouter, UploadFile, File, Form, HTTPException

from app.core.config import settings
from app.services.document.pipeline import (
    is_supported_pdf,
    extract_and_clean_pdf_text,
    index_extracted_document,
)
from app.services.extraction.resume_extractor import ResumeExtractor
from app.services.processing.chunker import resume_to_documents

router = APIRouter(
    prefix="/resume",
    tags=["Resume"],
)

UPLOAD_DIR = "uploads"
os.makedirs(UPLOAD_DIR, exist_ok=True)


@router.post("/extract")
async def extract_resume(
    file: UploadFile = File(...),
    user_id: Optional[str] = Form(None),
    document_id: Optional[str] = Form(None),
    index_document: bool = Form(False),
):
    if not is_supported_pdf(file):
        raise HTTPException(
            status_code=400,
            detail="Only PDF files (.pdf) are supported.",
        )

    file_path = os.path.join(UPLOAD_DIR, f"{uuid.uuid4()}.pdf")

    try:
        contents = await file.read()
        with open(file_path, "wb") as f:
            f.write(contents)

        text, extraction_method = extract_and_clean_pdf_text(file_path)

        if not text or len(text.strip()) < 30:
            raise HTTPException(
                status_code=422,
                detail="Uploaded PDF contains insufficient text to process as a resume. Please upload a document with readable text or valid experience sections.",
            )

        if not settings.groq_api_key:
            raise HTTPException(
                status_code=503,
                detail="Resume extraction requires GROQ_API_KEY. Add a valid key to AIService/.env or backend/.env, then restart the AI service.",
            )

        try:
            resume = ResumeExtractor().extract(text)
        except Exception as extract_err:
            raise HTTPException(
                status_code=502,
                detail=f"Resume text was extracted, but AI parsing failed. Check GROQ_API_KEY and the AI service logs. ({extract_err})",
            ) from extract_err

        doc_id = document_id or str(uuid.uuid4())
        indexed, chunks_count, computed_chunks = (
            index_extracted_document(resume, resume_to_documents, user_id, doc_id, "resume")
            if index_document
            else (False, 0, [])
        )

        return {
            "success": True,
            "extraction_method": extraction_method,
            "resume": resume.model_dump(),
            "indexed": indexed,
            "chunks_count": chunks_count,
            "chunks": computed_chunks,
            "document_id": doc_id if indexed else document_id,
            "user_id": user_id,
        }
    finally:
        if os.path.exists(file_path):
            os.remove(file_path)
# Resume FastAPI route OpenAPI alignment
