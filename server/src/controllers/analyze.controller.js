const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const { generatePitchPlaybook } = require('../services/pitch.service');
const { sanitizeSenderName } = require('../services/outreach.service');
const {
  auditAndPitchLead,
  startFullAudit,
  getFullAuditStatus,
  stopFullAudit,
} = require('../services/fullAudit.service');
const { externalApiQueue } = require('../middleware/rateLimit');

const LANGS = ['hinglish', 'hindi', 'english'];

function resolveSenderName(req) {
  return (
    sanitizeSenderName(req.body?.senderName) ||
    sanitizeSenderName(req.user?.senderName) ||
    sanitizeSenderName(req.user?.name)
  );
}

async function analyze(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid lead ID' });
    }
    const lead = await Lead.findOne({ _id: req.params.id, userId: req.user._id }).lean();
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const language = LANGS.includes(req.body?.language) ? req.body.language : 'english';
    const includePageSpeed = req.body?.includePageSpeed !== false;

    const result = await auditAndPitchLead({
      lead,
      userId: req.user._id,
      language,
      senderName: resolveSenderName(req),
      includePageSpeed,
    });

    if (!result.lead) return res.status(404).json({ error: 'Lead not found' });
    res.json(result.lead);
  } catch (e) { next(e); }
}

// Regenerate only the playbook (e.g. in another language) without re-running the audit
async function pitch(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid lead ID' });
    }
    const lead = await Lead.findOne({ _id: req.params.id, userId: req.user._id });
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    if (!lead.analysis?.analyzedAt || lead.analysis?.error) {
      return res.status(400).json({ error: 'Run the audit first' });
    }

    const language = LANGS.includes(req.body?.language) ? req.body.language : 'english';
    const senderName = resolveSenderName(req);

    lead.pitchPlaybook = await externalApiQueue(() =>
      generatePitchPlaybook({ lead: lead.toObject(), language, senderName })
    );
    await lead.save();
    res.json(lead);
  } catch (e) { next(e); }
}

async function fullAuditStart(req, res, next) {
  try {
    const {
      language = 'english',
      skipAudited = true,
      includePageSpeed = false,
      leadIds,
    } = req.body || {};

    const result = await startFullAudit({
      userId: req.user._id,
      language,
      skipAudited,
      includePageSpeed,
      leadIds,
      senderName: resolveSenderName(req),
    });

    res.status(202).json(result);
  } catch (e) {
    if (e.statusCode === 409 || e.statusCode === 400) {
      return res.status(e.statusCode).json({ error: e.message });
    }
    next(e);
  }
}

async function fullAuditStatus(req, res, next) {
  try {
    res.json(getFullAuditStatus(req.user._id));
  } catch (e) { next(e); }
}

async function fullAuditStop(req, res, next) {
  try {
    res.json(stopFullAudit(req.user._id));
  } catch (e) { next(e); }
}

module.exports = {
  analyze,
  pitch,
  fullAuditStart,
  fullAuditStatus,
  fullAuditStop,
  auditAndPitchLead,
};
