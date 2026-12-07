import logging
from typing import Dict, Any, List, Optional

from app.schemas.interview import (
    InterviewMode,
    InterviewBlueprint,
    BlueprintSection,
    PlanBlueprintRequest,
)
from app.services.interview.context_builder import (
    check_role_jd_conflict_via_store,
    extract_context_evidence,
)

logger = logging.getLogger(__name__)


def calculate_dynamic_section_counts(
    request: PlanBlueprintRequest,
    section_ids: List[str],
    has_resume: bool,
    has_jd: bool,
    resume_evidence: Optional[Dict[str, Any]] = None,
    jd_evidence: Optional[Dict[str, Any]] = None,
) -> Dict[str, int]:
    """
    Computes per-section primary question counts dynamically based on duration,
    role seniority, and available context evidence (min 1, max 10; intro = 1).
    """
    resume_evidence = resume_evidence or {}
    jd_evidence = jd_evidence or {}

    role_str = (request.role or "").lower()
    diff_str = (
        request.difficulty.value if hasattr(request.difficulty, "value")
        else str(request.difficulty or "")
    ).lower()

    is_senior = (
        any(w in role_str for w in ["senior", "lead", "staff", "principal", "architect", "manager", "head"])
        or diff_str == "advanced"
    )
    is_junior = (
        any(w in role_str for w in ["intern", "junior", "associate", "trainee", "fresher", "entry"])
        or diff_str == "beginner"
    )

    weights: Dict[str, float] = {
        "projects": 1.0,
        "experience": 0.9,
        "skills": 1.1,
        "technical_concepts": 1.1,
        "scenario": 1.0,
        "behavioral": 0.8,
    }

    if has_resume:
        weights["projects"] += 0.4
        if resume_evidence.get("has_projects"):
            weights["projects"] += 0.3
    else:
        weights["projects"] -= 0.3

    if is_junior:
        weights["projects"] += 0.3

    if is_senior:
        weights["experience"] += 0.4
    if resume_evidence.get("has_work_experience"):
        weights["experience"] += 0.3
    if is_junior and not has_resume:
        weights["experience"] -= 0.3

    if has_jd:
        weights["skills"] += 0.3
        if jd_evidence.get("has_requirements"):
            weights["skills"] += 0.2
    if request.focus_areas:
        weights["skills"] += 0.3

    if is_senior:
        weights["technical_concepts"] += 0.3
        weights["scenario"] += 0.5
        weights["behavioral"] += 0.3
    elif is_junior:
        weights["technical_concepts"] += 0.1
        weights["scenario"] -= 0.3
        weights["behavioral"] -= 0.2

    if jd_evidence.get("has_system_design"):
        weights["scenario"] += 0.3

    for sid in weights:
        weights[sid] = max(0.4, weights[sid])

    duration = int(request.target_duration_minutes or 30)
    applicable_non_intro = [sid for sid in section_ids if sid != "introduction" and sid in weights]
    if not applicable_non_intro:
        return {"introduction": 1}

    estimated_total = max(len(applicable_non_intro) + 1, round(duration / 2.3))
    remaining_budget = max(len(applicable_non_intro), estimated_total - 1)
    total_weight = sum(weights[sid] for sid in applicable_non_intro)

    counts: Dict[str, int] = {"introduction": 1}
    for sid in applicable_non_intro:
        raw_count = round(remaining_budget * (weights[sid] / total_weight))
        counts[sid] = max(1, min(10, raw_count))

    return counts


def _plan_selected_sections_blueprint(
    request: PlanBlueprintRequest,
    role: str,
    difficulty: str,
    target_duration: int,
    count_mode: str,
    selected_secs: List[Dict[str, Any]],
    has_resume: bool,
    has_jd: bool,
    context_availability: Dict[str, bool],
) -> InterviewBlueprint:
    req_max_q = getattr(request, "max_questions", None)
    if req_max_q and int(req_max_q) > 0:
        target_total = int(req_max_q)
    elif count_mode in ("3", "6", "10"):
        target_total = int(count_mode)
    else:
        target_total = max(3, len(selected_secs) * 2)

    n_secs = len(selected_secs)
    target_total = max(n_secs, target_total)
    base_count = target_total // n_secs
    remainder = target_total % n_secs

    refs = ["role"]
    if has_resume:
        refs.append("resume")
    if has_jd:
        refs.append("jd")

    sections = []
    for idx, sec in enumerate(selected_secs):
        sec_id = sec.get("id") or f"section_{idx + 1}"
        sec_name = sec.get("name") or sec.get("title") or sec_id.replace("_", " ").title()
        sec_obj = sec.get("description") or sec.get("objective") or f"Assess proficiency, trade-offs, and practical application in {sec_name}"
        sec_count = base_count + (1 if idx < remainder else 0)
        target_mins = max(2.0, round((sec_count / target_total) * target_duration, 1))

        competencies = [sec_name.lower()]
        if sec.get("categoryName") or sec.get("category"):
            competencies.append(str(sec.get("categoryName") or sec.get("category")).lower())

        sections.append(
            BlueprintSection(
                id=sec_id,
                type=sec_id,
                title=sec_name,
                objective=sec_obj,
                priority="high",
                target_question_count=sec_count,
                planned_primary_question_count=sec_count,
                target_minutes=target_mins,
                difficulty=[difficulty],
                context_refs=refs,
                competencies=competencies,
                applicable=True,
            )
        )

    total_planned = sum(s.planned_primary_question_count for s in sections if s.applicable)
    return InterviewBlueprint(
        version=1,
        role=role,
        difficulty=difficulty,
        target_duration_minutes=target_duration,
        question_count_mode=str(target_total),
        total_planned_primary_questions=total_planned,
        sections=sections,
        global_rules={
            "maxFollowUpsPerQuestion": 1,
            "avoidSemanticDuplicates": True,
            "evaluateOnlyAfterCompletion": True,
        },
        context_availability=context_availability,
    )


def plan_interview_blueprint(
    request: PlanBlueprintRequest,
    chroma_store_cls: Any = None,
    llm_client_cls: Any = None,
) -> InterviewBlueprint:
    """
    Creates and returns a deterministic, role- and duration-calibrated Interview Blueprint.
    """
    role = request.role or "Software Engineer"
    difficulty = request.difficulty.value if hasattr(request.difficulty, "value") else str(request.difficulty or "beginner")
    target_duration = int(request.target_duration_minutes or 30)
    mode_str = request.mode.value if request.mode and hasattr(request.mode, "value") else (str(request.mode) if request.mode else "role")

    if mode_str in (InterviewMode.ROLE_JD.value, InterviewMode.RESUME_JD_ROLE.value):
        try:
            conflict = check_role_jd_conflict_via_store(
                role=role,
                user_id=request.user_id,
                jd_id=request.jd_id,
                jd_title=getattr(request, "jd_title", "") or "",
                chroma_store_cls=chroma_store_cls,
                llm_client_cls=llm_client_cls,
            )
            if conflict:
                raise ValueError(conflict)
        except ValueError:
            raise
        except Exception as e:
            logger.debug(f"plan_interview_blueprint conflict check: {e}")

    has_resume = bool(request.resume_id)
    has_jd = bool(request.jd_id)
    context_availability = {
        "resume": has_resume,
        "job_description": has_jd,
        "focus_areas": bool(request.focus_areas),
    }

    resume_evidence, jd_evidence = extract_context_evidence(
        user_id=request.user_id,
        resume_id=request.resume_id,
        jd_id=request.jd_id,
        chroma_store_cls=chroma_store_cls,
    )

    raw_mode = getattr(request, "question_count_mode", None)
    if raw_mode is None and getattr(request, "max_questions", None) in (3, 6, 10):
        raw_mode = str(request.max_questions)
    count_mode = str(raw_mode or "6").lower().strip()
    if count_mode not in ("3", "6", "10", "dynamic"):
        count_mode = "6"

    practice_mode = getattr(request, "practice_mode", "complete") or "complete"
    selected_secs = getattr(request, "selected_sections", []) or []

    if practice_mode == "selected_sections" and selected_secs:
        return _plan_selected_sections_blueprint(
            request=request,
            role=role,
            difficulty=difficulty,
            target_duration=target_duration,
            count_mode=count_mode,
            selected_secs=selected_secs,
            has_resume=has_resume,
            has_jd=has_jd,
            context_availability=context_availability,
        )

    candidate_section_ids = ["introduction", "projects"]
    include_experience = target_duration >= 35 or (has_resume and resume_evidence.get("has_work_experience", False))
    if include_experience:
        candidate_section_ids.append("experience")
    candidate_section_ids.extend(["skills", "technical_concepts", "scenario", "behavioral"])

    if count_mode == "dynamic":
        dynamic_counts = calculate_dynamic_section_counts(
            request=request,
            section_ids=candidate_section_ids,
            has_resume=has_resume,
            has_jd=has_jd,
            resume_evidence=resume_evidence,
            jd_evidence=jd_evidence,
        )
        get_count = lambda sec_id: dynamic_counts.get(sec_id, 3 if sec_id != "introduction" else 1)
    else:
        per_section_target = int(count_mode)
        get_count = lambda sec_id: 1 if sec_id == "introduction" else per_section_target

    projects_objectives = {
        InterviewMode.RESUME_JD.value: "Assess technical ownership on candidate's project that best aligns with the Job Description's requirements",
        InterviewMode.RESUME_ROLE.value: f"Assess technical ownership on candidate's resume projects most relevant to {role}",
        InterviewMode.ROLE_JD.value: "Assess system ownership and delivery capabilities for projects matching the Job Description's core tech stack",
        InterviewMode.RESUME_JD_ROLE.value: f"Assess candidate ownership on resume projects directly aligned with the Job Description's {role} requirements",
    }
    skills_objectives = {
        InterviewMode.RESUME_JD.value: "Assess candidate's hands-on proficiency in the intersection of Job Description requirements and resume experience",
        InterviewMode.RESUME_ROLE.value: f"Assess candidate's depth in core {role} competencies and architectural trade-offs",
        InterviewMode.ROLE_JD.value: "Assess candidate depth in the specific tools, libraries, and frameworks demanded by the Job Description",
        InterviewMode.RESUME_JD_ROLE.value: f"Assess candidate mastery across {role} core skills prioritized in the Job Description",
    }
    scenario_objectives = {
        InterviewMode.RESUME_JD.value: "Assess trade-offs, debugging, and system decisions derived directly from the Job Description's tech stack",
        InterviewMode.ROLE_JD.value: "Assess incident management and scaling trade-offs framed around the Job Description's domain constraints",
        InterviewMode.RESUME_JD_ROLE.value: f"Assess applied problem solving and trade-offs under Job Description constraints for a {role}",
    }

    sections = [
        BlueprintSection(
            id="introduction",
            type="introduction",
            title="Candidate Introduction & Alignment",
            objective="Assess communication structure, conciseness, and alignment with target role",
            priority="high",
            target_question_count=get_count("introduction"),
            planned_primary_question_count=get_count("introduction"),
            target_minutes=3.0 if target_duration >= 30 else 2.0,
            difficulty=[difficulty],
            context_refs=["role"],
            competencies=["communication", "role_alignment"],
            applicable=True,
        ),
        BlueprintSection(
            id="projects",
            type="projects",
            title="Key Projects & Personal Ownership",
            objective=projects_objectives.get(
                mode_str,
                "Assess technical ownership, architecture choices, debugging challenges, and measurable impact",
            ),
            priority="high",
            target_question_count=get_count("projects"),
            planned_primary_question_count=get_count("projects"),
            target_minutes=5.0 if target_duration >= 30 else 4.0,
            difficulty=[difficulty],
            context_refs=["resume"] if has_resume else ["role"],
            competencies=["system_architecture", "debugging", "ownership"],
            applicable=True,
            skip_reason=None if has_resume else "General role-based project questions used as no resume was uploaded",
        ),
    ]

    if include_experience:
        exp_count = get_count("experience")
        sections.append(
            BlueprintSection(
                id="experience",
                type="experience",
                title="Work Experience & Collaboration",
                objective="Assess team collaboration, agile delivery, system ownership, and mentoring/learning",
                priority="medium",
                target_question_count=exp_count,
                planned_primary_question_count=exp_count,
                target_minutes=5.0,
                difficulty=[difficulty],
                context_refs=["resume"] if has_resume else ["role"],
                competencies=["collaboration", "agile", "delivery"],
                applicable=True,
            )
        )

    sections.extend([
        BlueprintSection(
            id="skills",
            type="skills",
            title="Core Skills & Practical Application",
            objective=skills_objectives.get(mode_str, f"Assess depth and hands-on application of core {role} skills"),
            priority="high",
            target_question_count=get_count("skills"),
            planned_primary_question_count=get_count("skills"),
            target_minutes=5.0 if target_duration >= 30 else 3.0,
            difficulty=[difficulty],
            context_refs=["resume", "jd"] if (has_resume and has_jd) else ["role"],
            competencies=["core_technologies", "frameworks", "libraries"],
            applicable=True,
        ),
        BlueprintSection(
            id="technical_concepts",
            type="technical_concepts",
            title="Technical Fundamentals & Language Mechanics",
            objective="Assess core language semantics, runtime internals, memory/async handling, and clean code principles",
            priority="high",
            target_question_count=get_count("technical_concepts"),
            planned_primary_question_count=get_count("technical_concepts"),
            target_minutes=5.0 if target_duration >= 30 else 3.0,
            difficulty=[difficulty],
            context_refs=["role"],
            competencies=["language_mechanics", "concurrency", "algorithms"],
            applicable=True,
        ),
        BlueprintSection(
            id="scenario",
            type="scenario",
            title="Scenario & Applied Problem Solving",
            objective=scenario_objectives.get(
                mode_str,
                "Assess trade-off analysis, performance diagnosis, failure resilience, and architectural reasoning under constraints",
            ),
            priority="high",
            target_question_count=get_count("scenario"),
            planned_primary_question_count=get_count("scenario"),
            target_minutes=6.0 if target_duration >= 30 else 4.0,
            difficulty=[difficulty],
            context_refs=["jd"] if has_jd else ["role"],
            competencies=["problem_solving", "trade_offs", "scaling"],
            applicable=True,
        ),
        BlueprintSection(
            id="behavioral",
            type="behavioral",
            title="Behavioral & Professional Communication",
            objective="Assess conflict resolution, adaptability, ownership of mistakes, and teamwork using STAR principles",
            priority="medium",
            target_question_count=get_count("behavioral"),
            planned_primary_question_count=get_count("behavioral"),
            target_minutes=4.0 if target_duration >= 30 else 2.0,
            difficulty=[difficulty],
            context_refs=["role"],
            competencies=["communication", "conflict_resolution", "teamwork"],
            applicable=True,
        ),
    ])

    total_planned = sum(s.planned_primary_question_count for s in sections if s.applicable)
    if count_mode == "dynamic" and total_planned > 0:
        for s in sections:
            if s.applicable:
                s.target_minutes = max(1.5, round((s.planned_primary_question_count / total_planned) * target_duration, 1))

    return InterviewBlueprint(
        version=1,
        role=role,
        difficulty=difficulty,
        target_duration_minutes=target_duration,
        question_count_mode=count_mode,
        total_planned_primary_questions=total_planned,
        sections=sections,
        global_rules={
            "maxFollowUpsPerQuestion": 1,
            "avoidSemanticDuplicates": True,
            "evaluateOnlyAfterCompletion": True,
        },
        context_availability=context_availability,
    )
# Adaptive difficulty thresholds: >= 8.0 step up, <= 4.5 step down
