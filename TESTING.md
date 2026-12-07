# Testing Documentation – PrepBuddy

All rule names and domain terms in this document follow [UBIQUITOUS_LANGUAGE.md](UBIQUITOUS_LANGUAGE.md) and [DESIGN.md](DESIGN.md). Additional test plans and execution details live in [docs/test-coverage-matrix.md](docs/test-coverage-matrix.md).

---

## Business Rules to Test Mapping

| # | Business Rule | Test `file:line` | Verification Scope |
|---|---|---|---|
| 1 | **Candidate & Document Isolation** | `AIService/tests/test_durability_and_security.py:34-62`, `171-200`<br>`backend/tests/unit/document.service.test.js`<br>`backend/tests/unit/documentChunk.test.js:90-140`<br>`backend/tests/unit/interview.isolation_and_state.test.js:34-68`<br>`backend/tests/integration/interview_flow.test.js:320-330`<br>`backend/tests/integration/edge_cases.test.js` | Unit, `ChromaStore` multi-tenant isolation, and live MongoDB integration tests verified passing. |
| 2 | **Context-Grounded Question Generation** | `AIService/tests/test_section_batch.py:110-182`<br>`AIService/tests/test_contracts.py:1-90`<br>`AIService/tests/test_refactored_modules.py`<br>`backend/tests/unit/interview.contracts.test.js:1-60` | Verified with mocked `LLMClient` and `ChromaStore` (`search_role`, JD conflict checking, and topic-only blueprint scoping). Live Groq LLM calls are mocked in unit tests. |
| 3 | **Sequential Interview Progression** | `backend/tests/unit/interview.isolation_and_state.test.js:70-104`<br>`backend/tests/unit/interview.followup.test.js:1-120`<br>`AIService/tests/test_followup_decision.py:1-120`<br>`backend/tests/unit/interview.batches.test.js`<br>`backend/tests/unit/interview.controller.test.js` | Controller state guards (`completed`/`evaluating` rejection), `Non-Answer` follow-up suppression, `getOrGenerateSectionBatch`, `advanceToNextPrimaryQuestion`, and DB persistence integration tests verified passing. |
| 4 | **Consistent, Tamper-Resistant Evaluation** | `backend/tests/unit/interview.scoring.test.js`<br>`backend/tests/unit/interview.analytics.test.js`<br>`AIService/tests/test_section_batch.py:184-209`<br>`AIService/tests/test_refactored_modules.py` | Verified `finalizeSessionEvaluation` index alignment, forced `0` score on `Non-Answer`/skipped turns, deterministic average overriding inflated LLM scores, analytics aggregation, and context injection in `evaluate_full_session`. |
| 5 | **Valid Completion & Idempotent Final Report** | `backend/tests/unit/interview.scoring.test.js`<br>`backend/tests/unit/interview.controller.test.js`<br>`backend/tests/integration/interview_flow.test.js:335-377` | Verified `endInterview` rejecting 0-answer sessions, `retryReport` idempotency, HTML/PDF report rendering with XSS escaping, and integration persistence in MongoDB. |

---

## Summary Metrics

- **Rules Tested:** **5 of 5** business rules have automated unit and MongoDB integration test coverage (live Groq LLM calls remain mocked for deterministic offline testing).
- **Previously Flagged Weak Test Resolved:** `backend/tests/unit/interview.batches.test.js` was rewritten from static object-literal validation to direct tests of `getOrGenerateSectionBatch`, `advanceToNextPrimaryQuestion`, `generateSectionBatchFallback`, and `markBatchQuestionStatus` with mock `InterviewSession` persistence; this exposed and fixed a real semantic-duplicate fallback bug in `generateSectionBatchFallback`.
- **Verified Test Runs:**
  - **Backend Unit Tests & Coverage:** **143 passed, 0 failed across 34 suites** (`83.11%` line coverage, `82.23%` function coverage, `71.56%` branch coverage).
  - **Backend Integration Tests (MongoDB + live AIService for `edge_cases.test.js`):** **91 passed, 0 failed across 7 suites** (`auth.test.js` 26/26, `ai_rag_integration.test.js` 16/16, `dynamic_counts_and_transitions.test.js` 4/4, `edge_cases.test.js` 5/5, `forgot_password.test.js` 14/14, `interview_flow.test.js` 13/13, `oauth.test.js` 13/13).
  - **AIService Python Unit Tests:** **48 passed, 0 failed** (including refactored module tests in `AIService/tests/test_refactored_modules.py`).
  - **Frontend Unit Tests & Production Build:** **9 passed, 0 failed** (`frontend/tests/frontend_utils.test.mjs`), and `npm run build` (`vite build`) succeeded cleanly (`0` errors).
