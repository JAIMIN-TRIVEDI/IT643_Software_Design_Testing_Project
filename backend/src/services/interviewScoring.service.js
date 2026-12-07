const { aiServiceClient } = require("./aiService.client");
const { isNonAnswer, roundScore } = require("./questionBank.service");

const RUBRIC_FIELDS = ["correctness", "clarity", "depth", "relevance", "completeness"];

function ratingLabel(score) {
  if (score >= 8.5) return "Excellent";
  if (score >= 7.0) return "Interview ready";
  if (score >= 5.0) return "Needs targeted practice";
  return "Needs fundamentals";
}

function averageScore(evaluations, field) {
  if (!evaluations || !evaluations.length) return 0;
  const total = evaluations.reduce((sum, item) => sum + Number(item[field] || 0), 0);
  return Math.round((total / evaluations.length) * 10) / 10;
}

function uniquePush(items, value) {
  if (value && !items.includes(value)) {
    items.push(value);
  }
}

/**
 * Resolves the answer record matching a given questionIndex, falling back to positional index
 * only when questionIndex is absent on legacy records.
 */
function findAnswerByQuestionIndex(answers = [], questionIndex) {
  return answers.find((a) => a && a.questionIndex === questionIndex) || answers[questionIndex] || null;
}

/**
 * Resolves the evaluation record matching a given questionIndex, falling back to positional index.
 */
function findEvaluationByQuestionIndex(evaluations = [], questionIndex) {
  return (
    evaluations.find((ev) => ev && (ev.questionIndex === questionIndex || ev.question_index === questionIndex)) ||
    evaluations[questionIndex] ||
    null
  );
}

function buildZeroScoreEvaluation(questionIndex, sectionId) {
  return {
    questionIndex,
    question_index: questionIndex,
    sectionId: sectionId || null,
    section_id: sectionId || null,
    score: 0,
    relevance: 0,
    correctness: 0,
    completeness: 0,
    clarity: 0,
    depth: 0,
    ratingLabel: "Unanswered",
    feedback: "No relevant answer was provided.",
    strengths: [],
    areasOfImprovement: ["Attempt the question with a relevant concept and a brief explanation."],
    matchedConcepts: [],
    missedConcepts: []
  };
}

function buildFinalFeedback(evaluations) {
  const finalScore = averageScore(evaluations, "score") || averageScore(evaluations, "rating");
  const correctness = averageScore(evaluations, "correctness");
  const clarity = averageScore(evaluations, "clarity");
  const depth = averageScore(evaluations, "depth");
  const relevance = averageScore(evaluations, "relevance") || finalScore;
  const completeness = averageScore(evaluations, "completeness") || finalScore;

  const categoryScores = {
    correctness: correctness || finalScore,
    clarity: clarity || finalScore,
    depth: depth || finalScore,
    relevance: relevance || finalScore,
    completeness: completeness || finalScore
  };

  const areas = [];
  const strengths = [];

  evaluations.forEach((item) => {
    (item.strengths || []).forEach((s) => uniquePush(strengths, s));
    (item.areasOfImprovement || item.areas_of_improvement || []).forEach((a) => uniquePush(areas, a));
  });

  if (correctness < 7.0) {
    areas.unshift("Strengthen technical accuracy by clearly defining core constraints and terminology.");
  }
  if (depth < 7.0) {
    areas.unshift("Provide deeper explanations, architectural trade-offs, and edge cases.");
  }
  if (clarity < 7.0) {
    areas.unshift("Structure your answers with the Definition -> Mechanism -> Trade-off pattern.");
  }

  return {
    finalScore: roundScore(finalScore),
    rating: ratingLabel(finalScore),
    categoryScores,
    strengths: strengths.slice(0, 6),
    areasOfImprovement: areas.slice(0, 6),
    feedback: `Completed ${evaluations.length} questions with an overall score of ${roundScore(finalScore)}/10.`
  };
}

/**
 * Computes section-wise scorecard evaluations, scores, strengths, weaknesses, and improvement suggestions.
 */
function buildSectionWiseEvaluations(session, evaluations, batchResult) {
  const sectionBreakdown = {};
  const blueprintSections = session.blueprint?.sections || [];
  const selectedSections = session.selectedSections || [];
  const sectionMap = new Map();

  blueprintSections.forEach((s) => {
    if (s && s.id) {
      sectionMap.set(s.id, {
        id: s.id,
        name: s.title || s.name || s.id.replace(/_/g, " "),
        objective: s.objective || ""
      });
    }
  });
  selectedSections.forEach((s) => {
    if (s && s.id) {
      sectionMap.set(s.id, {
        id: s.id,
        name: s.name || s.title || s.id.replace(/_/g, " "),
        objective: s.description || s.objective || ""
      });
    }
  });
  (session.questions || []).forEach((q) => {
    if (q && q.sectionId && !sectionMap.has(q.sectionId)) {
      sectionMap.set(q.sectionId, {
        id: q.sectionId,
        name: q.category || q.sectionId.replace(/_/g, " "),
        objective: ""
      });
    }
  });

  const rawSummaries = batchResult?.section_summaries || {};

  sectionMap.forEach((meta, secId) => {
    const turns = evaluations.filter((ev) => {
      const turnSecId = ev.sectionId || ev.section_id || session.questions[ev.questionIndex]?.sectionId;
      return turnSecId === secId;
    });

    if (turns.length === 0 && !session.selectedSections?.some((s) => s.id === secId)) {
      return;
    }

    const turnScores = turns.map((t) => Number(t.score || 0));
    const avgScore = turnScores.length
      ? Math.round((turnScores.reduce((a, b) => a + b, 0) / turnScores.length) * 10) / 10
      : 0;

    const strengths = [];
    const weaknesses = [];
    const suggestions = [];

    turns.forEach((t) => {
      (t.strengths || []).forEach((s) => uniquePush(strengths, s));
      (t.areasOfImprovement || t.areas_of_improvement || []).forEach((w) => uniquePush(weaknesses, w));
    });

    const aiSummary = rawSummaries[secId];
    let summaryText = "";
    if (typeof aiSummary === "string") {
      summaryText = aiSummary;
    } else if (aiSummary && typeof aiSummary === "object") {
      summaryText = aiSummary.summary || aiSummary.feedback || "";
      (aiSummary.strengths || []).forEach((s) => uniquePush(strengths, s));
      (aiSummary.weaknesses || []).forEach((w) => uniquePush(weaknesses, w));
      (aiSummary.improvement_suggestions || aiSummary.improvementSuggestions || []).forEach((sg) =>
        uniquePush(suggestions, sg)
      );
    }

    if (!summaryText) {
      if (avgScore >= 8.0) {
        summaryText = `Demonstrated strong mastery and clear technical depth in ${meta.name}.`;
      } else if (avgScore >= 6.0) {
        summaryText = `Showed good foundational knowledge in ${meta.name} with opportunities for more concrete technical trade-offs.`;
      } else if (turns.length > 0) {
        summaryText = `Needs further structured practice on core concepts and applied scenarios in ${meta.name}.`;
      } else {
        summaryText = "Section planned for interview practice.";
      }
    }

    if (strengths.length === 0 && avgScore >= 6.0) {
      strengths.push(`Addressed core requirements in ${meta.name} systematically`);
      strengths.push("Demonstrated clear, professional communication");
    }

    if (weaknesses.length === 0 && avgScore < 8.5) {
      weaknesses.push(`Elaborate on production edge cases and scaling considerations for ${meta.name}`);
    }

    if (suggestions.length === 0) {
      if (avgScore < 6.0) {
        suggestions.push(`Review fundamental architecture and language mechanics for ${meta.name}`);
        suggestions.push(`Practice timed mock technical questions in ${meta.name}`);
      } else if (avgScore < 8.0) {
        suggestions.push(`Deepen trade-off analysis between alternative design patterns in ${meta.name}`);
        suggestions.push("Cite concrete production benchmarks and metrics when answering");
      } else {
        suggestions.push(
          `Maintain strong performance; prepare for advanced architectural and incident response scenarios in ${meta.name}`
        );
      }
    }

    sectionBreakdown[secId] = {
      sectionId: secId,
      sectionName: meta.name.charAt(0).toUpperCase() + meta.name.slice(1),
      score: avgScore,
      ratingLabel: ratingLabel(avgScore),
      questionCount: turns.length,
      answeredCount: turns.filter((t) => t.score > 0).length,
      categoryScores: {
        correctness: averageScore(turns, "correctness") || avgScore,
        clarity: averageScore(turns, "clarity") || avgScore,
        depth: averageScore(turns, "depth") || avgScore,
        relevance: averageScore(turns, "relevance") || avgScore,
        completeness: averageScore(turns, "completeness") || avgScore
      },
      summary: summaryText,
      strengths: strengths.slice(0, 4),
      weaknesses: weaknesses.slice(0, 4),
      improvementSuggestions: suggestions.slice(0, 4)
    };
  });

  return sectionBreakdown;
}

function buildReportFromAiResult(session, batchResult) {
  const formattedEvaluations = (batchResult.evaluations || []).map((ev, idx) => {
    const qIdx =
      typeof ev.question_index === "number"
        ? ev.question_index
        : typeof ev.questionIndex === "number"
          ? ev.questionIndex
          : idx;
    const answer = findAnswerByQuestionIndex(session.answers || [], qIdx);
    const nonAnswer = !answer || answer.isSkipped || isNonAnswer(answer.answer);
    const secId = ev.section_id || ev.sectionId || session.questions?.[qIdx]?.sectionId || null;

    if (nonAnswer) {
      return buildZeroScoreEvaluation(qIdx, secId);
    }

    const scoreVal = roundScore(ev.score);
    const areas = ev.areas_of_improvement || ev.areasOfImprovement;
    const matched = ev.matched_concepts || ev.matchedConcepts;
    const missed = ev.missed_concepts || ev.missedConcepts;

    return {
      questionIndex: qIdx,
      question_index: qIdx,
      sectionId: secId,
      section_id: secId,
      score: scoreVal,
      relevance: roundScore(ev.relevance !== undefined ? ev.relevance : scoreVal),
      correctness: roundScore(ev.correctness !== undefined ? ev.correctness : scoreVal),
      completeness: roundScore(ev.completeness !== undefined ? ev.completeness : scoreVal),
      clarity: roundScore(ev.clarity !== undefined ? ev.clarity : scoreVal),
      depth: roundScore(ev.depth !== undefined ? ev.depth : scoreVal),
      ratingLabel: ev.rating_label || ev.ratingLabel || ratingLabel(scoreVal),
      feedback: ev.feedback || "Answer evaluated.",
      strengths: Array.isArray(ev.strengths) ? ev.strengths : [],
      areasOfImprovement: Array.isArray(areas) ? areas : [],
      matchedConcepts: Array.isArray(matched) ? matched : [],
      missedConcepts: Array.isArray(missed) ? missed : []
    };
  });

  // Authoritative turn-level average overrides inflated LLM session-level scores.
  const reportScore = formattedEvaluations.length
    ? roundScore(formattedEvaluations.reduce((sum, ev) => sum + ev.score, 0) / formattedEvaluations.length)
    : roundScore(batchResult.overall_score);

  const reportCategoryScores = Object.fromEntries(
    RUBRIC_FIELDS.map((field) => [
      field,
      formattedEvaluations.length
        ? roundScore(formattedEvaluations.reduce((sum, ev) => sum + Number(ev[field] || 0), 0) / formattedEvaluations.length)
        : 0
    ])
  );

  return {
    formattedEvaluations,
    finalReport: {
      finalScore: reportScore,
      rating: ratingLabel(reportScore),
      categoryScores: reportCategoryScores,
      introEvaluation: batchResult.intro_evaluation || null,
      sectionSummaries: batchResult.section_summaries || {},
      strengths: batchResult.strengths || [],
      areasOfImprovement: batchResult.areas_of_improvement || [],
      preparationPlan: batchResult.preparation_plan || [],
      coverageSummary: batchResult.coverage_summary || {},
      evaluations: formattedEvaluations,
      feedback: batchResult.feedback || `Completed interview evaluation for ${session.role}.`,
      completedAt: new Date()
    }
  };
}

function buildFallbackReport(session) {
  const answers = session.answers || [];
  const isSubstantive = (ans) =>
    Boolean(
      ans &&
        !ans.isSkipped &&
        String(ans.answer || "").trim() &&
        !String(ans.answer).toLowerCase().includes("skipped") &&
        !isNonAnswer(ans.answer)
    );

  const hasAnySubstantive = answers.some(isSubstantive);

  const fallbackEvals = (session.questions || []).map((q, idx) => {
    const ansObj = findAnswerByQuestionIndex(answers, idx);
    const substantive = isSubstantive(ansObj);
    const sectionId = q.sectionId || (idx === 0 ? "introduction" : "technical");
    const qScore = substantive ? 6.5 : 0.0;

    return {
      questionIndex: idx,
      question_index: idx,
      sectionId,
      section_id: sectionId,
      score: qScore,
      relevance: substantive ? 7.0 : 0.0,
      correctness: substantive ? 6.5 : 0.0,
      completeness: substantive ? 6.5 : 0.0,
      clarity: substantive ? 7.0 : 0.0,
      depth: substantive ? 6.0 : 0.0,
      ratingLabel: substantive ? ratingLabel(qScore) : "Unanswered",
      feedback: substantive ? "Answer recorded." : "Question skipped or unanswered by candidate.",
      strengths: substantive ? ["Attempted response"] : [],
      areasOfImprovement: substantive
        ? ["Provide deeper architectural trade-offs"]
        : ["Attempt question with concrete technical details"]
    };
  });

  if (!hasAnySubstantive) {
    return {
      formattedEvaluations: fallbackEvals,
      finalReport: {
        finalScore: 0.0,
        rating: "Needs fundamentals",
        categoryScores: { correctness: 0.0, clarity: 0.0, depth: 0.0, relevance: 0.0, completeness: 0.0 },
        introEvaluation: null,
        sectionSummaries: {},
        strengths: [],
        areasOfImprovement: [
          "All questions were skipped or left unanswered. Practice attempting each question with concrete examples."
        ],
        preparationPlan: [
          `Review core fundamentals for ${session.role}`,
          "Practice speaking and typing responses to standard interview questions",
          "Attempt mock sessions and complete all questions without skipping"
        ],
        coverageSummary: {},
        evaluations: fallbackEvals,
        feedback: "Candidate did not provide substantive responses to interview questions. Assessment marked as incomplete.",
        completedAt: new Date()
      }
    };
  }

  const finalReport = buildFinalFeedback(fallbackEvals);
  finalReport.evaluations = fallbackEvals;
  finalReport.preparationPlan = [
    `Review core architectural concepts for ${session.role}`,
    "Practice communicating technical trade-offs using concrete metrics"
  ];
  return { formattedEvaluations: fallbackEvals, finalReport };
}

/**
 * Finalize and persist full session evaluation at interview conclusion.
 */
async function finalizeSessionEvaluation(session, res) {
  try {
    session.status = "evaluating";
    session.reportStatus = "running";
    await session.save();

    const transcriptItems = (session.questions || []).map((q, idx) => {
      const answerRecord = findAnswerByQuestionIndex(session.answers || [], idx);
      return {
        question_index: idx,
        section_id: q.sectionId || (idx === 0 ? "introduction" : "technical"),
        question: q.question,
        answer: answerRecord?.answer || "",
        is_skipped: !!answerRecord?.isSkipped,
        difficulty: q.difficulty || session.difficulty
      };
    });

    let batchResult = null;
    try {
      batchResult = await aiServiceClient.evaluateSession({
        userId: String(session.userId),
        role: session.role,
        difficulty: session.difficulty,
        transcript: transcriptItems,
        blueprint: session.blueprint,
        resumeId: session.resumeId,
        jdId: session.jdId
      });
    } catch (aiErr) {
      console.warn("AI session evaluation failed, using fallback aggregation:", aiErr.message);
    }

    const { formattedEvaluations, finalReport } = batchResult
      ? buildReportFromAiResult(session, batchResult)
      : buildFallbackReport(session);

    session.evaluations = formattedEvaluations;

    const sectionWiseEvaluations = buildSectionWiseEvaluations(session, session.evaluations || [], batchResult);
    finalReport.sectionWiseEvaluations = sectionWiseEvaluations;
    session.sectionWiseEvaluations = sectionWiseEvaluations;

    session.status = "completed";
    session.reportStatus = "completed";
    session.finalReport = finalReport;

    await session.save();

    return res.json({
      completed: true,
      sessionId: session.sessionId,
      status: "completed",
      reportStatus: "completed",
      finalReport,
      report: finalReport,
      sectionWiseEvaluations,
      practiceMode: session.practiceMode || "complete",
      selectedSections: session.selectedSections || [],
      ...finalReport
    });
  } catch (err) {
    console.error("finalizeSessionEvaluation error:", err);
    session.status = "evaluation_failed";
    session.reportStatus = "failed";
    await session.save().catch(() => null);
    return res.status(500).json({
      completed: true,
      sessionId: session.sessionId,
      status: "evaluation_failed",
      reportStatus: "failed",
      error: "Report evaluation encountered an error. Your transcript is safely stored and you can retry report generation."
    });
  }
}

module.exports = {
  ratingLabel,
  averageScore,
  uniquePush,
  findAnswerByQuestionIndex,
  findEvaluationByQuestionIndex,
  buildFinalFeedback,
  buildSectionWiseEvaluations,
  finalizeSessionEvaluation
};
// Null-safe interview scoring aggregation
