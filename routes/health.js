const express = require('express')
const router = express.Router()
const db = require('../config/dbConn')

// GET /health: is the server up, and can it reach the database? Public, shows nothing private.
router.get('/', async (req, res) => {
    try {
        await db.query('SELECT 1')
        res.json({ status: 'ok', database: 'connected' })
    } catch (err) {
        res.status(503).json({ status: 'error', database: 'unreachable' })
    }
})

module.exports = router