const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  name:                { type: String, required: true, trim: true, maxlength: 80 },
  email:               { type: String, required: true, unique: true, lowercase: true, trim: true },
  password:            { type: String, required: function () { return this.authProvider === 'local'; } },
  googleId:            { type: String, unique: true, sparse: true },
  authProvider:        { type: String, enum: ['local', 'google'], default: 'local' },
  avatarUrl:           { type: String, default: '' },
  senderName:          { type: String, trim: true, maxlength: 80, default: '' },
  senderNameConfirmed: { type: Boolean, default: false },
  role:                { type: String, enum: ['admin', 'user'], default: 'user' },
}, { timestamps: true });

userSchema.pre('save', async function (next) {
  if (!this.isModified('password') || !this.password) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

userSchema.methods.comparePassword = async function (candidate) {
  if (!this.password || typeof candidate !== 'string') return false;
  return bcrypt.compare(candidate, this.password);
};

userSchema.set('toJSON', {
  transform: (_, obj) => { delete obj.password; return obj; },
});

module.exports = mongoose.model('User', userSchema);
