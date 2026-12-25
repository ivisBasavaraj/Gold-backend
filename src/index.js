require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const path = require('path');

const mongoUri = process.env.MONGO_URI;
if (!mongoUri) {
  console.error(
    'MONGO_URI is not set. Create Gold-backend/.env from .env.example and set your MongoDB connection string.'
  );
  process.exit(1);
}

const app = express();

app.use(cors({ origin: '*' }));
app.use(express.json());

const uploadsDirectory = path.resolve(
  process.env.UPLOADS_DIR || path.join(__dirname, '../uploads')
);
require('fs').mkdirSync(uploadsDirectory, { recursive: true });
const staticUploads = express.static(uploadsDirectory);
app.use('/api/v1/uploads', staticUploads);
app.use('/uploads', staticUploads);

// Request logger
app.use((req, _res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.path}`);
  next();
});

// Routes
app.use('/api/v1/auth',              require('./routes/auth'));
app.use('/api/v1/users',             require('./routes/users'));
app.use('/api/v1/karagars',          require('./routes/karagars'));
app.use('/api/v1/jobs',              require('./routes/jobs'));
app.use('/api/v1/treasury',          require('./routes/treasury'));
app.use('/api/v1/material-issuance', require('./routes/material-issuance'));
app.use('/api/v1/material-receipts', require('./routes/material-receipts'));
app.use('/api/v1/ocr',               require('./routes/ocr'));
app.use('/api/v1/advances',          require('./routes/advances'));
app.use('/api/v1/payroll',           require('./routes/payroll'));
app.use('/api/v1/dashboard',         require('./routes/dashboard'));
app.use('/api/v1/reports',           require('./routes/reports'));
app.use('/api/v1/health',            require('./routes/health-telemetry'));

app.get('/api/v1/health', (_req, res) => res.json({ status: 'ok', ts: new Date().toISOString() }));

// 404
app.use((_req, res) => res.status(404).json({ message: 'Route not found' }));

// Global error handler
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(err.status || 500).json({ message: err.message || 'Internal server error' });
});

mongoose
  .connect(mongoUri)
  .then(() => {
    console.log('MongoDB connected');
    app.listen(process.env.PORT || 3000, () =>
      console.log(`GoldCraft backend running on http://localhost:${process.env.PORT || 3000}`)
    );
  })
  .catch((err) => {
    console.error('MongoDB connection error:', err.message);
    process.exit(1);
  });
