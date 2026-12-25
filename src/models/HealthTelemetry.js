const mongoose = require('mongoose');

// One document per Pi device: the dashboard needs the newest truthful reading,
// not an unbounded collection of once-per-second sensor samples.
const healthTelemetrySchema = new mongoose.Schema({
  deviceId: { type: String, required: true, unique: true, trim: true, maxlength: 80 },
  bpm: { type: Number, min: 1, max: 300, default: null },
  spo2: { type: Number, min: 0, max: 100, default: null },
  motion: { type: String, required: true, trim: true, maxlength: 40 },
  status: { type: String, required: true, trim: true, maxlength: 100 },
  accelerationG: { type: Number, min: 0, max: 100, default: null },
  red: { type: Number, min: 0, max: 262143, default: null },
  ir: { type: Number, min: 0, max: 262143, default: null },
  observedAt: { type: Date, required: true },
  receivedAt: { type: Date, required: true, default: Date.now },
}, { timestamps: true });

healthTelemetrySchema.index({ receivedAt: -1 });

module.exports = mongoose.model('HealthTelemetry', healthTelemetrySchema);
