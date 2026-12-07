const multer = require("multer");

// Memory storage keeps uploaded PDF buffer in memory for direct forwarding to FastAPI
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const isPdf =
    file.mimetype === "application/pdf" ||
    file.mimetype === "application/x-pdf" ||
    file.mimetype === "application/octet-stream" ||
    (file.originalname && file.originalname.toLowerCase().endsWith(".pdf"));

  if (isPdf) {
    cb(null, true);
  } else {
    const error = new Error("Invalid file type. Only PDF documents (.pdf) are supported.");
    error.statusCode = 400;
    cb(error, false);
  }
};

const uploadPdf = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB limit
  }
});

/**
 * Builds upload middleware that accepts a PDF under either the canonical
 * 'file' field or a resource-specific alias field (e.g. 'resume' or 'jd').
 */
function createDocumentUploadMiddleware(altFieldName) {
  const fields = [{ name: "file", maxCount: 1 }];
  if (altFieldName && altFieldName !== "file") {
    fields.push({ name: altFieldName, maxCount: 1 });
  }

  return (req, res, next) => {
    uploadPdf.fields(fields)(req, res, (err) => {
      if (err) return next(err);
      if (!req.file && req.files) {
        req.file = req.files.file?.[0] || (altFieldName ? req.files[altFieldName]?.[0] : null) || null;
      }
      return next();
    });
  };
}

module.exports = {
  uploadPdf,
  createDocumentUploadMiddleware
};
