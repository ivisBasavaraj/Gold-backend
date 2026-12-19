const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const MaterialIssuance = require('../models/MaterialIssuance');
const Job = require('../models/Job');
const Karagar = require('../models/Karagar');
const { Treasury, TreasuryTx } = require('../models/Treasury');
const { auth, requireRole } = require('../middleware/auth');
const { createOcrEvidenceUpload } = require('../middleware/ocr-evidence-upload');
const ocrEvidenceUpload = createOcrEvidenceUpload('scale');

// GET /material-issuance/my — karagar sees only their own records (karagarId from token)
router.get('/my', auth, async (req, res) => {
  try {
    if (!req.user.karagarId) {
      return res.status(403).json({ message: 'No karagar profile linked to this account' });
    }
    const filter = { karagarId: req.user.karagarId };
    if (req.query.jobId) filter.jobId = req.query.jobId;
    const limit = parseInt(req.query.limit) || 100;
    const items = await MaterialIssuance.find(filter).sort({ createdAt: -1 }).limit(limit);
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
    const items = await MaterialIssuance.find(filter).sort({ createdAt: -1 }).limit(limit);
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

module.exports = router;
