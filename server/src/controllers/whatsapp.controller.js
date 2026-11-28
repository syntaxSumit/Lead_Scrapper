const wa = require('../services/whatsapp.service');
const queue = require('../services/outreachQueue.service');
const Lead = require('../models/Lead');

async function status(req, res) {
  res.json(wa.getStatus());
}

async function connect(req, res, next) {
  try {
    await wa.startSession();
    // Give Baileys a moment to generate QR
    await new Promise(r => setTimeout(r, 2000));
    res.json(wa.getStatus());
  } catch (e) { next(e); }
}

async function disconnect(req, res, next) {
  try {
    await wa.disconnect();
    res.json({ ok: true, connected: false });
  } catch (e) { next(e); }
}

async function sendSingle(req, res) {
  try {
    const { leadId, phone, message } = req.body;
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: 'Message text is required' });
    }

    let lead = null;
    if (leadId) {
      lead = await Lead.findOne({ _id: leadId, userId: req.user._id });
      if (!lead) return res.status(404).json({ error: 'Lead not found' });
    }

    const targetPhone = phone || lead?.phone;
    if (!targetPhone) return res.status(400).json({ error: 'Phone number is required' });

    const result = await wa.sendMessage(targetPhone, String(message).trim());

    if (lead) {
      lead.pipelineStatus = 'CONTACTED';
      lead.outreach = { ...(lead.outreach || {}), whatsapp: String(message).trim(), generatedAt: new Date() };
      await lead.save();
    }

    res.json({ ok: true, ...result, lead });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}

async function campaignStart(req, res, next) {
  try {
    const { language, delayMin, delayMax, maxCount, targets } = req.body;
    const result = await queue.startCampaign({
      language: language || 'english',
      delayMin: parseInt(delayMin, 10) || 30,
      delayMax: parseInt(delayMax, 10) || 55,
      maxCount: parseInt(maxCount, 10) || 30,
      targets:  targets || ['NO_WEBSITE', 'BROKEN'],
      userId:   req.user._id,
    });
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}

async function campaignStatus(req, res) {
  res.json(queue.getCampaignStatus());
}

async function campaignStop(req, res) {
  const stopped = queue.stopCampaign();
  res.json({ stopped });
}

module.exports = { status, connect, disconnect, sendSingle, campaignStart, campaignStatus, campaignStop };
