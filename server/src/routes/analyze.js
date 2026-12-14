const router = require('express').Router();
const { authenticate } = require('../middleware/auth');
const {
  analyze,
  pitch,
  fullAuditStart,
  fullAuditStatus,
  fullAuditStop,
} = require('../controllers/analyze.controller');

router.post('/full-audit/start', authenticate, fullAuditStart);
router.get('/full-audit/status', authenticate, fullAuditStatus);
router.post('/full-audit/stop', authenticate, fullAuditStop);
router.post('/:id', authenticate, analyze);
router.post('/:id/pitch', authenticate, pitch);

module.exports = router;
