const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const DocumentChunk = require("../../src/models/DocumentChunk");
const { aiServiceClient } = require("../../src/services/aiService.client");
const {
  findOwnedDocument,
  persistDocumentChunks,
  deleteDocumentWithVectors,
  rehydrateDocumentVectors
} = require("../../src/services/document.service");

describe("Document Service Unit Tests", () => {
  const originalBulkWrite = DocumentChunk.bulkWrite;
  const originalDeleteMany = DocumentChunk.deleteMany;
  const originalChunkFind = DocumentChunk.find;
  const originalDeleteUserDocument = aiServiceClient.deleteUserDocument;
  const originalRehydrateDocument = aiServiceClient.rehydrateDocument;

  afterEach(() => {
    DocumentChunk.bulkWrite = originalBulkWrite;
    DocumentChunk.deleteMany = originalDeleteMany;
    DocumentChunk.find = originalChunkFind;
    aiServiceClient.deleteUserDocument = originalDeleteUserDocument;
    aiServiceClient.rehydrateDocument = originalRehydrateDocument;
  });

  it("findOwnedDocument returns 404 when document does not exist", async () => {
    const FakeModel = { findOne: async () => null };
    const result = await findOwnedDocument(FakeModel, "resume_missing", "user_1", "Resume not found.");
    assert.equal(result.errorStatus, 404);
    assert.equal(result.errorMessage, "Resume not found.");
  });

  it("findOwnedDocument returns 403 when document belongs to another user", async () => {
    const FakeModel = { findOne: async () => ({ documentId: "resume_1", userId: "user_other" }) };
    const result = await findOwnedDocument(FakeModel, "resume_1", "user_1");
    assert.equal(result.errorStatus, 403);
    assert.match(result.errorMessage, /do not own/i);
  });

  it("findOwnedDocument supports both custom documentId and valid Mongo ObjectId", async () => {
    const validObjectId = new mongoose.Types.ObjectId().toString();
    let capturedQuery = null;
    const FakeModel = {
      findOne: async (query) => {
        capturedQuery = query;
        return { _id: validObjectId, documentId: "resume_1", userId: "user_1" };
      }
    };

    const res = await findOwnedDocument(FakeModel, validObjectId, "user_1");
    assert.ok(res.doc);
    assert.ok(Array.isArray(capturedQuery.$or));
    assert.equal(res.errorStatus, undefined);
  });

  it("persistDocumentChunks performs bulk upsert and skips empty chunk arrays", async () => {
    let bulkOps = null;
    DocumentChunk.bulkWrite = async (ops) => {
      bulkOps = ops;
      return { ok: 1 };
    };

    assert.equal(await persistDocumentChunks({ userId: "u1", documentType: "resume", documentId: "d1", chunks: [] }), 0);
    assert.equal(bulkOps, null);

    const written = await persistDocumentChunks({
      userId: "u1",
      documentType: "jd",
      documentId: "jd_1",
      chunks: [{ content: "Requires Node.js", section: "requirements", embedding: [0.1, 0.2] }]
    });

    assert.equal(written, 1);
    assert.equal(bulkOps[0].updateOne.upsert, true);
    assert.equal(bulkOps[0].updateOne.update.$set.chunkId, "jd:u1:jd_1:0");
  });

  it("deleteDocumentWithVectors deletes Mongo records even if Chroma deletion warns", async () => {
    let mongoDocDeleted = false;
    let mongoChunksDeleted = false;

    aiServiceClient.deleteUserDocument = async () => {
      throw new Error("Chroma offline");
    };
    DocumentChunk.deleteMany = async () => {
      mongoChunksDeleted = true;
    };
    const FakeModel = {
      deleteOne: async () => {
        mongoDocDeleted = true;
      }
    };

    await deleteDocumentWithVectors({
      Model: FakeModel,
      doc: { _id: "mongo_1", indexedInChroma: true },
      userId: "u1",
      documentId: "doc_1"
    });

    assert.equal(mongoDocDeleted, true);
    assert.equal(mongoChunksDeleted, true);
  });

  it("rehydrateDocumentVectors returns 404 when no chunks exist and marks indexedInChroma when successful", async () => {
    DocumentChunk.find = () => ({ sort: async () => [] });
    const emptyRes = await rehydrateDocumentVectors({
      doc: { documentId: "r_1" },
      userId: "u1",
      documentType: "resume",
      notFoundChunksMessage: "No stored chunks"
    });
    assert.equal(emptyRes.errorStatus, 404);
    assert.equal(emptyRes.errorMessage, "No stored chunks");

    let saved = false;
    const doc = {
      documentId: "r_1",
      indexedInChroma: false,
      save: async () => {
        saved = true;
      }
    };
    DocumentChunk.find = () => ({
      sort: async () => [
        { chunkId: "c0", chunkIndex: 0, content: "Node.js", section: "skills", embedding: [0.1], metadata: {} }
      ]
    });
    aiServiceClient.rehydrateDocument = async () => ({ rehydrated_chunks_count: 1 });

    const okRes = await rehydrateDocumentVectors({ doc, userId: "u1", documentType: "resume" });
    assert.equal(okRes.rehydratedChunksCount, 1);
    assert.equal(doc.indexedInChroma, true);
    assert.equal(saved, true);
  });
});
