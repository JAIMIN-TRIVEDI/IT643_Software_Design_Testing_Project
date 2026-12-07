const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { isLowEffortAnswer } = require("../../src/services/questionBank.service");
const {
  finalizeSessionEvaluation,
  endInterview,
  retryReport,
  getInterviewReport
} = require("../../src/controllers/interview.controller");
const { aiServiceClient } = require("../../src/services/aiService.client");
const InterviewSession = require("../../src/models/InterviewSession");

function createMockRes() {
  let statusCode = 200;
  let payload = null;
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      payload = data;
      return this;
    }
  };
  return { res, getStatus: () => statusCode, getJson: () => payload };
}

describe("Interview answer quality detection", () => {
  it("recognizes explicit non-answers even with punctuation", () => {
    assert.equal(isLowEffortAnswer("idk.", 1), true);
    assert.equal(isLowEffortAnswer("I don't know.", 3), true);
    assert.equal(isLowEffortAnswer("not sure!", 2), true);
  });

  it("does not classify a substantive answer as low effort", () => {
    assert.equal(isLowEffortAnswer("The browser builds a render tree before layout.", 8), false);
  });
});

describe("Interview evaluation consistency and completion rules", () => {
  const originalEvaluateSession = aiServiceClient.evaluateSession;
  const originalFindOne = InterviewSession.findOne;

  afterEach(() => {
    aiServiceClient.evaluateSession = originalEvaluateSession;
    InterviewSession.findOne = originalFindOne;
  });

  it("enforces zero score for skipped/non-answers and averages rubric scores accurately", async () => {
    let capturedEvalArgs = null;
    aiServiceClient.evaluateSession = async (args) => {
      capturedEvalArgs = args;
      return {
        overall_score: 9.0, // Intentionally inflated LLM score to verify deterministic override
        evaluations: [
          {
            question_index: 0,
            section_id: "introduction",
            score: 8.0,
            relevance: 8.0,
            correctness: 8.0,
            completeness: 8.0,
            clarity: 8.0,
            depth: 8.0,
            feedback: "Clear introduction."
          },
          {
            question_index: 1,
            section_id: "skills",
            score: 7.0, // LLM mistakenly gave 7.0 to a non-answer; backend must force 0
            relevance: 7.0,
            correctness: 7.0,
            completeness: 7.0,
            clarity: 7.0,
            depth: 7.0,
            feedback: "Should be overridden."
          }
        ],
        strengths: ["Clear structure"],
        areas_of_improvement: ["Attempt all technical questions"],
        preparation_plan: ["Review core concepts"]
      };
    };

    const userId = new mongoose.Types.ObjectId();
    const session = {
      sessionId: "sess_eval_1",
      userId,
      role: "Backend Engineer",
      difficulty: "intermediate",
      practiceMode: "complete",
      selectedSections: [],
      resumeId: "resume_abc",
      jdId: "jd_xyz",
      blueprint: { sections: [] },
      status: "in_progress",
      reportStatus: "not_started",
      questions: [
        { questionId: "q0", sectionId: "introduction", question: "Introduce yourself." },
        { questionId: "q1", sectionId: "skills", question: "Explain Redis eviction policies." }
      ],
      answers: [
        { questionIndex: 0, answer: "I am a backend engineer with 3 years of Node.js experience.", isSkipped: false },
        { questionIndex: 1, answer: "idk.", isSkipped: false }
      ],
      evaluations: [],
      save: async function () { return this; },
      toObject: function () { return { ...this }; }
    };

    const { res, getStatus, getJson } = createMockRes();
    await finalizeSessionEvaluation(session, res);

    assert.equal(getStatus(), 200);
    assert.equal(capturedEvalArgs.userId, String(userId));
    assert.equal(capturedEvalArgs.resumeId, "resume_abc");
    assert.equal(capturedEvalArgs.jdId, "jd_xyz");

    const data = getJson();
    assert.equal(data.completed, true);
    assert.equal(data.finalReport.evaluations[0].score, 8);
    assert.equal(data.finalReport.evaluations[1].score, 0);
    assert.equal(data.finalReport.evaluations[1].ratingLabel, "Unanswered");
    // Average of 8.0 and 0.0 must be 4.0, overriding inflated 9.0
    assert.equal(data.finalReport.finalScore, 4);
    assert.equal(session.status, "completed");
  });

  it("blocks endInterview when no questions have been answered or skipped", async () => {
    const userId = new mongoose.Types.ObjectId();
    InterviewSession.findOne = async () => ({
      sessionId: "sess_empty_1",
      userId,
      status: "in_progress",
      answers: []
    });

    const { res, getStatus, getJson } = createMockRes();
    await endInterview({ params: { sessionId: "sess_empty_1" }, body: {}, user: { _id: userId } }, res, () => {});

    assert.equal(getStatus(), 400);
    assert.match(getJson().error, /at least one question/i);
  });

  it("returns existing finalReport idempotently on retryReport when already completed", async () => {
    const userId = new mongoose.Types.ObjectId();
    const cachedReport = { finalScore: 7.5, rating: "Interview ready" };
    InterviewSession.findOne = async () => ({
      sessionId: "sess_done_1",
      userId,
      status: "completed",
      finalReport: cachedReport,
      answers: [{ questionIndex: 0, answer: "Done" }]
    });

    const { res, getStatus, getJson } = createMockRes();
    await retryReport({ params: { sessionId: "sess_done_1" }, user: { _id: userId } }, res, () => {});

    assert.equal(getStatus(), 200);
    assert.deepEqual(getJson().finalReport, cachedReport);
  });

  it("falls back deterministically when AI evaluation fails and aligns answers by questionIndex", async () => {
    aiServiceClient.evaluateSession = async () => {
      throw new Error("Groq timeout");
    };

    const userId = new mongoose.Types.ObjectId();
    const session = {
      sessionId: "sess_fallback_1",
      userId,
      role: "Fullstack Engineer",
      difficulty: "intermediate",
      practiceMode: "complete",
      selectedSections: [],
      blueprint: { sections: [] },
      status: "in_progress",
      reportStatus: "not_started",
      questions: [
        { questionId: "q0", sectionId: "introduction", question: "Introduce yourself." },
        { questionId: "q1", sectionId: "skills", question: "Explain React reconciliation." }
      ],
      answers: [
        { questionIndex: 1, answer: "React diffs virtual DOM fiber trees before committing updates.", isSkipped: false },
        { questionIndex: 0, answer: "skip", isSkipped: false }
      ],
      evaluations: [],
      save: async function () { return this; }
    };

    const { res, getStatus, getJson } = createMockRes();
    await finalizeSessionEvaluation(session, res);

    assert.equal(getStatus(), 200);
    const data = getJson();
    assert.equal(data.finalReport.evaluations[0].score, 0);
    assert.equal(data.finalReport.evaluations[1].score, 6.5);
    assert.equal(session.status, "completed");
  });

  it("marks session evaluation_failed and returns 500 when persistence fails during finalization", async () => {
    aiServiceClient.evaluateSession = async () => ({ evaluations: [] });
    const userId = new mongoose.Types.ObjectId();
    let saveAttempts = 0;
    const session = {
      sessionId: "sess_err_1",
      userId,
      role: "Backend Engineer",
      difficulty: "beginner",
      questions: [{ questionId: "q0", sectionId: "introduction", question: "Intro?" }],
      answers: [{ questionIndex: 0, answer: "My background" }],
      evaluations: [],
      save: async function () {
        saveAttempts += 1;
        if (saveAttempts === 2) {
          throw new Error("MongoDB write failure");
        }
        return this;
      }
    };

    const { res, getStatus, getJson } = createMockRes();
    await finalizeSessionEvaluation(session, res);

    assert.equal(getStatus(), 500);
    assert.equal(getJson().status, "evaluation_failed");
    assert.equal(session.reportStatus, "failed");
  });

  it("getInterviewReport aligns transcript answers and evaluations by questionIndex and enforces 403", async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const otherId = new mongoose.Types.ObjectId();
    InterviewSession.findOne = async () => ({
      sessionId: "sess_rep_1",
      userId: ownerId,
      role: "Backend Engineer",
      difficulty: "intermediate",
      mode: "role",
      status: "completed",
      questions: [
        { question: "Q1", category: "Intro", format: "Open", difficulty: "intermediate" },
        { question: "Q2", category: "Skills", format: "Scenario", difficulty: "intermediate" }
      ],
      answers: [
        { questionIndex: 1, answer: "Answer for Q2", isSkipped: false },
        { questionIndex: 0, answer: "Answer for Q1", isSkipped: false }
      ],
      evaluations: [
        { questionIndex: 1, score: 9 },
        { questionIndex: 0, score: 7 }
      ],
      finalReport: { finalScore: 8, categoryScores: {}, strengths: [], areasOfImprovement: [] },
      totalQuestions: 2
    });

    const forbidden = createMockRes();
    await getInterviewReport({ params: { sessionId: "sess_rep_1" }, user: { _id: otherId } }, forbidden.res, () => {});
    assert.equal(forbidden.getStatus(), 403);

    const allowed = createMockRes();
    await getInterviewReport({ params: { sessionId: "sess_rep_1" }, user: { _id: ownerId } }, allowed.res, () => {});
    assert.equal(allowed.getStatus(), 200);
    const { transcript } = allowed.getJson().session;
    assert.equal(transcript[0].answer, "Answer for Q1");
    assert.equal(transcript[0].evaluation.score, 7);
    assert.equal(transcript[1].answer, "Answer for Q2");
    assert.equal(transcript[1].evaluation.score, 9);
  });
});

