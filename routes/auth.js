const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const validate = require('../middleware/validate')
const { loginIpLimiter, loginAccountLimiter } = require('../middleware/rateLimiters')
const schemas = require('../validation/authSchemas')
const { login } = require('../controllers/authController')

router.post('/', loginIpLimiter, loginAccountLimiter, validate(schemas.login), asyncHandler(login))

module.exports = router
