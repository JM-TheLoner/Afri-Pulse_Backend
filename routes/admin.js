const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const validate = require('../middleware/validate')
const verifyJWT = require('../middleware/verifyJWT')
const verifyRoles = require('../middleware/verifyRoles')
const ROLES_LIST = require('../config/roles_list')
const { adminWriteLimiter, adminDeleteLimiter } = require('../middleware/rateLimiters')
const adminSchemas = require('../validation/adminSchemas')
const bookingSchemas = require('../validation/bookingSchemas')
const admin = require('../controllers/adminController')

// Admins only. The role comes from the signed login token, never from the request. Admins can manage
// users and facilities but there is no route for managing admins, and admin ids are never found here.
const onlyAdmins = [verifyJWT, verifyRoles(ROLES_LIST.ADMIN)]

// users and facilities
router.get('/users', ...onlyAdmins, validate.query(adminSchemas.listUsers), asyncHandler(admin.listUsers))
router.get('/users/:id', ...onlyAdmins, asyncHandler(admin.getUser))
router.get('/users/:id/stats', ...onlyAdmins, asyncHandler(admin.userStatsFor))
router.patch('/users/:id', ...onlyAdmins, adminWriteLimiter, asyncHandler(admin.updateUser))   // validated by the account's role inside
router.delete('/users/:id', ...onlyAdmins, adminDeleteLimiter, validate(adminSchemas.removeAccount), asyncHandler(admin.removeUser))

// approving facilities
router.post('/facilities/:id/approve', ...onlyAdmins, adminWriteLimiter, asyncHandler(admin.approveFacility))
router.post('/facilities/:id/reject', ...onlyAdmins, adminWriteLimiter, validate(adminSchemas.reject), asyncHandler(admin.rejectFacility))

// bookings
router.get('/bookings', ...onlyAdmins, validate.query(adminSchemas.listBookings), asyncHandler(admin.listBookings))
router.get('/bookings/:reference', ...onlyAdmins, asyncHandler(admin.getBooking))
router.patch('/bookings/:id/status', ...onlyAdmins, adminWriteLimiter, validate(bookingSchemas.setStatus), asyncHandler(admin.setBookingStatus))

module.exports = router
