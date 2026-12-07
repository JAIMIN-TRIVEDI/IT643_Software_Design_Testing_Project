# PrepBuddy — Software Design & Architecture Documentation

## 1. System Architecture Overview

PrepBuddy is a 3-tier Retrieval-Augmented Generation (RAG) mock interview platform composed of:
1. **Frontend Tier (`frontend/`):** React 18 + Vite single-page application handling authentication, candidate dashboard analytics, resume/job description (JD) management, complete vs. section-based interview configuration, live text/voice interview rooms, and scorecard reports.
2. **Backend Application Tier (`backend/`):** Node.js + Express REST API server enforcing JWT authentication, OAuth 2.0 PKCE/OIDC flows, OTP password reset, MongoDB persistence via Mongoose, upload validation, interview state orchestration, deterministic fallback scoring, and microservice communication through `AiServiceClient`.
3. **AI & Vector Microservice Tier (`AIService/`):** Python FastAPI service encapsulating PyMuPDF + Tesseract OCR extraction, semantic chunking, `BAAI/bge-small-en-v1.5` embedding generation, isolated ChromaDB vector stores (`PrepBuddy_resumes`, `PrepBuddy_jds`, `PrepBuddy_role_kb`), role/JD semantic alignment checks, LangGraph blueprint planning, section-batch generation, runtime follow-up decisions, and 5-dimension rubric evaluation via Groq LLM (`ChatGroq`).

> **Database Compatibility Guarantee:** Existing persistence identifiers remain preserved (`PrepBuddy` MongoDB database and `PrepBuddy_resumes`, `PrepBuddy_jds`, `PrepBuddy_role_kb`, `Prep_Buddy` ChromaDB collections) to avoid destructive data migrations.

---

## 2. Component & Deployment Diagram

```mermaid
flowchart LR
    User["Candidate Browser (React 18 + Vite, :5173)"] -->|"HTTPS JSON / Bearer JWT"| API["Express REST Backend (:5000)"]
    API -->|"Mongoose ODM"| Mongo[("MongoDB (:27017) - PrepBuddy")]
    API -->|"HTTP + X-AI-Service-Key"| AI["FastAPI AIService (:8000)"]
    AI -->|"384-d Embeddings & RAG"| Chroma[("ChromaDB Persistent Store")]
    AI -->|"ChatGroq Completion"| Groq["Groq LLM API"]
    API -->|"SMTP TLS"| Mail["SMTP Email Transport"]
    API -->|"OAuth 2.0 PKCE + JWKS"| OAuth["Google / GitHub OAuth"]
    API -->|"Voice Token API"| Deepgram["Deepgram Speech API"]
```

---

## 3. Domain Class & Module Diagram

```mermaid
classDiagram
    class User {
        +ObjectId _id
        +String name
        +String email
        +String password
        +Number tokenVersion
        +Boolean isActive
        +Array authProviders
    }

    class Resume {
        +String documentId
        +ObjectId userId
        +String originalFilename
        +String detectedRole
        +Object parsedData
        +Boolean indexedInChroma
    }

    class JobDescription {
        +String documentId
        +ObjectId userId
        +String title
        +Object parsedData
        +Boolean indexedInChroma
    }

    class DocumentChunk {
        +String documentId
        +ObjectId userId
        +String documentType
        +Number chunkIndex
        +String text
        +Array~Number~ embedding
    }

    class InterviewSession {
        +String sessionId
        +ObjectId userId
        +String role
        +String difficulty
        +String mode
        +String practiceMode
        +String questionCountMode
        +String status
        +Object blueprint
        +Array sectionBatches
        +Array questions
        +Array answers
        +Array evaluations
        +Object finalReport
    }

    class InterviewController {
        +startInterview()
        +submitFollowup()
        +skipQuestion()
        +endInterview()
        +retryReport()
        +getActiveSession()
        +getInterviewReport()
        +downloadPdfReport()
        +getInterviewHistory()
        +getDashboardAnalytics()
        +validateInputs()
    }

    class InterviewBatchService {
        +generateSectionBatchFallback()
        +getOrGenerateSectionBatch()
        +advanceToNextPrimaryQuestion()
        +markBatchQuestionStatus()
    }

    class InterviewScoringService {
        +findAnswerByQuestionIndex()
        +findEvaluationByQuestionIndex()
        +buildSectionWiseEvaluations()
        +finalizeSessionEvaluation()
    }

    class DocumentService {
        +findOwnedDocument()
        +persistDocumentChunks()
        +deleteDocumentWithVectors()
        +rehydrateDocumentVectors()
    }

    User "1" --> "*" Resume
    User "1" --> "*" JobDescription
    User "1" --> "*" InterviewSession
    Resume "1" --> "*" DocumentChunk
    JobDescription "1" --> "*" DocumentChunk
    InterviewController --> InterviewBatchService
    InterviewController --> InterviewScoringService
    DocumentService --> DocumentChunk
```

---

## 4. Module Responsibilities

### 4.1 Backend (`backend/src/`)
| Layer | Module(s) | Responsibility |
| :--- | :--- | :--- |
| **App & Middleware** | `app.js`, `auth.middleware.js`, `authorize.middleware.js`, `rateLimiter.middleware.js`, `upload.middleware.js` | Security headers, CORS, DB readiness guard, JWT + DB user verification, role guard, auth rate limiter, shared PDF/document Multer upload middleware (`createDocumentUploadMiddleware`). |
| **Controllers** | `auth.controller.js`, `oauth.controller.js`, `resume.controller.js`, `jd.controller.js`, `rag.controller.js`, `interview.controller.js` | HTTP boundary validation, ownership delegation, status codes, and response shaping. |
| **Domain Services** | `document.service.js`, `interviewBatch.service.js`, `interviewScoring.service.js`, `interviewAnalytics.service.js`, `interviewReportHtml.service.js`, `questionBank.service.js`, `llm.service.js`, `auth.service.js`, `email.service.js` | Reusable MongoDB/Chroma document persistence, section-batch orchestration & distinct fallback generation, index-aligned rubric scoring & report generation, analytics aggregation, XSS-safe printable HTML rendering, OAuth & OTP email flows. |
| **Integration Client** | `aiService.client.js` | Single HTTP boundary to FastAPI (`X-AI-Service-Key` injection, timeouts, and `normalizeAiServiceError`). |
| **OAuth Strategy** | `oauth/providers/{base,google,github}.provider.js`, `oauth/providers/index.js`, `oauth/stateStore.js` | Adapter/Strategy registry for OIDC PKCE (`S256`) and nonce validation. |
| **Validators & Utils** | `validators/{auth,interview}.validator.js`, `utils/{jwt,otp}.js` | Input/section validation, semantic duplicate detection, filler stripping, fail-fast production JWT/OTP secrets, `jti`-unique JWT issuance & revocation, crypto-random OTP hashing. |

### 4.2 AI Microservice (`AIService/app/`)
| Layer | Module(s) | Responsibility |
| :--- | :--- | :--- |
| **API Routes** | `api/routes/{resume,jd,rag,interview,health}.py` | FastAPI request validation, PDF temp-file lifecycle (`pipeline.py`), `verify_ai_service_key` enforcement on `/rag/search/user` and `/rag/rehydrate`. |
| **Document & RAG** | `services/document/{pipeline,pdf_parser,ocr,cleaner,chunker}.py`, `services/embeddings/service.py`, `services/vectorstore/chroma_store.py` | Shared PDF extraction + OCR fallback, semantic chunking, `BAAI/bge-small-en-v1.5` embeddings, isolated `PrepBuddy_resumes` / `PrepBuddy_jds` / `PrepBuddy_role_kb` Chroma collections. |
| **Interview Domain** | `services/interview/{blueprint,batch_generator,followup,evaluator,context_builder,text_utils,fallback_pools}.py`, `graph.py` | Decomposed SRP modules for blueprint planning, section batch generation, follow-up decisioning, 5-rubric session evaluation, Chroma context & role-JD conflict arbitration (`graph.py` preserved as facade). |

### 4.3 Frontend (`frontend/src/`)
| Layer | Key Files | Responsibility |
| :--- | :--- | :--- |
| **State & Routing** | `App.jsx`, `context/{AuthContext,ThemeContext}.jsx` | Protected route guards, dark/light tokens, session hydration (`STORAGE_KEYS`). |
| **API & Pure Utilities** | `lib/{api,interviewApi,passwordValidator,interviewFormat,sectionRecommender}.js`, `constants/{interview,sections}.js` | Centralized `apiFetch`, `API_ENDPOINTS.INTERVIEW_END`, strong password validation, section recommendations, timers/word counters. |
| **Feature Hooks & Views** | `hooks/{useInterviewConfig,useInterviewSession}.js`, `pages/*`, `components/*` | Session setup (`complete` & `selected_sections`), live text/voice workspaces, Recharts analytics dashboard, history & printable reports. |

---

## 5. Critical Workflow Sequence Diagrams

### 5.1 Adaptive Section-Based Interview Lifecycle

```mermaid
sequenceDiagram
    participant C as "Candidate (React)"
    participant B as "Express Backend"
    participant DB as "MongoDB"
    participant AI as "FastAPI AIService"

    C->>B: "POST /api/interview/start"
    B->>DB: "Validate Resume/JD ownership"
    B->>AI: "POST /interview/plan-blueprint"
    AI-->>B: "InterviewBlueprint (sections + planned counts)"
    B->>AI: "POST /interview/section-batch (introduction)"
    AI-->>B: "Ordered SectionBatch (filler-cleaned, deduped)"
    B->>DB: "Persist InterviewSession (in_progress)"
    B-->>C: "200 OK (sessionId, Q1)"

    loop "Each Turn (Answer or Skip)"
        C->>B: "POST /api/interview/followup or /skip"
        B->>B: "guardActiveSessionState (reject completed/evaluating)"
        B->>AI: "POST /interview/decide-followup (if non-skipped substantive answer)"
        AI-->>B: "FOLLOW_UP or NEXT_PRIMARY"
        B->>DB: "Persist Answer + next Question (no live score exposed)"
        B-->>C: "200 OK (nextQuestion or readyForEvaluation)"
    end

    C->>B: "DELETE /api/interview/:sessionId"
    B->>AI: "POST /interview/evaluate-session (full transcript + user_id/resumeId/jdId)"
    AI-->>B: "5-rubric EvaluatedTurns + FinalReport"
    B->>DB: "Finalize by questionIndex, force 0 on Non-Answer, status=completed"
    B-->>C: "200 OK (finalReport)"
```

### 5.2 Document Upload, Vector Indexing & Ephemeral Rehydration

```mermaid
sequenceDiagram
    participant C as "Candidate (React)"
    participant B as "Express Backend"
    participant AI as "FastAPI AIService"
    participant DB as "MongoDB (DocumentChunk)"
    participant V as "ChromaDB"

    C->>B: "POST /api/resume/upload (multipart PDF)"
    B->>AI: "POST /resume/extract (file + user_id + document_id)"
    AI->>AI: "is_supported_pdf -> extract_and_clean_pdf_text (PyMuPDF / OCR fallback)"
    AI->>V: "Index chunks into PrepBuddy_resumes"
    AI-->>B: "Parsed Resume + precomputed 384-d chunks"
    B->>DB: "Save Resume + bulkWrite DocumentChunks"
    B-->>C: "201 Created"

    Note over B,V: "If Chroma container restarts empty:"
    B->>AI: "POST /rag/rehydrate (user_id, document_id, stored chunks)"
    AI->>V: "Restore vectors idempotently without re-embedding"
```

---

## 6. Software Design Principles Applied

- **Single Responsibility Principle (SRP):** Controllers only orchestrate HTTP I/O; business rules reside in `interviewScoring.service.js`, `interviewBatch.service.js`, `interviewAnalytics.service.js`, `document.service.js`, and modular `AIService/app/services/interview/*` units.
- **Don't Repeat Yourself (DRY):** Consolidated duplicate controller ownership/chunk CRUD into `document.service.js`, Multer middleware wrappers into `createDocumentUploadMiddleware`, score helpers into `questionBank.service.js`, FastAPI PDF/OCR/Chroma indexing into `pipeline.py`, and frontend interview calls onto `apiFetch`.
- **Open/Closed Principle (OCP):** OAuth providers implement `BaseOAuthProvider` and register in `oauth/providers/index.js`.
- **Fail-Fast & Defense in Depth:** Production secrets throw on boot when unset; `jti` avoids same-second JWT hash collisions on logout/re-login; HTML report rendering escapes HTML entities (`escapeHtml`); `Non-Answer`/skipped turns are clamped to `0` server-side.

---

## 7. Known Architectural Limitations

1. **In-Memory Token Revocation & Rate Limiting:** `revokedTokens` (`utils/jwt.js`) and `ipRequests` (`rateLimiter.middleware.js`) are stored in-memory per Node process (backed up for password resets by `User.tokenVersion` in MongoDB). Horizontal multi-instance scaling would require a shared Redis store.
2. **Groq LLM & Deepgram Dependency:** Full semantic evaluation and voice token issuance require external API keys (`GROQ_API_KEY`, `DEEPGRAM_API_KEY`); when unreachable, deterministic fallbacks keep interviews functional at reduced rubric nuance.
3. **Large Frontend Page Components:** Pure utility/API layers were modularized and tested, while multi-section UI pages (`SessionSetup.jsx`, `ResumeAnalysisPage.jsx`, `ResultsPage.jsx`) retain React UI state orchestration inside page files.
