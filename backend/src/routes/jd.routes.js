const express = require("express");
const { authenticateToken } = require("../middleware/auth.middleware");
const { createDocumentUploadMiddleware } = require("../middleware/upload.middleware");
const {
  extractAndIndexJd,
  getMyJds,
  getJdById,
  deleteJd,
  rehydrateJobDescription
} = require("../controllers/jd.controller");

const router = express.Router();

// All JD routes require authentication
router.use(authenticateToken);

const jdUploadMiddleware = createDocumentUploadMiddleware("jd");

// Upload PDF or submit text for JD extraction
router.post("/extract", jdUploadMiddleware, extractAndIndexJd);
router.post("/upload", jdUploadMiddleware, extractAndIndexJd);

// Retrieve JDs
router.get("/my", getMyJds);
router.get("/:documentId", getJdById);

// Rehydrate JD in ChromaDB
router.post("/:documentId/rehydrate", rehydrateJobDescription);

// Delete JD
router.delete("/:documentId", deleteJd);

module.exports = router;
