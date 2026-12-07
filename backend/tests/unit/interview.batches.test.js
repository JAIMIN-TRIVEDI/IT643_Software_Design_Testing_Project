const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { validateSectionBatch } = require("../../src/validators/interview.validator");
const {
  generateSectionBatchFallback,
  getOrGenerateSectionBatch,
  advanceToNextPrimaryQuestion,
  markBatchQuestionStatus
} = require("../../src/services/interviewBatch.service");
const { aiServiceClient } = require("../../src/services/aiService.client");

function createMockSession(overrides = {}) {
  let saveCalls = 0;
  let modifiedFields = [];
  const session = {
    sessionId: "sess_batch_test",
    userId: "user_1",
    role: "Backend Engineer",
    difficulty: "intermediate",
    mode: "role",
    practiceMode: "complete",
    questionCountMode: "3",
    selectedSections: [],
    currentSectionId: "introduction",
    currentBatchQuestionIndex: 0,
    plannedSectionCounts: { introduction: 1, projects: 2 },
    blueprint: {
      sections: [
        { id: "introduction", title: "Introduction", applicable: true, planned_primary_question_count: 1 },
        { id: "projects", title: "Projects", applicable: true, planned_primary_question_count: 2 }
      ]
    },
    sectionBatches: [],
    questions: [],
    markModified(field) {
      modifiedFields.push(field);
    },
    async save() {
      saveCalls += 1;
      return this;
    },
    getSaveCalls: () => saveCalls,
    getModifiedFields: () => modifiedFields,
    ...overrides
  };
  return session;
}

describe("Section-Wise Batch Generation, Persistence & Progression Tests", () => {
  const originalGenerateSectionBatch = aiServiceClient.generateSectionBatch;

  afterEach(() => {
    aiServiceClient.generateSectionBatch = originalGenerateSectionBatch;
  });

  it("reuses an existing persisted section batch without re-calling AI service", async () => {
    let aiCalled = false;
    aiServiceClient.generateSectionBatch = async () => {
      aiCalled = true;
      return null;
    };

    const existingBatch = {
      sectionId: "projects",
      generationMode: "3",
      plannedPrimaryQuestionCount: 1,
      questions: [
        {
          questionId: "q_existing_1",
          sectionId: "projects",
          order: 1,
          type: "primary",
          text: "Walk me through your project architecture.",
          status: "pending"
        }
      ]
    };

    const session = createMockSession({ sectionBatches: [existingBatch] });
    const batch = await getOrGenerateSectionBatch(session, "projects");

    assert.equal(aiCalled, false);
    assert.equal(batch, existingBatch);
    assert.equal(session.getSaveCalls(), 0);
  });

  it("calls AI service, normalizes snake_case fields, validates, and persists new section batch", async () => {
    aiServiceClient.generateSectionBatch = async (params) => {
      assert.equal(params.sectionId, "projects");
      assert.equal(params.plannedPrimaryQuestionCount, 2);
      return {
        section_id: "projects",
        generation_mode: "3",
        planned_primary_question_count: 2,
        generation_version: 2,
        questions: [
          {
            question_id: "q_proj_1",
            section_id: "projects",
            order: 1,
            text: "How did you architect data partitioning in your project?",
            context_references: ["resume"]
          },
          {
            question_id: "q_proj_2",
            section_id: "projects",
            order: 2,
            text: "What trade-offs guided your caching invalidation strategy?",
            context_references: ["resume"]
          }
        ]
      };
    };

    const session = createMockSession();
    const batch = await getOrGenerateSectionBatch(session, "projects");

    assert.equal(validateSectionBatch(batch).valid, true);
    assert.equal(batch.questions.length, 2);
    assert.equal(batch.generationVersion, 2);
    assert.equal(batch.questions[0].status, "pending");
    assert.equal(session.sectionBatches.length, 1);
    assert.equal(session.getSaveCalls(), 1);
    assert.ok(session.getModifiedFields().includes("sectionBatches"));
  });

  it("falls back to deterministic section batch when AI service fails or returns empty", async () => {
    aiServiceClient.generateSectionBatch = async () => {
      throw new Error("AI Service unreachable");
    };

    const session = createMockSession();
    const batch = await getOrGenerateSectionBatch(session, "projects");

    assert.equal(validateSectionBatch(batch).valid, true);
    assert.equal(batch.questions.length, 2);
    assert.equal(session.getSaveCalls(), 1);
    batch.questions.forEach((q, idx) => {
      assert.equal(q.sectionId, "projects");
      assert.equal(q.order, idx + 1);
      assert.equal(q.status, "pending");
    });
  });

  it("generates distinct deterministic fallback questions for custom sections", () => {
    const session = createMockSession({ role: "Platform Engineer", difficulty: "advanced" });
    const fallback = generateSectionBatchFallback(session, "custom_graphql_federation", 2);

    assert.equal(validateSectionBatch(fallback).valid, true);
    assert.equal(fallback.questions.length, 2);
    assert.equal(fallback.questions[0].sectionId, "custom_graphql_federation");
  });

  it("advances primary questions sequentially across sections and returns null when exhausted", async () => {
    aiServiceClient.generateSectionBatch = async (params) => ({
      sectionId: params.sectionId,
      questions: [
        {
          questionId: `q_${params.sectionId}_1`,
          sectionId: params.sectionId,
          order: 1,
          text: `Primary question 1 for ${params.sectionId} architecture?`,
          status: "pending"
        },
        {
          questionId: `q_${params.sectionId}_2`,
          sectionId: params.sectionId,
          order: 2,
          text: `Primary question 2 for ${params.sectionId} trade-offs?`,
          status: "pending"
        }
      ]
    });

    const session = createMockSession({
      currentSectionId: "introduction",
      sectionBatches: [
        {
          sectionId: "introduction",
          questions: [
            { questionId: "q_intro_1", sectionId: "introduction", order: 1, text: "Introduce yourself.", status: "asked" }
          ]
        }
      ],
      questions: [{ questionId: "q_intro_1", sectionId: "introduction", question: "Introduce yourself." }]
    });

    const firstProj = await advanceToNextPrimaryQuestion(session);
    assert.ok(firstProj);
    assert.equal(firstProj.sectionId, "projects");
    assert.equal(firstProj.questionId, "q_projects_1");
    assert.equal(session.currentSectionId, "projects");

    markBatchQuestionStatus(session, firstProj, "answered");
    assert.equal(session.sectionBatches[1].questions[0].status, "answered");

    const secondProj = await advanceToNextPrimaryQuestion(session);
    assert.ok(secondProj);
    assert.equal(secondProj.questionId, "q_projects_2");

    markBatchQuestionStatus(session, secondProj, "skipped");
    assert.equal(session.sectionBatches[1].questions[1].status, "skipped");

    const afterLast = await advanceToNextPrimaryQuestion(session);
    assert.equal(afterLast, null);
  });
});
