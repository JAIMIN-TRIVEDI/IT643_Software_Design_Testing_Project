const mongoose = require("mongoose");
const DocumentChunk = require("../models/DocumentChunk");
const { aiServiceClient } = require("./aiService.client");

/**
 * Resolves the authenticated user ID from req.user as a string, or null.
 */
function getRequestUserId(req) {
  return req.user ? String(req.user._id || req.user.id) : null;
}

/**
 * Builds a MongoDB query matching either custom documentId or MongoDB _id when valid.
 */
function buildDocumentLookupQuery(documentId) {
  return mongoose.Types.ObjectId.isValid(documentId)
    ? { $or: [{ documentId }, { _id: documentId }] }
    : { documentId };
}

/**
 * Finds a user-owned document (Resume or JobDescription) and enforces 404/403 isolation.
 * Returns { doc } on success or { errorStatus, errorMessage } when access should be denied.
 */
async function findOwnedDocument(Model, documentId, userId, notFoundMessage = "Document not found.") {
  const doc = await Model.findOne(buildDocumentLookupQuery(documentId));
  if (!doc) {
    return { errorStatus: 404, errorMessage: notFoundMessage };
  }
  if (String(doc.userId) !== userId) {
    return { errorStatus: 403, errorMessage: "Access denied. You do not own this document." };
  }
  return { doc };
}

/**
 * Durably upserts vector chunks and embeddings into MongoDB DocumentChunk collection.
 */
async function persistDocumentChunks({ userId, documentType, documentId, chunks }) {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return 0;
  }

  const chunkOps = chunks.map((chunk, idx) => {
    const chunkIndex = chunk.chunk_index ?? idx;
    return {
      updateOne: {
        filter: { userId, documentType, documentId, chunkIndex },
        update: {
          $set: {
            userId,
            documentType,
            documentId,
            chunkIndex,
            chunkId: chunk.chunk_id || `${documentType}:${userId}:${documentId}:${chunkIndex}`,
            content: chunk.content,
            section: chunk.section || "general",
            embedding: chunk.embedding || [],
            metadata: chunk.metadata || {}
          }
        },
        upsert: true
      }
    };
  });

  await DocumentChunk.bulkWrite(chunkOps);
  return chunkOps.length;
}

/**
 * Removes a document from MongoDB along with its DocumentChunk rows and ChromaDB vectors.
 */
async function deleteDocumentWithVectors({ Model, doc, userId, documentId }) {
  if (doc.indexedInChroma) {
    try {
      await aiServiceClient.deleteUserDocument({ userId, documentId });
    } catch (chromaErr) {
      console.warn(`[ChromaDB] Vector deletion warning for ${documentId}:`, chromaErr.message);
    }
  }

  await Model.deleteOne({ _id: doc._id });
  await DocumentChunk.deleteMany({ userId, documentId });
}

/**
 * Idempotently rehydrates ChromaDB vectors from stored MongoDB DocumentChunk records.
 */
async function rehydrateDocumentVectors({ doc, userId, documentType, notFoundChunksMessage }) {
  const chunks = await DocumentChunk.find({
    userId,
    documentId: doc.documentId,
    documentType
  }).sort({ chunkIndex: 1 });

  if (!chunks || chunks.length === 0) {
    return {
      errorStatus: 404,
      errorMessage: notFoundChunksMessage || "No stored vector chunks found to rehydrate."
    };
  }

  const rehydrateResult = await aiServiceClient.rehydrateDocument({
    userId,
    documentId: doc.documentId,
    documentType,
    chunks: chunks.map((c) => ({
      chunkId: c.chunkId,
      chunkIndex: c.chunkIndex,
      content: c.content,
      section: c.section,
      embedding: c.embedding,
      metadata: c.metadata
    }))
  });

  doc.indexedInChroma = true;
  await doc.save();

  return {
    rehydratedChunksCount: rehydrateResult.rehydrated_chunks_count || chunks.length
  };
}

module.exports = {
  getRequestUserId,
  buildDocumentLookupQuery,
  findOwnedDocument,
  persistDocumentChunks,
  deleteDocumentWithVectors,
  rehydrateDocumentVectors
};
