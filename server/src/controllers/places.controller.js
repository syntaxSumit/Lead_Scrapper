const mongoose = require('mongoose');
const { discoverLeads, VALID_SOURCES } = require('../services/discovery.service');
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
    } = req.body || {};

    if (sources !== undefined && !Array.isArray(sources)) {
      return res.status(400).json({ error: 'sources must be an array' });
    }
    const selectedSources = Array.isArray(sources) && sources.length > 0 ? sources : ['google_maps'];
    if (selectedSources.some(s => !VALID_SOURCES.includes(s))) {
      return res.status(400).json({ error: 'Invalid discovery platform selected' });
    }

    const redditOnly = selectedSources.every(s => s === 'reddit');
    const parsedLat = lat != null && lat !== '' ? parseFloat(lat) : undefined;
    const parsedLng = lng != null && lng !== '' ? parseFloat(lng) : undefined;
    const hasCoords = Number.isFinite(parsedLat) && Number.isFinite(parsedLng);

    if (!category && !query && !redditOnly)
      return res.status(400).json({ error: 'query or category is required' });
    if (!redditOnly && !String(location || '').trim() && !String(state || '').trim() && !hasCoords)
      return res.status(400).json({ error: 'Please enter a city/area, state/region, or GPS location' });

    const { leads, sourceStats, warnings } = await discoverLeads({
      query,
      location,
      state,
      country,
      lat:    hasCoords ? parsedLat : undefined,
      lng:    hasCoords ? parsedLng : undefined,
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
    const {
      name,
      query,
      location,
      state,
      country,
      lat,
      lng,
      radius,
      limit,
      category,
      onlyNeedWebsite,
      sources,
      niches,
      filters,
    } = req.body || {};
    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Search name is required' });
    }

    const plainFilters = (filters && typeof filters === 'object' && !Array.isArray(filters))
      ? { ...filters }
      : {};
    const parsedLat = lat != null && lat !== '' ? parseFloat(lat) : undefined;
    const parsedLng = lng != null && lng !== '' ? parseFloat(lng) : undefined;
    if (Number.isFinite(parsedLat) && Number.isFinite(parsedLng)) {
      plainFilters.lat = parsedLat;
      plainFilters.lng = parsedLng;
    }

    const doc = await SavedSearch.create({
      name: name.trim().slice(0, 120),
      query,
      location,
      state,
      country: typeof country === 'string' && country.trim() ? country.trim() : undefined,
      radius,
      limit,
      category,
      onlyNeedWebsite,
      sources,
      niches,
      filters: plainFilters,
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
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid saved search ID' });
    }
    const deleted = await SavedSearch.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
    if (!deleted) return res.status(404).json({ error: 'Saved search not found' });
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
      String(state || '').trim()
    );

    if (!hasLocationText && !hasCoords) {
      return res.status(400).json({ error: 'Please enter a city/area, state/region, or GPS location' });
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
