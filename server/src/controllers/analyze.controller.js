const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const { analyzeWebsite } = require('../services/analyzer.service');
const { computeLeadScore } = require('../services/scoring.service');
const { generatePitchPlaybook } = require('../services/pitch.service');
const { externalApiQueue } = require('../middleware/rateLimit');

const LANGS = ['hinglish', 'hindi', 'english'];

async function analyze(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid lead ID' });
    }
    const lead = await Lead.findOne({ _id: req.params.id, userId: req.user._id });
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const { extractedEmail, ...analysisData } = await analyzeWebsite(lead.toObject());
    lead.analysis = analysisData;
    if (extractedEmail && !lead.email) {
      lead.email = extractedEmail;
    }

    // Re-score now that we have site quality data
    const scores = computeLeadScore({ ...lead.toObject(), analysis: analysisData });
    lead.leadScore  = scores.leadScore;
    lead.scoreLabel = scores.scoreLabel;

    // Pitch playbook from the finished audit. A failure here never loses the audit itself.
    if (!analysisData.error) {
      const language = LANGS.includes(req.body?.language) ? req.body.language : 'english';
      try {
        lead.pitchPlaybook = await externalApiQueue(() => generatePitchPlaybook({ lead: { ...lead.toObject(), analysis: analysisData }, language }));
      } catch (e) {
        console.error('[pitch] playbook failed:', e.message);
      }
    }

    await lead.save();
    res.json(lead);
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
    if (!lead.analysis || lead.analysis.error) return res.status(400).json({ error: 'Run the audit first' });

    const language = LANGS.includes(req.body?.language) ? req.body.language : 'english';
    lead.pitchPlaybook = await externalApiQueue(() => generatePitchPlaybook({ lead: lead.toObject(), language }));
    await lead.save();
    res.json(lead);
  } catch (e) { next(e); }
}

module.exports = { analyze, pitch };
