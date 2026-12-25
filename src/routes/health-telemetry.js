const crypto = require('crypto');
const router = require('express').Router();
const HealthTelemetry = require('../models/HealthTelemetry');
const { auth, requireRole } = require('../middleware/auth');

const nullableNumber = (value, { min, max }) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`must be a number between ${min} and ${max}`);
  }
  return value;
};

const deviceKeyIsValid = (provided) => {
  const expected = process.env.HEALTH_DEVICE_API_KEY;
  if (!expected || !provided) return false;
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  return expectedBuffer.length === providedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, providedBuffer);
};

// POST /health/readings
// This intentionally uses a device secret rather than a staff JWT. Keep the
// secret only on the Pi and in the backend environment, never in the Flutter app.
router.post('/readings', async (req, res) => {
  if (!process.env.HEALTH_DEVICE_API_KEY) {
    return res.status(503).json({ message: 'Health device ingestion is not configured' });
  }
  if (!deviceKeyIsValid(req.get('X-Device-Key'))) {
    return res.status(401).json({ message: 'Invalid device key' });
  }

  try {
    const body = req.body || {};
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    const motion = typeof body.motion === 'string' ? body.motion.trim() : '';
    const status = typeof body.status === 'string' ? body.status.trim() : '';
    const observedAt = new Date(body.observedAt);

    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(deviceId)) {
      return res.status(400).json({ message: 'deviceId must contain only letters, numbers, dot, underscore, or hyphen' });
    }
    if (!motion || motion.length > 40 || !status || status.length > 100) {
      return res.status(400).json({ message: 'motion and status are required' });
    }
    if (Number.isNaN(observedAt.getTime())) {
      return res.status(400).json({ message: 'observedAt must be an ISO-8601 timestamp' });
    }

    const reading = {
      deviceId,
      bpm: nullableNumber(body.bpm, { min: 1, max: 300 }),
      spo2: nullableNumber(body.spo2, { min: 0, max: 100 }),
      motion,
      status,
      accelerationG: nullableNumber(body.accelerationG, { min: 0, max: 100 }),
      red: nullableNumber(body.red, { min: 0, max: 262143 }),
      ir: nullableNumber(body.ir, { min: 0, max: 262143 }),
      observedAt,
      receivedAt: new Date(),
    };

    const saved = await HealthTelemetry.findOneAndUpdate(
      { deviceId },
      { $set: reading },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
    );
    res.status(200).json({ data: saved });
  } catch (err) {
    res.status(400).json({ message: `Invalid health reading: ${err.message}` });
  }
});

// GET /health/latest?deviceId=pi-health-01
router.get('/latest', auth, requireRole('admin', 'manager'), async (req, res) => {
  try {
    const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : null;
    const query = deviceId ? { deviceId } : {};
    const reading = await HealthTelemetry.findOne(query).sort({ receivedAt: -1 }).lean();
    res.json({ data: reading || null });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
