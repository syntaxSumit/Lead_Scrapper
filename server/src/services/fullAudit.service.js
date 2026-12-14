const mongoose = require('mongoose');
const pLimit = require('p-limit');
const Lead = require('../models/Lead');
const User = require('../models/User');
const { analyzeWebsite } = require('./analyzer.service');
const { computeLeadScore } = require('./scoring.service');
const { generatePitchPlaybook } = require('./pitch.service');
const { sanitizeSenderName } = require('./outreach.service');
const { externalApiQueue } = require('../middleware/rateLimit');

const VALID_LANGS = ['hinglish', 'hindi', 'english'];
const FULL_AUDIT_CONCURRENCY = 2;
const DEFAULT_PACE_MS = 350;

// Per-user full-audit state keyed by String(userId)
const auditStates = new Map();

function createIdleState() {
  return {
    running: false,
    stopRequested: false,
    total: 0,
    completed: 0,
    succeeded: 0,
    pitched: 0,
    skipped: 0,
    failed: 0,
    currentLeadId: null,
    currentLeadName: null,
    language: 'english',
    startedAt: null,
    finishedAt: null,
    error: null,
    logs: [],
  };
}

function snapshotState(state) {
  if (!state) return createIdleState();
  return {
    running: state.running,
    stopRequested: state.stopRequested,
    total: state.total,
    completed: state.completed,
    succeeded: state.succeeded,
    pitched: state.pitched,
    skipped: state.skipped,
    failed: state.failed,
    currentLeadId: state.currentLeadId,
    currentLeadName: state.currentLeadName,
    language: state.language,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    error: state.error,
    logs: state.logs.map(entry => ({ ...entry })),
  };
}

function addLog(state, userKey, msg, type = 'info') {
  state.logs.push({ msg, type, ts: new Date().toISOString() });
  if (state.logs.length > 80) state.logs.shift();
  console.log(`[fullAudit:${userKey}:${type}]`, msg);
}

function createError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function isLeadAuditComplete(lead) {
  return Boolean(
    lead?.analysis?.analyzedAt &&
    !lead?.analysis?.error &&
    lead?.pitchPlaybook?.firstMessage
  );
}

/**
 * Shared single-lead audit + scoring + pitch playbook pipeline.
 * Does NOT wrap analyzeWebsite in externalApiQueue (analyzeWebsite queues leaf I/O internally),
 * preventing p-limit deadlocks.
 */
async function auditAndPitchLead({
  lead,
  userId,
  language = 'english',
  senderName = '',
  includePageSpeed = true,
}) {
  const plainLead = lead?.toObject ? lead.toObject() : { ...lead };
  const safeLang = VALID_LANGS.includes(language) ? language : 'english';
  const cleanSender = sanitizeSenderName(senderName);

  const { extractedEmail, ...analysisData } = await analyzeWebsite(plainLead, {
    includePageSpeed,
  });

  const setPayload = {
    analysis: analysisData,
  };

  if (extractedEmail && !plainLead.email) {
    setPayload.email = extractedEmail;
  }

  const scoredInput = {
    ...plainLead,
    ...(setPayload.email ? { email: setPayload.email } : {}),
    analysis: analysisData,
  };
  const scores = computeLeadScore(scoredInput);
  setPayload.leadScore = scores.leadScore;
  setPayload.scoreLabel = scores.scoreLabel;

  let pitchError = null;
  if (!analysisData.error) {
    try {
      const playbook = await externalApiQueue(() =>
        generatePitchPlaybook({
          lead: scoredInput,
          language: safeLang,
          senderName: cleanSender,
        })
      );
      setPayload.pitchPlaybook = playbook;
    } catch (err) {
      pitchError = err.message || 'Pitch playbook failed';
      console.error('[pitch] playbook failed:', pitchError);
    }
  }

  const targetUserId = userId || plainLead.userId;
  const updatedLead = await Lead.findOneAndUpdate(
    { _id: plainLead._id, userId: targetUserId },
    { $set: setPayload },
    { new: true }
  );

  return {
    lead: updatedLead,
    analysis: analysisData,
    pitchPlaybook: setPayload.pitchPlaybook || null,
    pitchError,
  };
}

async function runFullAuditJob({
  state,
  userId,
  userKey,
  leads,
  senderName,
  includePageSpeed,
  paceMs,
}) {
  const limit = pLimit(FULL_AUDIT_CONCURRENCY);

  try {
    await Promise.allSettled(
      leads.map((lead, idx) =>
        limit(async () => {
          if (state.stopRequested) return;

          if (idx > 0 && paceMs > 0) {
            await new Promise(resolve => setTimeout(resolve, paceMs));
            if (state.stopRequested) return;
          }

          state.currentLeadId = String(lead._id);
          state.currentLeadName = lead.name || 'Unknown Business';
          addLog(state, userKey, `[${idx + 1}/${leads.length}] Auditing ${state.currentLeadName}...`);

          try {
            const result = await auditAndPitchLead({
              lead,
              userId,
              language: state.language,
              senderName,
              includePageSpeed,
            });

            if (!result.lead) {
              state.skipped += 1;
              addLog(state, userKey, `Skipped ${lead.name || lead._id} — lead no longer exists`, 'warn');
            } else if (result.analysis?.error) {
              state.failed += 1;
              addLog(state, userKey, `Audit incomplete for ${lead.name}: ${result.analysis.error}`, 'error');
            } else {
              state.succeeded += 1;
              if (result.pitchPlaybook?.firstMessage) {
                state.pitched += 1;
                addLog(state, userKey, `Audited & pitched ${lead.name}`, 'success');
              } else {
                addLog(
                  state,
                  userKey,
                  `Audited ${lead.name} (pitch unavailable: ${result.pitchError || 'empty'})`,
                  'warn'
                );
              }
            }
          } catch (err) {
            state.failed += 1;
            addLog(state, userKey, `Failed ${lead.name || lead._id}: ${err.message}`, 'error');
          } finally {
            state.completed += 1;
          }
        })
      )
    );
  } catch (err) {
    state.error = err.message || 'Full audit job crashed';
    addLog(state, userKey, `Full audit failed: ${state.error}`, 'error');
  } finally {
    state.running = false;
    state.currentLeadId = null;
    state.currentLeadName = null;
    state.finishedAt = new Date();
    const prefix = state.stopRequested ? 'Full audit stopped' : 'Full audit finished';
    addLog(
      state,
      userKey,
      `${prefix}: ${state.succeeded} audited, ${state.pitched} pitched, ${state.failed} failed, ${state.skipped} skipped`,
      state.stopRequested ? 'warn' : 'info'
    );
  }
}

async function startFullAudit({
  userId,
  language = 'english',
  skipAudited = true,
  includePageSpeed = false,
  leadIds,
  senderName = '',
  paceMs = DEFAULT_PACE_MS,
}) {
  if (!userId) {
    throw createError('userId is required', 400);
  }

  let validLeadIds = null;
  if (leadIds !== undefined && leadIds !== null) {
    if (!Array.isArray(leadIds)) {
      throw createError('leadIds must be an array', 400);
    }
    if (leadIds.length > 0) {
      if (!leadIds.every(id => mongoose.isValidObjectId(id))) {
        throw createError('leadIds must contain valid lead IDs', 400);
      }
      validLeadIds = [...new Set(leadIds.map(String))];
    }
  }

  const userKey = String(userId);
  const existing = auditStates.get(userKey);
  if (existing?.running) {
    throw createError('A full audit is already running for this user', 409);
  }

  const safeLang = VALID_LANGS.includes(language) ? language : 'english';
  const state = {
    ...createIdleState(),
    running: true,
    language: safeLang,
    startedAt: new Date(),
  };
  // Synchronous lock before awaiting DB query to prevent concurrent double-start
  auditStates.set(userKey, state);

  let allLeads;
  let resolvedSender = sanitizeSenderName(senderName);
  try {
    const filter = { userId };
    if (validLeadIds) {
      filter._id = { $in: validLeadIds };
    }
    allLeads = await Lead.find(filter).sort('-leadScore').lean();

    if (!resolvedSender && typeof User.findById === 'function') {
      try {
        const userDoc = await User.findById(userId).select('name senderName').lean();
        resolvedSender =
          sanitizeSenderName(userDoc?.senderName) ||
          sanitizeSenderName(userDoc?.name);
      } catch {
        // Non-fatal; fallback without senderName
      }
    }
  } catch (err) {
    state.running = false;
    state.finishedAt = new Date();
    state.error = err.message;
    throw err;
  }

  const shouldSkipAudited = skipAudited !== false;
  const eligibleLeads = shouldSkipAudited
    ? allLeads.filter(lead => !isLeadAuditComplete(lead))
    : allLeads;
  const skippedCount = allLeads.length - eligibleLeads.length;

  if (eligibleLeads.length === 0) {
    state.running = false;
    state.finishedAt = new Date();
    state.skipped = skippedCount;
    const msg = allLeads.length === 0
      ? 'No leads found to audit'
      : 'All selected leads already have completed audits and pitches';
    throw createError(msg, 400);
  }

  state.total = eligibleLeads.length;
  state.skipped = skippedCount;
  addLog(
    state,
    userKey,
    `Full audit started: ${eligibleLeads.length} lead(s) queued (${skippedCount} skipped), language=${safeLang}`
  );

  void runFullAuditJob({
    state,
    userId,
    userKey,
    leads: eligibleLeads,
    senderName: resolvedSender,
    includePageSpeed: includePageSpeed === true,
    paceMs: Number.isFinite(Number(paceMs)) ? Math.max(0, Number(paceMs)) : DEFAULT_PACE_MS,
  });

  return { started: true, state: snapshotState(state) };
}

function getFullAuditStatus(userId) {
  if (!userId) return createIdleState();
  return snapshotState(auditStates.get(String(userId)));
}

function stopFullAudit(userId) {
  if (!userId) return { stopped: false, state: createIdleState() };
  const userKey = String(userId);
  const state = auditStates.get(userKey);
  if (!state || !state.running) {
    return { stopped: false, state: snapshotState(state) };
  }
  state.stopRequested = true;
  addLog(state, userKey, 'Stop requested — waiting for active lead(s) to finish...', 'warn');
  return { stopped: true, state: snapshotState(state) };
}

module.exports = {
  auditAndPitchLead,
  startFullAudit,
  getFullAuditStatus,
  stopFullAudit,
  isLeadAuditComplete,
};
