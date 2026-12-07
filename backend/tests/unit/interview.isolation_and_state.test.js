const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Resume = require("../../src/models/Resume");
const JobDescription = require("../../src/models/JobDescription");
const InterviewSession = require("../../src/models/InterviewSession");
const {
  startInterview,
  followup,
  skipQuestion
} = require("../../src/controllers/interview.controller");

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

describe("Interview isolation and progression state guards", () => {
  const originalResumeFindOne = Resume.findOne;
  const originalJdFindOne = JobDescription.findOne;
  const originalSessionFindOne = InterviewSession.findOne;

  afterEach(() => {
    Resume.findOne = originalResumeFindOne;
    JobDescription.findOne = originalJdFindOne;
    InterviewSession.findOne = originalSessionFindOne;
  });

  it("rejects startInterview with 403 when resumeId belongs to another user", async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const callerId = new mongoose.Types.ObjectId();
    Resume.findOne = async () => ({
      documentId: "resume_foreign_1",
      userId: ownerId
    });

    const { res, getStatus, getJson } = createMockRes();
    await startInterview(
      { body: { role: "Backend Engineer", resumeId: "resume_foreign_1" }, user: { _id: callerId } },
      res,
      () => {}
    );

    assert.equal(getStatus(), 403);
    assert.match(getJson().error, /do not own/i);
  });

  it("rejects startInterview with 404 when jdId does not exist", async () => {
    const callerId = new mongoose.Types.ObjectId();
    JobDescription.findOne = async () => null;

    const { res, getStatus, getJson } = createMockRes();
    await startInterview(
      { body: { role: "Backend Engineer", jdId: "jd_missing_1" }, user: { _id: callerId } },
      res,
      () => {}
    );

    assert.equal(getStatus(), 404);
    assert.match(getJson().error, /not found/i);
  });

  it("rejects skipQuestion with 400 when session is already completed", async () => {
    const userId = new mongoose.Types.ObjectId();
    InterviewSession.findOne = async () => ({
      sessionId: "sess_completed_1",
      userId,
      status: "completed"
    });

    const { res, getStatus, getJson } = createMockRes();
    await skipQuestion({ body: { sessionId: "sess_completed_1" }, user: { _id: userId } }, res, () => {});

    assert.equal(getStatus(), 400);
    assert.match(getJson().error, /already completed/i);
  });

  it("rejects followup with 400 when session is currently evaluating", async () => {
    const userId = new mongoose.Types.ObjectId();
    InterviewSession.findOne = async () => ({
      sessionId: "sess_eval_busy_1",
      userId,
      status: "evaluating"
    });

    const { res, getStatus, getJson } = createMockRes();
    await followup(
      { body: { sessionId: "sess_eval_busy_1", answer: "My answer" }, user: { _id: userId } },
      res,
      () => {}
    );

    assert.equal(getStatus(), 400);
    assert.match(getJson().error, /currently being evaluated/i);
  });
});
