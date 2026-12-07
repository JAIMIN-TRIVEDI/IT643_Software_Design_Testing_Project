import json
import logging
import uuid
from typing import Dict, Any, List
from langchain_core.messages import SystemMessage, HumanMessage

from app.schemas.interview import (
    SectionBatchRequest,
    SectionBatchResponse,
    SectionBatchQuestion,
)
from app.services.llm.client import LLMClient
from app.services.vectorstore.chroma_store import ChromaStore
from app.services.interview.text_utils import (
    clean_conversational_filler,
    is_semantic_duplicate_question,
    strip_json_fences,
)
from app.services.interview.fallback_pools import get_section_fallback_questions

logger = logging.getLogger(__name__)


def _build_section_query_map(role: str) -> Dict[str, str]:
    return {
        "projects": "projects technical stack architecture contributions challenges measurable impact",
        "experience": "work experience employment team agile engineering delivery mentoring",
        "skills": f"core technical skills frameworks tools libraries hands-on application {role}",
        "technical_concepts": f"language mechanics internals memory concurrency algorithms {role}",
        "scenario": f"incident failure scaling trade-offs latency performance production {role}",
        "scenario_based": f"production incident outage cascading failure scaling latency trade-offs {role}",
        "behavioral": "conflict resolution teamwork ownership mistakes communication STAR",
        "general_hr": "career background behavioral leadership teamwork communication culture fit STAR",
        "programming_fundamentals": f"OOP principles memory management garbage collection design patterns clean code {role}",
        "dsa": "data structures algorithms complexity trees graphs dynamic programming optimization",
        "javascript": "javascript event loop closures prototypes async promises microtasks browser engine",
        "react_frontend": "react virtual dom hooks reconciliation rendering state management frontend performance",
        "nodejs_backend": "node.js libuv event loop streams backpressure clustering microservices backend",
        "fullstack": f"fullstack web architecture REST GraphQL state authentication database {role}",
        "dbms_sql": "SQL queries database indexing transactions ACID locks sharding replication query planning",
        "os": "operating systems processes threads memory paging context switching IPC kernel CPU scheduling",
        "networks": "computer networking TCP UDP HTTP TLS handshake DNS sockets routing OSI layers",
        "system_design": "distributed system design scalability microservices caching load balancing message queues",
        "ai_ml_rag": "artificial intelligence machine learning embeddings RAG vector database LLMs fine-tuning",
        "cloud_devops": "cloud AWS GCP Azure Docker Kubernetes CI CD infrastructure as code Terraform",
        "cybersecurity": "cybersecurity OWASP web vulnerabilities authentication authorization cryptography encryption",
        "testing_qa": "software testing unit integration end to end TDD test automation regression QA",
        "java_spring": "Java JVM memory Spring Boot dependency injection Spring Security Hibernate ORM",
        "php_laravel": "PHP modern practices Laravel MVC Eloquent ORM routing queues middleware",
    }


def generate_section_batch(
    request: SectionBatchRequest,
    llm_client_cls: Any = None,
    chroma_store_cls: Any = None,
) -> SectionBatchResponse:
    """
    Generates an ordered batch of primary questions for exactly one blueprint section.
    Enforces section scoping, prompt-level non-repetition, structured schema validation,
    and deterministic fallback resilience.
    """
    session_id = getattr(request, "sessionId", None) or getattr(request, "session_id", "session")
    section_id = getattr(request, "sectionId", None) or getattr(request, "section_id", "introduction")
    role = request.role or "Software Engineer"
    difficulty = request.difficulty or "beginner"
    planned_count = int(getattr(request, "plannedPrimaryQuestionCount", None) or getattr(request, "planned_primary_question_count", 6))
    generation_mode = str(getattr(request, "generationMode", None) or getattr(request, "generation_mode", "6"))
    user_id = getattr(request, "userId", None) or getattr(request, "user_id", None)
    resume_id = getattr(request, "resumeId", None) or getattr(request, "resume_id", None)
    jd_id = getattr(request, "jdId", None) or getattr(request, "jd_id", None)
    section_objective = getattr(request, "sectionObjective", None) or getattr(request, "section_objective", None)
    already_asked = [
        q.strip()
        for q in (getattr(request, "alreadyAskedQuestions", None) or getattr(request, "already_asked_questions", []) or [])
        if q and q.strip()
    ]

    if section_id == "introduction":
        intro_text = (
            f"Hello! To get started, could you please introduce yourself and highlight the "
            f"key experiences, skills, and projects most relevant to this {role} position?"
        )
        q = SectionBatchQuestion(
            question_id=f"q_{session_id}_introduction_1_{uuid.uuid4().hex[:6]}",
            section_id="introduction",
            order=1,
            type="primary",
            objective="Assess communication structure, conciseness, and alignment with target role",
            difficulty=difficulty,
            text=intro_text,
            context_references=["role"],
            status="pending",
        )
        return SectionBatchResponse(
            section_id="introduction",
            generation_mode=generation_mode,
            planned_primary_question_count=1,
            questions=[q],
            generation_version=1,
        )

    cleaned_topic = section_id.replace("custom_", "").replace("_", " ")
    q_str = _build_section_query_map(role).get(section_id, f"{cleaned_topic} practical engineering application {role}")
    grounding_chunks: List[str] = []

    try:
        store = (chroma_store_cls or ChromaStore)()
        if user_id and (resume_id or jd_id):
            if resume_id:
                r_res = store.search(query=q_str, user_id=user_id, document_id=resume_id, top_k=3)
                if r_res and "documents" in r_res and r_res["documents"] and r_res["documents"][0]:
                    grounding_chunks.extend([f"[Candidate Resume] {d.strip()}" for d in r_res["documents"][0] if d and d.strip()])
            if jd_id:
                j_res = store.search(query=q_str, user_id=user_id, document_id=jd_id, top_k=3)
                if j_res and "documents" in j_res and j_res["documents"] and j_res["documents"][0]:
                    grounding_chunks.extend([f"[Job Description] {d.strip()}" for d in j_res["documents"][0] if d and d.strip()])

        if not grounding_chunks and role:
            role_res = store.search_role(query=q_str, role=role, top_k=2)
            if role_res and "documents" in role_res and role_res["documents"] and role_res["documents"][0]:
                grounding_chunks.extend([f"[Role Knowledge] {d.strip()}" for d in role_res["documents"][0] if d and d.strip()])
    except Exception as e:
        logger.debug(f"generate_section_batch retrieval fallback: {e}")

    grounding_text = "\n".join(grounding_chunks) if grounding_chunks else f"Standard role requirements and competencies for {role}."
    parsed_questions: List[Dict[str, Any]] = []

    try:
        llm = (llm_client_cls or LLMClient)().get_llm()
        is_scenario = (
            section_id in ("scenario", "scenario_based")
            or getattr(request, "scenarioFocus", False)
            or getattr(request, "scenario_focus", False)
            or "scenario" in section_id.lower()
        )
        is_custom = (
            getattr(request, "isCustom", False)
            or getattr(request, "is_custom", False)
            or section_id.startswith("custom_")
        )

        specialized_rule = ""
        if is_scenario:
            specialized_rule = (
                "2. REALISTIC WORKPLACE & PRODUCTION SCENARIOS: Frame each question as a concrete engineering challenge, "
                "production outage, high-concurrency bottleneck, database deadlock, or cascading failure. Require the candidate to "
                "diagnose root causes, discuss trade-offs, and describe step-by-step mitigation and prevention.\n"
            )
        elif is_custom:
            custom_topic = section_id.replace("custom_", "").replace("_", " ").title()
            specialized_rule = (
                f"2. CUSTOM TOPIC DEPTH: All questions must focus specifically on '{custom_topic}'. "
                f"Assess core mechanics, internal implementation, production edge cases, performance considerations, and real-world trade-offs for a {role}.\n"
            )

        system_prompt = (
            f"You are PrepBuddy's senior technical interviewer. Generate an ordered batch of exactly {planned_count} "
            f"primary interview questions for the section '{section_id}'.\n"
            f"Target Role: {role}\n"
            f"Target Difficulty: {difficulty}\n"
            f"Section Objective: {section_objective or 'Assess relevant engineering competencies'}\n"
            f"Target Competencies: {', '.join(request.competencies) if request.competencies else 'Core role skills'}\n\n"
            "CRITICAL RULES:\n"
            f"1. SCOPE: Generate questions for section '{section_id}' ONLY. Do NOT generate questions for any other section.\n"
            f"{specialized_rule}"
            "3. ZERO FILLER: Every question must be direct, independent, and professional. NEVER use conversational filler ('Okay', 'Thank you for sharing', 'Great', 'Thanks for your answer', 'Based on what you said').\n"
            "4. STRICT NON-REPETITION: Do NOT repeat, rephrase, or overlap with any previously asked questions in this session.\n"
            "5. ACCURACY: Base questions on provided context and standard role competencies. Do NOT invent candidate employers, metrics, or technologies not mentioned in the context.\n"
            "6. OUTPUT SCHEMA: Return a valid JSON array of objects only:\n"
            "[\n"
            "  {\n"
            "    \"order\": 1,\n"
            "    \"objective\": \"specific technical objective\",\n"
            f"    \"difficulty\": \"{difficulty}\",\n"
            "    \"text\": \"direct, professional question text\",\n"
            "    \"context_references\": [\"role\"]\n"
            "  }\n"
            "]\n"
            "Return valid JSON array only with NO markdown fences."
        )

        user_prompt = (
            f"Section: {section_id}\n"
            f"Target Question Count: {planned_count}\n"
            f"Grounding Evidence:\n{grounding_text}\n\n"
            "Previously asked questions to avoid:\n"
            + ("\n".join(f"- {q}" for q in already_asked[:10]) if already_asked else "None")
            + "\n\nGenerate the primary question batch now."
        )

        resp = llm.invoke([
            SystemMessage(content=system_prompt),
            HumanMessage(content=user_prompt),
        ])
        data = json.loads(strip_json_fences(resp.content))
        if isinstance(data, list):
            parsed_questions = data
        elif isinstance(data, dict) and isinstance(data.get("questions"), list):
            parsed_questions = data["questions"]
    except Exception as e:
        logger.warning(f"generate_section_batch LLM generation failed or unavailable: {e}")

    fallback_pool = get_section_fallback_questions(
        section_id=section_id,
        role=role,
        difficulty=difficulty,
        count=max(planned_count, 10),
    )

    validated_questions: List[SectionBatchQuestion] = []
    seen_texts = [q for q in already_asked if q]

    for item in parsed_questions:
        if len(validated_questions) >= planned_count:
            break
        raw_text = clean_conversational_filler(str(item.get("text", "")).strip())
        if not raw_text or len(raw_text) < 15:
            continue
        if is_semantic_duplicate_question(raw_text, seen_texts, threshold=0.85):
            continue

        seen_texts.append(raw_text)
        order_idx = len(validated_questions) + 1
        validated_questions.append(
            SectionBatchQuestion(
                question_id=f"q_{session_id}_{section_id}_{order_idx}_{uuid.uuid4().hex[:6]}",
                section_id=section_id,
                order=order_idx,
                type="primary",
                objective=str(item.get("objective") or section_objective or f"Assess {section_id}"),
                difficulty=str(item.get("difficulty") or difficulty),
                text=raw_text,
                context_references=item.get("context_references") or (["resume"] if resume_id else ["role"]),
                status="pending",
            )
        )

    fb_idx = 0
    while len(validated_questions) < planned_count and fb_idx < len(fallback_pool):
        fb_item = fallback_pool[fb_idx]
        fb_idx += 1
        fb_text = clean_conversational_filler(fb_item["text"])
        if is_semantic_duplicate_question(fb_text, seen_texts, threshold=0.85):
            continue
        seen_texts.append(fb_text)
        order_idx = len(validated_questions) + 1
        validated_questions.append(
            SectionBatchQuestion(
                question_id=f"q_{session_id}_{section_id}_{order_idx}_{uuid.uuid4().hex[:6]}",
                section_id=section_id,
                order=order_idx,
                type="primary",
                objective=fb_item["objective"],
                difficulty=difficulty,
                text=fb_text,
                context_references=["role"],
                status="pending",
            )
        )

    return SectionBatchResponse(
        section_id=section_id,
        generation_mode=generation_mode,
        planned_primary_question_count=len(validated_questions),
        questions=validated_questions,
        generation_version=1,
    )
# Question batching & prompt context refinement
