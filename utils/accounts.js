const db = require('../config/dbConn')

// Finds an account by email. Checks admins first (a tiny table) and then users.
// Returns null when there is no such account.
const findAccountByEmail = async (email) => {
    const admin = await db.query(
        'SELECT id, name, email, password_hash FROM admins WHERE lower(email) = lower($1)',
        [email]
    )
    if (admin.rows[0]) return { ...admin.rows[0], role: 'admin' }

    const user = await db.query(
        `SELECT u.id, u.name, u.email, u.password_hash, u.role, f.approved
           FROM users u
           LEFT JOIN facility_details f ON f.user_id = u.id
          WHERE lower(u.email) = lower($1)`,
        [email]
    )
    return user.rows[0] || null
}

// True if the email already belongs to any account (admin, user or facility).
const emailInUse = async (email) => {
    const result = await db.query(
        `SELECT 1 FROM admins WHERE lower(email) = lower($1)
         UNION ALL
         SELECT 1 FROM users WHERE lower(email) = lower($1)
         LIMIT 1`,
        [email]
    )
    return result.rows.length > 0
}

// What the frontend is allowed to know about the person who just logged in.
const publicUser = (account) => {
    const user = { id: account.id, name: account.name, role: account.role }
    if (account.role === 'facility') user.approved = account.approved === true
    return user
}

module.exports = { findAccountByEmail, emailInUse, publicUser }
