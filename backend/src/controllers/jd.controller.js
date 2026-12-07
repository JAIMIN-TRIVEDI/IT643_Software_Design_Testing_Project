const crypto = require("crypto");
const JobDescription = require("../models/JobDescription");
const { aiServiceClient } = require("../services/aiService.client");
const {
  getRequestUserId,
  findOwnedDocument,
  persistDocumentChunks,
  deleteDocumentWithVectors,
  rehydrateDocumentVectors
} = require("../services/document.service");

/**
 * Upload or paste, extract structured data, and index Job Description in ChromaDB.
 * POST /api/jd/extract
 */
exports.extractAndIndexJd = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req);
    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to extract and index job descriptions."
      });
    }

    const fileBuffer = req.file ? req.file.buffer : null;
    const filename = req.file ? req.file.originalname : null;
    const text = req.body.text || req.body.jd_text || null;

    if (!fileBuffer && (!text || !text.trim())) {
      return res.status(400).json({
        success: false,
        error: "Either a PDF file or text content is required for JD extraction."
      });
    }

    const documentId = `jd_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const shouldIndex = req.body.index !== "false" && req.body.index !== false;

    const aiResult = await aiServiceClient.extractJd({
      fileBuffer,
      filename,
      text,
      userId,
      documentId,
      indexDocument: shouldIndex
    });

    if (!aiResult || !aiResult.jd) {
      return res.status(422).json({
        success: false,
        error: "AI service was unable to extract structured data from this job description."
      });
    }

    const parsedJd = aiResult.jd;
    const jobInfo = parsedJd.job_info || {};

    const jdRecord = await JobDescription.create({
      userId,
      documentId,
      title: jobInfo.title || req.body.title || null,
      company: jobInfo.company || req.body.company || null,
      location: jobInfo.location || null,
      rawText: text || null,
      originalFilename: filename || null,
      parsedData: parsedJd,
      indexedInChroma: !!aiResult.indexed,
      chunksCount: aiResult.chunks_count || 0
    });

    await persistDocumentChunks({
      userId,
      documentType: "jd",
      documentId,
      chunks: aiResult.chunks
    });

    res.status(201).json({
      success: true,
      message: "Job description extracted and indexed successfully.",
      jd: jdRecord
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Get all JDs for current user.
 * GET /api/jd/my
 */
exports.getMyJds = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req);
    const jds = await JobDescription.find({ userId }).sort({ createdAt: -1 });

    res.json({
      success: true,
      count: jds.length,
      jds
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Get specific JD by documentId.
 * GET /api/jd/:documentId
 */
exports.getJdById = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req);
    const { doc: jd, errorStatus, errorMessage } = await findOwnedDocument(
      JobDescription,
      req.params.documentId,
      userId,
      "Job description not found."
    );
    if (errorStatus) {
      return res.status(errorStatus).json({ success: false, error: errorMessage });
    }

    res.json({
      success: true,
      jd
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Delete JD from MongoDB and ChromaDB.
 * DELETE /api/jd/:documentId
 */
exports.deleteJd = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req);
    const { doc: jd, errorStatus, errorMessage } = await findOwnedDocument(
      JobDescription,
      req.params.documentId,
      userId,
      "Job description not found."
    );
    if (errorStatus) {
      return res.status(errorStatus).json({ success: false, error: errorMessage });
    }

    await deleteDocumentWithVectors({
      Model: JobDescription,
      doc: jd,
      userId,
      documentId: req.params.documentId
    });

    res.json({
      success: true,
      message: "Job description and associated vector embeddings deleted successfully."
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Idempotently rehydrate JD vector chunks in ChromaDB from MongoDB DocumentChunk collection.
 * POST /api/jd/:documentId/rehydrate
 */
exports.rehydrateJobDescription = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req);
    const { doc: jd, errorStatus, errorMessage } = await findOwnedDocument(
      JobDescription,
      req.params.documentId,
      userId,
      "Job description not found."
    );
    if (errorStatus) {
      return res.status(errorStatus).json({ success: false, error: errorMessage });
    }

    const result = await rehydrateDocumentVectors({
      doc: jd,
      userId,
      documentType: "jd",
      notFoundChunksMessage: "No stored vector chunks found for this job description to rehydrate."
    });
    if (result.errorStatus) {
      return res.status(result.errorStatus).json({ success: false, error: result.errorMessage });
    }

    res.json({
      success: true,
      message: "Job description vector index successfully rehydrated in ChromaDB.",
      rehydratedChunksCount: result.rehydratedChunksCount
    });
  } catch (err) {
    next(err);
  }
};
