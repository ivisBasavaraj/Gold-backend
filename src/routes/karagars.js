const router = require('express').Router();
const Karagar = require('../models/Karagar');
const User = require('../models/User');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const { auth, requireRole } = require('../middleware/auth');

const uploadDir = path.join(__dirname, '../../uploads/karagars');
fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
      cb(null, `karagar-${Date.now()}-${uuidv4().slice(0, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.fieldname === 'avatar' && !file.mimetype.startsWith('image/')) {
      cb(new Error('Profile photo must be an image.'));
      return;
    }
    const allowed = ['image/jpeg', 'image/png', 'image/jpg', 'image/webp', 'application/pdf', 'application/octet-stream'];
    if (allowed.includes(file.mimetype) || file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error(`Invalid file type: ${file.mimetype}. Only images and PDFs are allowed.`));
    }
  },
});

async function removeUploadedFiles(req) {
  const files = Object.values(req.files || {}).flat();
  await Promise.all(files.map((file) => fs.promises.unlink(file.path).catch(() => {})));
}

async function respondAfterCleanup(req, res, status, message) {
  await removeUploadedFiles(req);
  return res.status(status).json({ message });
}

async function generateEmployeeCode() {
  const count = await Karagar.countDocuments();
  let code = `GC-${String(count + 1).padStart(3, '0')}`;
  while (await Karagar.findOne({ employeeCode: code })) {
    const n = parseInt(code.split('-')[1], 10) + 1;
    code = `GC-${String(n).padStart(3, '0')}`;
  }
  return code;
}

// GET /karagars
router.get('/', auth, async (req, res) => {
  try {
    const filter = {};
    if (req.query.isActive !== undefined) filter.isActive = req.query.isActive === 'true';
    if (req.query.search) filter.name = { $regex: req.query.search, $options: 'i' };

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 100;
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      Karagar.find(filter).sort({ name: 1 }).skip(skip).limit(limit),
      Karagar.countDocuments(filter),
    ]);
    res.json({ data: { items, total, page, limit } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /karagars/:id
router.get('/:id', auth, async (req, res) => {
  try {
    const k = await Karagar.findById(req.params.id);
    if (!k) return res.status(404).json({ message: 'Karagar not found' });
    res.json({ data: k });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /karagars
router.post(
  '/',
  auth,
  requireRole('admin', 'manager'),
  (req, res, next) => upload.fields([
    { name: 'govtIdDocument', maxCount: 1 },
    { name: 'avatar', maxCount: 1 },
  ])(req, res, async (err) => {
    if (err) {
      await removeUploadedFiles(req);
      return res.status(400).json({ message: err.message });
    }
    next();
  }),
  async (req, res) => {
    try {
      const { name, specialization, phone, username, password } = req.body;
      if (!name || !specialization || !username || !password)
        return respondAfterCleanup(
          req,
          res,
          400,
          'name, specialization, username and password are required',
        );
      if (!username.trim())
        return respondAfterCleanup(req, res, 400, 'Username is required');
      if (username.trim().includes(' '))
        return respondAfterCleanup(req, res, 400, 'Username cannot contain spaces');
      if (password.length < 6)
        return respondAfterCleanup(
          req,
          res,
          400,
          'Password must be at least 6 characters',
        );

      const normalizedUsername = username.trim().toLowerCase();
      const usernameTaken = await User.exists({ username: normalizedUsername });
      if (usernameTaken)
        return respondAfterCleanup(req, res, 409, 'Username already taken');

      const govtIdDocument = req.files?.govtIdDocument?.[0];
      const avatar = req.files?.avatar?.[0];
      if (!govtIdDocument)
        return respondAfterCleanup(
          req,
          res,
          400,
          'Government ID document is required',
        );

      const employeeCode = await generateEmployeeCode();

      const avatarUrl = avatar ? `/uploads/karagars/${avatar.filename}` : undefined;
      const karagar = await Karagar.create({
        name,
        employeeCode,
        specialization,
        phone,
        govtIdDocumentUrl: `/uploads/karagars/${govtIdDocument.filename}`,
        ...(avatarUrl && { avatarUrl }),
      });

      try {
        await User.create({
          name,
          username: normalizedUsername,
          password,
          role: 'karagar',
          employeeCode,
          karagarId: karagar._id,
          ...(avatarUrl && { avatarUrl }),
        });
      } catch (error) {
        await Karagar.findByIdAndDelete(karagar._id);
        if (error?.code === 11000) {
          error.status = 409;
          error.message = 'Username already taken';
        }
        throw error;
      }
      res.status(201).json({ data: karagar });
    } catch (err) {
      await removeUploadedFiles(req);
      res.status(err.status || 400).json({ message: err.message });
    }
  },
);

// PATCH /karagars/:id
router.patch('/:id', auth, requireRole('admin', 'manager'), async (req, res) => {
  try {
    const allowed = ['name', 'specialization', 'phone', 'avatarUrl', 'isActive'];
    const update = {};
    allowed.forEach(f => { if (req.body[f] !== undefined) update[f] = req.body[f]; });

    const k = await Karagar.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
    if (!k) return res.status(404).json({ message: 'Karagar not found' });
    res.json({ data: k });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// DELETE /karagars/:id — soft delete (deactivate)
router.delete('/:id', auth, requireRole('admin', 'manager'), async (req, res) => {
  try {
    const k = await Karagar.findByIdAndUpdate(req.params.id, { isActive: false }, { new: true });
    if (!k) return res.status(404).json({ message: 'Karagar not found' });
    res.json({ data: k, message: 'Karagar deactivated' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
