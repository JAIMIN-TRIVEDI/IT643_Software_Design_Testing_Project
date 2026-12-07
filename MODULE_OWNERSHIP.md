# Module Ownership Matrix

This document defines the primary owner, secondary contributors, and dependencies for each module in the **IT643 Software Design & Testing Project (PrepBuddy)**.

## Team Members

| Member | GitHub Username | Email | Role |
| :--- | :--- | :--- | :--- |
| **Jaimin Trivedi** | `JAIMIN-TRIVEDI` | `trivedij481@gmail.com` | AI + Backend |
| **Kush Dani** | `Kush-Dani-Academic` | `202512023@dau.ac.in` | Backend |
| **Garv Modi** | `GarvModi18` | `garv.modi269@gmail.com` | AI + Frontend |
| **Dev Patel** | `devpatel317` | `devpatel29180@gmail.com` | AI + Frontend |

---

## 1. AI Service (`AIService/`)

| Module / Path | Primary Owner | Secondary Contributors | Dependencies / Notes |
| :--- | :--- | :--- | :--- |
| `AIService/main.py` | Jaimin Trivedi | — | FastAPI entry point, router registration |
| `AIService/app/core/config.py`, `security.py` | Jaimin Trivedi | Kush Dani | Service config and internal API key auth |
| `AIService/app/api/routes/` (`interview.py`, `jd.py`, `rag.py`, `resume.py`) | Jaimin Trivedi | Kush Dani | HTTP endpoints consumed by `backend/` |
| `AIService/app/schemas/` | Jaimin Trivedi | — | Pydantic request/response schemas |
| `AIService/app/services/interview/` (`graph.py`, `blueprint.py`, `context_builder.py`, `evaluator.py`, `batch_generator.py`, `followup.py`, `fallback_pools.py`, `benchmark.py`, `text_utils.py`) | Jaimin Trivedi | Garv Modi | Core interview orchestration, adaptive difficulty, evaluation |
| `AIService/app/services/llm/client.py` | Jaimin Trivedi | — | LLM provider client |
| `AIService/app/services/embeddings/service.py` | Jaimin Trivedi | — | Embedding generation |
| `AIService/app/services/vectorstore/` (`chroma_store.py`, `retrieval.py`) | Jaimin Trivedi | — | ChromaDB vector storage and retrieval |
| `AIService/app/services/document/`, `extraction/`, `processing/` | Jaimin Trivedi | — | PDF parsing, OCR, cleaning, chunking, extraction |
| `AIService/app/services/role_knowledge/`, `role_validation/` | Jaimin Trivedi | Garv Modi | Role definitions and knowledge base seeding |
| `AIService/tests/` | Jaimin Trivedi | Kush Dani | AI service unit and integration tests |

---

## 2. Backend (`backend/`)

| Module / Path | Primary Owner | Secondary Contributors | Dependencies / Notes |
| :--- | :--- | :--- | :--- |
| `backend/src/server.js`, `app.js` | Kush Dani | Jaimin Trivedi | Express app setup and middleware |
| `backend/src/config/`, `models/` | Kush Dani | — | Database connection, schemas, and models |
| `backend/src/routes/auth*`, `controllers/auth*`, `middleware/auth*` | Kush Dani | — | Authentication, JWT/session, authorization |
| `backend/src/routes/interview*`, `controllers/interview*` | Kush Dani | Jaimin Trivedi | Interview session lifecycle, communicates with `AIService` |
| `backend/src/routes/resume*`, `jd*`, `user*` | Kush Dani | — | User profile, resume, and JD endpoints |
| `backend/src/services/ai*` | Jaimin Trivedi | Kush Dani | Backend-to-AIService HTTP client & integration |
| `backend/rag/` | Jaimin Trivedi | Kush Dani | Backend RAG utilities |
| `backend/tests/` | Kush Dani | Jaimin Trivedi | Backend unit and API integration tests |

---

## 3. Frontend (`frontend/`)

| Module / Path | Primary Owner | Secondary Contributors | Dependencies / Notes |
| :--- | :--- | :--- | :--- |
| `frontend/src/App.jsx`, `main.jsx`, `context/` (`AuthContext.jsx`, `ThemeContext.jsx`) | Garv Modi | Dev Patel | Application shell, routing, global state |
| `frontend/src/pages/LandingPage.jsx`, `Dashboard.jsx`, `History.jsx`, `Progress.jsx` | Garv Modi | — | Core dashboard and analytics pages |
| `frontend/src/pages/SessionSetup.jsx`, `CustomizeInterviewPage.jsx`, `RoleJobPage.jsx` | Garv Modi | Dev Patel | Interview setup and role configuration |
| `frontend/src/pages/interview/` (`TextInterview.jsx`, `VoiceInterview.jsx`, `InterviewResults.jsx`), `InterviewPage.jsx`, `ResultsPage.jsx`, `ReviewInterviewPage.jsx` | Garv Modi | Dev Patel | Live AI interview UI and results |
| `frontend/src/pages/LoginPage.jsx`, `SignupPage.jsx`, `ForgotPasswordPage.jsx`, `ProfilePage.jsx`, `SettingsPage.jsx`, `ResumeAnalysisPage.jsx` | Dev Patel | Garv Modi | Auth, profile, settings, and resume analysis pages |
| `frontend/src/components/interview/`, `components/session/`, `components/dashboard/`, `components/history/` | Garv Modi | Dev Patel | Interview, session, and dashboard UI components |
| `frontend/src/components/layout/`, `components/ui/` (reusable UI) | Dev Patel | Garv Modi | Shared layout, navigation, and reusable UI primitives |
| `frontend/src/lib/` (`api.js`, `interviewApi.js`, `deepgramSpeech.js`, `speech.js`, `sectionRecommender.js`, `passwordValidator.js`) | Dev Patel | Garv Modi | Frontend-backend API integration and speech utilities |
| `frontend/src/hooks/`, `data/adaptiveInterviewEngine.js` | Garv Modi | Dev Patel | Custom React hooks and adaptive interview state |
| `frontend/tests/`, `frontend/cypress/` | Dev Patel | Garv Modi | Frontend unit tests and Cypress E2E tests |

---

## 4. Documentation & Root Configuration

| File / Directory | Primary Owner | Secondary Contributors | Notes |
| :--- | :--- | :--- | :--- |
| `README.md`, `DESIGN.md`, `TESTING.md` | Jaimin Trivedi | Kush Dani, Garv Modi, Dev Patel | Project overview, design, and test documentation |
| `UBIQUITOUS_LANGUAGE.md` | Jaimin Trivedi | All | Domain glossary (preserved from destination repo) |
| `TEAM_CONTRIBUTIONS.md`, `MODULE_OWNERSHIP.md`, `CONTRIBUTION_SUMMARY.md` | Jaimin Trivedi | All | Team ownership and contribution records |
| `docs/` | Kush Dani | Jaimin Trivedi, Garv Modi, Dev Patel | OpenAPI spec, architecture, and test reports |
