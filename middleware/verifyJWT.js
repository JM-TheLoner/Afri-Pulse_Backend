const ROLES = require('../config/roles_list')
const db = require('../config/dbConn')
const { verifyAccessToken } = require('../utils/tokens')

const validRoles = Object.values(ROLES)

// Lets a request through only if it carries a valid access token:  Authorization: Bearer <token> On success, req.auth = { id, role }. The id ALWAYS comes from here, never from the request body.
// Besides the token's own checks, users and facilities get one small database lookup that makes sure the password has not been changed (or reset) since the token was issued.
// A token issued before password_changed_at is dead: the password was changed, so every older login must start again.
// The same lookup also stops tokens of an account that no longer exists.
const verifyJWT = async (req, res, next) => {
    const header = req.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Please log in' })
    }

    let payload
    try {
        payload = verifyAccessToken(header.slice(7))
    } catch (err) {
        // Wrong, tampered or expired token. The frontend should try /refresh, then ask to log in.
        return res.status(401).json({ error: 'Session expired' })
    }
    if (typeof payload.id !== 'string' || !validRoles.includes(payload.role) || typeof payload.iat !== 'number') {
        return res.status(401).json({ error: 'Please log in' })
    }

    // Admins are skipped: only one admin session exists at a time, and changing an admin's password already clears it.
    if (payload.role !== ROLES.ADMIN) {
        try {
            const found = await db.query(
                'SELECT floor(extract(epoch FROM password_changed_at))::bigint AS changed FROM users WHERE id = $1',
                [payload.id]
            )
            const row = found.rows[0]
            if (!row) return res.status(401).json({ error: 'Please log in' })

            // it is in whole seconds, so the change time is compared in whole seconds too. A token made in the same second as the change counts as new (the fresh one /password/change hands out).
            // An account that never changed its password has no time, and no limit.
            if (row.changed !== null && payload.iat < Number(row.changed)) {
                return res.status(401).json({ error: 'Session expired' })
            }
        } catch (err) {
            return next(err)
        }
    }

    req.auth = { id: payload.id, role: payload.role }
    next()
}

module.exports = verifyJWT