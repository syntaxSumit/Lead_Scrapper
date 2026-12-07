const router = require('express').Router();
const { authenticate } = require('../middleware/auth');
const {
  search,
  saveSearch,
  getSavedSearches,
  deleteSavedSearch,
  swarmStart,
  swarmStatus,
} = require('../controllers/places.controller');

router.post('/search',       authenticate, search);
router.post('/swarm/start',  authenticate, swarmStart);
router.get('/swarm/status',  authenticate, swarmStatus);
router.get('/saved',         authenticate, getSavedSearches);
router.post('/saved',        authenticate, saveSearch);
router.delete('/saved/:id',  authenticate, deleteSavedSearch);

module.exports = router;
