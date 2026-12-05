const crypto = require('crypto')
const jwt = require('jsonwebtoken')
const config = require('../config/env')

// How long things last.
const ACCESS_TOKEN_MINUTES = 15
const REFRESH_DAYS = { user: 7, facility: 7, admin: 1 }
const RESET_MINUTES = 10
const ROTATION_GRACE_SECONDS = 10         // an old refresh token still works this long after it was replaced
const MAX_SESSIONS = 10                 // devices one user or facility account can be logged in on
const REFRESH_COOKIE = 'refreshToken'

// A long random string. Used for the refresh token (kept in a cookie) and for password reset links.
const randomToken = () => crypto.randomBytes(48).toString('hex')

// The database stores only a hash of each token, never the token itself, so a leaked database
// cannot be used to log in. SHA-256 is enough here because the tokens are long and random.
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex')

// The access token proves who you are for a short time. It holds only the account id and role.
const signAccessToken = ({ id, role }) =>
    jwt.sign({ id, role }, config.accessTokenSecret, {
        algorithm: 'HS256',
        expiresIn: `${ACCESS_TOKEN_MINUTES}m`,
    })

// Throws if the token is wrong, tampered with or expired.
const verifyAccessToken = (token) =>
    jwt.verify(token, config.accessTokenSecret, { algorithms: ['HS256'] })

const cookieBase = () => ({
    httpOnly: true,                       // JavaScript in the page cannot read it
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: '/',
})

const setRefreshCookie = (res, token, role) =>
    res.cookie(REFRESH_COOKIE, token, { ...cookieBase(), maxAge: REFRESH_DAYS[role] * 24 * 60 * 60 * 1000 })

const clearRefreshCookie = (res) => res.clearCookie(REFRESH_COOKIE, cookieBase())

module.exports = {
    ACCESS_TOKEN_MINUTES, REFRESH_DAYS, RESET_MINUTES, MAX_SESSIONS, ROTATION_GRACE_SECONDS, REFRESH_COOKIE,
    randomToken, hashToken, signAccessToken, verifyAccessToken, setRefreshCookie, clearRefreshCookie,
}
