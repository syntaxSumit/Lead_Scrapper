const { discoverLeads } = require('../services/discovery.service');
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
    const { name, query, location, state, country, radius, limit, category, onlyNeedWebsite, sources, filters } = req.body;
    if (!name) return res.status(400).json({ error: 'Search name is required' });
    const doc = await SavedSearch.create({
      name, query, location, state, country, radius, limit, category, onlyNeedWebsite, sources, filters,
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

module.exports = { search, saveSearch, getSavedSearches, deleteSavedSearch };
