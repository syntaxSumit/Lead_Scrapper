const Lead = require('../models/Lead');
const User = require('../models/User');
const whatsappService = require('./whatsapp.service');
const { generateOutreach, sanitizeSenderName } = require('./outreach.service');
const { externalApiQueue } = require('../middleware/rateLimit');

const VALID_TARGETS = ['NO_WEBSITE', 'BROKEN', 'SOCIAL_ONLY', 'HAS_WEBSITE'];
const VALID_LANGS = ['hinglish', 'hindi', 'english'];

// Per-user campaign state keyed by String(userId)
const campaigns = new Map();

function createIdleCampaign() {
  return {
    running: false,
    total: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    current: null,
    logs: [],
    stopRequested: false,
    _sleepTimer: null,
    _sleepResolve: null,
  };
}

function addLog(campaign, userId, msg, type = 'info') {
  campaign.logs.push({ msg, type, ts: new Date().toISOString() });
  if (campaign.logs.length > 50) campaign.logs.shift();
  console.log(`[campaign:${userId}:${type}]`, msg);
}

function interruptibleDelay(campaign, seconds) {
  return new Promise(resolve => {
    campaign._sleepResolve = resolve;
    campaign._sleepTimer = setTimeout(() => {
      campaign._sleepTimer = null;
      campaign._sleepResolve = null;
      resolve();
    }, seconds * 1000);
  });
}

async function startCampaign({
  language = 'english',
  delayMin = 30,
  delayMax = 55,
  maxCount = 30,
  targets = ['NO_WEBSITE', 'BROKEN'],
  senderName = '',
  userId,
}) {
  if (!userId) throw new Error('userId is required');
  const userKey = String(userId);

  const existing = campaigns.get(userKey);
  if (existing?.running) {
    throw new Error('Campaign already running');
  }

  const waStatus = whatsappService.getStatus(userKey);
  if (!waStatus.connected) {
    throw new Error('WhatsApp not connected — scan QR first');
  }

  const safeLang = VALID_LANGS.includes(language) ? language : 'english';
  const safeMin = Math.min(Math.max(15, parseInt(delayMin, 10) || 30), 300);
  const safeMax = Math.min(Math.max(safeMin, parseInt(delayMax, 10) || 55), 600);
  const safeCount = Math.min(Math.max(1, parseInt(maxCount, 10) || 30), 50);
  const safeTargets = Array.isArray(targets)
    ? targets.filter(t => VALID_TARGETS.includes(t))
    : ['NO_WEBSITE', 'BROKEN'];

  if (safeTargets.length === 0) {
    throw new Error('Select at least one valid target website status');
  }

  // Acquire synchronous lock before awaiting DB query to prevent TOCTOU double-start
  const campaign = {
    ...createIdleCampaign(),
    running: true,
  };
  campaigns.set(userKey, campaign);

  let leads;
  let resolvedSender = sanitizeSenderName(senderName);
  try {
    leads = await Lead.find({
      userId,
      websiteStatus: { $in: safeTargets },
      phone: { $ne: null, $exists: true, $nin: ['', null] },
      pipelineStatus: 'NEW',
    })
      .limit(safeCount)
      .lean();

    if (!resolvedSender && typeof User.findById === 'function') {
      try {
        const userDoc = await User.findById(userId).select('name senderName').lean();
        resolvedSender =
          sanitizeSenderName(userDoc?.senderName) ||
          sanitizeSenderName(userDoc?.name);
      } catch (userErr) {
        addLog(campaign, userKey, `Could not load user senderName: ${userErr.message}`, 'warn');
      }
    }
  } catch (err) {
    campaign.running = false;
    throw err;
  }

  if (leads.length === 0) {
    campaign.running = false;
    throw new Error('No eligible leads found (need phone number + NEW status + matching website status)');
  }

  campaign.total = leads.length;
  addLog(campaign, userKey, `Campaign started: ${leads.length} leads, language=${safeLang}, delay=${safeMin}-${safeMax}s`);

  processQueue(campaign, userId, leads, {
    language: safeLang,
    delayMin: safeMin,
    delayMax: safeMax,
    senderName: resolvedSender,
  }).catch(err => {
    addLog(campaign, userKey, `Campaign crashed: ${err.message}`, 'error');
    campaign.running = false;
    campaign.current = null;
  });

  return { total: leads.length };
}

async function processQueue(campaign, userId, leads, { language, delayMin, delayMax, senderName = '' }) {
  const userKey = String(userId);

  for (let i = 0; i < leads.length; i++) {
    if (campaign.stopRequested) {
      addLog(campaign, userKey, 'Campaign stopped by user', 'warn');
      break;
    }

    if (!whatsappService.getStatus(userKey).connected) {
      addLog(campaign, userKey, 'WhatsApp disconnected — pausing campaign', 'error');
      break;
    }

    const lead = leads[i];
    campaign.current = lead.name;

    try {
      addLog(campaign, userKey, `[${i + 1}/${leads.length}] Generating pitch for ${lead.name}...`);
      const outreach = await externalApiQueue(() =>
        generateOutreach({ lead, language, senderName })
      );
      const message = outreach.whatsapp;

      if (!message) {
        addLog(campaign, userKey, `Skipped ${lead.name} — empty AI message`, 'warn');
        campaign.skipped++;
        continue;
      }

      addLog(campaign, userKey, `Sending to ${lead.name} (${lead.phone})...`);
      await whatsappService.sendMessage(userKey, lead.phone, message);

      const stamp = `[Auto-outreach] WhatsApp sent at ${new Date().toLocaleString('en-IN')}`;
      const nextNotes = lead.notes ? `${lead.notes}\n${stamp}` : stamp;

      await Lead.findOneAndUpdate(
        { _id: lead._id, userId },
        {
          pipelineStatus: 'CONTACTED',
          outreach: { ...outreach, language, generatedAt: new Date() },
          notes: nextNotes,
        }
      );

      campaign.sent++;
      addLog(campaign, userKey, `Sent to ${lead.name}`, 'success');

      if (i < leads.length - 1 && !campaign.stopRequested) {
        const waitSec = Math.floor(Math.random() * (delayMax - delayMin + 1)) + delayMin;
        addLog(campaign, userKey, `Waiting ${waitSec}s before next...`);
        await interruptibleDelay(campaign, waitSec);
      }
    } catch (err) {
      campaign.failed++;
      addLog(campaign, userKey, `Failed for ${lead.name}: ${err.message}`, 'error');
    }
  }

  campaign.running = false;
  campaign.current = null;
  addLog(campaign, userKey, `Campaign finished: ${campaign.sent} sent, ${campaign.failed} failed, ${campaign.skipped} skipped`);
}

function getCampaignStatus(userId) {
  if (!userId) return createIdleCampaign();
  const c = campaigns.get(String(userId));
  if (!c) return createIdleCampaign();
  return {
    running: c.running,
    total: c.total,
    sent: c.sent,
    failed: c.failed,
    skipped: c.skipped,
    current: c.current,
    logs: [...c.logs],
    stopRequested: c.stopRequested,
  };
}

function stopCampaign(userId) {
  if (!userId) return false;
  const c = campaigns.get(String(userId));
  if (!c || !c.running) return false;
  c.stopRequested = true;
  if (c._sleepTimer) {
    clearTimeout(c._sleepTimer);
    c._sleepTimer = null;
  }
  if (c._sleepResolve) {
    c._sleepResolve();
    c._sleepResolve = null;
  }
  return true;
}

module.exports = { startCampaign, getCampaignStatus, stopCampaign };
