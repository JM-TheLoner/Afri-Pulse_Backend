const db = require('../config/dbConn')
const config = require('../config/env')
const { findAccountByEmail } = require('../utils/accounts')
const { hashPassword, verifyPassword } = require('../utils/passwords')
const { randomToken, hashToken, RESET_MINUTES, clearRefreshCookie, signAccessToken } = require('../utils/tokens')
const { sendPasswordResetEmail } = require('../utils/mailer')
const { endAllSessions, startSession } = require('./sessionHelpers')
const { logEvents } = require('../middleware/logEvents')

// POST /password/forgot
// ALWAYS answers the same thing, whether or not the email exists, so this cannot be used to find
// out who has an account.
const forgot = async (req, res) => {
    const { email } = req.body
    const reply = { message: 'A reset link has been sent to that email. It remains valid for 10 minutes.' }

    const account = await findAccountByEmail(email)
    if (account) {
        const token = randomToken()
        const table = account.role === 'admin' ? 'admins' : 'users'
        // A new request replaces any earlier link (only one can be pending per account).
        // The table name comes from our own code above, never from the request.
        const sql =
            table === 'admins'
                ? `UPDATE admins SET reset_token_hash = $1, reset_token_expires = now() + make_interval(mins => $2) WHERE id = $3`
                : `UPDATE users  SET reset_token_hash = $1, reset_token_expires = now() + make_interval(mins => $2) WHERE id = $3`
        await db.query(sql, [hashToken(token), RESET_MINUTES, account.id])

        const link = `${config.frontendUrl}/reset-password?token=${token}`
        // Not awaited: sending an email is slow, and waiting would make "email exists" take
        // longer than "email does not exist". A failure is logged, not shown.
        sendPasswordResetEmail({ to: account.email, name: account.name, link }).catch((err) =>
            logEvents(`Reset email failed: ${err.name}: ${err.message}`, 'errLog.txt')
        )
    }
    res.json(reply)
}

// POST /password/reset   { token, password }
// The link works once. One UPDATE both checks the link and uses it up, so two people (or two
// clicks) can never both succeed. Setting password_changed_at kills every access token issued
// before now (see verifyJWT), and every refresh token is deleted, so it signs out everywhere.
const reset = async (req, res) => {
    const { token, password } = req.body
    const tokenHash = hashToken(token)
    const passwordHash = await hashPassword(password)

    const done = await db.withTransaction(async (client) => {
        const user = await client.query(
            `UPDATE users
                SET password_hash = $1, password_changed_at = now(),
                    reset_token_hash = NULL, reset_token_expires = NULL
              WHERE reset_token_hash = $2 AND reset_token_expires > now()
          RETURNING id`,
            [passwordHash, tokenHash]
        )
        if (user.rows[0]) {
            await endAllSessions({ id: user.rows[0].id, role: 'user' }, client)
            return true
        }
        // Same for admins. Their sessions are cleared in the same statement.
        const admin = await client.query(
            `UPDATE admins
                SET password_hash = $1,
                    reset_token_hash = NULL, reset_token_expires = NULL,
                    refresh_token_hash = NULL, refresh_token_expires = NULL,
                    prev_refresh_token_hash = NULL, refresh_token_rotated_at = NULL
              WHERE reset_token_hash = $2 AND reset_token_expires > now()
          RETURNING id`,
            [passwordHash, tokenHash]
        )
        return Boolean(admin.rows[0])
    })

    if (!done) return res.status(400).json({ error: 'This reset link is invalid or has expired' })
    clearRefreshCookie(res)
    res.json({ message: 'Password changed. Please log in with your new password.' })
}

// POST /password/change   { currentPassword, newPassword }   (must be logged in)
// Signs out every other device: for users and facilities password_changed_at kills all older access
// tokens, and every refresh token is deleted (an admin's single session is replaced). This device stays signed in because it is given a new refresh cookie and a new
// access token in the reply.
const change = async (req, res) => {
    const { id, role } = req.auth
    const { currentPassword, newPassword } = req.body

    const found =
        role === 'admin'
            ? await db.query('SELECT password_hash, email FROM admins WHERE id = $1', [id])
            : await db.query('SELECT password_hash, email FROM users WHERE id = $1', [id])
    const row = found.rows[0]
    if (!row) return res.status(401).json({ error: 'Please log in' })

    if (!(await verifyPassword(currentPassword, row.password_hash))) {
        return res.status(400).json({ error: 'Current password is incorrect' })
    }
    // The new password may not equal the email (the schema check only had the email text from
    // the request body, which this route does not carry).
    if (newPassword.toLowerCase() === String(row.email).toLowerCase()) {
        return res.status(400).json({ error: 'Password cannot be the same as your email' })
    }

    const passwordHash = await hashPassword(newPassword)
    await db.withTransaction(async (client) => {
        if (role === 'admin') {
            await client.query('UPDATE admins SET password_hash = $1 WHERE id = $2', [passwordHash, id])
        } else {
            await client.query('UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2', [passwordHash, id])
        }
        await endAllSessions({ id, role }, client)
    })

    // After the commit: a new session for THIS device only (the old cookie was just deleted above).
    await startSession(res, { id, role })
    res.json({
        message: 'Password changed. Your other devices have been signed out.',
        accessToken: signAccessToken({ id, role }),
    })
}

module.exports = { forgot, reset, change }