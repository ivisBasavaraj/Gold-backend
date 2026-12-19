const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const MaterialReceipt = require('../models/MaterialReceipt');
const Job = require('../models/Job');
const Karagar = require('../models/Karagar');
const { Treasury, TreasuryTx } = require('../models/Treasury');
const { auth, requireRole } = require('../middleware/auth');
const { createOcrEvidenceUpload } = require('../middleware/ocr-evidence-upload');

const ocrEvidenceUpload = createOcrEvidenceUpload('receipt-scale');

// GET /material-receipts/my — karagar sees only their own records (karagarId from token)
router.get('/my', auth, async (req, res) => {
  try {
    if (!req.user.karagarId) {
      return res.status(403).json({ message: 'No karagar profile linked to this account' });
    }
    const filter = { karagarId: req.user.karagarId };
    if (req.query.jobId) filter.jobId = req.query.jobId;
    const limit = parseInt(req.query.limit) || 100;
    const items = await MaterialReceipt.find(filter).sort({ createdAt: -1 }).limit(limit);
    res.json({ data: { items, total: items.length } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /material-receipts
router.get('/', auth, async (req, res) => {
  try {
    const filter = {};
    if (req.query.jobId) filter.jobId = req.query.jobId;
    const limit = parseInt(req.query.limit) || 20;
    const items = await MaterialReceipt.find(filter).sort({ createdAt: -1 }).limit(limit);
    res.json({ data: { items, total: items.length } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /material-receipts
router.post(
  '/',
  auth,
  requireRole('admin', 'manager'),
  ocrEvidenceUpload.single('ocrImage'),
  async (req, res) => {
    try {
      const physicalWeightMg = Number(req.body.physicalWeightMg);
      const physicalGrams = physicalWeightMg / 1000;
      const ocrReadingGrams = Number(req.body.ocrReadingGrams);
      const ocrConfidence =
        req.body.ocrConfidence == null ? null : Number(req.body.ocrConfidence);

      if (!Number.isFinite(physicalWeightMg) || physicalWeightMg <= 0) {
        return res.status(400).json({ message: 'A valid physicalWeightMg is required' });
      }
      if (!Number.isFinite(ocrReadingGrams) || ocrReadingGrams <= 0) {
        return res.status(400).json({ message: 'A valid OCR scale reading is required' });
      }
      if (
        ocrConfidence !== null &&
        (!Number.isFinite(ocrConfidence) || ocrConfidence < 0 || ocrConfidence > 1)
      ) {
        return res.status(400).json({ message: 'ocrConfidence must be between 0 and 1' });
      }
      if (!req.file) {
        return res.status(400).json({ message: 'OCR evidence image is required' });
      }

      const job = await Job.findById(req.body.jobId);
      if (!job) return res.status(404).json({ message: 'Job not found' });

      const evidenceCapturedAt = new Date();
      const receipt = await MaterialReceipt.create({
        transactionId: `REC-${uuidv4().slice(0, 8).toUpperCase()}`,
        jobId: job._id,
        karagarId: job.karagarId,
        karagarName: job.karagarName,
        receiptType: req.body.receiptType || 'finished',
        physicalWeightGrams: physicalGrams,
        notes: req.body.notes,
        ocrReadingGrams,
        ocrConfidence,
        ocrImageUrl: `/uploads/ocr/${req.file.filename}`,
        ocrCapturedAt: evidenceCapturedAt,
      });

      const updatedJob = await Job.findByIdAndUpdate(
        job._id,
        { $inc: { returnedWeightGrams: physicalGrams } },
        { new: true }
      );

      if (updatedJob.returnedWeightGrams >= updatedJob.issuedWeightGrams) {
        await Job.findByIdAndUpdate(job._id, { status: 'qualityCheck' });
        await Karagar.findByIdAndUpdate(job.karagarId, { $inc: { activeJobCount: -1 } });
      }

      await Karagar.findByIdAndUpdate(job.karagarId, {
        $inc: { totalReturnedGrams: physicalGrams },
      });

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
          amountMg: physicalWeightMg,
          balanceAfterMg: newAvailable * 1000,
        });
      }

      res.status(201).json({ data: receipt });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  },
);

module.exports = router;
