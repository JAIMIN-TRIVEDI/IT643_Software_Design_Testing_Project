import json
import logging
from typing import Dict, Any, List, Optional, Tuple
from langchain_core.messages import SystemMessage, HumanMessage

from app.schemas.interview import InterviewMode
from app.services.embeddings.service import EmbeddingService
from app.services.llm.client import LLMClient
from app.services.vectorstore.chroma_store import ChromaStore
from app.services.interview.text_utils import compute_cosine_similarity, strip_json_fences

logger = logging.getLogger(__name__)

# Calibrated on BAAI/bge-small-en-v1.5: clear matches score >= 0.80, borderline/mismatches <= 0.71.
ROLE_JD_SIM_PASS = 0.75
GENERIC_ROLE_LABELS = {"Candidate", "Resume Candidate", "JD Candidate"}

_shared_embedding_service: Optional[EmbeddingService] = None


def get_shared_embedding_service() -> EmbeddingService:
    global _shared_embedding_service
    if _shared_embedding_service is None:
        _shared_embedding_service = EmbeddingService()
    return _shared_embedding_service


def _extract_user_chunks(
    store: Any,
    query: str,
    user_id: Optional[str],
    document_id: Optional[str],
    top_k: int,
    default_section: str,
    include_section_tag: bool = True,
    static_tag: Optional[str] = None,
) -> List[str]:
    if not (user_id and document_id):
        return []
    res = store.search(query=query, user_id=user_id, document_id=document_id, top_k=top_k)
    if not (res and "documents" in res and res["documents"]):
        return []
    docs = res["documents"][0] or []
    metas = res.get("metadatas", [[]])[0] if res.get("metadatas") else [{}] * len(docs)
    chunks: List[str] = []
    for d, m in zip(docs, metas):
        if not d or not d.strip():
            continue
        if static_tag:
            chunks.append(f"[{static_tag}] {d.strip()}")
        elif include_section_tag:
            sec = (m or {}).get("section", default_section)
            chunks.append(f"[{sec.upper()}] {d.strip()}")
        else:
            chunks.append(d.strip())
    return chunks


def _extract_role_chunks(store: Any, query: str, role: str, top_k: int, tag: str) -> List[str]:
    res = store.search_role(query=query, role=role, top_k=top_k)
    if not (res and "documents" in res and res["documents"]):
        return []
    return [f"[{tag}] {d.strip()}" for d in (res["documents"][0] or []) if d and d.strip()]


def _llm_role_jd_arbiter(
    role: str,
    jd_title: str,
    jd_chunks: List[str],
    jd_skills: Optional[list],
    sim_score: Optional[float],
    llm_client_cls: Any = None,
) -> Optional[Dict[str, str]]:
    """
    LLM semantic arbiter for borderline role-vs-JD pairs.
    Returns {"verdict": "match"|"mismatch", "reason": str} or None on any failure.
    """
    try:
        client_factory = llm_client_cls or LLMClient
        llm = client_factory().get_llm()
        chunks_block = "\n".join(f"- {c.strip()[:400]}" for c in jd_chunks[:5] if c and c.strip())
        skills_block = ", ".join(str(s) for s in (jd_skills or [])[:20])
        sim_line = f"{sim_score:.3f}" if sim_score is not None else "n/a"

        system_prompt = """You are a job-role alignment checker for an interview preparation tool.
Decide whether the candidate's selected role is a reasonable match for the provided Job Description.

Rules:
- Match if the JD's primary work overlaps the role's core work, even when titles differ (AI Engineer ~ ML Engineer ~ Data Scientist; Frontend Developer ~ React Developer; Backend ~ API Engineer).
- A general "Software Engineer" or "Fullstack" role matches frontend, backend, or fullstack JDs.
- Mismatch ONLY when the JD's primary focus is a clearly different discipline (e.g. Data Scientist vs Frontend Developer; Mobile Developer vs DevOps Engineer).
- Seniority words (Senior, Junior, Lead, Intern) never cause a mismatch.
- When uncertain, prefer "match" — this check should only block clearly wrong pairings.

Return ONLY a JSON object, no markdown fences:
{"verdict": "match"|"mismatch", "reason": "<one concise sentence the user will see>"}"""

        user_prompt = f"""Selected candidate role: {role}
Job Description title: {jd_title or '(not provided)'}
Embedding similarity score (informational only): {sim_line}
Required skills: {skills_block or '(not provided)'}

Job Description excerpts:
{chunks_block or '(no excerpts available)'}"""

        response = llm.invoke([
            SystemMessage(content=system_prompt),
            HumanMessage(content=user_prompt),
        ])
        data = json.loads(strip_json_fences(response.content))
        verdict = str(data.get("verdict", "")).strip().lower()
        reason = str(data.get("reason", "")).strip()
        if verdict in ("match", "mismatch"):
            return {"verdict": verdict, "reason": reason}
        return None
    except Exception as e:
        logger.debug(f"Role-JD LLM arbiter skipped: {e}")
        return None


def detect_role_jd_conflict(
    role: str,
    jd_title: str = "",
    jd_text: str = "",
    jd_skills: Optional[list] = None,
    jd_chunks: Optional[List[str]] = None,
    llm_client_cls: Any = None,
) -> Optional[str]:
    """
    Hybrid role-vs-JD alignment check:
      Tier 0 - exact/substring match.
      Tier 1 - embedding gate: max cosine similarity across JD chunks >= ROLE_JD_SIM_PASS.
      Tier 2 - LLM semantic arbiter for borderline pairs.
    """
    if not role or (not jd_title and not jd_text and not jd_skills):
        return None

    r_clean = role.strip().lower()
    t_clean = (jd_title or "").strip().lower()
    raw_clean = (jd_text or "").lower()

    if t_clean and (r_clean == t_clean or r_clean in t_clean or t_clean in r_clean):
        return None
    if raw_clean and r_clean in raw_clean:
        return None

    if jd_chunks:
        chunks = [c.strip() for c in jd_chunks if c and c.strip()]
    elif jd_text and jd_text.strip():
        chunks = [jd_text.strip()]
    elif jd_title:
        chunks = [jd_title]
    else:
        chunks = []

    sim_score: Optional[float] = None
    try:
        if chunks and sum(len(c) for c in chunks) >= 100:
            emb_service = get_shared_embedding_service()
            role_vec = emb_service.embed_query(role)
            sims = [compute_cosine_similarity(role_vec, emb_service.embed_query(c[:1000])) for c in chunks[:6]]
            if sims:
                sim_score = max(sims)
                if sim_score >= ROLE_JD_SIM_PASS:
                    return None
    except Exception as e:
        logger.debug(f"Role-JD embedding gate skipped: {e}")

    arbiter = _llm_role_jd_arbiter(role, jd_title, chunks, jd_skills, sim_score, llm_client_cls=llm_client_cls)
    if arbiter and arbiter.get("verdict") == "mismatch":
        reason = arbiter.get("reason") or "it targets a different professional domain"
        return (
            f"Selected role '{role}' does not match the provided Job Description "
            f"({reason}). Please select a role according to the Job Description."
        )

    return None


def check_role_jd_conflict_via_store(
    role: Optional[str],
    user_id: Optional[str],
    jd_id: Optional[str],
    jd_title: str = "",
    store: Any = None,
    chroma_store_cls: Any = None,
    llm_client_cls: Any = None,
) -> Optional[str]:
    """Shared helper to inspect stored JD chunks and run detect_role_jd_conflict."""
    if not (jd_id and user_id and role) or role in GENERIC_ROLE_LABELS:
        return None

    active_store = store or (chroma_store_cls or ChromaStore)()
    jd_chunks = _extract_user_chunks(
        active_store,
        query="job title requirements responsibilities",
        user_id=user_id,
        document_id=jd_id,
        top_k=5,
        default_section="requirements",
        include_section_tag=False,
    )
    jd_text = " ".join(jd_chunks)
    return detect_role_jd_conflict(
        role=role,
        jd_title=jd_title,
        jd_text=jd_text,
        jd_chunks=jd_chunks,
        llm_client_cls=llm_client_cls,
    )


def build_grounded_context(
    mode: str,
    role: str,
    user_id: Optional[str] = None,
    resume_id: Optional[str] = None,
    jd_id: Optional[str] = None,
    active_query: Optional[str] = None,
    focus_topic: Optional[str] = None,
    chroma_store_cls: Any = None,
    llm_client_cls: Any = None,
) -> Dict[str, Any]:
    """
    Constructs interview grounding context customized across the 7 ContextModes.
    """
    store = (chroma_store_cls or ChromaStore)()
    effective_role = role or "Candidate"
    query = active_query or f"{effective_role} {focus_topic or ''}".strip()
    context_chunks: List[str] = []

    if mode in (InterviewMode.ROLE_JD.value, InterviewMode.RESUME_JD_ROLE.value):
        try:
            conflict = check_role_jd_conflict_via_store(
                role=effective_role,
                user_id=user_id,
                jd_id=jd_id,
                store=store,
                llm_client_cls=llm_client_cls,
            )
            if conflict:
                return {
                    "grounding_context": "",
                    "insufficient_context": True,
                    "error": conflict,
                    "conflict": True,
                }
        except Exception as e:
            logger.debug(f"Role-JD pre-check in build_grounded_context: {e}")

    try:
        if mode == InterviewMode.RESUME_JD.value:
            jd_chunks = _extract_user_chunks(
                store, query or "key technical requirements skills responsibilities tools",
                user_id, jd_id, 3, "requirements",
            )
            jd_extract = " ".join(c[:120] for c in jd_chunks) or query or "technical skills projects experience"
            resume_chunks = _extract_user_chunks(store, jd_extract, user_id, resume_id, 3, "experience")
            if resume_chunks:
                context_chunks.append("=== [Candidate Resume Matching Job Description Requirements] ===\n" + "\n".join(f"- {c}" for c in resume_chunks))
            if jd_chunks:
                context_chunks.append("=== [Target Job Description Key Priorities & Requirements] ===\n" + "\n".join(f"- {c}" for c in jd_chunks))

        elif mode == InterviewMode.RESUME_ROLE.value:
            role_query = f"{effective_role} core architecture patterns projects experience technologies"
            resume_chunks = _extract_user_chunks(store, role_query, user_id, resume_id, 3, "experience")
            role_chunks = _extract_role_chunks(store, query or effective_role, effective_role, 2, "CORE BENCHMARK")
            if not role_chunks:
                role_chunks = [f"[CORE DOMAIN] Standard engineering competencies and architectural best practices for {effective_role}."]
            if resume_chunks:
                context_chunks.append(f"=== [Candidate Resume Experience Aligned with {effective_role}] ===\n" + "\n".join(f"- {c}" for c in resume_chunks))
            context_chunks.append(f"=== [Standard Industry Expectations for {effective_role}] ===\n" + "\n".join(f"- {c}" for c in role_chunks))

        elif mode == InterviewMode.ROLE_JD.value:
            jd_chunks = _extract_user_chunks(
                store, query or f"{effective_role} requirements responsibilities tech stack",
                user_id, jd_id, 4, "requirements",
            )
            role_chunks = _extract_role_chunks(store, query or effective_role, effective_role, 1, "STANDARDS")
            if not role_chunks:
                role_chunks = [f"[STANDARDS] Standard clean architecture and performance guidelines for {effective_role}."]
            if jd_chunks:
                context_chunks.append("=== [Target Job Description Requirements (Primary Focus - 85%)] ===\n" + "\n".join(f"- {c}" for c in jd_chunks))
            context_chunks.append(f"=== [Supplementary Industry Standards for {effective_role} (15%)] ===\n" + "\n".join(f"- {c}" for c in role_chunks))

        elif mode == InterviewMode.RESUME_JD_ROLE.value:
            jd_chunks = _extract_user_chunks(
                store, query or f"{effective_role} requirements skills tools",
                user_id, jd_id, 3, "requirements",
            )
            combined_query = (" ".join(c[:80] for c in jd_chunks) + f" {effective_role} architecture projects").strip()
            resume_chunks = _extract_user_chunks(store, combined_query, user_id, resume_id, 3, "experience")
            role_chunks = _extract_role_chunks(store, query or effective_role, effective_role, 1, "STANDARDS")
            if not role_chunks:
                role_chunks = [f"[STANDARDS] Standard architecture trade-offs and code quality for {effective_role}."]
            if resume_chunks:
                context_chunks.append(f"=== [Candidate Resume Matching {effective_role} & Job Description] ===\n" + "\n".join(f"- {c}" for c in resume_chunks))
            if jd_chunks:
                context_chunks.append("=== [Target Job Description Key Priorities & Requirements] ===\n" + "\n".join(f"- {c}" for c in jd_chunks))
            context_chunks.append(f"=== [Supplementary Industry Standards for {effective_role}] ===\n" + "\n".join(f"- {c}" for c in role_chunks))

        elif mode == InterviewMode.RESUME.value:
            resume_chunks = _extract_user_chunks(
                store, query or "technical skills projects experience",
                user_id, resume_id, 3, "experience", static_tag="RESUME",
            )
            if resume_chunks:
                context_chunks.append("=== [Candidate Resume Experience] ===\n" + "\n".join(f"- {c}" for c in resume_chunks))

        elif mode == InterviewMode.JD.value:
            jd_chunks = _extract_user_chunks(
                store, query or "job requirements responsibilities tools",
                user_id, jd_id, 3, "requirements", static_tag="REQUIREMENTS",
            )
            if jd_chunks:
                context_chunks.append("=== [Target Job Description Requirements] ===\n" + "\n".join(f"- {c}" for c in jd_chunks))

        elif mode == InterviewMode.ROLE.value:
            role_chunks = _extract_role_chunks(store, query or effective_role, effective_role, 3, "CORE DOMAIN")
            if not role_chunks:
                role_chunks = [f"[CORE DOMAIN] Core engineering competencies and architectural best practices for {effective_role}."]
            context_chunks.append(f"=== [Standard Industry Best Practices for {effective_role}] ===\n" + "\n".join(f"- {c}" for c in role_chunks))

    except Exception as e:
        logger.warning(f"Error during context building in mode {mode}: {e}")

    insufficient = False
    if not context_chunks:
        insufficient = True
        context_chunks.append(
            f"=== [Standard Knowledge for {effective_role}] ===\n"
            f"Assess core competencies in {focus_topic or effective_role}."
        )

    return {
        "grounding_context": "\n\n".join(context_chunks),
        "insufficient_context": insufficient,
        "error": None,
        "conflict": False,
    }


def extract_context_evidence(
    user_id: Optional[str],
    resume_id: Optional[str],
    jd_id: Optional[str],
    chroma_store_cls: Any = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """
    Extracts evidence from indexed document chunks in ChromaStore to inform
    section-specific question planning. Safe against missing collections or documents.
    """
    resume_evidence: Dict[str, Any] = {"has_projects": False, "chunk_count": 0, "has_work_experience": False}
    jd_evidence: Dict[str, Any] = {"has_requirements": False, "chunk_count": 0, "has_system_design": False}

    if not user_id:
        return resume_evidence, jd_evidence

    try:
        store = (chroma_store_cls or ChromaStore)()
        if resume_id:
            chunks = _extract_user_chunks(
                store, "projects experience technical skills technologies architecture",
                user_id, resume_id, 6, "experience", include_section_tag=False,
            )
            resume_evidence["chunk_count"] = len(chunks)
            text = " ".join(chunks).lower()
            resume_evidence["has_projects"] = any(
                w in text for w in ["project", "developed", "built", "designed", "implemented", "architecture", "created"]
            )
            resume_evidence["has_work_experience"] = any(
                w in text for w in ["work experience", "employment", "company", "internship", "engineer at", "developer at"]
            )
        if jd_id:
            chunks = _extract_user_chunks(
                store, "responsibilities requirements qualifications tech stack skills",
                user_id, jd_id, 6, "requirements", include_section_tag=False,
            )
            jd_evidence["chunk_count"] = len(chunks)
            text = " ".join(chunks).lower()
            jd_evidence["has_requirements"] = any(
                w in text for w in ["requirement", "responsibilit", "qualification", "experience with", "proficiency", "must have"]
            )
            jd_evidence["has_system_design"] = any(
                w in text for w in ["system design", "distributed", "scalab", "microservices", "cloud", "aws", "kubernetes"]
            )
    except Exception as e:
        logger.debug(f"extract_context_evidence search error: {e}")

    return resume_evidence, jd_evidence
# Context builder and question deduplication
