const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');

const uploadsDirectory = path.resolve(
  process.env.UPLOADS_DIR || path.join(__dirname, '../../uploads')
);
const ocrUploadDirectory = path.join(uploadsDirectory, 'ocr');
fs.mkdirSync(ocrUploadDirectory, { recursive: true });

function createOcrEvidenceUpload(filenamePrefix) {
  return multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, ocrUploadDirectory),
      filename: (_req, file, cb) => {
        const extension = path.extname(file.originalname || '').toLowerCase() || '.jpg';
        cb(null, `${filenamePrefix}-${Date.now()}-${uuidv4().slice(0, 8)}${extension}`);
      },
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => cb(null, file.mimetype.startsWith('image/')),
  });
}

module.exports = { createOcrEvidenceUpload, uploadsDirectory };
