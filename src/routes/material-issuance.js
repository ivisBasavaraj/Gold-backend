const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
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

const ocrUploadDir = path.join(__dirname, '../../uploads/ocr');
fs.mkdirSync(ocrUploadDir, { recursive: true });
const ocrEvidenceUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, ocrUploadDir),
    filename: (_req, file, cb) => {
      const extension = path.extname(file.originalname || '').toLowerCase() || '.jpg';
      cb(null, `scale-${Date.now()}-${uuidv4().slice(0, 8)}${extension}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, file.mimetype.startsWith('image/')),
});

// GET /material-issuance/my — karagar sees only their own records (karagarId from token)
router.get('/my', auth, async (req, res) => {
  try {
    if (!req.user.karagarId) {
      return res.status(403).json({ message: 'No karagar profile linked to this account' });
    }
    const filter = { karagarId: req.user.karagarId, reversed: { $ne: true } };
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
    const filter = { reversed: { $ne: true } };
    if (req.user.role === 'karagar') {
      if (!req.user.karagarId) return res.status(403).json({ message: 'No karagar profile linked to this account' });
      filter.karagarId = req.user.karagarId;
    }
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
router.post('/', auth, requireRole('admin', 'manager'), ocrEvidenceUpload.single('ocrImage'), async (req, res) => {
  try {
    const job = await Job.findById(req.body.jobId);
    if (!job) return res.status(404).json({ message: 'Job not found' });

    // Issuance weight is exclusively the OCR reading. Never accept a client
    // supplied physical weight, because it could differ from the scale proof.
    const physicalGrams = Number(req.body.managerOcrGrams);
    if (!Number.isFinite(physicalGrams) || physicalGrams <= 0) {
      return res.status(400).json({ message: 'A valid manager OCR scale reading is required' });
    }
    if (!req.file) {
      return res.status(400).json({ message: 'OCR evidence image is required' });
    }

    const evidencePath = req.file ? `/uploads/ocr/${req.file.filename}` : null;
    const issuance = await MaterialIssuance.create({
      transactionId: `ISS-${uuidv4().slice(0, 8).toUpperCase()}`,
      jobId: job._id,
      karagarId: job.karagarId,
      karagarName: job.karagarName,
      physicalWeightGrams: physicalGrams,
      notes: req.body.notes,
      managerOcrGrams: physicalGrams,
      ocrConfidence: req.body.ocrConfidence ?? null,
      ocrImageUrl: evidencePath,
      ocrCapturedAt: new Date(),
    });

    // Store manager OCR reading on the job for karagar verification
    const jobUpdate = {
      $inc: { issuedWeightGrams: physicalGrams },
      // Every new issuance needs a fresh recipient verification before work
      // can start or resume.
      status: 'assigned',
      managerOcrGrams: physicalGrams,
      ocrVerified: false,
    };
    await Job.findByIdAndUpdate(job._id, jobUpdate);

    // Update karagar totals
    await Karagar.findByIdAndUpdate(job.karagarId, {
      $inc: { totalIssuedGrams: physicalGrams },
    });

    // Update treasury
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
});

// DELETE /material-issuance/:issuanceId
// Soft-delete an issuance and reverse its custody/accounting effects.
router.delete('/:issuanceId', auth, requireRole('admin', 'manager'), async (req, res) => {
  try {
    const issuance = await MaterialIssuance.findOne({
      _id: req.params.issuanceId,
      reversed: { $ne: true },
    });
    if (!issuance) return res.status(404).json({ message: 'Issuance not found' });

    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason) return res.status(400).json({ message: 'Deletion reason is required' });

    issuance.reversed = true;
    issuance.reversedAt = new Date();
    issuance.reversedBy = req.user._id;
    issuance.reversalReason = reason;
    issuance.verificationHistory.push({
      status: issuance.verificationStatus,
      ocrDetectedWeight: issuance.ocrDetectedWeight,
      ocrImageUrl: issuance.karagarOcrImageUrl,
      ocrMatch: issuance.ocrMatch,
      differenceGrams: issuance.ocrDifferenceGrams,
      actedBy: req.user._id,
      note: `Issuance deleted: ${reason}`,
    });
    await issuance.save();

    const physicalGrams = issuance.physicalWeightGrams;

    await Promise.all([
      Job.findByIdAndUpdate(issuance.jobId, {
        $inc: { issuedWeightGrams: -physicalGrams },
        status: 'assigned',
      }),
      Karagar.findByIdAndUpdate(issuance.karagarId, {
        $inc: { totalIssuedGrams: -physicalGrams },
      }),
    ]);

    const treasury = await Treasury.findOne();
    if (treasury) {
      const availableGoldGrams = treasury.availableGoldGrams + physicalGrams;
      const issuedGoldGrams = Math.max(0, treasury.issuedGoldGrams - physicalGrams);
      await Treasury.findByIdAndUpdate(treasury._id, {
        availableGoldGrams,
        issuedGoldGrams,
      });
      await TreasuryTx.create({
        type: 'adjustment',
        description: `Issuance ${issuance.transactionId} deleted`,
        note: reason,
        amountMg: physicalGrams * 1000,
        balanceAfterMg: availableGoldGrams * 1000,
        refId: issuance._id.toString(),
        performedBy: req.user.name,
      });
    }

    res.json({
      data: {
        id: issuance._id,
        transactionId: issuance.transactionId,
        reversed: true,
        reversedAt: issuance.reversedAt,
        reversalReason: issuance.reversalReason,
      },
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// POST /material-issuance/:issuanceId/reverify
// Manager requests a fresh Karagar verification for an issued transaction.
router.post('/:issuanceId/reverify', auth, requireRole('admin', 'manager'), async (req, res) => {
  try {
    const issuance = await MaterialIssuance.findOne({
      _id: req.params.issuanceId,
      reversed: false,
    });
    if (!issuance) return res.status(404).json({ message: 'Issuance not found' });

    issuance.verificationStatus = 'Reverification';
    issuance.karagarVerified = false;
    issuance.verifiedBy = undefined;
    issuance.verifiedAt = undefined;
    issuance.verificationHistory.push({
      status: 'Reverification',
      ocrDetectedWeight: issuance.ocrDetectedWeight,
      ocrImageUrl: issuance.karagarOcrImageUrl,
      ocrMatch: issuance.ocrMatch,
      differenceGrams: issuance.ocrDifferenceGrams,
      actedBy: req.user._id,
      note: 'Manager requested re-verification',
    });
    await issuance.save();

    await Job.findByIdAndUpdate(issuance.jobId, {
      status: 'assigned',
      ocrVerified: false,
    });

    res.json({ data: issuance });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// PATCH /material-issuance/:id/manual-verification
// Compatibility route for transaction-table clients. Manual acceptance is an
// explicit Karagar decision and intentionally does not require OCR evidence.
router.patch('/:id/manual-verification', auth, async (req, res) => {
  try {
    const status = req.body.status;
    if (!['Verified', 'Rejected'].includes(status)) {
      return res.status(400).json({ message: 'Status must be Verified or Rejected' });
    }
    const issuance = await MaterialIssuance.findOne({ _id: req.params.id, reversed: false });
    if (!issuance) return res.status(404).json({ message: 'Issuance not found' });
    if (!req.user.karagarId || String(issuance.karagarId) !== String(req.user.karagarId)) {
      return res.status(403).json({ message: 'Only the assigned karagar can manually verify this issuance' });
    }
    issuance.verificationStatus = status;
    issuance.karagarVerified = status === 'Verified';
    issuance.verifiedBy = req.user._id;
    issuance.verifiedAt = new Date();
    issuance.verificationHistory.push({
      status,
      ocrDetectedWeight: issuance.ocrDetectedWeight,
      ocrImageUrl: issuance.karagarOcrImageUrl,
      ocrMatch: issuance.ocrMatch,
      differenceGrams: issuance.ocrDifferenceGrams,
      actedBy: req.user._id,
      note: 'Manual verification',
    });
    await issuance.save();
    res.json({ data: issuance });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

module.exports = router;
