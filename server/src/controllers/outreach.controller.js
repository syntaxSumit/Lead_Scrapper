const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const { generateOutreach } = require('../services/outreach.service');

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

    const outreach = await generateOutreach({ lead: lead.toObject(), language });
    lead.outreach = outreach;
    await lead.save();

    res.json({ outreach });
  } catch (e) { next(e); }
}

module.exports = { generate };
