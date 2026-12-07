const { roundScore } = require("./questionBank.service");
const { uniquePush } = require("./interviewScoring.service");

function formatHistoryItem(session) {
  let durationSec = session.finalReport?.durationSeconds;
  if (!durationSec && session.createdAt && (session.finalReport?.completedAt || session.updatedAt)) {
    const endTime = session.finalReport?.completedAt || session.updatedAt;
    const diff = Math.round((new Date(endTime) - new Date(session.createdAt)) / 1000);
    if (diff > 0 && diff < 86400) {
      durationSec = diff;
    }
  }
  const mins = Math.floor((durationSec || 0) / 60);
  const secs = (durationSec || 0) % 60;
  const formattedDuration = durationSec > 0 ? `${mins}m ${secs.toString().padStart(2, "0")}s` : null;

  const answeredCount = Array.isArray(session.answers) ? session.answers.length : 0;
  const totalQ =
    session.totalQuestions || (Array.isArray(session.questions) ? session.questions.length : answeredCount) || 6;
  const scoreVal =
    typeof session.finalReport?.finalScore === "number" && session.finalReport.finalScore > 0
      ? session.finalReport.finalScore
      : null;

  return {
    sessionId: session.sessionId,
    role: session.role,
    targetRole: session.role,
    difficulty: session.difficulty,
    difficultyLevel: session.difficulty,
    mode: session.mode,
    interviewMode: session.mode,
    practiceMode: session.practiceMode || "complete",
    selectedSections: session.selectedSections || [],
    status: session.status,
    date: session.createdAt,
    createdAt: session.createdAt,
    completedAt: session.finalReport?.completedAt || session.updatedAt,
    totalQuestions: totalQ,
    questionsAnswered: answeredCount,
    finalScore: scoreVal,
    score: scoreVal !== null ? Math.round(scoreVal * 10) : null,
    rating: session.finalReport?.rating || (session.status === "completed" ? "Completed" : "In Progress"),
    categoryScores: session.finalReport?.categoryScores || {},
    duration: formattedDuration || `${Math.max(1, answeredCount) * 2}m 00s`,
    durationSeconds: durationSec || 0
  };
}

function buildEmptyAnalytics() {
  return {
    totalInterviews: 0,
    completedInterviews: 0,
    totalQuestionsAnswered: 0,
    totalDurationMinutes: 0,
    averageScore: 0,
    averageBenchmark: 0,
    readinessRating: "Not Started",
    highestScore: 0,
    recentScore: 0,
    categoryAverages: {
      correctness: 0,
      clarity: 0,
      depth: 0,
      relevance: 0,
      completeness: 0
    },
    competencies: [],
    recommendations: [],
    scoreHistory: [],
    recentTrends: [],
    topStrengths: [],
    topImprovementAreas: []
  };
}

function buildDashboardAnalytics(completedSessions) {
  const totalCompleted = completedSessions.length;
  if (totalCompleted === 0) {
    return buildEmptyAnalytics();
  }

  const scores = completedSessions.map((s) => s.finalReport?.finalScore || 0);
  const averageScoreVal = roundScore(scores.reduce((a, b) => a + b, 0) / totalCompleted);
  const highestScoreVal = Math.max(...scores);
  const recentScoreVal = scores[scores.length - 1];

  const categoryTotals = { correctness: 0, clarity: 0, depth: 0, relevance: 0, completeness: 0 };
  completedSessions.forEach((s) => {
    const cats = s.finalReport?.categoryScores || {};
    categoryTotals.correctness += cats.correctness || 0;
    categoryTotals.clarity += cats.clarity || 0;
    categoryTotals.depth += cats.depth || 0;
    categoryTotals.relevance += cats.relevance || 0;
    categoryTotals.completeness += cats.completeness || 0;
  });

  const categoryAverages = {
    correctness: roundScore(categoryTotals.correctness / totalCompleted),
    clarity: roundScore(categoryTotals.clarity / totalCompleted),
    depth: roundScore(categoryTotals.depth / totalCompleted),
    relevance: roundScore(categoryTotals.relevance / totalCompleted),
    completeness: roundScore(categoryTotals.completeness / totalCompleted)
  };

  const scoreHistory = completedSessions.map((s) => ({
    date: s.createdAt.toISOString().slice(0, 10),
    score: s.finalReport?.finalScore || 0,
    role: s.role
  }));

  const allStrengths = [];
  const allAreas = [];
  let totalQuestionsAnswered = 0;
  let totalDurationSeconds = 0;
  const competencyMap = new Map();

  completedSessions.forEach((s) => {
    totalQuestionsAnswered +=
      Array.isArray(s.answers) && s.answers.length > 0 ? s.answers.length : s.questions?.length || 0;

    if (s.finalReport?.durationSeconds) {
      totalDurationSeconds += s.finalReport.durationSeconds;
    }

    (s.finalReport?.strengths || []).forEach((str) => uniquePush(allStrengths, str));
    (s.finalReport?.areasOfImprovement || []).forEach((area) => uniquePush(allAreas, area));

    const sectionEvals =
      s.finalReport?.sectionWiseEvaluations || s.sectionWiseEvaluations || s.finalReport?.sectionSummaries;
    let handledSections = false;

    if (sectionEvals && typeof sectionEvals === "object" && Object.keys(sectionEvals).length > 0) {
      Object.entries(sectionEvals).forEach(([secId, secData]) => {
        if (!secData) return;
        const rawName = secData.name || secData.title || secId.replace(/_/g, " ");
        const name = rawName.replace(/\b\w/g, (c) => c.toUpperCase());
        const score = typeof secData.score === "number" ? secData.score : secData.rating || 0;
        if (score > 0) {
          handledSections = true;
          const existing = competencyMap.get(name) || { totalScore: 0, count: 0 };
          existing.totalScore += score;
          existing.count += 1;
          competencyMap.set(name, existing);
        }
      });
    }

    if (!handledSections && Array.isArray(s.questions) && Array.isArray(s.evaluations)) {
      s.questions.forEach((q, idx) => {
        const ev = s.evaluations[idx];
        if (!ev || typeof ev.score !== "number" || ev.score <= 0) return;
        const catName = (q.category || q.format || "Technical Core").replace(/\b\w/g, (c) => c.toUpperCase());
        const existing = competencyMap.get(catName) || { totalScore: 0, count: 0 };
        existing.totalScore += ev.score;
        existing.count += 1;
        competencyMap.set(catName, existing);
      });
    }
  });

  let competencies = [];
  competencyMap.forEach((data, name) => {
    const avg = data.count > 0 ? data.totalScore / data.count : 0;
    const scorePct = Math.min(100, Math.max(0, Math.round(avg * 10)));
    const level = scorePct >= 80 ? "Advanced" : scorePct >= 65 ? "Proficient" : "Developing";
    const color = scorePct >= 80 ? "bg-emerald-600" : scorePct >= 65 ? "bg-indigo-600" : "bg-amber-600";
    competencies.push({ name, score: scorePct, level, color, count: data.count });
  });

  if (competencies.length === 0) {
    const fallbackRubrics = [
      ["Technical Correctness & Accuracy", categoryAverages.correctness],
      ["Communication & Clarity (STAR)", categoryAverages.clarity],
      ["System Depth & Edge Case Analysis", categoryAverages.depth],
      ["Relevance & Direct Answers", categoryAverages.relevance],
      ["Completeness & Solution Scope", categoryAverages.completeness]
    ];
    competencies = fallbackRubrics.map(([name, avg]) => ({
      name,
      score: Math.round(avg * 10),
      level: avg >= 8 ? "Advanced" : avg >= 6.5 ? "Proficient" : "Developing",
      color: "bg-indigo-600"
    }));
  } else {
    competencies.sort((a, b) => b.score - a.score);
  }

  const averageBenchmark = Math.round(averageScoreVal * 10);
  const readinessRating = averageBenchmark >= 80 ? "Interview Ready" : averageBenchmark >= 65 ? "Proficient" : "Developing";

  const recommendations = [];
  const sortedByLowest = [...competencies].sort((a, b) => a.score - b.score);
  if (sortedByLowest.length > 0 && sortedByLowest[0].score < 80) {
    const lowest = sortedByLowest[0];
    recommendations.push({
      title: `Practice ${lowest.name}`,
      description: `Your average performance in ${lowest.name} is ${lowest.score}% (${lowest.level}). Practice targeted questions in this area to raise your overall benchmark.`,
      actionUrl: "/customize"
    });
  }

  const rubricEntries = [
    {
      key: "depth",
      label: "System Depth & Trade-offs",
      val: categoryAverages.depth,
      tip: "Focus on discussing scalability trade-offs, caching strategies (Redis), message queues, and failure modes."
    },
    {
      key: "clarity",
      label: "Communication & Clarity",
      val: categoryAverages.clarity,
      tip: "Structure your responses using the STAR method (Situation, Task, Action, Result) and state assumptions upfront."
    },
    {
      key: "correctness",
      label: "Technical Accuracy",
      val: categoryAverages.correctness,
      tip: "Review core computer science fundamentals, syntax nuances, and algorithmic complexities."
    },
    {
      key: "completeness",
      label: "Answer Completeness",
      val: categoryAverages.completeness,
      tip: "Address all sub-components of scenario questions and include validation or testing steps."
    }
  ].sort((a, b) => a.val - b.val);

  if (rubricEntries[0]) {
    recommendations.push({
      title: `Strengthen ${rubricEntries[0].label}`,
      description: rubricEntries[0].tip,
      actionUrl: "/start-interview"
    });
  }

  if (recommendations.length < 2 && allAreas.length > 0) {
    recommendations.push({
      title: "Focus on Improvement Area",
      description: allAreas[0],
      actionUrl: "/customize"
    });
  }

  return {
    totalInterviews: totalCompleted,
    completedInterviews: totalCompleted,
    totalQuestionsAnswered,
    totalDurationMinutes: Math.round(totalDurationSeconds / 60),
    averageScore: averageScoreVal,
    averageBenchmark,
    readinessRating,
    highestScore: Math.round(highestScoreVal * 10),
    recentScore: Math.round(recentScoreVal * 10),
    categoryAverages,
    competencies,
    recommendations: recommendations.slice(0, 3),
    scoreHistory,
    recentTrends: scoreHistory,
    topStrengths: allStrengths.slice(0, 5),
    topImprovementAreas: allAreas.slice(0, 5)
  };
}

module.exports = {
  formatHistoryItem,
  buildDashboardAnalytics
};
