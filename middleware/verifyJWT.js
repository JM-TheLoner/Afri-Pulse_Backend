const ROLES = require('../config/roles_list')
const { verifyAccessToken } = require('../utils/tokens')

const validRoles = Object.values(ROLES)

// Lets a request through only if it carries a valid access token:  Authorization: Bearer <token>
// On success, req.auth = { id, role }. The id ALWAYS comes from here, never from the request body.
const verifyJWT = (req, res, next) => {
    const header = req.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Please log in' })
    }
    try {
        const payload = verifyAccessToken(header.slice(7))
        if (typeof payload.id !== 'string' || !validRoles.includes(payload.role)) {
            return res.status(401).json({ error: 'Please log in' })
        }
        req.auth = { id: payload.id, role: payload.role }
        next()
    } catch (err) {
        // Wrong, tampered or expired token. The frontend should try /refresh, then ask to log in.
        return res.status(401).json({ error: 'Session expired' })
    }
}

module.exports = verifyJWT
