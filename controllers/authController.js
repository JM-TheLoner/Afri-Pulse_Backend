const db = require('../config/dbConn')
const { verifyPassword, DUMMY_HASH } = require('../utils/passwords')
const { findAccountByEmail, publicUser } = require('../utils/accounts')
const { hashToken, signAccessToken, clearRefreshCookie, REFRESH_COOKIE } = require('../utils/tokens')
const { startSession, rotateSession } = require('./sessionHelpers')

// POST /login
const login = async (req, res) => {
    const { email, password } = req.body

    const account = await findAccountByEmail(email)

    // Always do one password check, even when the email does not exist, so a wrong email takes as long as a wrong password. Both get the same answer too.
    const matches = await verifyPassword(password, account ? account.password_hash : DUMMY_HASH)
    if (!account || !matches) {
        return res.status(401).json({ error: 'Incorrect email or password' })
    }

    // the refresh cookie this browser already has (if any) lets a repeat login replace its session
    await startSession(res, account, req.cookies && req.cookies[REFRESH_COOKIE])
    res.json({
        accessToken: signAccessToken(account),
        user: publicUser(account),
    })
}

// POST /refresh
// The browser sends the refresh cookie by itself. Every use swaps it for a NEW refresh token (see rotateSession) and returns a new 15-minute access token. 
// This is how someone stays logged in without keeping a long-lived token where page scripts can read it.
const refresh = async (req, res) => {
    const token = req.cookies && req.cookies[REFRESH_COOKIE]
    if (typeof token !== 'string' || token.length === 0) {
        return res.status(401).json({ error: 'Please log in' })
    }

    const session = await rotateSession(res, token)
    if (!session) {
        clearRefreshCookie(res)
        return res.status(401).json({ error: 'Please log in' })
    }

    res.json({
        accessToken: signAccessToken(session.account),
        user: publicUser(session.account),
    })
}

// POST /logout
// Ends only THIS device's session. Always answers 204 so the frontend can simply clear its state.
const logout = async (req, res) => {
    const token = req.cookies && req.cookies[REFRESH_COOKIE]
    if (typeof token === 'string' && token.length > 0) {
        const hash = hashToken(token)
        // The token may be the current one or the one just replaced (a request that raced a refresh), so both count.
        await db.query('DELETE FROM refresh_tokens WHERE token_hash = $1 OR prev_hash = $1', [hash])
        await db.query(
            `UPDATE admins
                SET refresh_token_hash = NULL, refresh_token_expires = NULL,
                    prev_refresh_token_hash = NULL, refresh_token_rotated_at = NULL
              WHERE refresh_token_hash = $1 OR prev_refresh_token_hash = $1`,
            [hash]
        )
    }
    clearRefreshCookie(res)
    res.sendStatus(204)
}

module.exports = { login, refresh, logout }
