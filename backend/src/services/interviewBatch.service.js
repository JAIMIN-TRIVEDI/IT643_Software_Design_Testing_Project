const { findQuestion } = require("./questionBank.service");
const { aiServiceClient } = require("./aiService.client");
const { isSemanticDuplicate } = require("../validators/interview.validator");

const DISTINCT_FALLBACK_PROMPTS = [
  (role, topic) => `As a ${role}, explain the foundational architecture and core trade-offs you consider when designing ${topic}.`,
  (role, topic) => `Describe a challenging production issue you debugged involving ${topic} and how you isolated the root cause.`,
  (role, topic) => `Which testing, observability, and alerting practices matter most to keep ${topic} reliable in real systems?`,
  (role, topic) => `How do you optimize latency, throughput, and memory efficiency in ${topic} under heavy load?`,
  (role, topic) => `What security risks, access controls, or edge-case failure modes should a ${role} guard against in ${topic}?`,
  (role, topic) => `When refactoring legacy ${topic} code, how do you balance backward compatibility, maintainability, and delivery speed?`
];

/**
 * Generates a fallback batch of primary questions for a section when the AI service is unavailable.
 */
function generateSectionBatchFallback(session, sectionId, count) {
  const fallbackQuestions = [];
  const usedBankIds = [];
  const role = session.role || "Software Engineer";
  const diff = session.difficulty || "beginner";
  const topicLabel = sectionId.replace(/_/g, " ");
  const excludeIds = (session.questions || []).map((item) => item.questionId).filter(Boolean);

  for (let i = 1; i <= count; i++) {
    let qText = null;
    try {
      const bankResult = findQuestion({
        role,
        level: diff,
        excludeIds: [...excludeIds, ...usedBankIds]
      });
      if (bankResult && bankResult.found && bankResult.question) {
        if (bankResult.id) usedBankIds.push(bankResult.id);
        const isDuplicate = fallbackQuestions.some((existing) =>
          isSemanticDuplicate(bankResult.question, existing.text, 0.75)
        );
        if (!isDuplicate) {
          qText = bankResult.question;
        }
      }
    } catch (_) {
      qText = null;
    }

    if (!qText) {
      const template = DISTINCT_FALLBACK_PROMPTS[(i - 1) % DISTINCT_FALLBACK_PROMPTS.length];
      qText = template(role, topicLabel);
    }

    fallbackQuestions.push({
      questionId: `q_${session.sessionId}_${sectionId}_${i}_${Date.now()}`,
      sectionId,
      order: i,
      type: "primary",
      objective: `Assess practical application in ${sectionId}`,
      difficulty: diff,
      text: qText,
      contextReferences: ["role"],
      status: "pending"
    });
  }

  return {
    sectionId,
    generationMode: session.questionCountMode || "6",
    plannedPrimaryQuestionCount: count,
    generationVersion: 1,
    questions: fallbackQuestions
  };
}

function normalizeSectionBatch(rawBatch, session, sectionId, plannedCount, sectionObjective) {
  return {
    sectionId: rawBatch.sectionId || rawBatch.section_id || sectionId,
    generationMode: String(rawBatch.generationMode || rawBatch.generation_mode || session.questionCountMode || "6"),
    plannedPrimaryQuestionCount: Number(
      rawBatch.plannedPrimaryQuestionCount || rawBatch.planned_primary_question_count || plannedCount
    ),
    generationVersion: Number(rawBatch.generationVersion || rawBatch.generation_version || 1),
    questions: (rawBatch.questions || []).map((q, idx) => ({
      questionId: q.questionId || q.question_id || `q_${session.sessionId}_${sectionId}_${idx + 1}`,
      sectionId: q.sectionId || q.section_id || sectionId,
      order: Number(q.order || idx + 1),
      type: q.type || "primary",
      objective: q.objective || sectionObjective || "",
      difficulty: q.difficulty || session.difficulty || "beginner",
      text: q.text || q.question || "",
      contextReferences: q.contextReferences || q.context_references || ["role"],
      status: q.status || "pending"
    }))
  };
}

/**
 * Loads an existing batch or generates and persists an ordered batch of primary questions for a section.
 */
async function getOrGenerateSectionBatch(session, sectionId) {
  const existing = (session.sectionBatches || []).find((b) => b.sectionId === sectionId);
  if (existing && Array.isArray(existing.questions) && existing.questions.length > 0) {
    return existing;
  }

  const secMeta = session.blueprint?.sections?.find((s) => s.id === sectionId);
  const plannedCount = Number(
    session.plannedSectionCounts?.[sectionId] ||
      secMeta?.planned_primary_question_count ||
      (sectionId === "introduction" ? 1 : 6)
  );
  const alreadyAsked = (session.questions || []).map((q) => q.question).filter(Boolean);

  let newBatch = null;
  try {
    newBatch = await aiServiceClient.generateSectionBatch({
      sessionId: session.sessionId,
      sectionId,
      generationMode: session.questionCountMode || "6",
      plannedPrimaryQuestionCount: plannedCount,
      role: session.role,
      difficulty: session.difficulty,
      mode: session.mode,
      resumeId: session.resumeId,
      jdId: session.jdId,
      userId: String(session.userId),
      sectionObjective: secMeta?.objective,
      competencies: secMeta?.competencies || [],
      alreadyAskedQuestions: alreadyAsked,
      practiceMode: session.practiceMode || "complete",
      isCustom: Boolean(secMeta?.isCustom || session.selectedSections?.find((s) => s.id === sectionId)?.isCustom),
      scenarioFocus: Boolean(
        sectionId === "scenario_based" || sectionId === "scenario" || secMeta?.type === "scenario_based"
      )
    });
  } catch (err) {
    console.warn(`aiServiceClient.generateSectionBatch fallback for section ${sectionId}:`, err.message);
    newBatch = generateSectionBatchFallback(session, sectionId, plannedCount);
  }

  if (!newBatch || !Array.isArray(newBatch.questions) || newBatch.questions.length === 0) {
    newBatch = generateSectionBatchFallback(session, sectionId, plannedCount);
  }

  const normalizedBatch = normalizeSectionBatch(newBatch, session, sectionId, plannedCount, secMeta?.objective);
  session.sectionBatches.push(normalizedBatch);
  session.markModified("sectionBatches");
  await session.save();
  return normalizedBatch;
}

/**
 * Selects the next pending primary question from the active section batch,
 * or transitions across applicable blueprint sections until one is found.
 */
async function advanceToNextPrimaryQuestion(session) {
  const applicableSections = (session.blueprint?.sections || []).filter((s) => s.applicable !== false);
  if (!applicableSections.length) return null;

  let currentSecId = session.currentSectionId || "introduction";
  let batch = await getOrGenerateSectionBatch(session, currentSecId);
  let nextPending = batch.questions.find((q) => q.status === "pending");

  while (!nextPending) {
    const currIdx = applicableSections.findIndex((s) => s.id === currentSecId);
    if (currIdx < 0 || currIdx + 1 >= applicableSections.length) {
      return null;
    }

    currentSecId = applicableSections[currIdx + 1].id;
    session.currentSectionId = currentSecId;
    session.currentBatchQuestionIndex = 0;

    batch = await getOrGenerateSectionBatch(session, currentSecId);
    nextPending = batch.questions.find((q) => q.status === "pending");
  }

  nextPending.status = "asked";
  session.currentBatchQuestionIndex = nextPending.order - 1;
  session.markModified("sectionBatches");

  const nextQuestionItem = {
    questionId: nextPending.questionId || `turn_${session.questions.length + 1}_${Date.now()}`,
    question: nextPending.text,
    category: currentSecId,
    format: "Scenario",
    difficulty: nextPending.difficulty || session.difficulty,
    sectionId: currentSecId,
    questionType: "primary",
    objective: nextPending.objective || "",
    expectedEvidence: [],
    estimatedSeconds: 60,
    source: "section_batch"
  };

  session.questions.push(nextQuestionItem);
  session.questionCount = session.questions.length;
  await session.save();

  return nextQuestionItem;
}

/**
 * Marks the active question's status inside its section batch ('answered' or 'skipped').
 */
function markBatchQuestionStatus(session, currentQuestion, status) {
  const activeBatch = (session.sectionBatches || []).find((b) => b.sectionId === currentQuestion.sectionId);
  if (!activeBatch || !Array.isArray(activeBatch.questions)) return;

  const batchQuestion = activeBatch.questions.find((q) => q.questionId === currentQuestion.questionId);
  if (batchQuestion) {
    batchQuestion.status = status;
    session.markModified("sectionBatches");
  }
}

module.exports = {
  generateSectionBatchFallback,
  getOrGenerateSectionBatch,
  advanceToNextPrimaryQuestion,
  markBatchQuestionStatus
};
