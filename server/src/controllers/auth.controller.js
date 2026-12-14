const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const User = require('../models/User');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function signToken(user) {
  return jwt.sign(
    { id: user._id, email: user.email },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function sanitizeDisplayName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeAvatarUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
      return '';
    }
    return parsed.href;
  } catch {
    return '';
  }
}

function toSafeUser(user) {
  if (!user) return null;
  const obj = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };
  delete obj.password;
  obj.senderName = obj.senderName || '';
  obj.senderNameConfirmed = Boolean(obj.senderNameConfirmed);
  return obj;
}

async function getAuthConfig(_req, res) {
  const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim() || null;
  res.json({ googleClientId });
}

async function register(req, res, next) {
  try {
    const { name, email, password } = req.body || {};
    // HIGH-01: Reject non-string inputs to prevent NoSQL injection
    if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string')
      return res.status(400).json({ error: 'Invalid input types' });

    const cleanName = sanitizeDisplayName(name);
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanName || !cleanEmail || !password)
      return res.status(400).json({ error: 'name, email, and password are required' });
    if (cleanName.length > 80)
      return res.status(400).json({ error: 'Name must be 1 to 80 characters' });
    if (!EMAIL_RE.test(cleanEmail) || cleanEmail.length > 254)
      return res.status(400).json({ error: 'Valid email address is required' });
    if (password.length < 8 || password.length > 128)
      return res.status(400).json({ error: 'Password must be 8 to 128 characters' });

    if (await User.findOne({ email: cleanEmail }))
      return res.status(409).json({ error: 'Email already registered' });

    const user = await User.create({
      name: cleanName,
      email: cleanEmail,
      password,
      authProvider: 'local',
      senderName: cleanName,
      senderNameConfirmed: true,
    });
    res.status(201).json({ token: signToken(user), user: toSafeUser(user) });
  } catch (e) { next(e); }
}

async function login(req, res, next) {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string')
      return res.status(400).json({ error: 'Invalid input types' });

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password)
      return res.status(400).json({ error: 'email and password required' });

    const user = await User.findOne({ email: cleanEmail });
    if (!user || !user.password || !(await user.comparePassword(password)))
      return res.status(401).json({ error: 'Invalid credentials' });

    res.json({ token: signToken(user), user: toSafeUser(user) });
  } catch (e) { next(e); }
}

async function googleLogin(req, res, next) {
  try {
    const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    if (!clientId) {
      return res.status(503).json({
        error: 'Google Sign-In is not configured on the server (missing GOOGLE_CLIENT_ID)',
      });
    }

    const rawToken = typeof req.body?.credential === 'string'
      ? req.body.credential
      : typeof req.body?.idToken === 'string'
        ? req.body.idToken
        : '';
    const idToken = rawToken.trim();
    if (!idToken) {
      return res.status(400).json({ error: 'Google credential token is required' });
    }

    let payload;
    try {
      const client = new OAuth2Client(clientId);
      const ticket = await client.verifyIdToken({ idToken, audience: clientId });
      payload = ticket?.getPayload?.();
    } catch {
      return res.status(401).json({ error: 'Invalid or expired Google credential' });
    }

    const cleanEmail = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!payload || payload.email_verified !== true || !payload.sub || !cleanEmail || !EMAIL_RE.test(cleanEmail)) {
      return res.status(401).json({ error: 'Verified Google email is required' });
    }

    const googleSub = String(payload.sub).trim();
    const avatarUrl = sanitizeAvatarUrl(payload.picture);
    const fallbackName = cleanEmail.split('@')[0].slice(0, 80) || 'User';
    const displayName = (sanitizeDisplayName(payload.name || '') || fallbackName).slice(0, 80);

    let user = await User.findOne({ $or: [{ googleId: googleSub }, { email: cleanEmail }] });
    if (!user) {
      user = await User.create({
        authProvider: 'google',
        googleId: googleSub,
        email: cleanEmail,
        name: displayName,
        avatarUrl,
        senderName: '',
        senderNameConfirmed: false,
      });
    } else {
      let modified = false;
      if (!user.googleId) {
        user.googleId = googleSub;
        modified = true;
      }
      if (!user.avatarUrl && avatarUrl) {
        user.avatarUrl = avatarUrl;
        modified = true;
      }
      if (modified) {
        await user.save();
      }
    }

    res.json({ token: signToken(user), user: toSafeUser(user) });
  } catch (e) { next(e); }
}

async function me(req, res) {
  res.json(toSafeUser(req.user));
}

async function updateProfile(req, res, next) {
  try {
    const { senderName, name } = req.body || {};
    if (senderName !== undefined && typeof senderName !== 'string') {
      return res.status(400).json({ error: 'Invalid senderName' });
    }
    if (name !== undefined && typeof name !== 'string') {
      return res.status(400).json({ error: 'Invalid name' });
    }

    const rawSender = senderName !== undefined ? senderName : name;
    if (typeof rawSender !== 'string') {
      return res.status(400).json({ error: 'senderName is required' });
    }

    const cleanSender = sanitizeDisplayName(rawSender);
    if (!cleanSender || cleanSender.length > 80) {
      return res.status(400).json({ error: 'Sender name must be 1 to 80 characters' });
    }

    const cleanName = name !== undefined ? sanitizeDisplayName(name) : '';
    if (name !== undefined && (!cleanName || cleanName.length > 80)) {
      return res.status(400).json({ error: 'Name must be 1 to 80 characters' });
    }

    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    user.senderName = cleanSender;
    user.senderNameConfirmed = true;
    if (cleanName) {
      user.name = cleanName;
    } else if (!user.name || !String(user.name).trim()) {
      user.name = cleanSender;
    }

    await user.save();
    res.json(toSafeUser(user));
  } catch (e) { next(e); }
}

module.exports = { getAuthConfig, register, login, googleLogin, me, updateProfile };
