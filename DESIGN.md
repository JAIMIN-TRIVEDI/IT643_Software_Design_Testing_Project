# System Design – PrepBuddy

All terminology in this document follows [UBIQUITOUS_LANGUAGE.md](UBIQUITOUS_LANGUAGE.md).

---

## 1. Five Business Rules Enforced by PrepBuddy

1. **Candidate and Document Isolation:** A `Candidate` must never read, search, rehydrate, delete, or start an `InterviewSession` using another `Candidate`'s `Resume`, `JobDescription`, `DocumentChunk`, or `InterviewSession` (`backend/src/services/document.service.js`, `backend/src/controllers/resume.controller.js`, `backend/src/controllers/jd.controller.js`, `backend/src/controllers/interview.controller.js`, `AIService/app/services/vectorstore/chroma_store.py`).
2. **Context-Grounded Question Generation:** Every `SectionBatch` and `PrimaryQuestion` must be grounded in the active `ContextMode` sources (`Resume`, `JobDescription`, and/or `RoleKnowledge`) retrieved from ChromaDB (`AIService/app/services/interview/batch_generator.py`, `AIService/app/services/interview/context_builder.py`).
3. **Sequential Interview Progression:** An `InterviewSession` must advance one `PrimaryQuestion` or `FollowUpQuestion` at a time while `status === "in_progress"`; `Non-Answer` and skipped turns must never trigger a `FollowUpQuestion`, and completed or evaluating sessions must reject further answer or skip submissions (`backend/src/controllers/interview.controller.js`, `backend/src/services/interviewBatch.service.js`, `AIService/app/services/interview/followup.py`).
4. **Consistent, Tamper-Resistant Evaluation:** Every `Answer` in an `InterviewSession` must be paired by `questionIndex` to its corresponding question, evaluated against the 5-dimension rubric (`correctness`, `clarity`, `depth`, `relevance`, `completeness`) with `Resume`/`JobDescription` context when available, and any skipped turn or `Non-Answer` must receive `0` regardless of LLM output (`backend/src/services/interviewScoring.service.js`, `AIService/app/services/interview/evaluator.py`).
5. **Valid Completion & Idempotent Final Report Generation:** A `FinalReport` may only be generated after at least one question has been answered or skipped, and once an `InterviewSession` reaches `completed` with a `FinalReport`, subsequent completion or retry requests must return the persisted `FinalReport` without regenerating or overwriting it (`backend/src/controllers/interview.controller.js`, `backend/src/services/interviewScoring.service.js`).

---

## 2. Four Design Decisions

### Decision 1: Section-Wise `InterviewBlueprint` + `SectionBatch` Generation with Runtime `FollowUpQuestion` Separation
- **Principle Applied:** Single Responsibility Principle (SRP) & Separation of Concerns.
- **Exact Code Location:** `AIService/app/services/interview/blueprint.py` (`plan_interview_blueprint`), `AIService/app/services/interview/batch_generator.py` (`generate_section_batch`), `AIService/app/services/interview/followup.py` (`decide_runtime_follow_up`), `AIService/app/services/interview/graph.py` (compatibility facade), and `backend/src/services/interviewBatch.service.js`.
- **Previous Implementation:** Earlier iterations used turn-by-turn single-question generation (`generate_next_turn` inside a 3,142-line monolithic `graph.py`), invoking the LLM synchronously on every candidate answer to decide and draft the next question.
- **Current Implementation & Why Changed:** Split into focused domain modules for blueprint planning, section-batch generation with deduplication/filler cleanup, runtime follow-up decisions, and full-session evaluation, backed by `backend/src/services/interviewBatch.service.js`. This eliminates per-turn latency, enforces exact `SectionBudgetMode` budgets, and keeps modules cohesive and independently testable.

### Decision 2: Express Service Layer Decomposition & Shared Document Persistence Helpers
- **Principle Applied:** DRY, High Cohesion, and Controller-Service Separation.
- **Exact Code Location:** `backend/src/services/interviewScoring.service.js`, `backend/src/services/interviewBatch.service.js`, `backend/src/services/interviewAnalytics.service.js`, `backend/src/services/interviewReportHtml.service.js`, `backend/src/services/document.service.js`, `backend/src/middleware/upload.middleware.js`, and `AIService/app/services/document/pipeline.py`.
- **Previous Implementation:** `interview.controller.js` had grown to 2,085 lines mixing HTTP request/response handling with rubric scoring, fallback batch generation, analytics aggregation, and HTML report templating; similarly, `resume.controller.js`/`jd.controller.js` and `resume.py`/`jd.py` duplicated ownership checks, chunk persistence, upload handling, and OCR pipelines.
- **Current Implementation & Why Changed:** Domain logic now lives in dedicated, unit-testable services (`document.service.js` and the 4 `interview*.service.js` modules in Express; `pipeline.py` and `interview/*.py` in AIService) while controllers serve strictly as thin HTTP boundary handlers. Also fixed real defects uncovered during decomposition (e.g., `questionIndex` lookup alignment in `interviewScoring.service.js`, `interviewReportHtml.service.js`, and `getInterviewReport`, semantic uniqueness in `generateSectionBatchFallback`, unique `jti` claim in `generateToken`, and `API_ENDPOINTS.INTERVIEW_END` in the React frontend).

### Decision 3: Pluggable OAuth/OIDC Provider Adapter & Registry
- **Principle Applied:** Open/Closed Principle (OCP) & Strategy Pattern.
- **Exact Code Location:** `backend/src/oauth/providers/base.provider.js:6-48` (`BaseOAuthProvider`) and `backend/src/oauth/providers/index.js:5-38` (`getProvider`, `registerProvider`).
- **Previous Implementation:** Designed during OAuth introduction (commit `d35bd8a`) to avoid coupling `oauth.controller.js` and `oauth.service.js` to provider-specific URL construction, PKCE token exchange, and JWKS verification branches.
- **Current Implementation & Why Changed:** `oauth.service.js` interacts solely with the `BaseOAuthProvider` contract (`getAuthorizationUrl`, `exchangeCode`, `verifyIdToken`, `getUserIdentity`), while concrete adapters (`GoogleOAuthProvider`, `GitHubOAuthProvider`) are registered in `providers/index.js`. New identity providers can be added without modifying the OAuth controller or state/PKCE orchestration.

### Decision 4: Multi-Collection `ChromaStore` Isolation with Durable MongoDB `DocumentChunk` Rehydration
- **Principle Applied:** Separation of Concerns & Ephemeral-Infrastructure Resilience.
- **Exact Code Location:** `AIService/app/services/vectorstore/chroma_store.py` (`ChromaStore`), `backend/src/models/DocumentChunk.js:4-45`, and `backend/src/services/document.service.js` (`persistDocumentChunks`, `rehydrateDocumentVectors`).
- **Previous Implementation:** Initially (commit `944d937`), all vectors were stored in a single `PrepBuddy` ChromaDB collection without durable embedding backup in MongoDB.
- **Current Implementation & Why Changed:** Evolved into three dedicated ChromaDB collections (`PrepBuddy_resumes`, `PrepBuddy_jds`, `PrepBuddy_role_kb` — preserved for backward DB compatibility) plus durable storage of `DocumentChunk` records (including 384-d embeddings) in MongoDB so ephemeral AI container restarts restore vectors idempotently via `/rag/rehydrate`.

---

## 3. Architectural Boundary

- **Core Business Logic:** Lives in the Node.js/Express service and domain layer (`backend/src/services/`, `backend/src/validators/interview.validator.js`, `backend/src/models/InterviewSession.js`) and the modular AI interview workflows (`AIService/app/services/interview/{blueprint,batch_generator,followup,evaluator,context_builder}.py`).
- **External Dependencies:** Python FastAPI microservice transport, Groq LLM API (`langchain_groq`), HuggingFace `BAAI/bge-small-en-v1.5` embeddings, ChromaDB vector storage, and PyMuPDF/Tesseract OCR.
- **Boundary Interface:**
  1. `AiServiceClient` (`backend/src/services/aiService.client.js`) is the sole HTTP boundary between Express domain services/controllers and the Python AI microservice. It enforces `X-AI-Service-Key` authentication, timeouts, request/response contract translation, and `normalizeAiServiceError`, which converts `ECONNREFUSED`, timeouts, and Python exceptions into clean `503`/`504`/4xx errors without leaking Python tracebacks.
  2. Inside `AIService`, `LLMClient` (`AIService/app/services/llm/client.py`) isolates Groq API configuration (`groq_model`, `groq_api_key`, retries) from the interview domain modules.
- **Protected Dependency:** This boundary protects the Express interview orchestration and MongoDB persistence from LLM provider outages, Python/LangGraph runtime changes, and vector-store implementation details.

---

## 4. AI Usage Disclosure

- **AI Tools Used & Purpose:**
  - **Antigravity (AI Coding Assistant):** Used for codebase auditing, service/module decomposition, code-smell elimination, PrepBuddy project renaming, automated unit/integration test expansion, and Software Design & Testing documentation.
  - **Groq LLM (`ChatGroq` in runtime product):** Used inside `AIService` for structured resume/JD extraction, `SectionBatch` generation, runtime `FollowUpQuestion` decisions, and `FinalReport` evaluation.
- **Rejected AI Suggestion & Reason:**
  - **Rejected Suggestion:** Creating a separate controller and `InterviewSession` flow exclusively for `selected_sections` topic practice (duplicating session creation, turn advancement, and evaluation endpoints) instead of extending the unified `InterviewBlueprint` + `SectionBatch` pipeline.
  - **Reason for Rejection:** Duplicating the interview lifecycle would have violated DRY, split `InterviewSession` persistence into incompatible schemas, and doubled maintenance of progression and evaluation rules. Instead, both `complete` and `selected_sections` `PracticeScope` modes share the same `InterviewBlueprint` and `SectionBatch` state machine.
