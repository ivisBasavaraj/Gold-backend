const mongoose = require('mongoose');

const issuanceSchema = new mongoose.Schema({
  transactionId: { type: String, required: true, unique: true },
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true },
  karagarId: { type: mongoose.Schema.Types.ObjectId, ref: 'Karagar', required: true },
  karagarName: { type: String, required: true },
  physicalWeightGrams: { type: Number, required: true },
  reversed: { type: Boolean, default: false },
  reversedAt: { type: Date },
  reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  reversalReason: { type: String, trim: true },
  notes: String,
  managerOcrGrams: { type: Number },
  ocrConfidence: { type: Number },
  ocrImageUrl: { type: String },
  // Server time at which the supporting scale image was received. This is
  // deliberately server-generated rather than supplied by the device.
  ocrCapturedAt: { type: Date },
  // OCR evidence and the recipient's explicit decision are separate.
  ocrDetectedWeight: { type: Number },
  karagarOcrImageUrl: { type: String },
  karagarOcrCapturedAt: { type: Date },
  ocrMatch: { type: Boolean },
  ocrDifferenceGrams: { type: Number },
  karagarVerified: { type: Boolean, default: false },
  verificationStatus: { type: String, enum: ['Pending', 'Reverification', 'Verified', 'Rejected'], default: 'Pending' },
  verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  verifiedAt: { type: Date },
  verificationHistory: [{
    status: { type: String, enum: ['Pending', 'Reverification', 'Verified', 'Rejected'], required: true },
    ocrDetectedWeight: Number,
    ocrImageUrl: String,
    ocrMatch: Boolean,
    differenceGrams: Number,
    actedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    actedAt: { type: Date, default: Date.now },
    note: String,
  }],
}, { timestamps: true });

module.exports = mongoose.model('MaterialIssuance', issuanceSchema);
