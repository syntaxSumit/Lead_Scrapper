const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const {
  getAuthConfig,
  register,
  login,
  googleLogin,
  me,
  updateProfile,
} = require('../controllers/auth.controller');
const { authenticate } = require('../middleware/auth');

function createAuthRouteLimiter(max, message, skipSuccessfulRequests = true) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: message },
    skipSuccessfulRequests,
  });
}

// Per-route rate limiters so /login, /register, and /google do not share one bucket
const registerLimiter = createAuthRouteLimiter(10, 'Too many registration attempts. Please wait 15 minutes.', false);
const loginLimiter = createAuthRouteLimiter(10, 'Too many login attempts. Please wait 15 minutes.', true);
const googleLimiter = createAuthRouteLimiter(15, 'Too many Google sign-in attempts. Please wait 15 minutes.', true);

router.get('/config',   getAuthConfig);
router.post('/register', registerLimiter, register);
router.post('/login',    loginLimiter, login);
router.post('/google',   googleLimiter, googleLogin);
router.get('/me',        authenticate, me);
router.patch('/me',      authenticate, updateProfile);
router.patch('/profile', authenticate, updateProfile);

module.exports = router;
