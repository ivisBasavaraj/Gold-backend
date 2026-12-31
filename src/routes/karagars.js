const router = require('express').Router();
const Karagar = require('../models/Karagar');
const User = require('../models/User');
const { auth, requireRole } = require('../middleware/auth');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const profileUploadDir = path.join(__dirname, '../../uploads/karagars');
fs.mkdirSync(profileUploadDir, { recursive: true });
const profileUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, profileUploadDir),
    filename: (_req, file, cb) => cb(null, `karagar-${Date.now()}-${uuidv4().slice(0, 8)}${path.extname(file.originalname || '') || '.jpg'}`),
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, file.mimetype.startsWith('image/')),
});

// GET /karagars
router.get('/', auth, async (req, res) => {
  try {
    const filter = {};
    if (req.query.isActive !== undefined) {
      filter.isActive = req.query.isActive === 'true';
    } else {
      filter.isActive = true;
    }
    if (req.query.search) filter.name = { $regex: req.query.search, $options: 'i' };

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 100;
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      Karagar.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(),
      Karagar.countDocuments(filter),
    ]);
    const normalizedItems = items.map((karagar) => ({
      ...karagar,
      isActive: karagar.isActive === true,
    }));
    res.json({ data: { items: normalizedItems, total, page, limit } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /karagars/:id
router.get('/:id', auth, async (req, res) => {
  try {
    const k = await Karagar.findById(req.params.id).lean();
    if (!k) return res.status(404).json({ message: 'Karagar not found' });
    res.json({ data: { ...k, isActive: k.isActive === true } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /karagars
router.post('/', auth, requireRole('admin', 'manager'), profileUpload.fields([
  { name: 'avatar', maxCount: 1 },
  { name: 'govtIdDocument', maxCount: 1 },
]), async (req, res) => {
  try {
    const { name, specialization, phone, username, password } = req.body;
    if (!name || !specialization || !username || !password)
      return res.status(400).json({ message: 'name, specialization, username and password required' });
    if (password.length < 6) return res.status(400).json({ message: 'Password must be at least 6 characters' });

    const usernameExists = await User.findOne({ username: username.toLowerCase() });
    if (usernameExists) return res.status(409).json({ message: 'Username already taken' });

    const lastKaragar = await Karagar.findOne({ employeeCode: /^GC-\d+$/ })
      .sort({ employeeCode: -1 }).select('employeeCode').lean();
    const lastNumber = Number(lastKaragar?.employeeCode?.replace('GC-', '')) || 0;
    const employeeCode = `GC-${String(lastNumber + 1).padStart(3, '0')}`;

    const avatarFile = req.files?.avatar?.[0];
    const govtIdFile = req.files?.govtIdDocument?.[0];
    if (!govtIdFile) {
      return res.status(400).json({ message: 'Government ID document is required' });
    }
    const karagar = await Karagar.create({
      name, employeeCode, specialization, phone,
      isActive: true,
      avatarUrl: avatarFile ? `/uploads/karagars/${avatarFile.filename}` : undefined,
      govtIdDocumentUrl: `/uploads/karagars/${govtIdFile.filename}`,
    });
    await new User({ name, username: username.toLowerCase(), password, role: 'karagar', employeeCode, avatarUrl: karagar.avatarUrl, karagarId: karagar._id }).save();
    res.status(201).json({ data: { ...karagar.toObject(), isActive: true } });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// PATCH /karagars/:id
router.patch('/:id', auth, requireRole('admin', 'manager'), profileUpload.fields([
  { name: 'avatar', maxCount: 1 },
  { name: 'govtIdDocument', maxCount: 1 },
]), async (req, res) => {
  try {
    const allowed = ['name', 'specialization', 'phone', 'isActive'];
    const update = {};
    allowed.forEach((field) => {
      if (req.body[field] !== undefined) update[field] = req.body[field];
    });

    if (update.name !== undefined) update.name = String(update.name).trim();
    if (update.specialization !== undefined) update.specialization = String(update.specialization).trim();
    if (update.phone !== undefined) update.phone = String(update.phone).trim();
    if (update.isActive !== undefined) update.isActive = update.isActive === true || update.isActive === 'true';

    const avatarFile = req.files?.avatar?.[0];
    const govtIdFile = req.files?.govtIdDocument?.[0];
    if (avatarFile) update.avatarUrl = `/uploads/karagars/${avatarFile.filename}`;
    if (govtIdFile) update.govtIdDocumentUrl = `/uploads/karagars/${govtIdFile.filename}`;

    const k = await Karagar.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
    if (!k) return res.status(404).json({ message: 'Karagar not found' });

    const userUpdate = {};
    if (update.name !== undefined) userUpdate.name = k.name;
    if (update.avatarUrl !== undefined) userUpdate.avatarUrl = k.avatarUrl;
    if (update.isActive !== undefined) userUpdate.isActive = k.isActive;
    if (Object.keys(userUpdate).length) {
      await User.updateMany({ karagarId: k._id }, { $set: userUpdate });
    }

    res.json({ data: { ...k.toObject(), isActive: k.isActive === true }, message: 'Karagar updated successfully' });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// DELETE /karagars/:id — soft delete (deactivate)
router.delete('/:id', auth, requireRole('admin', 'manager'), async (req, res) => {
  try {
    const k = await Karagar.findByIdAndUpdate(req.params.id, { isActive: false }, { new: true });
    if (!k) return res.status(404).json({ message: 'Karagar not found' });
    await User.updateMany({ karagarId: k._id }, { $set: { isActive: false } });
    res.json({
      data: { ...k.toObject(), isActive: false },
      message: 'Karagar removed successfully. Historical records were preserved.',
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
