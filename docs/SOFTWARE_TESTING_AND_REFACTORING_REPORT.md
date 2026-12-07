# PrepBuddy — Software Testing & Code Quality Refactoring Report

## 1. Test Strategy & Objectives

PrepBuddy's testing strategy uses a defense-in-depth verification pyramid tailored to an academic Software Design & Testing evaluation:
1. **Unit Tests (Fast, Deterministic, Offline):** Exercise validators, security utilities (`jwt`, `otp`), scoring rubrics, batch fallback logic, analytics formatting, document isolation, Express controller boundaries, Python FastAPI schemas/pipelines, and frontend pure helpers with external services stubbed.
2. **Integration Tests (Real Database & Inter-Service):** Execute live Express routes against MongoDB (`127.0.0.1:27017/PrepBuddy_test` and `PrepBuddy_forgot_test`) verifying persistence, JWT revocation, OAuth PKCE/OIDC handoff, cross-user authorization (`403`/`404`), and live Express-to-FastAPI RAG/validation (`edge_cases.test.js`).
3. **Functional & Edge-Case Verification:** Validate empty/skipped inputs, punctuation-only non-answers, conflicting role/JD inputs (`NEEDS_CLARIFICATION`), low-fit warnings (`READY_WITH_WARNINGS`), expired/forged JWTs, production secret fail-fast guards, XSS escaping in HTML reports, non-PDF upload rejection (`400`/`422`), and AI service unavailability fallback.
4. **Build & Static Syntax Checks:** Verify ES module production bundling via `vite build`, Node syntax checking (`node --check`), and Python compilation (`python -m py_compile`).

---

## 2. Code Quality Audit: Code Smells Eliminated & Defects Fixed

| Smell / Defect Category | Finding Before Refactoring | Remediation Applied | Files |
| :--- | :--- | :--- | :--- |
| **God Controller & Memory Leak** | `interview.controller.js` was 2,085 lines mixing HTTP handling with scoring, batching, analytics, HTML generation, dead `activeSessionCache` Map, dead `roleBankTurn`, duplicate state guard, and debug `/test` route. | Extracted 4 cohesive services (`interviewScoring`, `interviewBatch`, `interviewAnalytics`, `interviewReportHtml`), removed dead caches/routes, slimmed controller to ~1,060 lines. | `backend/src/controllers/interview.controller.js`, `backend/src/services/interview*.service.js`, `backend/src/app.js` |
| **God Python Module** | `graph.py` was 3,142 lines combining text cleaning, fallback pools, RAG retrieval, blueprint planning, batching, follow-up decisioning, and evaluation. | Split into 7 single-responsibility modules (`text_utils`, `fallback_pools`, `context_builder`, `blueprint`, `batch_generator`, `followup`, `evaluator`) with `graph.py` as backward-compatible facade. | `AIService/app/services/interview/*.py` |
| **Cross-File Code Duplication** | Identical ownership checks, chunk `bulkWrite`, Chroma deletion, Multer error wrappers, PDF/OCR ingestion, JD conflict peek, score clamping, and non-answer regexes repeated across files. | Extracted `document.service.js`, `createDocumentUploadMiddleware`, `pipeline.py`, `check_role_jd_conflict_via_store`, and canonical `questionBank.service.js` exports. | `backend/src/services/document.service.js`, `upload.middleware.js`, `AIService/app/services/document/pipeline.py`, `llm.service.js` |
| **Dead Legacy Frontend Code** | Unmounted `#vanilla-app` container plus 33 unimported legacy vanilla-JS / unused JSX components coexisted alongside Vite React pages. | Deleted 33 dead files and removed legacy `#vanilla-app` mount. | `frontend/index.html`, `frontend/src/main.jsx`, legacy `components/*` |
| **Broken `endSession` Frontend API** | `API_ENDPOINTS.INTERVIEW_END` was `undefined` in `api.js`, causing `endSession()` in `interviewApi.js` to throw `TypeError`. | Added `INTERVIEW_END: (id) => .../api/interview/${id}`, reused `apiFetch` in `interviewApi.js`, and wired response forwarding in `useInterviewSession.js`. | `frontend/src/lib/{api,interviewApi}.js`, `frontend/src/hooks/useInterviewSession.js` |
| **Same-Second JWT Logout Collision** | `generateToken` omitted a `jti` claim, so logging out and logging back in within the same second generated an identical JWT that immediately tripped in-memory revocation (`401`). | Added `jwtid: crypto.randomUUID()` inside `generateToken` and fail-fast production check on missing `JWT_SECRET`. | `backend/src/utils/jwt.js` |
| **Positional Index & Persistence Bugs** | Evaluation/report fallback indexed `answers[idx]` instead of matching `questionIndex`, `jdId` persisted before role-mode sanitization, and `generateSectionBatchFallback` did not track `questionBank` IDs or diversify templates. | Normalized `findAnswerByQuestionIndex` / `findEvaluationByQuestionIndex`, stored `effectiveJdId`, tracked `usedBankIds`, and added distinct fallback templates checked via `isSemanticDuplicate`. | `interviewScoring.service.js`, `interview.controller.js`, `interviewReportHtml.service.js`, `interviewBatch.service.js` |
| **Weak Test Audit Item** | Flagged in prior `TESTING.md`: `interview.batches.test.js` only validated static JS object literals. | Rewrote with real behavioral assertions on `getOrGenerateSectionBatch`, `advanceToNextPrimaryQuestion`, fallback deduplication, and `markBatchQuestionStatus`. | `backend/tests/unit/interview.batches.test.js` |

---

## 3. Test Inventory (Added, Expanded, Fixed)

- **Backend Unit Tests Expanded/Added:**
  - `backend/tests/unit/interview.batches.test.js` (rewritten from weak literal checks)
  - `backend/tests/unit/document.service.test.js` (ownership `403`/`404`, chunk upsert, resilient Chroma deletion, rehydration)
  - `backend/tests/unit/resume.ats.test.js` (resume ATS keyword matching and score boundaries)
  - `backend/tests/unit/interview.analytics.test.js` (history formatting & dashboard aggregation edge cases)
  - `backend/tests/unit/interview.scoring.test.js` (AI failure fallback, `questionIndex` alignment, persistence failure `500` recovery, `getInterviewReport` isolation)
  - `backend/tests/unit/interview.controller.test.js` (Deepgram voice token, `getActiveSession`, `endInterview`/`retryReport` guards, pagination, analytics, XSS-escaped HTML/PDF report, `validateInputs`)
  - `backend/tests/unit/jwt.test.js` (production `JWT_SECRET` guard, password reset token purpose check, revocation expiry)
- **Backend Integration Fixes:**
  - Fixed missing `await mongoose.disconnect()` in `dynamic_counts_and_transitions.test.js` and duplicate `after()` block in `edge_cases.test.js`.
- **Frontend Unit Tests Added:**
  - `frontend/tests/frontend_utils.test.mjs` (`validatePasswordStrength`, `formatTimer`, `countWords`, `getRecommendedSections`, `getStoredToken` legacy fallback, `API_ENDPOINTS.INTERVIEW_END` & `endSession` contract).
- **AI Microservice Unit Tests Added:**
  - `AIService/tests/test_refactored_modules.py` (`is_supported_pdf`, `extract_and_clean_pdf_text` OCR fallback & `422`, `index_extracted_document`, `check_role_jd_conflict_via_store`, all-skipped `evaluate_full_session`).

---

## 4. Executed Verification Results

| Check / Suite | Command | Outcome | Notes / Coverage |
| :--- | :--- | :--- | :--- |
| **Backend Unit Tests & Coverage** | `cd backend; npm run test:coverage` | **143/143 passed** (`34 suites`, `0 failed`) | **83.11%** lines, **82.23%** functions, **71.56%** branches (`all files`). Key services: `document.service.js` (100%), `interviewReportHtml.service.js` (100%), `interviewBatch.service.js` (96.36%), `interviewAnalytics.service.js` (94.05%), `interviewScoring.service.js` (89.58%), `jwt.js` (94.59%). |
| **Backend Integration (MongoDB)** | Sequential `node --test` across `auth`, `ai_rag_integration`, `dynamic_counts_and_transitions`, `forgot_password`, `interview_flow`, `oauth` against `mongod` (`127.0.0.1:27017`) | **86/86 passed** (`0 failed`) | Verified real MongoDB CRUD, auth, OTP flows, OAuth PKCE/OIDC handoff, and interview persistence. |
| **Backend + AIService Edge Cases** | `node --test tests/integration/edge_cases.test.js` with `mongod` (`:27017`) + FastAPI `uvicorn` (`:8000`, `HF_HUB_OFFLINE=1`) | **5/5 passed** (`0 failed`) | Verified Role-only, Role+JD conflict (`NEEDS_CLARIFICATION`), Low-Fit (`READY_WITH_WARNINGS`), and cross-user isolation end-to-end. |
| **AIService Python Unit Tests** | `python -m unittest discover -s tests -p "test_*.py" -v` (Python 3.11 + `HF_HUB_OFFLINE=1`) | **48/48 passed** (`0 failed`) | Includes Chroma multi-collection durability, security key auth, contracts, follow-ups, deduplication, and `test_refactored_modules.py`. Live Groq API mocked offline. |
| **Frontend Unit Tests** | `cd frontend; node --test tests/frontend_utils.test.mjs` | **9/9 passed** (`5 suites`, `0 failed`) | Password strength, timers, word count, section recommender, token fallback, and `interviewApi` requests. |
| **Frontend Production Build** | `cd frontend; npm run build` | **Passed** (`0 errors`) | Vite v8.3.1 transformed 2,271 modules (`dist/index.js` 715.12 kB, `index.css` 125.14 kB). |
| **Static Syntax Checks** | `node --check` on `backend/src` & `backend/tests`; `python -m py_compile` on `AIService` | **Passed** (`0 errors`) | Verified all Express JS modules and 38 AIService Python files compile cleanly. |

---

## 5. Known Testing Limitations & Environmental Notes

1. **Test Concurrency on Shared MongoDB Test DB:** Running `tests/integration/*.test.js` in parallel worker processes under default `node --test` causes integration suites sharing `mongodb://127.0.0.1:27017/PrepBuddy_test` (`User.deleteMany({})`) to interfere with one another; executing integration suites sequentially (`foreach`) eliminates race conditions.
2. **External Paid LLM / Speech APIs:** `GROQ_API_KEY` and `DEEPGRAM_API_KEY` live network calls are not invoked during automated offline test runs; fallback and mocked-client paths are exercised instead.
3. **Linter / DOM Browser Runner Not Bundled:** Neither `eslint`, `vitest`/`@testing-library/react`, `ruff`/`flake8`, nor Python `coverage` are installed in the repository dependencies; browser DOM interaction (Cypress specs exist in `frontend/cypress/e2e/`) requires a full running UI + backend + AI stack.
4. **Python Environment:** `AIService/.venv` targets Python 3.11 (`cp311`), requiring a Python 3.11 interpreter (e.g., via `uv`) and `HF_HUB_OFFLINE=1` when running offline using cached HuggingFace weights.
