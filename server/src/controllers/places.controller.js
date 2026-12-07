const { discoverLeads } = require('../services/discovery.service');
const { startNicheSwarm, getNicheSwarmStatus } = require('../services/nicheSwarm.service');
const SavedSearch = require('../models/SavedSearch');

async function search(req, res, next) {
  try {
    const {
      query,
      location,
      state,
      country,
      lat,
      lng,
      radius,
      category,
      limit = 20,
      onlyNeedWebsite = true,
      sources,
    } = req.body;

    const selectedSources = Array.isArray(sources) && sources.length > 0 ? sources : ['google_maps'];
    const needsLocation = selectedSources.some(s => s !== 'reddit');

    if (!category && !query && !selectedSources.includes('reddit'))
      return res.status(400).json({ error: 'query or category is required' });
    if (needsLocation && !location && !state && !country && (lat == null || lng == null))
      return res.status(400).json({ error: 'Please enter a location, select a country/state, or use GPS' });

    const { leads, sourceStats, warnings } = await discoverLeads({
      query,
      location,
      state,
      country,
      lat:    lat != null ? parseFloat(lat) : undefined,
      lng:    lng != null ? parseFloat(lng) : undefined,
      radius: radius ? parseInt(radius, 10) : undefined,
      category,
      limit:  parseInt(limit, 10) || 20,
      onlyNeedWebsite: onlyNeedWebsite !== false,
      sources: selectedSources,
      userId: req.user._id,
    });

    res.json({ count: leads.length, leads, sourceStats, warnings });
  } catch (e) { next(e); }
}

async function saveSearch(req, res, next) {
  try {
    const { name, query, location, state, country, radius, limit, category, onlyNeedWebsite, sources, niches, filters } = req.body;
    if (!name) return res.status(400).json({ error: 'Search name is required' });
    const doc = await SavedSearch.create({
      name, query, location, state, country, radius, limit, category, onlyNeedWebsite, sources, niches, filters,
      userId: req.user._id,
    });
    res.status(201).json(doc);
  } catch (e) { next(e); }
}

async function getSavedSearches(req, res, next) {
  try {
    const searches = await SavedSearch.find({ userId: req.user._id }).sort('-createdAt').lean();
    res.json(searches);
  } catch (e) { next(e); }
}

async function deleteSavedSearch(req, res, next) {
  try {
    await SavedSearch.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
    res.json({ ok: true });
  } catch (e) { next(e); }
}

async function swarmStart(req, res, next) {
  try {
    const {
      niches,
      location,
      state,
      country,
      lat,
      lng,
      radius,
      perNicheLimit = 10,
      minReviews = 0,
      strictNoWebsite = true,
    } = req.body || {};

    if (!Array.isArray(niches) || niches.length === 0) {
      return res.status(400).json({ error: 'niches must be a non-empty array' });
    }

    const cleanNiches = niches.map(n => String(n || '').trim()).filter(Boolean);
    if (cleanNiches.length === 0) {
      return res.status(400).json({ error: 'At least one non-empty niche is required' });
    }
    if (new Set(cleanNiches.map(n => n.toLowerCase())).size > 10) {
      return res.status(400).json({ error: 'Maximum 10 unique niches allowed per swarm' });
    }

    const parsedLat = lat != null && lat !== '' ? parseFloat(lat) : undefined;
    const parsedLng = lng != null && lng !== '' ? parseFloat(lng) : undefined;
    const hasCoords = Number.isFinite(parsedLat) && Number.isFinite(parsedLng);
    const hasLocationText = Boolean(
      String(location || '').trim() ||
      String(state || '').trim() ||
      String(country || '').trim()
    );

    if (!hasLocationText && !hasCoords) {
      return res.status(400).json({ error: 'Please enter a location, select a country/state, or use GPS' });
    }

    const result = await startNicheSwarm({
      niches: cleanNiches,
      location,
      state,
      country,
      lat: hasCoords ? parsedLat : undefined,
      lng: hasCoords ? parsedLng : undefined,
      radius: radius ? parseInt(radius, 10) : undefined,
      perNicheLimit: parseInt(perNicheLimit, 10) || 10,
      minReviews: minReviews != null ? Math.max(0, parseInt(minReviews, 10) || 0) : 0,
      strictNoWebsite: strictNoWebsite !== false,
      userId: req.user._id,
    });

    res.status(202).json(result);
  } catch (e) {
    if (e.statusCode === 409) {
      return res.status(409).json({ error: e.message });
    }
    if (e.statusCode === 400) {
      return res.status(400).json({ error: e.message });
    }
    next(e);
  }
}

async function swarmStatus(req, res, next) {
  try {
    const status = getNicheSwarmStatus(req.user._id);
    res.json(status);
  } catch (e) {
    next(e);
  }
}

module.exports = {
  search,
  saveSearch,
  getSavedSearches,
  deleteSavedSearch,
  swarmStart,
  swarmStatus,
};
