import unittest
from io import BytesIO
from unittest.mock import MagicMock, patch
from fastapi import HTTPException
from starlette.datastructures import UploadFile, Headers

from app.services.document.pipeline import (
    is_supported_pdf,
    extract_and_clean_pdf_text,
    index_extracted_document,
)
from app.services.interview.context_builder import (
    check_role_jd_conflict_via_store,
    _extract_user_chunks,
)
from app.services.interview.evaluator import evaluate_full_session, _zero_turn
from app.schemas.interview import EvaluateSessionRequest, SessionQAPair


class TestRefactoredModules(unittest.TestCase):
    def test_is_supported_pdf_accepts_pdf_ext_or_mime_and_rejects_others(self):
        pdf_ext = UploadFile(filename="resume.pdf", file=BytesIO(b"%PDF-1.4"))
        pdf_mime = UploadFile(
            filename="blob",
            file=BytesIO(b"%PDF-1.4"),
            headers=Headers({"content-type": "application/pdf"}),
        )
        txt_file = UploadFile(
            filename="notes.txt",
            file=BytesIO(b"hello"),
            headers=Headers({"content-type": "text/plain"}),
        )
        self.assertTrue(is_supported_pdf(pdf_ext))
        self.assertTrue(is_supported_pdf(pdf_mime))
        self.assertFalse(is_supported_pdf(txt_file))

    @patch("app.services.document.pipeline.ocr_pdf")
    @patch("app.services.document.pipeline.extract_pdf_text")
    def test_extract_and_clean_pdf_text_uses_ocr_fallback_and_raises_422_on_empty_failure(
        self, mock_extract, mock_ocr
    ):
        mock_extract.return_value = "Hi"
        mock_ocr.return_value = "Experienced Backend Engineer with Python, FastAPI, PostgreSQL and Docker skills."
        text, method = extract_and_clean_pdf_text("dummy.pdf")
        self.assertEqual(method, "ocr")
        self.assertIn("Backend Engineer", text)

        mock_extract.return_value = ""
        mock_ocr.side_effect = RuntimeError("tesseract not installed")
        with self.assertRaises(HTTPException) as ctx:
            extract_and_clean_pdf_text("scanned.pdf")
        self.assertEqual(ctx.exception.status_code, 422)

    @patch("app.services.document.pipeline.ChromaStore")
    def test_index_extracted_document_skips_missing_user_or_docs_and_indexes_valid(self, mock_store_cls):
        indexed, count, chunks = index_extracted_document({}, lambda d: [{"content": "x"}], None, "doc1", "resume")
        self.assertEqual((indexed, count, chunks), (False, 0, []))

        indexed, count, chunks = index_extracted_document({}, lambda d: [], "user1", "doc1", "resume")
        self.assertEqual((indexed, count, chunks), (False, 0, []))

        store_inst = MagicMock()
        store_inst.add_documents.return_value = [{"id": "c1", "document": "x", "embedding": [0.1]}]
        mock_store_cls.return_value = store_inst

        indexed, count, chunks = index_extracted_document(
            {"skills": ["Python"]},
            lambda d: [{"content": "Python", "metadata": {"section": "skills"}}],
            "user1",
            "doc1",
            "resume",
        )
        self.assertTrue(indexed)
        self.assertEqual(count, 1)
        self.assertEqual(len(chunks), 1)
        store_inst.add_documents.assert_called_once()

    def test_extract_user_chunks_and_conflict_checker(self):
        store = MagicMock()
        store.search.return_value = {
            "documents": [["Experience: built PyTorch NLP models", "   ", "Trained transformers"]],
            "metadatas": [[{"section": "requirements"}, {}, {"section": "skills"}]],
        }
        chunks = _extract_user_chunks(store, "skills", "u1", "jd_1", 3, "jd", include_section_tag=True)
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[0], "[REQUIREMENTS] Experience: built PyTorch NLP models")

        with patch("app.services.interview.context_builder._llm_role_jd_arbiter") as mock_arb:
            mock_arb.return_value = {
                "verdict": "mismatch",
                "reason": "Frontend Engineer role conflicts with Data Scientist JD.",
            }
            conflict = check_role_jd_conflict_via_store(
                role="Frontend Engineer",
                jd_id="jd_1",
                user_id="u1",
                store=store,
            )
            self.assertIsNotNone(conflict)
            self.assertIn("Frontend Engineer", conflict)

    def test_evaluate_full_session_handles_all_skipped_transcript(self):
        req = EvaluateSessionRequest(
            role="Backend Engineer",
            difficulty="intermediate",
            transcript=[
                SessionQAPair(question_index=0, question="Q1", section_id="introduction", answer="Skipped", is_skipped=True)
            ],
        )
        res = evaluate_full_session(req)
        self.assertEqual(res.overall_score, 0.0)
        self.assertEqual(res.rating_label, "Needs fundamentals")
        self.assertEqual(res.evaluations, [])
        self.assertEqual(res.source, "empty_session")

        zero = _zero_turn(2, "dsa")
        self.assertEqual(zero.question_index, 2)
        self.assertEqual(zero.section_id, "dsa")
        self.assertEqual(zero.completeness, 0.0)


if __name__ == "__main__":
    unittest.main()
