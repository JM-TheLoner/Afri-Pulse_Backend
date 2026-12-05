const express = require('express')
const router = express.Router()
const asyncHandler = require('../utils/asyncHandler')
const { logout } = require('../controllers/authController')

router.post('/', asyncHandler(logout))

module.exports = router
