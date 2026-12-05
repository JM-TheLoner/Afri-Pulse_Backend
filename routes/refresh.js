const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const { refreshLimiter } = require('../middleware/rateLimiters')
const { refresh } = require('../controllers/authController')

router.post('/', refreshLimiter, asyncHandler(refresh))

module.exports = router
