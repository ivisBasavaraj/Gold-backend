const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const MaterialReceipt = require('../models/MaterialReceipt');
const Job = require('../models/Job');
const Karagar = require('../models/Karagar');
const { Treasury, TreasuryTx } = require('../models/Treasury');
const { auth, requireRole } = require('../middleware/auth');
const { createOcrEvidenceUpload } = require('../middleware/ocr-evidence-upload');

const ocrEvidenceUpload = createOcrEvidenceUpload('receipt-scale');
const recipientOcrEvidenceUpload = createOcrEvidenceUpload('recipient-receipt-scale');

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

router.post(
  '/:id/verify-ocr',
  auth,
  requireRole('karagar'),
  recipientOcrEvidenceUpload.single('karagarOcrImage'),
  async (req, res) => {
    try {
      const receipt = await MaterialReceipt.findById(req.params.id);
      if (!receipt) return res.status(404).json({ message: 'Receipt not found' });
      if (receipt.reversed) {
        return res.status(400).json({ message: 'A reversed receipt cannot be verified' });
      }

      const job = await Job.findById(receipt.jobId);
      if (!job) return res.status(404).json({ message: 'Job not found' });
      if (String(job.karagarId) !== String(req.user.karagarId)) {
        return res.status(403).json({ message: 'Only the assigned karagar can verify this receipt' });
      }

      const karagarOcrGrams = Number(req.body.karagarOcrGrams);
      if (!Number.isFinite(karagarOcrGrams) || karagarOcrGrams <= 0) {
        return res.status(400).json({ message: 'karagarOcrGrams required' });
      }
      if (!req.file) {
        return res.status(400).json({ message: 'Karagar OCR evidence image is required' });
      }

      const managerOcrGrams = receipt.physicalWeightGrams;
      const tolerance = job.ocrToleranceGrams ?? 0.5;
      const diff = Math.abs(karagarOcrGrams - managerOcrGrams);
      const verified = diff <= tolerance;
      const updatedReceipt = await MaterialReceipt.findByIdAndUpdate(
        receipt._id,
        {
          $set: {
            karagarVerified: verified,
            karagarOcrGrams,
            karagarOcrImageUrl: `/uploads/ocr/${req.file.filename}`,
            karagarOcrCapturedAt: new Date(),
          },
        },
        { new: true },
      );

      if (!verified) {
        return res.status(409).json({
          message: `Weight mismatch: manager read ${managerOcrGrams}g, you read ${karagarOcrGrams}g (diff ${diff.toFixed(3)}g, tolerance ${tolerance}g)`,
          data: { verified: false, managerOcrGrams, karagarOcrGrams, diff, tolerance },
        });
      }

      return res.json({
        data: { verified: true, managerOcrGrams, karagarOcrGrams, diff, receipt: updatedReceipt },
      });
    } catch (err) {
      return res.status(500).json({ message: err.message });
    }
  },
);

module.exports = router;
