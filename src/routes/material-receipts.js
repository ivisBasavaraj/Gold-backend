const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const MaterialReceipt = require('../models/MaterialReceipt');
const Job = require('../models/Job');
const Karagar = require('../models/Karagar');
const { Treasury, TreasuryTx } = require('../models/Treasury');
const { auth, requireRole } = require('../middleware/auth');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const ocrUploadDir = path.join(__dirname, '../../uploads/ocr');
fs.mkdirSync(ocrUploadDir, { recursive: true });
const ocrEvidenceUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, ocrUploadDir),
    filename: (_req, file, cb) => cb(null, `receipt-scale-${Date.now()}-${uuidv4().slice(0, 8)}${path.extname(file.originalname || '') || '.jpg'}`),
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, file.mimetype.startsWith('image/')),
});

async function withJobTitles(items) {
  const jobIds = [...new Set(items.map((item) => item.jobId.toString()))];
  const jobs = await Job.find({ _id: { $in: jobIds } }).select('title').lean();
  const titlesById = new Map(jobs.map((job) => [job._id.toString(), job.title]));
  return items.map((item) => ({
    ...(item.toObject ? item.toObject() : item),
    jobTitle: titlesById.get(item.jobId.toString()) || null,
  }));
}

// GET /material-receipts/my — karagar sees only their own records (karagarId from token)
router.get('/my', auth, async (req, res) => {
  try {
    if (!req.user.karagarId) {
      return res.status(403).json({ message: 'No karagar profile linked to this account' });
    }
    const filter = { karagarId: req.user.karagarId };
    if (req.query.jobId) filter.jobId = req.query.jobId;
    const limit = parseInt(req.query.limit) || 100;
    const records = await MaterialReceipt.find(filter).sort({ createdAt: -1 }).limit(limit);
    const items = await withJobTitles(records);
    res.json({ data: { items, total: items.length } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /material-receipts
router.get('/', auth, async (req, res) => {
  try {
    const filter = {};
    if (req.user.role === 'karagar') {
      if (!req.user.karagarId) return res.status(403).json({ message: 'No karagar profile linked to this account' });
      filter.karagarId = req.user.karagarId;
    }
    if (req.query.jobId) filter.jobId = req.query.jobId;
    const limit = parseInt(req.query.limit) || 20;
    const records = await MaterialReceipt.find(filter).sort({ createdAt: -1 }).limit(limit);
    const items = await withJobTitles(records);
    res.json({ data: { items, total: items.length } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /material-receipts
router.post('/', auth, requireRole('admin', 'manager'), ocrEvidenceUpload.single('ocrImage'), async (req, res) => {
  try {
    const job = await Job.findById(req.body.jobId);
    if (!job) return res.status(404).json({ message: 'Job not found' });

    // New OCR flow only accepts the reading captured from the scale. Keep the
    // legacy fields for old clients that do not yet send an image.
    const ocrGrams = req.body.ocrDetectedWeight == null ? null : Number(req.body.ocrDetectedWeight);
    const physicalGrams = ocrGrams ?? (req.body.physicalWeightMg
      ? Number(req.body.physicalWeightMg) / 1000
      : Number(req.body.physicalWeightGrams));
    if (!Number.isFinite(physicalGrams) || physicalGrams <= 0) {
      return res.status(400).json({ message: 'A valid received gold weight is required' });
    }
    if (ocrGrams != null && !req.file) {
      return res.status(400).json({ message: 'OCR evidence image is required' });
    }

    const receipt = await MaterialReceipt.create({
      transactionId: `REC-${uuidv4().slice(0, 8).toUpperCase()}`,
      jobId: job._id,
      karagarId: job.karagarId,
      karagarName: job.karagarName,
      receiptType: req.body.receiptType || 'finished',
      physicalWeightGrams: physicalGrams,
      notes: req.body.notes,
      ocrDetectedWeight: ocrGrams,
      ocrConfidence: req.body.ocrConfidence == null ? undefined : Number(req.body.ocrConfidence),
      ocrImageUrl: req.file ? `/uploads/ocr/${req.file.filename}` : undefined,
      ocrCapturedAt: req.file ? new Date() : undefined,
    });

    // Update job returned weight
    const updatedJob = await Job.findByIdAndUpdate(
      job._id,
      { $inc: { returnedWeightGrams: physicalGrams } },
      { new: true }
    );

    // Mark job completed if fully returned
    if (updatedJob.returnedWeightGrams >= updatedJob.issuedWeightGrams) {
      await Job.findByIdAndUpdate(job._id, { status: 'qualityCheck' });
      await Karagar.findByIdAndUpdate(job.karagarId, { $inc: { activeJobCount: -1 } });
    }

    // Update karagar totals
    await Karagar.findByIdAndUpdate(job.karagarId, {
      $inc: { totalReturnedGrams: physicalGrams },
    });

    // Update treasury
    const treasury = await Treasury.findOne();
    if (treasury) {
      const newAvailable = treasury.availableGoldGrams + physicalGrams;
      const newReturned = treasury.returnedGoldGrams + physicalGrams;
      await Treasury.findByIdAndUpdate(treasury._id, {
        availableGoldGrams: newAvailable,
        returnedGoldGrams: newReturned,
      });
      await TreasuryTx.create({
        type: 'receipt',
        description: `Gold received from ${job.karagarName} for Job #${job.jobNumber}`,
        amountMg: physicalGrams * 1000,
        balanceAfterMg: newAvailable * 1000,
      });
    }

    res.status(201).json({ data: receipt });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// POST /material-receipts/:id/verify-ocr — Karagar independently verifies a
// receipt's recorded scale weight. Unlike issuance approval, this is the
// transaction verification state used by the receipt history table.
router.post('/:id/verify-ocr', auth, ocrEvidenceUpload.single('karagarOcrImage'), async (req, res) => {
  try {
    const receipt = await MaterialReceipt.findOne({ _id: req.params.id, reversed: false });
    if (!receipt) return res.status(404).json({ message: 'Receipt not found' });
    if (!req.user.karagarId || String(receipt.karagarId) !== String(req.user.karagarId)) {
      return res.status(403).json({ message: 'Only the assigned karagar can verify this receipt' });
    }
    const detected = Number(req.body.karagarOcrGrams);
    if (!Number.isFinite(detected) || detected <= 0 || !req.file) {
      return res.status(400).json({ message: 'A scale reading and evidence image are required' });
    }
    const difference = Math.abs(detected - receipt.physicalWeightGrams);
    const tolerance = 0.5;
    if (difference > tolerance) {
      return res.status(409).json({
        message: `Weight mismatch: recorded ${receipt.physicalWeightGrams}g, you read ${detected}g`,
        data: { recordedWeightGrams: receipt.physicalWeightGrams, karagarOcrGrams: detected, diff: difference, tolerance },
      });
    }
    receipt.karagarVerified = true;
    receipt.karagarOcrGrams = detected;
    receipt.karagarOcrImageUrl = `/uploads/ocr/${req.file.filename}`;
    receipt.karagarOcrCapturedAt = new Date();
    await receipt.save();
    res.json({ data: receipt });
  } catch (err) { res.status(400).json({ message: err.message }); }
});

module.exports = router;
