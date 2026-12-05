const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const validate = require('../middleware/validate')
const verifyJWT = require('../middleware/verifyJWT')
const schemas = require('../validation/notificationSchemas')
const { list } = require('../controllers/notificationController')

// Any logged-in account (user, facility or admin) sees its own notifications. There is no read flag,
// no unread count and no delete: they all stay, newest first.
router.get('/', verifyJWT, validate.query(schemas.listQuery), asyncHandler(list))

module.exports = router
