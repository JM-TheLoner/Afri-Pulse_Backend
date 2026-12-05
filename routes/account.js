const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const validate = require('../middleware/validate')
const verifyJWT = require('../middleware/verifyJWT')
const verifyRoles = require('../middleware/verifyRoles')
const ROLES_LIST = require('../config/roles_list')
const { accountWriteLimiter, deleteAccountLimiter } = require('../middleware/rateLimiters')
const schemas = require('../validation/accountSchemas')
const { getAccount, update, deleteAccount } = require('../controllers/accountController')

// Everything here needs a login. Who you are comes from the token, never from the request.
router.get('/', verifyJWT, asyncHandler(getAccount))
router.patch(
    '/',
    verifyJWT,
    accountWriteLimiter,
    validate.byRole({ user: schemas.updateUser, facility: schemas.updateFacility }),   // admins get 403
    asyncHandler(update)
)

// Users and facilities can delete their own account (it asks for the password). Admins cannot be
// deleted through the website at all.
router.delete(
    '/',
    verifyJWT,
    verifyRoles(ROLES_LIST.USER, ROLES_LIST.FACILITY),
    deleteAccountLimiter,
    validate(schemas.deleteAccount),
    asyncHandler(deleteAccount)
)

module.exports = router
