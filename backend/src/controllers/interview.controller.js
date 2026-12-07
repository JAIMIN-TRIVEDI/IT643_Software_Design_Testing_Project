const InterviewSession = require("../models/InterviewSession");
const Resume = require("../models/Resume");
const JobDescription = require("../models/JobDescription");
const { aiServiceClient } = require("../services/aiService.client");
const {
  normalizePracticeMode,
  validateSelectedSections,
  normalizeQuestionCountMode
} = require("../validators/interview.validator");
const {
  LEVELS,
  getAvailableRoles,
  normalizeLevel
} = require("../services/llm.service");
const {
  findAnswerByQuestionIndex,
  findEvaluationByQuestionIndex,
  finalizeSessionEvaluation
} = require("../services/interviewScoring.service");
const {
  generateSectionBatchFallback,
  getOrGenerateSectionBatch,
  advanceToNextPrimaryQuestion,
  markBatchQuestionStatus
} = require("../services/interviewBatch.service");
const { formatHistoryItem, buildDashboardAnalytics } = require("../services/interviewAnalytics.service");
const { renderInterviewReportHtml } = require("../services/interviewReportHtml.service");

const MAX_QUESTIONS = 6;
const VALID_CONTEXT_MODES = ["resume_jd_role", "resume_jd", "resume_role", "resume", "role_jd", "jd", "role"];
const NON_RESUME_EXPLICIT_MODES = ["role", "jd", "role_jd"];
const RESUME_PERMITTED_MODES = ["resume", "resume_jd", "resume_role", "resume_jd_role"];
const JD_PERMITTED_MODES = ["jd", "resume_jd", "role_jd", "resume_jd_role"];
const NON_ROLE_MODES = ["resume", "jd", "resume_jd"];

function createSessionId() {
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function getRequestUserId(req) {
  return req.user ? String(req.user._id || req.user.id) : null;
}

/**
 * Resolves a user-owned InterviewSession and validates existence/ownership.
 */
async function findOwnedSession(sessionId, userId, { notFoundStatus = 404, notFoundMessage = "Session not found." } = {}) {
  const session = await InterviewSession.findOne({ sessionId });
  if (!session) {
    return { errorStatus: notFoundStatus, errorMessage: notFoundMessage };
  }
  if (String(session.userId) !== userId) {
    return { errorStatus: 403, errorMessage: "Access denied. You do not own this interview session." };
  }
  return { session };
}

/**
 * Validates that a session is still active before accepting answers or skips.
 */
function guardActiveSessionState(session) {
  if (session.status === "completed") {
    return { errorStatus: 400, errorMessage: "This interview session is already completed." };
  }
  if (session.status === "evaluating") {
    return { errorStatus: 400, errorMessage: "This interview session is currently being evaluated." };
  }
  return null;
}

function inferContextMode({ explicitMode, resumeId, jdId, role }) {
  if (explicitMode && VALID_CONTEXT_MODES.includes(explicitMode)) {
    return explicitMode;
  }
  if (resumeId && jdId && role) return "resume_jd_role";
  if (resumeId && jdId) return "resume_jd";
  if (resumeId && role) return "resume_role";
  if (resumeId) return "resume";
  if (jdId && role) return "role_jd";
  if (jdId) return "jd";
  if (role) return "role";
  return null;
}

function buildFallbackBlueprint({ selectedRole, selectedLevel, durationMinutes, questionCountMode, practiceMode, selectedSections, requestedMaxQuestions }) {
  const perSectionTarget =
    questionCountMode === "3" ? 3 : questionCountMode === "10" ? 10 : questionCountMode === "dynamic" ? 4 : 6;

  if (practiceMode === "selected_sections" && selectedSections.length > 0) {
    const fixedModeCount = ["3", "6", "10"].includes(questionCountMode) ? Number(questionCountMode) : 6;
    const targetTotal = requestedMaxQuestions || fixedModeCount;
    const nSecs = selectedSections.length;
    const baseCnt = Math.max(1, Math.floor(targetTotal / nSecs));
    const rem = targetTotal % nSecs;

    return {
      version: 1,
      role: selectedRole,
      difficulty: selectedLevel,
      target_duration_minutes: durationMinutes,
      question_count_mode: questionCountMode,
      sections: selectedSections.map((sec, idx) => ({
        id: sec.id || `section_${idx + 1}`,
        type: sec.id || `section_${idx + 1}`,
        title: sec.name || sec.title || (sec.id || "").replace(/_/g, " "),
        objective: sec.description || sec.defaultObjective || sec.objective || `Assess proficiency in ${sec.name || sec.id}`,
        planned_primary_question_count: baseCnt + (idx < rem ? 1 : 0),
        applicable: true
      }))
    };
  }

  return {
    version: 1,
    role: selectedRole,
    difficulty: selectedLevel,
    target_duration_minutes: durationMinutes,
    question_count_mode: questionCountMode,
    sections: [
      { id: "introduction", type: "introduction", title: "Candidate Introduction & Alignment", planned_primary_question_count: 1, applicable: true },
      { id: "projects", type: "projects", title: "Key Projects & Personal Ownership", planned_primary_question_count: perSectionTarget, applicable: true },
      { id: "skills", type: "skills", title: "Core Skills & Practical Application", planned_primary_question_count: perSectionTarget, applicable: true },
      { id: "technical_concepts", type: "technical_concepts", title: "Technical Fundamentals & Language Mechanics", planned_primary_question_count: perSectionTarget, applicable: true },
      { id: "scenario", type: "scenario", title: "Scenario & Applied Problem Solving", planned_primary_question_count: perSectionTarget, applicable: true },
      { id: "behavioral", type: "behavioral", title: "Behavioral & Professional Communication", planned_primary_question_count: perSectionTarget, applicable: true }
    ]
  };
}

async function resolveStartContext(body, userId) {
  const { role, resumeId, jdId, mode: explicitMode } = body;

  if (resumeId) {
    const requestedResume = await Resume.findOne({ documentId: resumeId });
    if (!requestedResume) return { errorStatus: 404, errorMessage: "Selected resume not found." };
    if (String(requestedResume.userId) !== userId) {
      return { errorStatus: 403, errorMessage: "Access denied. You do not own the selected resume." };
    }
  }

  if (jdId) {
    const requestedJd = await JobDescription.findOne({ documentId: jdId });
    if (!requestedJd) return { errorStatus: 404, errorMessage: "Selected job description not found." };
    if (String(requestedJd.userId) !== userId) {
      return { errorStatus: 403, errorMessage: "Access denied. You do not own the selected job description." };
    }
  }

  let selectedRole = String(role || "").trim();
  let effectiveResumeId = resumeId || null;

  if (!effectiveResumeId && (!explicitMode || !NON_RESUME_EXPLICIT_MODES.includes(explicitMode))) {
    try {
      const latestResume = await Resume.findOne({ userId }).sort({ createdAt: -1 });
      if (latestResume) effectiveResumeId = latestResume.documentId;
    } catch (e) {
      console.warn("Latest resume lookup warning:", e.message);
    }
  }

  let jdDoc = null;
  if (jdId) {
    try {
      jdDoc = await JobDescription.findOne({ documentId: jdId, userId });
      if (!selectedRole && jdDoc) {
        selectedRole = jdDoc.parsedData?.role_title || jdDoc.parsedData?.title || jdDoc.title || "";
      }
    } catch (e) {
      console.warn("JD role resolution warning:", e.message);
    }
  }

  if (!selectedRole && effectiveResumeId) {
    try {
      const resumeDoc = await Resume.findOne({ documentId: effectiveResumeId, userId });
      if (resumeDoc) {
        selectedRole = resumeDoc.detectedRole || resumeDoc.parsedData?.candidate?.targetRole || "";
      }
    } catch (e) {
      console.warn("Resume role resolution warning:", e.message);
    }
  }

  const mode = inferContextMode({
    explicitMode,
    resumeId: effectiveResumeId,
    jdId,
    role: selectedRole
  });

  if (!mode) {
    return {
      errorStatus: 400,
      errorMessage: "Insufficient context: Please provide a resume, job description, or target role to start your interview."
    };
  }

  if (!RESUME_PERMITTED_MODES.includes(mode)) effectiveResumeId = null;
  const effectiveJdId = JD_PERMITTED_MODES.includes(mode) ? (jdId || null) : null;
  const jdTitle = effectiveJdId && jdDoc
    ? jdDoc.parsedData?.role_title || jdDoc.parsedData?.title || jdDoc.title || jdDoc.parsedData?.job_info?.title || ""
    : "";

  if (NON_ROLE_MODES.includes(mode)) {
    if (!selectedRole || selectedRole.toLowerCase() === "software engineer") {
      selectedRole = mode === "resume" ? "Resume Candidate" : mode === "jd" ? "JD Candidate" : "Candidate";
    }
  } else if (!selectedRole) {
    selectedRole = "Candidate";
  }

  return { mode, selectedRole, effectiveResumeId, effectiveJdId, jdTitle };
}

/**
 * START INTERVIEW
 * POST /api/interview/start
 */
exports.startInterview = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Authentication required to start an interview." });
    }

    const practiceMode = normalizePracticeMode(req.body.practiceMode);
    let selectedSections = [];
    if (req.body.selectedSections !== undefined) {
      const sectionValidation = validateSelectedSections(req.body.selectedSections);
      if (!sectionValidation.valid) {
        return res.status(400).json({ error: sectionValidation.error });
      }
      selectedSections = sectionValidation.sections;
    }

    const context = await resolveStartContext(req.body, userId);
    if (context.errorStatus) {
      return res.status(context.errorStatus).json({ error: context.errorMessage });
    }

    const { mode, selectedRole, effectiveResumeId, effectiveJdId, jdTitle } = context;
    const selectedLevel = normalizeLevel(req.body.level) || "beginner";
    const sessionId = createSessionId();
    const durationMinutes = Math.round(Number(req.body.durationMinutes) || 30);
    const questionCountMode = normalizeQuestionCountMode(
      req.body.questionCountMode || req.body.maxQuestions || req.body.numberOfQuestions || req.body.questionCount
    );
    const requestedMaxQuestions = req.body.maxQuestions || req.body.numberOfQuestions
      ? Math.max(1, Math.min(20, Number(req.body.maxQuestions || req.body.numberOfQuestions)))
      : null;

    let blueprint = null;
    try {
      blueprint = await aiServiceClient.planBlueprint({
        userId,
        role: NON_ROLE_MODES.includes(mode) ? "" : selectedRole,
        difficulty: selectedLevel,
        mode,
        resumeId: effectiveResumeId,
        jdId: effectiveJdId,
        jdTitle: jdTitle || undefined,
        targetDurationMinutes: durationMinutes,
        questionCountMode,
        maxQuestions: requestedMaxQuestions,
        practiceMode,
        selectedSections,
        focusAreas: Array.isArray(req.body.focusAreas) ? req.body.focusAreas : []
      });
    } catch (blueprintErr) {
      if (blueprintErr.statusCode === 400 || blueprintErr.message?.toLowerCase().includes("does not match")) {
        return res.status(400).json({ error: blueprintErr.message });
      }
      console.warn("Blueprint planning fallback:", blueprintErr.message);
    }

    if (!blueprint || !Array.isArray(blueprint.sections) || blueprint.sections.length === 0) {
      blueprint = buildFallbackBlueprint({
        selectedRole,
        selectedLevel,
        durationMinutes,
        questionCountMode,
        practiceMode,
        selectedSections,
        requestedMaxQuestions
      });
    }

    const perSectionFallback =
      questionCountMode === "3" ? 3 : questionCountMode === "10" ? 10 : questionCountMode === "dynamic" ? 4 : 6;
    const plannedSectionCounts = {};
    let totalPlannedQuestions = 0;

    blueprint.sections.forEach((sec) => {
      if (sec.applicable !== false) {
        const cnt = Number(
          sec.planned_primary_question_count ||
            sec.target_question_count ||
            (sec.id === "introduction" ? 1 : perSectionFallback)
        );
        plannedSectionCounts[sec.id] = cnt;
        totalPlannedQuestions += cnt;
      }
    });
    const totalQuestions = totalPlannedQuestions > 0 ? totalPlannedQuestions : MAX_QUESTIONS;

    const firstApplicableSec = blueprint.sections.find((s) => s.applicable !== false) || blueprint.sections[0];
    const initialSectionId = firstApplicableSec ? firstApplicableSec.id : "introduction";

    let initialBatch = null;
    let firstQuestionItem = null;

    if (initialSectionId === "introduction") {
      const introQuestionText = `Hello! To get started, could you please introduce yourself and highlight the key experiences, skills, and projects most relevant to this ${selectedRole} position?`;
      const introQuestionId = `q_${sessionId}_introduction_1`;
      initialBatch = {
        sectionId: "introduction",
        generationMode: questionCountMode,
        plannedPrimaryQuestionCount: 1,
        generationVersion: 1,
        questions: [
          {
            questionId: introQuestionId,
            sectionId: "introduction",
            order: 1,
            type: "primary",
            objective: "Assess communication structure, conciseness, and alignment with target role",
            difficulty: selectedLevel,
            text: introQuestionText,
            contextReferences: ["role"],
            status: "asked"
          }
        ]
      };
      firstQuestionItem = {
        questionId: introQuestionId,
        question: introQuestionText,
        category: "Introduction",
        format: "Open",
        difficulty: selectedLevel,
        groundingContext: null,
        expectedConcepts: [selectedRole],
        expectedAnswer: null,
        source: "conversational_engine",
        sectionId: "introduction",
        questionType: "primary",
        estimatedSeconds: 90
      };
    } else {
      const secPlannedCount = Number(
        plannedSectionCounts[initialSectionId] || firstApplicableSec.planned_primary_question_count || 2
      );
      try {
        initialBatch = await aiServiceClient.generateSectionBatch({
          sessionId,
          sectionId: initialSectionId,
          generationMode: questionCountMode,
          plannedPrimaryQuestionCount: secPlannedCount,
          role: selectedRole,
          difficulty: selectedLevel,
          mode,
          resumeId: effectiveResumeId,
          jdId: effectiveJdId,
          userId: String(userId),
          sectionObjective: firstApplicableSec.objective,
          competencies: firstApplicableSec.competencies || [],
          alreadyAskedQuestions: [],
          practiceMode,
          isCustom: Boolean(
            firstApplicableSec.isCustom || selectedSections.find((s) => s.id === initialSectionId)?.isCustom
          ),
          scenarioFocus: initialSectionId === "scenario_based" || initialSectionId === "scenario"
        });
      } catch (genErr) {
        console.warn(`Initial section batch fallback for ${initialSectionId}:`, genErr.message);
        initialBatch = generateSectionBatchFallback(
          { sessionId, role: selectedRole, difficulty: selectedLevel, questions: [] },
          initialSectionId,
          secPlannedCount
        );
      }

      if (!initialBatch || !Array.isArray(initialBatch.questions) || initialBatch.questions.length === 0) {
        initialBatch = generateSectionBatchFallback(
          { sessionId, role: selectedRole, difficulty: selectedLevel, questions: [] },
          initialSectionId,
          secPlannedCount
        );
      }

      initialBatch.questions[0].status = "asked";
      const qFirst = initialBatch.questions[0];
      firstQuestionItem = {
        questionId: qFirst.questionId || `q_${sessionId}_${initialSectionId}_1`,
        question: qFirst.text,
        category: firstApplicableSec.title || initialSectionId,
        format: "Scenario",
        difficulty: qFirst.difficulty || selectedLevel,
        groundingContext: null,
        expectedConcepts: [selectedRole],
        expectedAnswer: null,
        source: "section_batch",
        sectionId: initialSectionId,
        questionType: "primary",
        estimatedSeconds: 60
      };
    }

    await InterviewSession.create({
      userId,
      sessionId,
      role: selectedRole,
      difficulty: selectedLevel,
      mode,
      resumeId: effectiveResumeId || null,
      jdId: effectiveJdId || null,
      status: "in_progress",
      reportStatus: "not_started",
      blueprint,
      questionCountMode,
      practiceMode,
      selectedSections,
      sectionWiseEvaluations: {},
      currentSectionId: initialSectionId,
      currentBatchQuestionIndex: 0,
      plannedSectionCounts,
      sectionBatches: [initialBatch],
      totalQuestions,
      questionCount: 1,
      questions: [firstQuestionItem],
      answers: [],
      evaluations: []
    });

    res.status(200).json({
      sessionId,
      question: firstQuestionItem.question,
      section: firstQuestionItem.sectionId,
      questionType: firstQuestionItem.questionType,
      category: firstQuestionItem.category,
      format: firstQuestionItem.format,
      level: firstQuestionItem.difficulty,
      source: firstQuestionItem.source,
      matchedRole: selectedRole,
      mode,
      questionCountMode,
      practiceMode,
      selectedSections,
      plannedSectionCounts,
      availableRoles: getAvailableRoles(),
      availableLevels: LEVELS,
      progress: {
        current: 1,
        total: totalQuestions
      }
    });
  } catch (err) {
    next(err);
  }
};

/**
 * SUBMIT ANSWER & ADVANCE INTERVIEW
 * POST /api/interview/followup
 */
exports.followup = async (req, res, next) => {
  try {
    const { sessionId, answer, audioUsed } = req.body;
    const userId = getRequestUserId(req);

    if (!sessionId) return res.status(400).json({ error: "Session ID is required." });
    if (!String(answer || "").trim()) return res.status(400).json({ error: "Answer text is required." });

    const { session, errorStatus, errorMessage } = await findOwnedSession(sessionId, userId, {
      notFoundStatus: 400,
      notFoundMessage: "Invalid or expired interview session."
    });
    if (errorStatus) return res.status(errorStatus).json({ error: errorMessage });

    const stateGuard = guardActiveSessionState(session);
    if (stateGuard) return res.status(stateGuard.errorStatus).json({ error: stateGuard.errorMessage });

    if (session.answers.length >= session.totalQuestions) {
      if (session.answers.length > 0 && String(answer || "").trim()) {
        const lastAns = session.answers[session.answers.length - 1];
        if (!lastAns.answer || lastAns.answer === "[Skipped by candidate]") {
          lastAns.answer = String(answer).trim();
          await session.save().catch(() => null);
        }
      }
      return await finalizeSessionEvaluation(session, res);
    }

    const currentIndex = session.answers.length;
    const currentQuestion = session.questions[currentIndex] || session.questions[session.questions.length - 1];

    const existingAnswer = session.answers.find((a) => a.questionIndex === currentIndex);
    if (!existingAnswer) {
      session.answers.push({
        questionIndex: currentIndex,
        turnId: currentQuestion.questionId || `turn_${currentIndex}`,
        sectionId: currentQuestion.sectionId || "introduction",
        answer: String(answer).trim(),
        isSkipped: false,
        audioUsed: !!audioUsed,
        evaluationStatus: "pending",
        submittedAt: new Date()
      });
      markBatchQuestionStatus(session, currentQuestion, "answered");
      await session.save();
    }

    if (session.answers.length >= session.totalQuestions) {
      return await finalizeSessionEvaluation(session, res);
    }

    let nextQuestionItem = null;
    const followUpsInSection = (session.questions || []).filter(
      (q) => q.sectionId === currentQuestion.sectionId && q.questionType === "follow_up"
    ).length;

    const maxFuPerQ = 1;
    if (
      currentQuestion.questionType === "primary" &&
      currentQuestion.sectionId !== "introduction" &&
      followUpsInSection < maxFuPerQ
    ) {
      const activeBatch = (session.sectionBatches || []).find((b) => b.sectionId === currentQuestion.sectionId);
      const remainingSectionQuestions = activeBatch
        ? activeBatch.questions.filter((q) => q.status === "pending").length
        : 0;

      try {
        const decision = await aiServiceClient.decideFollowUp({
          sessionId: session.sessionId,
          sectionId: currentQuestion.sectionId,
          currentQuestionId: currentQuestion.questionId,
          currentQuestionText: currentQuestion.question,
          currentQuestionObjective: currentQuestion.objective,
          submittedAnswer: String(answer).trim(),
          isSkipped: false,
          role: session.role,
          difficulty: session.difficulty,
          followUpsInSection,
          maxFollowUpsPerQuestion: maxFuPerQ,
          remainingSectionQuestions,
          history: (session.answers || []).slice(-4).map((a) => ({
            question: session.questions.find((q) => q.questionId === a.turnId)?.question || "",
            answer: a.answer
          }))
        });

        if (decision?.action === "FOLLOW_UP" && decision.followUp?.text) {
          const fu = decision.followUp;
          nextQuestionItem = {
            questionId: `fu_${currentQuestion.questionId}_${Date.now()}`,
            question: fu.text,
            category: currentQuestion.sectionId,
            format: "Follow-up",
            difficulty: currentQuestion.difficulty || session.difficulty,
            sectionId: currentQuestion.sectionId,
            questionType: "follow_up",
            parentQuestionId: currentQuestion.questionId,
            objective: fu.objective || "Explore candidate technical depth",
            expectedEvidence: [],
            estimatedSeconds: 60,
            source: "runtime_follow_up"
          };

          session.questions.push(nextQuestionItem);
          session.totalQuestions += 1;
          session.questionCount = session.questions.length;
          await session.save();
        }
      } catch (err) {
        console.warn("aiServiceClient.decideFollowUp fallback:", err.message);
      }
    }

    if (!nextQuestionItem) {
      nextQuestionItem = await advanceToNextPrimaryQuestion(session);
    }

    if (!nextQuestionItem) {
      return await finalizeSessionEvaluation(session, res);
    }

    return res.json({
      completed: false,
      question: nextQuestionItem.question,
      nextQuestion: nextQuestionItem.question,
      section: nextQuestionItem.sectionId,
      questionType: nextQuestionItem.questionType,
      category: nextQuestionItem.category,
      format: nextQuestionItem.format,
      level: nextQuestionItem.difficulty,
      source: nextQuestionItem.source,
      progress: {
        current: session.questions.length,
        total: session.totalQuestions
      }
    });
  } catch (err) {
    next(err);
  }
};

/**
 * SKIP QUESTION
 * POST /api/interview/skip
 */
exports.skipQuestion = async (req, res, next) => {
  try {
    const { sessionId } = req.body;
    const userId = getRequestUserId(req);

    if (!sessionId) return res.status(400).json({ error: "Session ID is required." });

    const { session, errorStatus, errorMessage } = await findOwnedSession(sessionId, userId, {
      notFoundStatus: 400,
      notFoundMessage: "Invalid session."
    });
    if (errorStatus) return res.status(errorStatus).json({ error: errorMessage });

    const stateGuard = guardActiveSessionState(session);
    if (stateGuard) return res.status(stateGuard.errorStatus).json({ error: stateGuard.errorMessage });

    const currentIndex = session.answers.length;
    const currentQuestion = session.questions[currentIndex] || session.questions[session.questions.length - 1];

    const existingAnswer = session.answers.find((a) => a.questionIndex === currentIndex);
    if (!existingAnswer) {
      session.answers.push({
        questionIndex: currentIndex,
        turnId: currentQuestion.questionId || `turn_${currentIndex}`,
        sectionId: currentQuestion.sectionId || "introduction",
        answer: "[Skipped by candidate]",
        isSkipped: true,
        audioUsed: false,
        evaluationStatus: "skipped",
        submittedAt: new Date()
      });
      markBatchQuestionStatus(session, currentQuestion, "skipped");
      await session.save();
    }

    if (session.answers.length >= session.totalQuestions) {
      return await finalizeSessionEvaluation(session, res);
    }

    const nextQuestionItem = await advanceToNextPrimaryQuestion(session);
    if (!nextQuestionItem) {
      return await finalizeSessionEvaluation(session, res);
    }

    return res.json({
      skipped: true,
      completed: false,
      question: nextQuestionItem.question,
      nextQuestion: nextQuestionItem.question,
      section: nextQuestionItem.sectionId,
      questionType: nextQuestionItem.questionType,
      level: nextQuestionItem.difficulty,
      progress: {
        current: session.questions.length,
        total: session.totalQuestions
      }
    });
  } catch (err) {
    next(err);
  }
};

/**
 * FINISH / END INTERVIEW
 * POST /api/interview/end or DELETE /api/interview/:sessionId
 */
exports.endInterview = async (req, res, next) => {
  try {
    const sessionId = req.params.sessionId || req.body.sessionId;
    const userId = getRequestUserId(req);

    if (!sessionId) return res.status(400).json({ error: "Session ID is required." });

    const { session, errorStatus, errorMessage } = await findOwnedSession(sessionId, userId, {
      notFoundStatus: 404,
      notFoundMessage: "Session not found."
    });
    if (errorStatus) return res.status(errorStatus).json({ error: errorMessage });

    if (session.status === "completed" && session.finalReport) {
      return res.json({
        ended: true,
        completed: true,
        sessionId,
        status: "completed",
        finalReport: session.finalReport,
        report: session.finalReport
      });
    }

    if (session.status === "evaluating") {
      return res.status(400).json({ error: "This interview session is currently being evaluated." });
    }

    if (!Array.isArray(session.answers) || session.answers.length === 0) {
      return res.status(400).json({
        error: "Cannot complete interview and generate a report before at least one question is answered or skipped."
      });
    }

    return await finalizeSessionEvaluation(session, res);
  } catch (err) {
    next(err);
  }
};

/**
 * RETRY REPORT EVALUATION
 * POST /api/interview/:sessionId/retry-report
 */
exports.retryReport = async (req, res, next) => {
  try {
    const { sessionId } = req.params;
    const userId = getRequestUserId(req);

    const { session, errorStatus, errorMessage } = await findOwnedSession(sessionId, userId, {
      notFoundStatus: 404,
      notFoundMessage: "Interview session not found."
    });
    if (errorStatus) return res.status(errorStatus).json({ error: errorMessage });

    if (session.status === "completed" && session.finalReport) {
      return res.json({
        success: true,
        completed: true,
        sessionId,
        status: "completed",
        finalReport: session.finalReport,
        report: session.finalReport
      });
    }

    if (session.status === "evaluating") {
      return res.status(400).json({ error: "Interview evaluation is already in progress." });
    }

    if (!Array.isArray(session.answers) || session.answers.length === 0) {
      return res.status(400).json({ error: "Cannot generate a report for a session with no submitted answers." });
    }

    return await finalizeSessionEvaluation(session, res);
  } catch (err) {
    next(err);
  }
};

/**
 * GET USER INTERVIEW HISTORY
 * GET /api/interview/history
 */
exports.getInterviewHistory = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.max(1, Math.min(50, parseInt(req.query.limit, 10) || 10));
    const skip = (page - 1) * limit;

    const query = { userId };
    if (req.query.status) query.status = req.query.status;
    if (req.query.practiceMode) query.practiceMode = req.query.practiceMode;

    const [total, sessions] = await Promise.all([
      InterviewSession.countDocuments(query),
      InterviewSession.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .select("-questions.groundingContext")
    ]);

    const historyItems = sessions.map(formatHistoryItem);

    res.json({
      success: true,
      total,
      page,
      pages: Math.ceil(total / limit) || 1,
      history: historyItems,
      sessions: historyItems
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET DETAILED INTERVIEW REPORT
 * GET /api/interview/:sessionId/report
 */
exports.getInterviewReport = async (req, res, next) => {
  try {
    const { sessionId } = req.params;
    const userId = getRequestUserId(req);

    const { session, errorStatus, errorMessage } = await findOwnedSession(sessionId, userId, {
      notFoundStatus: 404,
      notFoundMessage: "Interview report not found."
    });
    if (errorStatus) return res.status(errorStatus).json({ success: false, error: errorMessage });

    const transcript = (session.questions || []).map((q, idx) => {
      const answerRecord = findAnswerByQuestionIndex(session.answers || [], idx);
      const evalRecord = findEvaluationByQuestionIndex(session.evaluations || [], idx);
      return {
        questionIndex: idx + 1,
        question: q.question,
        category: q.category,
        format: q.format,
        difficulty: q.difficulty,
        answer: answerRecord?.answer || "",
        isSkipped: answerRecord?.isSkipped || false,
        evaluation: evalRecord || null
      };
    });

    const sessionData = {
      sessionId: session.sessionId,
      role: session.role,
      targetRole: session.role,
      difficulty: session.difficulty,
      difficultyLevel: session.difficulty,
      mode: session.mode,
      interviewMode: session.mode,
      status: session.status,
      reportStatus: session.reportStatus || (session.status === "completed" ? "completed" : "not_started"),
      createdAt: session.createdAt,
      completedAt: session.finalReport?.completedAt || session.updatedAt,
      finalScore: session.finalReport?.finalScore || 0,
      categoryScores: session.finalReport?.categoryScores || {},
      introEvaluation: session.finalReport?.introEvaluation || null,
      sectionSummaries: session.finalReport?.sectionSummaries || {},
      strengths: session.finalReport?.strengths || [],
      weaknesses: session.finalReport?.areasOfImprovement || [],
      preparationPlan: session.finalReport?.preparationPlan || [],
      coverageSummary: session.finalReport?.coverageSummary || {},
      feedback: session.finalReport?.feedback || "",
      finalReport: session.finalReport,
      practiceMode: session.practiceMode || "complete",
      selectedSections: session.selectedSections || [],
      sectionWiseEvaluations:
        session.finalReport?.sectionWiseEvaluations ||
        session.sectionWiseEvaluations ||
        session.finalReport?.sectionSummaries ||
        {},
      questionsAnswered: session.answers.length,
      totalQuestions: session.totalQuestions,
      transcript
    };

    res.json({
      success: true,
      session: sessionData,
      ...sessionData
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET DASHBOARD ANALYTICS
 * GET /api/interview/analytics
 */
exports.getDashboardAnalytics = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req);
    const completedSessions = await InterviewSession.find({ userId, status: "completed" }).sort({ createdAt: 1 });
    res.json({
      success: true,
      analytics: buildDashboardAnalytics(completedSessions)
    });
  } catch (err) {
    next(err);
  }
};

/**
 * DOWNLOAD PDF / PRINTABLE REPORT
 * GET /api/interview/:sessionId/pdf
 */
exports.downloadPdfReport = async (req, res, next) => {
  try {
    const { sessionId } = req.params;
    const userId = getRequestUserId(req);

    const { session, errorStatus, errorMessage } = await findOwnedSession(sessionId, userId, {
      notFoundStatus: 404,
      notFoundMessage: "Report not found."
    });
    if (errorStatus) return res.status(errorStatus).json({ error: errorMessage });

    const htmlContent = renderInterviewReportHtml({
      session,
      candidateName: req.user.name || "Candidate"
    });

    res.setHeader("Content-Type", "text/html");
    res.setHeader("Content-Disposition", `attachment; filename="PrepBuddy_Report_${session.sessionId}.html"`);
    res.send(htmlContent);
  } catch (err) {
    next(err);
  }
};

/**
 * VALIDATE INPUTS & RESUME-JD FIT CHECK
 * POST /api/interview/validate and POST /api/interview/fit-check
 */
exports.validateInputs = async (req, res, next) => {
  try {
    const { role, resumeId, jdId, mode } = req.body;
    const userId = getRequestUserId(req);

    let resumeData = null;
    let jdData = null;

    if (resumeId) {
      const resumeDoc = await Resume.findOne({ documentId: resumeId, userId });
      if (resumeDoc) {
        resumeData = {
          skills: resumeDoc.parsedData?.skills || [],
          experience: resumeDoc.parsedData?.experience || [],
          projects: resumeDoc.parsedData?.projects || [],
          education: resumeDoc.parsedData?.education || [],
          raw_text: resumeDoc.rawText || ""
        };
      }
    }

    if (jdId) {
      const jdDoc = await JobDescription.findOne({ documentId: jdId, userId });
      if (jdDoc) {
        jdData = {
          role_title: jdDoc.parsedData?.role_title || jdDoc.parsedData?.title || jdDoc.title || "",
          required_skills: jdDoc.parsedData?.required_skills || [],
          preferred_skills: jdDoc.parsedData?.preferred_skills || [],
          experience_level: jdDoc.parsedData?.experience_level || "",
          responsibilities: jdDoc.parsedData?.responsibilities || [],
          raw_text: jdDoc.rawText || ""
        };
      }
    }

    const resolvedMode = mode || inferContextMode({ explicitMode: null, resumeId, jdId, role }) || "role";
    const validationResult = await aiServiceClient.validateInputs({
      mode: resolvedMode,
      targetRole: role || null,
      resume: resumeData,
      jd: jdData,
      userId,
      resumeId,
      jdId
    });

    return res.json({
      success: true,
      ...validationResult
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET ACTIVE SESSION FOR RELOAD RECOVERY
 * GET /api/interview/:sessionId/active
 */
exports.getActiveSession = async (req, res, next) => {
  try {
    const { sessionId } = req.params;
    const userId = getRequestUserId(req);

    if (!sessionId) return res.status(400).json({ error: "Session ID is required." });

    const { session, errorStatus, errorMessage } = await findOwnedSession(sessionId, userId, {
      notFoundStatus: 404,
      notFoundMessage: "Interview session not found."
    });
    if (errorStatus) return res.status(errorStatus).json({ error: errorMessage });

    if (session.status === "completed") {
      return res.json({
        sessionId: session.sessionId,
        completed: true,
        finalReport: session.finalReport,
        finalScore: session.finalReport?.finalScore
      });
    }

    const currentIdx = session.answers.length;
    let activeQuestion = session.questions[currentIdx] || session.questions[session.questions.length - 1];

    if (currentIdx >= session.questions.length && session.answers.length < session.totalQuestions) {
      activeQuestion = await advanceToNextPrimaryQuestion(session);
    }

    if (!activeQuestion || session.answers.length >= session.totalQuestions) {
      return await finalizeSessionEvaluation(session, res);
    }

    return res.json({
      sessionId: session.sessionId,
      completed: false,
      question: activeQuestion.question,
      nextQuestion: activeQuestion.question,
      section: activeQuestion.sectionId,
      questionType: activeQuestion.questionType,
      category: activeQuestion.category,
      format: activeQuestion.format,
      level: activeQuestion.difficulty || session.difficulty,
      role: session.role,
      questionCountMode: session.questionCountMode,
      practiceMode: session.practiceMode || "complete",
      selectedSections: session.selectedSections || [],
      plannedSectionCounts: session.plannedSectionCounts,
      progress: {
        current: session.answers.length + 1,
        total: session.totalQuestions
      }
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET DEEPGRAM VOICE TOKEN
 * GET /api/interview/voice-token
 */
exports.getDeepgramVoiceToken = async (req, res, next) => {
  try {
    const apiKey = process.env.DEEPGRAM_API_KEY;
    if (!apiKey) {
      return res.status(503).json({
        success: false,
        error: "Deepgram voice service is not configured on the server."
      });
    }

    return res.json({
      success: true,
      key: apiKey
    });
  } catch (err) {
    next(err);
  }
};

exports.finalizeSessionEvaluation = finalizeSessionEvaluation;
exports.getOrGenerateSectionBatch = getOrGenerateSectionBatch;
exports.advanceToNextPrimaryQuestion = advanceToNextPrimaryQuestion;
// Standardized interview controller error forwarding
