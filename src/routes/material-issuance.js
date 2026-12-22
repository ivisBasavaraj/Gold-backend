const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const MaterialIssuance = require('../models/MaterialIssuance');
const Job = require('../models/Job');
const Karagar = require('../models/Karagar');
const { Treasury, TreasuryTx } = require('../models/Treasury');
const { auth, requireRole } = require('../middleware/auth');

async function withJobTitles(items) {
  const jobIds = [...new Set(items.map((item) => item.jobId.toString()))];
  const jobs = await Job.find({ _id: { $in: jobIds } }).select('title').lean();
  const titlesById = new Map(jobs.map((job) => [job._id.toString(), job.title]));
  return items.map((item) => ({
    ...(item.toObject ? item.toObject() : item),
    jobTitle: titlesById.get(item.jobId.toString()) || null,
  }));
}

const { createOcrEvidenceUpload } = require('../middleware/ocr-evidence-upload');
const ocrEvidenceUpload = createOcrEvidenceUpload('scale');
const recipientOcrEvidenceUpload = createOcrEvidenceUpload('recipient-scale');

// GET /material-issuance/my — karagar sees only their own records (karagarId from token)
router.get('/my', auth, async (req, res) => {
  try {
    if (!req.user.karagarId) {
      return res.status(403).json({ message: 'No karagar profile linked to this account' });
    }
    const filter = { karagarId: req.user.karagarId };
    if (req.query.jobId) filter.jobId = req.query.jobId;
    const limit = parseInt(req.query.limit) || 100;
    const records = await MaterialIssuance.find(filter).sort({ createdAt: -1 }).limit(limit);
    const items = await withJobTitles(records);
    res.json({ data: { items, total: items.length } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /material-issuance
router.get('/', auth, async (req, res) => {
  try {
    const filter = {};
    if (req.query.jobId) filter.jobId = req.query.jobId;
    const limit = parseInt(req.query.limit) || 20;
    const records = await MaterialIssuance.find(filter).sort({ createdAt: -1 }).limit(limit);
    const items = await withJobTitles(records);
    res.json({ data: { items, total: items.length } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /material-issuance
router.post(
  '/',
  auth,
  requireRole('admin', 'manager'),
  ocrEvidenceUpload.single('ocrImage'),
  async (req, res) => {
    try {
      const job = await Job.findById(req.body.jobId);
      if (!job) return res.status(404).json({ message: 'Job not found' });

      const physicalGrams = Number(req.body.managerOcrGrams);
      if (!Number.isFinite(physicalGrams) || physicalGrams <= 0) {
        return res.status(400).json({ message: 'A valid manager OCR scale reading is required' });
      }
      if (!req.file) {
        return res.status(400).json({ message: 'OCR evidence image is required' });
      }

      const evidenceCapturedAt = new Date();
      const issuance = await MaterialIssuance.create({
        transactionId: `ISS-${uuidv4().slice(0, 8).toUpperCase()}`,
        jobId: job._id,
        karagarId: job.karagarId,
        karagarName: job.karagarName,
        physicalWeightGrams: physicalGrams,
        notes: req.body.notes,
        managerOcrGrams: physicalGrams,
        ocrConfidence: req.body.ocrConfidence ?? null,
        ocrImageUrl: `/uploads/ocr/${req.file.filename}`,
        ocrCapturedAt: evidenceCapturedAt,
      });

      const jobUpdate = {
        $inc: { issuedWeightGrams: physicalGrams },
        status: 'assigned',
        managerOcrGrams: physicalGrams,
        ocrVerified: false,
      };
      await Job.findByIdAndUpdate(job._id, jobUpdate);

      await Karagar.findByIdAndUpdate(job.karagarId, {
        $inc: { totalIssuedGrams: physicalGrams },
      });

      const treasury = await Treasury.findOne();
      if (treasury) {
        const newAvailable = treasury.availableGoldGrams - physicalGrams;
        const newIssued = treasury.issuedGoldGrams + physicalGrams;
        await Treasury.findByIdAndUpdate(treasury._id, {
          availableGoldGrams: newAvailable,
          issuedGoldGrams: newIssued,
        });
        await TreasuryTx.create({
          type: 'issuance',
          description: `Gold issued for Job #${job.jobNumber} to ${job.karagarName}`,
          amountMg: -(physicalGrams * 1000),
          balanceAfterMg: newAvailable * 1000,
        });
      }

      res.status(201).json({ data: issuance });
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
      const issuance = await MaterialIssuance.findById(req.params.id);
      if (!issuance) return res.status(404).json({ message: 'Issuance not found' });
      if (issuance.reversed) {
        return res.status(400).json({ message: 'A reversed issuance cannot be verified' });
      }

      const job = await Job.findById(issuance.jobId);
      if (!job) return res.status(404).json({ message: 'Job not found' });
      if (String(job.karagarId) !== String(req.user.karagarId)) {
        return res.status(403).json({ message: 'Only the assigned karagar can verify this issuance' });
      }

      const karagarOcrGrams = Number(req.body.karagarOcrGrams);
      if (!Number.isFinite(karagarOcrGrams) || karagarOcrGrams <= 0) {
        return res.status(400).json({ message: 'karagarOcrGrams required' });
      }
      if (!req.file) {
        return res.status(400).json({ message: 'Karagar OCR evidence image is required' });
      }

      const managerOcrGrams = issuance.managerOcrGrams ?? issuance.physicalWeightGrams;
      const tolerance = job.ocrToleranceGrams ?? 0.5;
      const diff = Math.abs(karagarOcrGrams - managerOcrGrams);
      const verified = diff <= tolerance;
      const updatedIssuance = await MaterialIssuance.findByIdAndUpdate(
        issuance._id,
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
        data: { verified: true, managerOcrGrams, karagarOcrGrams, diff, issuance: updatedIssuance },
      });
    } catch (err) {
      return res.status(500).json({ message: err.message });
    }
  },
);

module.exports = router;
