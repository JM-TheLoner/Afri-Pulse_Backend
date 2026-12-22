const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const validate = require('../middleware/validate')
const { searchLimiter } = require('../middleware/rateLimiters')
const schemas = require('../validation/searchSchemas')
const { locations, list, getOne, match } = require('../controllers/facilityController')

// Public: no login needed. Only approved facilities ever appear.
// "/locations" and "/match" are listed before "/:id" so they are not mistaken for an id.
router.get('/locations', searchLimiter, asyncHandler(locations))
router.post('/match', searchLimiter, validate(schemas.matchBody), asyncHandler(match))
router.get('/', searchLimiter, validate.query(schemas.listQuery), asyncHandler(list))
router.get('/:id', searchLimiter, validate.query(schemas.oneQuery), asyncHandler(getOne))

module.exports = router