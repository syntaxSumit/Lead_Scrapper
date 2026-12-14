const mongoose = require('mongoose');
const wa = require('../services/whatsapp.service');
const queue = require('../services/outreachQueue.service');
const Lead = require('../models/Lead');

async function status(req, res) {
  res.json(wa.getStatus(req.user._id));
}

async function connect(req, res, next) {
  try {
    await wa.startSession(req.user._id);
    // Give Baileys a moment to generate QR
    await new Promise(r => setTimeout(r, 2000));
    res.json(wa.getStatus(req.user._id));
  } catch (e) { next(e); }
}

async function disconnect(req, res, next) {
  try {
    await wa.disconnect(req.user._id);
    res.json({ ok: true, connected: false });
  } catch (e) { next(e); }
}

async function sendSingle(req, res, next) {
  try {
    const { leadId, phone, message } = req.body || {};
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Message text is required' });
    }
    const trimmedMsg = message.trim();
    if (trimmedMsg.length > 2000) {
      return res.status(400).json({ error: 'Message cannot exceed 2000 characters' });
    }
    if (!leadId || !mongoose.isValidObjectId(leadId)) {
      return res.status(400).json({ error: 'Valid leadId is required' });
    }

    const lead = await Lead.findOne({ _id: leadId, userId: req.user._id });
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const targetPhone = (typeof phone === 'string' && phone.trim()) ? phone.trim() : lead.phone;
    if (!targetPhone) return res.status(400).json({ error: 'Phone number is required' });

    let result;
    try {
      result = await wa.sendMessage(req.user._id, targetPhone, trimmedMsg);
    } catch (sendErr) {
      return res.status(400).json({ error: sendErr.message });
    }

    const existingOutreach = lead.outreach?.toObject ? lead.outreach.toObject() : (lead.outreach || {});
    lead.pipelineStatus = 'CONTACTED';
    lead.outreach = {
      ...existingOutreach,
      whatsapp: trimmedMsg,
      generatedAt: new Date(),
    };
    await lead.save();

    res.json({ ok: true, ...result, lead });
  } catch (e) {
    next(e);
  }
}

async function campaignStart(req, res, next) {
  try {
    const { language, delayMin, delayMax, maxCount, targets } = req.body || {};
    const result = await queue.startCampaign({
      language: language || 'english',
      delayMin,
      delayMax,
      maxCount,
      targets,
      userId: req.user._id,
    });
    res.json(result);
  } catch (e) {
    if (
      e.message?.includes('already running') ||
      e.message?.includes('not connected') ||
      e.message?.includes('No eligible leads') ||
      e.message?.includes('Select at least one')
    ) {
      return res.status(400).json({ error: e.message });
    }
    next(e);
  }
}

async function campaignStatus(req, res) {
  res.json(queue.getCampaignStatus(req.user._id));
}

async function campaignStop(req, res) {
  const stopped = queue.stopCampaign(req.user._id);
  res.json({ stopped });
}

module.exports = { status, connect, disconnect, sendSingle, campaignStart, campaignStatus, campaignStop };
