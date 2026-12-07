const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { formatHistoryItem, buildDashboardAnalytics } = require("../../src/services/interviewAnalytics.service");
const { escapeReportHtml, renderInterviewReportHtml } = require("../../src/services/interviewReportHtml.service");

describe("Interview Analytics & HTML Report Service Unit Tests", () => {
  it("returns structured zeroed analytics when user has no completed interviews", () => {
    const analytics = buildDashboardAnalytics([]);
    assert.equal(analytics.totalInterviews, 0);
    assert.equal(analytics.averageScore, 0);
    assert.equal(analytics.readinessRating, "Not Started");
    assert.deepEqual(analytics.competencies, []);
  });

  it("aggregates score history, category averages, competencies, and recommendations accurately", () => {
    const sessions = [
      {
        sessionId: "s1",
        role: "Backend Engineer",
        createdAt: new Date("2026-11-01T10:00:00Z"),
        answers: [{ questionIndex: 0 }, { questionIndex: 1 }],
        questions: [{ category: "Skills" }, { category: "System Design" }],
        finalReport: {
          finalScore: 7.0,
          durationSeconds: 600,
          categoryScores: { correctness: 7.0, clarity: 7.5, depth: 6.0, relevance: 7.5, completeness: 7.0 },
          strengths: ["Clear API design"],
          areasOfImprovement: ["Add database indexing details"],
          sectionWiseEvaluations: {
            system_design: { name: "System Design", score: 6.0 }
          }
        }
      },
      {
        sessionId: "s2",
        role: "Backend Engineer",
        createdAt: new Date("2026-11-02T10:00:00Z"),
        answers: [{ questionIndex: 0 }],
        questions: [{ category: "Skills" }],
        finalReport: {
          finalScore: 9.0,
          durationSeconds: 300,
          categoryScores: { correctness: 9.0, clarity: 8.5, depth: 9.0, relevance: 9.5, completeness: 9.0 },
          strengths: ["Strong caching strategy"],
          areasOfImprovement: ["Quantify metrics"],
          sectionWiseEvaluations: {
            system_design: { name: "System Design", score: 9.0 }
          }
        }
      }
    ];

    const analytics = buildDashboardAnalytics(sessions);
    assert.equal(analytics.totalInterviews, 2);
    assert.equal(analytics.totalQuestionsAnswered, 3);
    assert.equal(analytics.totalDurationMinutes, 15);
    assert.equal(analytics.averageScore, 8);
    assert.equal(analytics.averageBenchmark, 80);
    assert.equal(analytics.highestScore, 90);
    assert.equal(analytics.recentScore, 90);
    assert.equal(analytics.readinessRating, "Interview Ready");
    assert.equal(analytics.competencies[0].name, "System Design");
    assert.equal(analytics.competencies[0].score, 75);
    assert.ok(analytics.recommendations.length >= 1);
  });

  it("formats history item duration and score metadata cleanly", () => {
    const item = formatHistoryItem({
      sessionId: "sess_hist_1",
      role: "Frontend Developer",
      difficulty: "intermediate",
      mode: "role",
      practiceMode: "selected_sections",
      selectedSections: [{ id: "react_frontend", name: "React" }],
      status: "completed",
      createdAt: new Date("2026-11-01T10:00:00Z"),
      updatedAt: new Date("2026-11-01T10:05:30Z"),
      totalQuestions: 3,
      answers: [{ questionIndex: 0 }, { questionIndex: 1 }],
      finalReport: { finalScore: 8.2, rating: "Interview ready" }
    });

    assert.equal(item.duration, "5m 30s");
    assert.equal(item.score, 82);
    assert.equal(item.practiceMode, "selected_sections");
  });

  it("escapes HTML injection payloads and renders PrepBuddy printable report with questionIndex alignment", () => {
    assert.equal(escapeReportHtml("<script>alert('xss')</script>"), "&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;");

    const html = renderInterviewReportHtml({
      candidateName: "<Garv>",
      session: {
        sessionId: "sess_html_1",
        role: "Backend Engineer",
        difficulty: "advanced",
        mode: "resume_role",
        questions: [
          { category: "Intro", question: "Tell me about yourself" },
          { category: "Skills", question: "Explain Redis" }
        ],
        answers: [
          { questionIndex: 1, answer: "Redis is an in-memory store.", isSkipped: false },
          { questionIndex: 0, answer: "I build Node.js APIs.", isSkipped: false }
        ],
        evaluations: [
          { questionIndex: 1, score: 9, feedback: "Great Redis answer." },
          { questionIndex: 0, score: 8, feedback: "Good intro." }
        ],
        finalReport: {
          finalScore: 8.5,
          rating: "Excellent",
          feedback: "Strong interview",
          strengths: ["<b>Clean</b>"],
          areasOfImprovement: []
        }
      }
    });

    assert.ok(html.includes("PrepBuddy Mock Interview Performance Report"));
    assert.ok(html.includes("&lt;Garv&gt;"));
    assert.ok(!html.includes("<b>Clean</b>"));
    assert.ok(html.includes("&lt;b&gt;Clean&lt;/b&gt;"));
    assert.ok(html.includes("I build Node.js APIs."));
    assert.ok(html.includes("Great Redis answer."));
  });
});
