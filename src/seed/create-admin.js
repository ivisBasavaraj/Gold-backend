/**
 * Create Admin User Script
 * Usage: node create-admin.js <username> <password> <name>
 * Example: node create-admin.js admin Admin@123 "Pushpa Admin"
 */

require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const [,, username, password, name] = process.argv;

if (!username || !password || !name) {
  console.error('Usage: node create-admin.js <username> <password> "<name>"');
  console.error('Example: node create-admin.js admin Admin@123 "Pushpa Admin"');
  process.exit(1);
}

async function createAdmin() {
  await mongoose.connect(process.env.MONGO_URI);
  console.log('✅ Connected to MongoDB');

  const User = require('../models/User');

  // Check if username already exists
  const existing = await User.findOne({ username: username.toLowerCase() });
  if (existing) {
    console.error(`❌ User "${username}" already exists (role: ${existing.role})`);
    await mongoose.disconnect();
    process.exit(1);
  }

  const hashed = await bcrypt.hash(password, 10);
  const user = await User.create({
    name,
    username: username.toLowerCase(),
    password: hashed,
    role: 'admin',
  });

  console.log('\n✅ Admin user created successfully!');
  console.log('─────────────────────────────────');
  console.log(`  Name     : ${user.name}`);
  console.log(`  Username : ${user.username}`);
  console.log(`  Role     : ${user.role}`);
  console.log(`  ID       : ${user._id}`);
  console.log('─────────────────────────────────');

  await mongoose.disconnect();
}

createAdmin().catch((err) => {
  console.error('❌ Error:', err.message);
  process.exit(1);
});
