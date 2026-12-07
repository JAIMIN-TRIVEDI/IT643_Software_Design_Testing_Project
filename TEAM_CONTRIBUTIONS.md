# Team Contributions

**Project:** PrepBuddy — AI-Powered Mock Interview Platform  
**Course:** IT643 Software Design & Testing  
**Project Period:** October 10, 2026 – December 7, 2026  

## Team Members & Responsibilities

### 1. Jaimin Trivedi (`JAIMIN-TRIVEDI` — `trivedij481@gmail.com`)
**Role:** AI + Backend  
**Responsibilities:**
- AI architecture and FastAPI `AIService` design.
- LLM integration, prompt engineering, and LangGraph-style interview workflow (`graph.py`, `blueprint.py`, `evaluator.py`).
- RAG pipeline, document ingestion (`pdf_parser.py`, `chunker.py`), and ChromaDB vector store integration (`chroma_store.py`, `retrieval.py`).
- Backend-to-AIService communication and API contract alignment.
- AI service testing and repository/migration coordination.

### 2. Kush Dani (`Kush-Dani-Academic` — `202512023@dau.ac.in`)
**Role:** Backend  
**Responsibilities:**
- Express.js backend architecture (`backend/src/`).
- Database models, schemas, and persistence operations.
- Authentication and authorization workflows (JWT, protected routes).
- Backend request validation, error handling, and REST API endpoints.
- Backend unit/integration testing and OpenAPI/backend documentation.

### 3. Garv Modi (`GarvModi18` — `garv.modi269@gmail.com`)
**Role:** AI + Frontend  
**Responsibilities:**
- Frontend architecture (React, Vite, Tailwind CSS).
- Core pages: `LandingPage`, `Dashboard`, `History`, `Progress`, `SessionSetup`, `TextInterview`, `VoiceInterview`, `ResultsPage`.
- AI-related frontend state management (`useInterviewSession`, `adaptiveInterviewEngine.js`).
- Interactive interview UI components and role selection.

### 4. Dev Patel (`devpatel317` — `devpatel29180@gmail.com`)
**Role:** AI + Frontend  
**Responsibilities:**
- Frontend-backend API integration (`api.js`, `interviewApi.js`, `deepgramSpeech.js`).
- Authentication, profile, settings, and resume analysis pages (`LoginPage`, `SignupPage`, `ProfilePage`, `SettingsPage`, `ResumeAnalysisPage`).
- Reusable UI components, layout (`Navbar`, `WorkspaceLayout`), and form validation (`passwordValidator.js`).
- Frontend unit tests (`frontend/tests/`) and Cypress E2E testing (`frontend/cypress/`).
