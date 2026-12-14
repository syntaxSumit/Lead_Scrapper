const mongoose = require('mongoose');
const Lead = require('../models/Lead');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ALLOWED_SORTS = new Set([
  '-leadScore', 'leadScore',
  '-reviewCount', 'reviewCount',
  '-rating', 'rating',
  '-createdAt', 'createdAt',
  'name', '-name',
  'websiteStatus', '-websiteStatus',
  'pipelineStatus', '-pipelineStatus',
]);

// Escape special regex characters to prevent regex injection
function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function getLeads(req, res, next) {
  try {
    const {
      category, websiteStatus, scoreLabel, pipelineStatus,
      minScore, maxScore, minRating, search, source,
      sort = '-leadScore', page = 1, limit = 50,
    } = req.query;

    const filter = { userId: req.user._id };

    if (typeof category === 'string' && category.trim()) {
      filter.category = new RegExp(escapeRegex(category.trim()), 'i');
    }
    if (typeof websiteStatus === 'string' && websiteStatus) filter.websiteStatus = websiteStatus;
    if (typeof scoreLabel === 'string' && scoreLabel) filter.scoreLabel = scoreLabel;
    if (typeof pipelineStatus === 'string' && pipelineStatus) filter.pipelineStatus = pipelineStatus;
    if (typeof source === 'string' && source) filter.source = source;
    if (typeof search === 'string' && search.trim()) {
      const searchRe = new RegExp(escapeRegex(search.trim().slice(0, 120)), 'i');
      filter.$or = [
        { name: searchRe },
        { category: searchRe },
        { address: searchRe },
        { phone: searchRe },
        { email: searchRe },
      ];
    }

    const parsedMinRating = minRating !== undefined ? parseFloat(minRating) : NaN;
    if (Number.isFinite(parsedMinRating)) {
      filter.rating = { $gte: parsedMinRating };
    }

    const parsedMinScore = minScore !== undefined ? parseInt(minScore, 10) : NaN;
    const parsedMaxScore = maxScore !== undefined ? parseInt(maxScore, 10) : NaN;
    if (Number.isFinite(parsedMinScore) || Number.isFinite(parsedMaxScore)) {
      filter.leadScore = {};
      if (Number.isFinite(parsedMinScore)) filter.leadScore.$gte = parsedMinScore;
      if (Number.isFinite(parsedMaxScore)) filter.leadScore.$lte = parsedMaxScore;
    }

    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const lim = Math.min(Math.max(1, parseInt(limit, 10) || 50), 200);
    const skip = (safePage - 1) * lim;
    const safeSort = typeof sort === 'string' && ALLOWED_SORTS.has(sort) ? sort : '-leadScore';

    const [leads, total] = await Promise.all([
      Lead.find(filter).sort(safeSort).skip(skip).limit(lim).lean(),
      Lead.countDocuments(filter),
    ]);

    res.json({ leads, total, page: safePage, pages: Math.max(1, Math.ceil(total / lim)) });
  } catch (e) { next(e); }
}

async function getLead(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid lead ID' });
    }
    const lead = await Lead.findOne({ _id: req.params.id, userId: req.user._id }).lean();
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    res.json(lead);
  } catch (e) { next(e); }
}

async function updateLead(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid lead ID' });
    }

    const { pipelineStatus, notes, followUpDate, email } = req.body || {};
    const update = {};

    if (pipelineStatus !== undefined) {
      if (typeof pipelineStatus !== 'string') return res.status(400).json({ error: 'Invalid pipelineStatus' });
      update.pipelineStatus = pipelineStatus;
    }
    if (notes !== undefined) {
      if (typeof notes !== 'string') return res.status(400).json({ error: 'Invalid notes' });
      update.notes = notes.slice(0, 5000);
    }
    if (followUpDate !== undefined) {
      if (followUpDate === null || followUpDate === '') {
        update.followUpDate = null;
      } else {
        const dt = new Date(followUpDate);
        if (Number.isNaN(dt.getTime())) return res.status(400).json({ error: 'Invalid followUpDate' });
        update.followUpDate = dt;
      }
    }
    if (email !== undefined) {
      if (email === null) {
        update.email = null;
      } else if (typeof email !== 'string') {
        return res.status(400).json({ error: 'Invalid email' });
      } else {
        const cleanEmail = email.trim().toLowerCase();
        if (!cleanEmail) {
          update.email = null;
        } else if (cleanEmail.length > 254 || !EMAIL_RE.test(cleanEmail)) {
          return res.status(400).json({ error: 'Valid email address is required' });
        } else {
          update.email = cleanEmail;
        }
      }
    }

    const lead = await Lead.findOneAndUpdate(
      { _id: req.params.id, userId: req.user._id },
      update,
      { new: true, runValidators: true }
    );
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    res.json(lead);
  } catch (e) { next(e); }
}

async function deleteLead(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid lead ID' });
    }
    const deleted = await Lead.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
    if (!deleted) return res.status(404).json({ error: 'Lead not found' });
    res.json({ ok: true });
  } catch (e) { next(e); }
}

async function deleteAllLeads(req, res, next) {
  try {
    const result = await Lead.deleteMany({ userId: req.user._id });
    res.json({ ok: true, deletedCount: result.deletedCount });
  } catch (e) { next(e); }
}

async function deleteSelectedLeads(req, res, next) {
  try {
    const { ids } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids array is required' });
    }
    if (ids.length > 500 || !ids.every(id => typeof id === 'string' && mongoose.isValidObjectId(id))) {
      return res.status(400).json({ error: 'ids must contain 1 to 500 valid lead IDs' });
    }
    const result = await Lead.deleteMany({ _id: { $in: ids }, userId: req.user._id });
    res.json({ ok: true, deletedCount: result.deletedCount });
  } catch (e) { next(e); }
}

async function getStats(req, res, next) {
  try {
    const userId = req.user._id;
    const [result] = await Lead.aggregate([
      { $match: { userId } },
      {
        $group: {
          _id: null,
          total:       { $sum: 1 },
          noWebsite:   { $sum: { $cond: [{ $eq: ['$websiteStatus', 'NO_WEBSITE'] }, 1, 0] } },
          socialOnly:  { $sum: { $cond: [{ $eq: ['$websiteStatus', 'SOCIAL_ONLY'] }, 1, 0] } },
          broken:      { $sum: { $cond: [{ $eq: ['$websiteStatus', 'BROKEN'] }, 1, 0] } },
          hot:         { $sum: { $cond: [{ $eq: ['$scoreLabel', 'HOT'] }, 1, 0] } },
          contacted:   { $sum: { $cond: [{ $eq: ['$pipelineStatus', 'CONTACTED'] }, 1, 0] } },
          replied:     { $sum: { $cond: [{ $eq: ['$pipelineStatus', 'REPLIED'] }, 1, 0] } },
          won:         { $sum: { $cond: [{ $eq: ['$pipelineStatus', 'WON'] }, 1, 0] } },
        },
      },
    ]);
    res.json(result || { total: 0, noWebsite: 0, socialOnly: 0, broken: 0, hot: 0, contacted: 0, replied: 0, won: 0 });
  } catch (e) { next(e); }
}

module.exports = {
  getLeads,
  getLead,
  updateLead,
  deleteLead,
  deleteAllLeads,
  deleteSelectedLeads,
  getStats,
};
