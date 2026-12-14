const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const { generateOutreach, sanitizeSenderName } = require('../services/outreach.service');
const { externalApiQueue } = require('../middleware/rateLimit');

const LANGS = ['hinglish', 'hindi', 'english'];

async function generate(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid lead ID' });
    }
    const requestedLang = req.body?.language;
    const language = LANGS.includes(requestedLang) ? requestedLang : 'hinglish';

    // BOLA fix: scope to current user
    const lead = await Lead.findOne({ _id: req.params.id, userId: req.user._id });
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const senderName =
      sanitizeSenderName(req.body?.senderName) ||
      sanitizeSenderName(req.user?.senderName) ||
      sanitizeSenderName(req.user?.name);

    const outreach = await externalApiQueue(() =>
      generateOutreach({ lead: lead.toObject(), language, senderName })
    );
    lead.outreach = outreach;
    await lead.save();

    res.json({ outreach });
  } catch (e) { next(e); }
}

module.exports = { generate };
