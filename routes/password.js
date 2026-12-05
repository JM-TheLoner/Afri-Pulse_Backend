const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const validate = require('../middleware/validate')
const verifyJWT = require('../middleware/verifyJWT')
const { forgotIpLimiter, forgotEmailLimiter, resetLimiter, changePasswordLimiter } = require('../middleware/rateLimiters')
const schemas = require('../validation/authSchemas')
const { forgot, reset, change } = require('../controllers/passwordController')

router.post('/forgot', forgotIpLimiter, forgotEmailLimiter, validate(schemas.forgot), asyncHandler(forgot))
router.post('/reset', resetLimiter, validate(schemas.reset), asyncHandler(reset))
router.post('/change', verifyJWT, changePasswordLimiter, validate(schemas.changePassword), asyncHandler(change))

module.exports = router
