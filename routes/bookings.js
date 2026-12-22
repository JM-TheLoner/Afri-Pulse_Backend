const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const validate = require('../middleware/validate')
const verifyJWT = require('../middleware/verifyJWT')
const verifyRoles = require('../middleware/verifyRoles')
const ROLES_LIST = require('../config/roles_list')
const { bookingCreateLimiter, bookingWriteLimiter } = require('../middleware/rateLimiters')
const schemas = require('../validation/bookingSchemas')
const controller = require('../controllers/bookingController')

const ACCOUNTS = [ROLES_LIST.USER, ROLES_LIST.FACILITY]   // admins do not make or handle bookings here

// Everything needs a login; who you are comes from the token. "/incoming", "/pending-count" and "/people" are listed
// before "/:reference" so they are not mistaken for a booking number.
router.post('/', verifyJWT, verifyRoles(...ACCOUNTS), bookingCreateLimiter, validate(schemas.createBooking), asyncHandler(controller.create))
router.get('/', verifyJWT, verifyRoles(...ACCOUNTS), validate.query(schemas.listQuery), asyncHandler(controller.listMade))
router.get('/incoming', verifyJWT, verifyRoles(ROLES_LIST.FACILITY), validate.query(schemas.listQuery), asyncHandler(controller.listIncoming))
router.get('/pending-count', verifyJWT, verifyRoles(...ACCOUNTS), asyncHandler(controller.pendingCount))
router.get('/people', verifyJWT, verifyRoles(ROLES_LIST.USER), asyncHandler(controller.people))
router.get('/:reference', verifyJWT, verifyRoles(...ACCOUNTS), asyncHandler(controller.getOne))
router.patch('/:id/status', verifyJWT, verifyRoles(...ACCOUNTS), bookingWriteLimiter, validate(schemas.setStatus), asyncHandler(controller.setStatus))

module.exports = router