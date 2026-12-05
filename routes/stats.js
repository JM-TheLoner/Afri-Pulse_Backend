const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const verifyJWT = require('../middleware/verifyJWT')
const { publicStatsLimiter } = require('../middleware/rateLimiters')
const { getStats, getPublicStats } = require('../controllers/statsController')

// Public: a few platform totals for the Home page. No login, no personal data.
// (Listed first so "public" is not mistaken for anything else.)
router.get('/public', publicStatsLimiter, asyncHandler(getPublicStats))

// Any logged-in account: users see their own numbers, facilities their own, admins everything.
router.get('/', verifyJWT, asyncHandler(getStats))

module.exports = router
