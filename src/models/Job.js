const mongoose = require('mongoose');

const jobSchema = new mongoose.Schema({
  jobNumber: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  requiredWeightMg: { type: Number, default: 0, min: 0 },
  dueDate: { type: Date, required: true },
  status: {
    type: String,
    enum: ['assigned', 'inProgress', 'qualityCheck', 'completed', 'cancelled'],
    default: 'assigned',
  },
  karagarId: { type: mongoose.Schema.Types.ObjectId, ref: 'Karagar', required: true },
  karagarName: { type: String, required: true },
  issuedWeightGrams: { type: Number, default: 0 },
  returnedWeightGrams: { type: Number, default: 0 },
  meltingRange: { type: String, default: null, trim: true },
  notes: String,
  // OCR verification
  managerOcrGrams: { type: Number },          // OCR reading at time of issuance
  karagarOcrGrams: { type: Number },          // OCR reading when karagar starts job
  karagarOcrImageUrl: { type: String },
  karagarOcrCapturedAt: { type: Date },
  ocrVerified: { type: Boolean, default: false }, // true when both readings match
  ocrToleranceGrams: { type: Number, default: 0.5 }, // allowed mismatch
  isDeleted: { type: Boolean, default: false, index: true },
  deletedAt: { type: Date },
  deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

module.exports = mongoose.model('Job', jobSchema);
