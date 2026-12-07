const express = require("express");
const { authenticateToken } = require("../middleware/auth.middleware");
const { createDocumentUploadMiddleware } = require("../middleware/upload.middleware");
const {
  extractAndIndexResume,
  getMyResumes,
  getResumeById,
  deleteResume,
  rehydrateResume
} = require("../controllers/resume.controller");

const router = express.Router();

// All resume routes require authentication
router.use(authenticateToken);

const resumeUploadMiddleware = createDocumentUploadMiddleware("resume");

// Upload and extract resume
router.post("/extract", resumeUploadMiddleware, extractAndIndexResume);
router.post("/upload", resumeUploadMiddleware, extractAndIndexResume);

// Retrieve resumes
router.get("/my", getMyResumes);
router.get("/:documentId", getResumeById);

// Rehydrate resume in ChromaDB
router.post("/:documentId/rehydrate", rehydrateResume);

// Delete resume
router.delete("/:documentId", deleteResume);

module.exports = router;
