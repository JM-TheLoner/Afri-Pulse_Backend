const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const validate = require('../middleware/validate')
const { registerLimiter } = require('../middleware/rateLimiters')
const schemas = require('../validation/authSchemas')
const { registerUser, registerFacility } = require('../controllers/registerController')

router.post('/user', registerLimiter, validate(schemas.registerUser), asyncHandler(registerUser))
router.post('/facility', registerLimiter, validate(schemas.registerFacility), asyncHandler(registerFacility))

module.exports = router
