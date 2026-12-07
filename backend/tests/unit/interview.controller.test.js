const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const InterviewSession = require("../../src/models/InterviewSession");
const Resume = require("../../src/models/Resume");
const JobDescription = require("../../src/models/JobDescription");
const { aiServiceClient } = require("../../src/services/aiService.client");
const interviewController = require("../../src/controllers/interview.controller");

function createRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    }
  };
}

describe("Interview Controller Unit Tests", () => {
  const originals = {
    findOne: InterviewSession.findOne,
    find: InterviewSession.find,
    countDocuments: InterviewSession.countDocuments,
    resumeFindOne: Resume.findOne,
    jdFindOne: JobDescription.findOne,
    validateInputs: aiServiceClient.validateInputs,
    deepgramKey: process.env.DEEPGRAM_API_KEY
  };

  beforeEach(() => {
    InterviewSession.findOne = originals.findOne;
    InterviewSession.find = originals.find;
    InterviewSession.countDocuments = originals.countDocuments;
    Resume.findOne = originals.resumeFindOne;
    JobDescription.findOne = originals.jdFindOne;
    aiServiceClient.validateInputs = originals.validateInputs;
  });

  afterEach(() => {
    InterviewSession.findOne = originals.findOne;
    InterviewSession.find = originals.find;
    InterviewSession.countDocuments = originals.countDocuments;
    Resume.findOne = originals.resumeFindOne;
    JobDescription.findOne = originals.jdFindOne;
    aiServiceClient.validateInputs = originals.validateInputs;
    if (originals.deepgramKey === undefined) delete process.env.DEEPGRAM_API_KEY;
    else process.env.DEEPGRAM_API_KEY = originals.deepgramKey;
  });

  it("getDeepgramVoiceToken returns 503 when unconfigured and key when present", async () => {
    delete process.env.DEEPGRAM_API_KEY;
    const resMissing = createRes();
    await interviewController.getDeepgramVoiceToken({ user: { id: "u1" } }, resMissing, (e) => { throw e; });
    assert.equal(resMissing.statusCode, 503);
    assert.equal(resMissing.body.success, false);

    process.env.DEEPGRAM_API_KEY = "dg_test_key_123";
    const resOk = createRes();
    await interviewController.getDeepgramVoiceToken({ user: { id: "u1" } }, resOk, (e) => { throw e; });
    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.body.success, true);
    assert.equal(resOk.body.key, "dg_test_key_123");
  });

  it("getActiveSession enforces existence, ownership, completion short-circuit, and active question return", async () => {
    InterviewSession.findOne = async () => null;
    const res404 = createRes();
    await interviewController.getActiveSession(
      { params: { sessionId: "s_missing" }, user: { id: "u1" } },
      res404,
      (e) => { throw e; }
    );
    assert.equal(res404.statusCode, 404);

    InterviewSession.findOne = async () => ({ sessionId: "s_other", userId: "u2" });
    const res403 = createRes();
    await interviewController.getActiveSession(
      { params: { sessionId: "s_other" }, user: { id: "u1" } },
      res403,
      (e) => { throw e; }
    );
    assert.equal(res403.statusCode, 403);

    InterviewSession.findOne = async () => ({
      sessionId: "s_done",
      userId: "u1",
      status: "completed",
      finalReport: { finalScore: 8.5 }
    });
    const resDone = createRes();
    await interviewController.getActiveSession(
      { params: { sessionId: "s_done" }, user: { id: "u1" } },
      resDone,
      (e) => { throw e; }
    );
    assert.equal(resDone.body.completed, true);
    assert.equal(resDone.body.finalScore, 8.5);

    InterviewSession.findOne = async () => ({
      sessionId: "s_active",
      userId: "u1",
      status: "in-progress",
      role: "Backend Engineer",
      difficulty: "intermediate",
      questionCountMode: "3",
      practiceMode: "complete",
      selectedSections: [],
      plannedSectionCounts: { introduction: 1 },
      totalQuestions: 3,
      answers: [],
      questions: [
        {
          question: "Walk me through your backend architecture work.",
          sectionId: "introduction",
          questionType: "primary",
          category: "introduction",
          format: "conversational",
          difficulty: "intermediate"
        }
      ]
    });
    const resActive = createRes();
    await interviewController.getActiveSession(
      { params: { sessionId: "s_active" }, user: { id: "u1" } },
      resActive,
      (e) => { throw e; }
    );
    assert.equal(resActive.body.completed, false);
    assert.equal(resActive.body.question, "Walk me through your backend architecture work.");
    assert.deepEqual(resActive.body.progress, { current: 1, total: 3 });
  });

  it("endInterview and retryReport enforce evaluating and empty-answer state guards", async () => {
    InterviewSession.findOne = async () => ({
      sessionId: "s_eval",
      userId: "u1",
      status: "evaluating",
      answers: [{ answer: "x" }]
    });
    const resEval = createRes();
    await interviewController.endInterview(
      { params: { sessionId: "s_eval" }, user: { id: "u1" } },
      resEval,
      (e) => { throw e; }
    );
    assert.equal(resEval.statusCode, 400);

    InterviewSession.findOne = async () => ({
      sessionId: "s_empty",
      userId: "u1",
      status: "in-progress",
      answers: []
    });
    const resRetryEmpty = createRes();
    await interviewController.retryReport(
      { params: { sessionId: "s_empty" }, user: { id: "u1" } },
      resRetryEmpty,
      (e) => { throw e; }
    );
    assert.equal(resRetryEmpty.statusCode, 400);
  });

  it("getInterviewHistory returns paginated normalized history items", async () => {
    let capturedQuery = null;
    InterviewSession.countDocuments = async (query) => {
      capturedQuery = query;
      return 1;
    };
    InterviewSession.find = () => ({
      sort: () => ({
        skip: () => ({
          limit: () => ({
            select: async () => [
              {
                sessionId: "sess_hist_1",
                role: "QA Engineer",
                difficulty: "beginner",
                mode: "role",
                practiceMode: "complete",
                status: "completed",
                answers: [{ answer: "ok" }],
                totalQuestions: 3,
                finalReport: { finalScore: 7.4, completedAt: new Date("2026-01-01T00:00:00Z") },
                createdAt: new Date("2026-01-01T00:00:00Z"),
                updatedAt: new Date("2026-01-01T00:00:00Z")
              }
            ]
          })
        })
      })
    });

    const res = createRes();
    await interviewController.getInterviewHistory(
      { user: { id: "u1" }, query: { page: "1", limit: "10", status: "completed" } },
      res,
      (e) => { throw e; }
    );
    assert.deepEqual(capturedQuery, { userId: "u1", status: "completed" });
    assert.equal(res.body.success, true);
    assert.equal(res.body.total, 1);
    assert.equal(res.body.history.length, 1);
    assert.equal(res.body.history[0].sessionId, "sess_hist_1");
  });

  it("getDashboardAnalytics and downloadPdfReport return formatted analytics and escaped PrepBuddy HTML", async () => {
    InterviewSession.find = () => ({
      sort: async () => [
        {
          sessionId: "sess_1",
          role: "Backend Engineer",
          difficulty: "intermediate",
          mode: "role",
          status: "completed",
          finalReport: { finalScore: 8, categoryScores: { technical: 8 } },
          answers: [{ answer: "a" }],
          totalQuestions: 1,
          createdAt: new Date("2026-01-01T00:00:00Z")
        }
      ]
    });

    const resAnalytics = createRes();
    await interviewController.getDashboardAnalytics({ user: { id: "u1" } }, resAnalytics, (e) => { throw e; });
    assert.equal(resAnalytics.body.success, true);
    assert.equal(resAnalytics.body.analytics.totalInterviews, 1);
    assert.equal(resAnalytics.body.analytics.averageScore, 8);

    InterviewSession.findOne = async () => ({
      sessionId: "sess_pdf",
      userId: "u1",
      role: "<script>alert(1)</script>Engineer",
      difficulty: "beginner",
      mode: "role",
      status: "completed",
      questions: [{ question: "Q1?", category: "general", format: "text", difficulty: "beginner" }],
      answers: [{ questionIndex: 0, answer: "Answer <img src=x onerror=alert(1)>", isSkipped: false }],
      evaluations: [{ questionIndex: 0, rating: 7, feedback: "Good" }],
      finalReport: { finalScore: 7, strengths: ["Clear"], areasOfImprovement: [], preparationPlan: [] }
    });

    const resPdf = createRes();
    await interviewController.downloadPdfReport(
      { params: { sessionId: "sess_pdf" }, user: { id: "u1", name: "Alice" } },
      resPdf,
      (e) => { throw e; }
    );
    assert.equal(resPdf.headers["Content-Type"], "text/html");
    assert.match(resPdf.headers["Content-Disposition"], /PrepBuddy_Report_sess_pdf\.html/);
    assert.match(resPdf.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  });

  it("validateInputs loads user-owned resume and JD and forwards resolved payload", async () => {
    Resume.findOne = async ({ documentId, userId }) => {
      assert.equal(documentId, "res_1");
      assert.equal(userId, "u1");
      return { parsedData: { skills: ["Node.js"] }, rawText: "Node resume" };
    };
    JobDescription.findOne = async ({ documentId, userId }) => {
      assert.equal(documentId, "jd_1");
      assert.equal(userId, "u1");
      return { parsedData: { role_title: "Backend Developer", required_skills: ["Node.js"] }, rawText: "JD text" };
    };

    let capturedPayload = null;
    aiServiceClient.validateInputs = async (payload) => {
      capturedPayload = payload;
      return { valid: true, fitScore: 0.9 };
    };

    const res = createRes();
    await interviewController.validateInputs(
      { user: { id: "u1" }, body: { role: "Backend Developer", resumeId: "res_1", jdId: "jd_1" } },
      res,
      (e) => { throw e; }
    );
    assert.equal(res.statusCode, 200);
    assert.equal(capturedPayload.mode, "resume_jd_role");
    assert.deepEqual(capturedPayload.resume.skills, ["Node.js"]);
    assert.equal(capturedPayload.jd.role_title, "Backend Developer");
    assert.equal(res.body.valid, true);
  });
});
