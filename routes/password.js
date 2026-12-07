const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const validate = require('../middleware/validate')
const verifyJWT = require('../middleware/verifyJWT')
const { forgotIpLimiter, forgotEmailLimiter, resetLimiter, changePasswordLimiter } = require('../middleware/rateLimiters')
const schemas = require('../validation/authSchemas')
const { forgot, reset, change } = require('../controllers/passwordController')
// To block admins from changing their password (see the /change route below), uncomment these two lines:
// const verifyRoles = require('../middleware/verifyRoles')
// const ROLES_LIST = require('../config/roles_list')


router.post('/forgot', forgotIpLimiter, forgotEmailLimiter, validate(schemas.forgot), asyncHandler(forgot))
router.post('/reset', resetLimiter, validate(schemas.reset), asyncHandler(reset))
router.post('/change', verifyJWT, changePasswordLimiter, validate(schemas.changePassword), asyncHandler(change))
// To block admins: comment out the line above, uncomment the line below and the two imports at the top.
// router.post('/change', verifyJWT, verifyRoles(ROLES_LIST.USER, ROLES_LIST.FACILITY), changePasswordLimiter, validate(schemas.changePassword), asyncHandler(change))

module.exports = router
