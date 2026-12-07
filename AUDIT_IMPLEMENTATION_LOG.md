# PrepBuddy – Software Design & Testing Audit & Implementation Record

This document records all fixes, refactorings, test additions, and documentation deliverables across the prior IT643 compliance remediation (Sections 1–4) and the subsequent PrepBuddy quality refactoring and verification pass (Sections 5–7).

---

## 1. Business Rule & Code Quality Fixes

| Area | Issue Resolved | File(s) Modified |
|---|---|---|
| **Rule 1: Document Isolation** | `startInterview` previously stored an explicitly passed `resumeId` or `jdId` without rejecting foreign/missing documents. Added `404` (not found) and `403` (not owned by `userId`) checks. | `backend/src/controllers/interview.controller.js` |
| **Rule 1: AI Service Auth** | `POST /rag/search/user` in FastAPI lacked `verify_ai_service_key`. Added `dependencies=[Depends(verify_ai_service_key)]`. | `AIService/app/api/routes/rag.py` |
| **Rule 2: Role KB Grounding** | `generate_section_batch` skipped `PrepBuddy_role_kb` when `resume_id` and `jd_id` were absent. Added `store.search_role(...)` fallback retrieval. | `AIService/app/services/interview/graph.py` |
| **Rule 3: Progression Guards** | `skipQuestion` did not reject `completed` sessions, and neither `followup` nor `skipQuestion` guarded against `evaluating` state. Added `400` state guards while preserving active interview flow. | `backend/src/controllers/interview.controller.js` |
| **Rule 4: Evaluation Context** | `finalizeSessionEvaluation` did not pass `userId`, and `evaluate_full_session` did not retrieve `resume_id`/`jd_id` chunks. Added `user_id` to `EvaluateSessionRequest` and context retrieval in `evaluate_full_session`. | `backend/src/controllers/interview.controller.js`, `backend/src/services/aiService.client.js`, `AIService/app/schemas/interview.py`, `AIService/app/services/interview/graph.py` |
| **Rule 5: Completion & Idempotency** | `endInterview` allowed report generation on 0-answer sessions, and `retryReport` could overwrite already-completed reports. Added minimum-answer check (`>= 1` answered/skipped) and idempotent completed-report return. | `backend/src/controllers/interview.controller.js` |
| **Code Smell Cleanup** | Removed duplicate `is_non_answer` function definition in `graph.py` (consolidated into one canonical implementation). | `AIService/app/services/interview/graph.py` |

---

## 2. Automated Test Additions

- **`backend/tests/unit/interview.scoring.test.js`:** Expanded from 2 basic assertions to full unit coverage of `finalizeSessionEvaluation` (index alignment, forced `0` score on `Non-Answer`/skipped turns, deterministic average overriding inflated LLM score), `endInterview` 0-answer guard, and `retryReport` idempotency.
- **`backend/tests/unit/interview.isolation_and_state.test.js`:** Added unit tests for `startInterview` cross-user `resumeId` rejection (`403`), missing `jdId` rejection (`404`), `skipQuestion` on `completed` session (`400`), and `followup` on `evaluating` session (`400`).
- **`AIService/tests/test_durability_and_security.py`:** Added `test_rag_search_user_requires_api_key` verifying `401` when `AI_SERVICE_API_KEY` is configured and header is missing.
- **`AIService/tests/test_section_batch.py`:** Added `test_generate_section_batch_queries_role_kb_when_no_docs` and `test_evaluate_full_session_injects_context`.

---

## 3. IT643 Root Documentation Deliverables

- **`UBIQUITOUS_LANGUAGE.md`:** Canonical domain glossary with `file:line` references, aliases to avoid, and flagged ambiguities (`mode` overloading, `section` vs `category`, `difficulty` vs `level`, `areasOfImprovement` vs `weaknesses`).
- **`DESIGN.md`:** 5 plain-English business rules, 3 design decisions with Git-verified before/after rationale and `file:line` citations, architectural boundary (`AiServiceClient` & `LLMClient`), and AI usage disclosure.
- **`TESTING.md`:** 5-rule-to-test mapping table, rule coverage summary (`5 of 5` unit tested), and weak test identification (`interview.batches.test.js:6-86`).
- **`README.md`:** Condensed local startup to 3 commands (`<= 5`), added live deployment header placeholder, and updated test counts.

---

## 4. Code Smell Remediation (Non-Breaking)

| Code Smell | Fix Applied | File(s) Modified |
|---|---|---|
| **Silent `catch` blocks** | Replaced empty `} catch (e) { /* ignore */ }` blocks in `startInterview` role resolution with `console.warn(...)` so DB lookup failures are observable without altering control flow. | `backend/src/controllers/interview.controller.js` |
| **Silent `except Exception: pass`** | Added `logger = logging.getLogger(__name__)` and replaced silent `pass` blocks in legacy mirror upsert and collection delete with `logger.debug(...)`. | `AIService/app/services/vectorstore/chroma_store.py` |
| **Deprecated `@app.on_event("startup")`** | Migrated FastAPI startup seeding to `@asynccontextmanager` `lifespan` handler, eliminating FastAPI `DeprecationWarning`. | `AIService/main.py` |
| **Stale bytecode cache** | Removed orphaned `AIService/app/services/context/__pycache__/planner.cpython-311.pyc` left behind after `planner.py` was removed. | `AIService/app/services/context/` |
| **Preserved Compatibility Items** | Intentionally retained `EvaluationItemSchema` and `getInterviewReport` legacy response aliases (`weaknesses`, `sectionWiseEvaluations`, etc.), MongoDB DB name (`PrepBuddy`), and ChromaDB collection names (`PrepBuddy_resumes`, `PrepBuddy_jds`, `PrepBuddy_role_kb`, `PrepBuddy`) so existing data and integrations do not break. | Documented in `UBIQUITOUS_LANGUAGE.md` |

---

## 5. Phase 3 Code Smell Remediation & Architectural Decomposition (PrepBuddy Refactoring)

| Category | Improvement & Defect Fixed | File(s) Modified / Created |
|---|---|---|
| **God-Class / Monolith Split (Express)** | Decomposed the 2,085-line `interview.controller.js` into focused domain services (`interviewScoring.service.js`, `interviewBatch.service.js`, `interviewAnalytics.service.js`, `interviewReportHtml.service.js`), leaving `interview.controller.js` as a clean HTTP boundary. Removed dead `activeSessionCache` Map (unbounded memory leak), dead `roleBankTurn`, duplicate `completed`/`evaluating` guard, and debug `GET /test` route. | `backend/src/controllers/interview.controller.js`, `backend/src/services/interview{Scoring,Batch,Analytics,ReportHtml}.service.js`, `backend/src/app.js` |
| **God-Module Split (Python AI)** | Split the 3,142-line `AIService/app/services/interview/graph.py` into cohesive modules (`text_utils.py`, `fallback_pools.py`, `context_builder.py`, `blueprint.py`, `batch_generator.py`, `followup.py`, `evaluator.py`), keeping `graph.py` as a clean compatibility facade. Consolidated 3x duplicated Chroma JD conflict peek into `check_role_jd_conflict_via_store`. | `AIService/app/services/interview/*.py` |
| **DRY Document Pipeline** | Extracted shared MongoDB/ChromaDB ownership lookup, chunk `bulkWrite`, delete, and rehydration logic into `document.service.js`, unified multer wrappers in `createDocumentUploadMiddleware`, and extracted PDF/OCR/Chroma indexing into `pipeline.py` (fixing `jd.py` to enforce `.pdf` checks and log OCR fallback failures). Deleted empty 0-byte `loader.py`. | `backend/src/services/document.service.js`, `backend/src/middleware/upload.middleware.js`, `backend/src/controllers/{resume,jd}.controller.js`, `backend/src/routes/{resume,jd}.routes.js`, `AIService/app/services/document/pipeline.py`, `AIService/app/api/routes/{resume,jd,rag,interview}.py` |
| **Duplicate Rubric & Non-Answer Logic** | Removed duplicated `clampScore`, `roundScore`, and non-answer regex in `llm.service.js`; imports canonical implementations from `questionBank.service.js`. | `backend/src/services/questionBank.service.js`, `backend/src/services/llm.service.js` |
| **Frontend Dead Code & API Fix** | Removed 33 unimported legacy vanilla-JS / unused components (`main.js`, `style.css`, unused files under `components/{dashboard,home,progress,interview,session}`), removed hidden `#vanilla-app` mount from `index.html`, and fixed `API_ENDPOINTS.INTERVIEW_END` (`undefined` → `DELETE /api/interview/:sessionId`) + `useInterviewSession.js` completion payload forwarding. | `frontend/index.html`, `frontend/src/main.jsx`, `frontend/src/lib/{api,interviewApi}.js`, `frontend/src/hooks/useInterviewSession.js` |
| **Security & Correctness Bug Fixes** | Enforced production `JWT_SECRET` guard, added `jti` (`crypto.randomUUID()`) to `generateToken` (preventing same-second logout/re-login token hash collisions), fixed default `SMTP_ALLOW_INSECURE_TLS` validation in `email.service.js`, fixed `questionIndex` answer/evaluation alignment (instead of array index), fixed `jdId` persistence in `startInterview`, and fixed `generateSectionBatchFallback` bank ID tracking + distinct templates. | `backend/src/utils/jwt.js`, `backend/src/utils/otp.js`, `backend/src/services/email.service.js`, `backend/src/services/interviewBatch.service.js`, `backend/src/services/interviewScoring.service.js` |

---

## 6. Phase 4 Project-Wide PrepBuddy Renaming

- Updated user-facing branding, UI copy, HTML titles, email templates (`no-reply@prepbuddy.com`, `support@prepbuddy.com`), OAuth display defaults, `STORAGE_KEYS` (`prepbuddy_token`, `prepbuddy_user` with legacy `PrepBuddy_*` fallback), OpenAPI specs, and Markdown documentation from `PrepBuddy` to `PrepBuddy`.
- Preserved MongoDB (`PrepBuddy`, `PrepBuddy_test`) and ChromaDB (`PrepBuddy_resumes`, `PrepBuddy_jds`, `PrepBuddy_role_kb`, `PrepBuddy`) compatibility identifiers per data-migration safety policy.

---

## 7. Phase 5–6 Verification & Documentation Deliverables

- Added/expanded tests in `backend/tests/unit/{interview.batches,document.service,resume.ats,interview.analytics,interview.scoring,interview.controller,jwt}.test.js`, `frontend/tests/frontend_utils.test.mjs`, and `AIService/tests/test_refactored_modules.py`; fixed missing `mongoose.disconnect()` in `dynamic_counts_and_transitions.test.js` and duplicate `after()` in `edge_cases.test.js`.
- Verified: **143/143** backend unit tests (**83.11%** line coverage), **91/91** backend integration tests (7 suites with MongoDB & live AIService), **48/48** `AIService` Python tests, **9/9** frontend utility unit tests, and **0-error** `vite build`.

