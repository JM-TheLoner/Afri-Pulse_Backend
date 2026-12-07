const db = require('../config/dbConn')
const { randomToken, hashToken, REFRESH_DAYS, MAX_SESSIONS, ROTATION_GRACE_SECONDS, setRefreshCookie } = require('../utils/tokens')
const { logEvents } = require('../middleware/logEvents')

// Starts a login session: makes a refresh token, stores its HASH, and puts the token in the cookie.
//  - admins: one session only. The hash is stored on the admin row, replacing the old one, which signs out any other device.
//  - users and facilities: one row per device in refresh_tokens (up to MAX_SESSIONS devices).
//    oldToken is the refresh cookie the browser sent with the login, if any. When it belongs to a live session of this same account, that session is replaced, so logging in again in the same browser never takes a second place in the list.
const startSession = async (res, { id, role }, oldToken = null) => {
    const token = randomToken()
    const hash = hashToken(token)
    const days = REFRESH_DAYS[role]

    if (role === 'admin') {
        await db.query(
            `UPDATE admins
                SET refresh_token_hash = $1,
                    refresh_token_expires = now() + make_interval(days => $2),
                    prev_refresh_token_hash = NULL,
                    refresh_token_rotated_at = NULL
              WHERE id = $3`,
            [hash, days, id]
        )
    } else {
        let replaced = false
        if (typeof oldToken === 'string' && oldToken.length > 0 && oldToken.length < 200) {
            const swapped = await db.query(
                `UPDATE refresh_tokens
                    SET token_hash = $1, expires_at = now() + make_interval(days => $2), created_at = now(),
                        prev_hash = NULL, rotated_at = NULL
                  WHERE user_id = $3 AND token_hash = $4 AND expires_at > now()
                  RETURNING id`,
                [hash, days, id, hashToken(oldToken)]
            )
            replaced = swapped.rows.length > 0
        }
        if (!replaced) {
            await db.query(
                `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
                 VALUES ($1, $2, now() + make_interval(days => $3))`,
                [id, hash, days]
            )
        }
        // Tidy up: remove expired sessions and keep only the newest MAX_SESSIONS.
        await db.query(
            `DELETE FROM refresh_tokens
              WHERE user_id = $1
                AND (expires_at <= now()
                     OR id NOT IN (SELECT id FROM refresh_tokens
                                    WHERE user_id = $1 AND expires_at > now()
                                    ORDER BY created_at DESC
                                    LIMIT $2))`,
            [id, MAX_SESSIONS]
        )
    }
    setRefreshCookie(res, token, role)
}

// Ends every login session of an account (every device).
// Pass a client to run it inside a transaction.
const endAllSessions = async ({ id, role }, client = db) => {
    if (role === 'admin') {
        await client.query(
            `UPDATE admins
                SET refresh_token_hash = NULL, refresh_token_expires = NULL,
                    prev_refresh_token_hash = NULL, refresh_token_rotated_at = NULL
              WHERE id = $1`,
            [id]
        )
    } else {
        await client.query('DELETE FROM refresh_tokens WHERE user_id = $1', [id])
    }
}

// What the frontend may know about a user or facility, looked up by id.
const loadUserAccount = async (id) => {
    const result = await db.query(
        `SELECT u.id, u.name, u.email, u.role, f.approved
           FROM users u
           LEFT JOIN facility_details f ON f.user_id = u.id
          WHERE u.id = $1`,
        [id]
    )
    return result.rows[0] || null
}

// REFRESH WITH ROTATION. Every use of a refresh token swaps it for a new one.
// Returns { account, rotated } or null (not logged in).
//
//  1. Normal case: the token matches the current one. ONE atomic UPDATE checks it and replaces it so two requests can never both win. The old hash is kept as "previous" for a few seconds.
//     rotated = true: the caller must send the new cookie.
//  2. Race case: the token is the PREVIOUS one and was replaced a moment ago (another tab or request refreshed first). Answer normally but do NOT hand out another token; the browser already has the new cookie from the winner. rotated = false.
//  3. Replay: the token is a previous one that was replaced longer ago. Someone is using a copy of an old token, so the whole session is ended. null.
const rotateSession = async (res, token) => {
    const oldHash = hashToken(token)
    const newToken = randomToken()
    const newHash = hashToken(newToken)

    // ---- 1. normal: admin, then user/facility ----
    const admin = await db.query(
        `UPDATE admins
            SET prev_refresh_token_hash = refresh_token_hash,
                refresh_token_rotated_at = now(),
                refresh_token_hash = $1,
                refresh_token_expires = now() + make_interval(days => $2)
          WHERE refresh_token_hash = $3 AND refresh_token_expires > now()
      RETURNING id, name, email`,
        [newHash, REFRESH_DAYS.admin, oldHash]
    )
    if (admin.rows[0]) {
        setRefreshCookie(res, newToken, 'admin')
        return { account: { ...admin.rows[0], role: 'admin' }, rotated: true }
    }

    const swapped = await db.query(
        `UPDATE refresh_tokens
            SET prev_hash = token_hash,
                rotated_at = now(),
                token_hash = $1,
                expires_at = now() + make_interval(days => $2)
          WHERE token_hash = $3 AND expires_at > now()
      RETURNING user_id`,
        [newHash, REFRESH_DAYS.user, oldHash]
    )
    if (swapped.rows[0]) {
        const account = await loadUserAccount(swapped.rows[0].user_id)
        if (!account) return null
        // Facilities use the same lifetime as users today. Admins are handled above.
        setRefreshCookie(res, newToken, account.role)
        return { account, rotated: true }
    }

    // ---- 2. race: the previous token, replaced within the grace window ----
    const recentAdmin = await db.query(
        `SELECT id, name, email FROM admins
          WHERE prev_refresh_token_hash = $1
            AND refresh_token_rotated_at > now() - make_interval(secs => $2)
            AND refresh_token_expires > now()`,
        [oldHash, ROTATION_GRACE_SECONDS]
    )
    if (recentAdmin.rows[0]) return { account: { ...recentAdmin.rows[0], role: 'admin' }, rotated: false }

    const recentUser = await db.query(
        `SELECT user_id FROM refresh_tokens
          WHERE prev_hash = $1
            AND rotated_at > now() - make_interval(secs => $2)
            AND expires_at > now()`,
        [oldHash, ROTATION_GRACE_SECONDS]
    )
    if (recentUser.rows[0]) {
        const account = await loadUserAccount(recentUser.rows[0].user_id)
        return account ? { account, rotated: false } : null
    }

    // ---- 3. replay: an old token used after the grace window ends that session ----
    const killedAdmin = await db.query(
        `UPDATE admins
            SET refresh_token_hash = NULL, refresh_token_expires = NULL,
                prev_refresh_token_hash = NULL, refresh_token_rotated_at = NULL
          WHERE prev_refresh_token_hash = $1
      RETURNING id`,
        [oldHash]
    )
    const killedUser = await db.query('DELETE FROM refresh_tokens WHERE prev_hash = $1 RETURNING user_id', [oldHash])
    if (killedAdmin.rows[0] || killedUser.rows[0]) {
        const who = (killedAdmin.rows[0] || killedUser.rows[0])
        logEvents(`Old refresh token reused, session ended for account ${who.id || who.user_id}`, 'errLog.txt')
    }
    return null
}

module.exports = { startSession, endAllSessions, rotateSession }