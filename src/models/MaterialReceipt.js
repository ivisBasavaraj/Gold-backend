const mongoose = require('mongoose');

const receiptSchema = new mongoose.Schema({
  transactionId: { type: String, required: true, unique: true },
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true },
  karagarId: { type: mongoose.Schema.Types.ObjectId, ref: 'Karagar', required: true },
  karagarName: { type: String, required: true },
  receiptType: { type: String, enum: ['finished', 'scrap', 'wastage'], default: 'finished' },
  physicalWeightGrams: { type: Number, required: true },
  reversed: { type: Boolean, default: false },
  notes: String,
  ocrDetectedWeight: { type: Number },
  ocrConfidence: { type: Number },
  ocrImageUrl: { type: String },
  ocrCapturedAt: { type: Date },
  karagarVerified: { type: Boolean, default: false },
  karagarOcrGrams: { type: Number },
  karagarOcrImageUrl: { type: String },
  karagarOcrCapturedAt: { type: Date },
}, { timestamps: true });

module.exports = mongoose.model('MaterialReceipt', receiptSchema);
