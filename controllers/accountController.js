const db = require('../config/dbConn')
const { verifyPassword } = require('../utils/passwords')
const { clearRefreshCookie } = require('../utils/tokens')
const { createNotification, adminIds } = require('../utils/notify')
const { expireOverdue } = require('../utils/expireBookings')

const dateText = (column) =>
    `ARRAY(SELECT to_char(d, 'YYYY-MM-DD') FROM unnest(${column}) AS d ORDER BY d)`

// What a logged-in account may see about itself. Never includes password or token hashes.
// Dates come out as plain "YYYY-MM-DD" text, so they cannot shift with time zones.
const loadAccount = async (id, role, client = db) => {
    if (role === 'admin') {
        const admin = await client.query('SELECT id, name, email FROM admins WHERE id = $1', [id])
        return admin.rows[0] ? { ...admin.rows[0], role: 'admin' } : null
    }

    const found = await client.query(
        `SELECT u.id, u.name, u.email, u.role, u.phone, u.state, u.city, u.created_at,
                f.address, f.website, f.components_handled, f.stock_available, f.donation_needs,
                f.approved, f.approved_at, f.open_days, f.daily_limit,
                ARRAY(SELECT to_char(d, 'YYYY-MM-DD') FROM unnest(f.closed_dates) AS d ORDER BY d) AS closed_dates
           FROM users u
           LEFT JOIN facility_details f ON f.user_id = u.id
          WHERE u.id = $1`,
        [id]
    )
    const row = found.rows[0]
    if (!row) return null

    const account = {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        phone: row.phone,
        state: row.state,
        city: row.city,
        createdAt: row.created_at,
    }
    if (row.role === 'facility') {
        Object.assign(account, {
            address: row.address,
            website: row.website,
            componentsHandled: row.components_handled,
            stockAvailable: row.stock_available,
            donationNeeds: row.donation_needs,
            approved: row.approved,
            approvedAt: row.approved_at,
            openDays: row.open_days,
            dailyLimit: row.daily_limit,
            closedDates: row.closed_dates,
        })
    }
    return account
}

// GET /account
const getAccount = async (req, res) => {
    const account = await loadAccount(req.auth.id, req.auth.role)
    // The token can outlive the account for a few minutes.
    if (!account) return res.status(401).json({ error: 'Please log in' })
    res.json({ account })
}

// The part of "a user changes name, phone, state, city" that touches the database. Used by the user's
// own PATCH /account and by an admin editing a user. Returns false when there is no such user.
const applyUserUpdate = async (client, id, body) => {
    const has = (field) => Object.prototype.hasOwnProperty.call(body, field)
    // Lock the row while we read and write it, so two saves at once cannot overwrite each other.
    // (NO KEY UPDATE: a booking can still be made against this account at the same time.)
    const current = await client.query(
        'SELECT name, phone, state, city FROM users WHERE id = $1 AND role = \'user\' FOR NO KEY UPDATE',
        [id]
    )
    const row = current.rows[0]
    if (!row) return false
    await client.query(
        'UPDATE users SET name = $1, phone = $2, state = $3, city = $4 WHERE id = $5',
        [
            has('name') ? body.name : row.name,
            has('phone') ? body.phone : row.phone,
            has('state') ? body.state : row.state,
            has('city') ? body.city : row.city,
            id,
        ]
    )
    return true
}

// PATCH /account   (a user changes name, phone, state, city)
const updateUser = async (req, res) => {
    const done = await db.withTransaction((client) => applyUserUpdate(client, req.auth.id, req.body))
    if (!done) return res.status(401).json({ error: 'Please log in' })
    res.json({ account: await loadAccount(req.auth.id, 'user') })
}

const keyOf = (entry) => `${entry.component}|${entry.group}|${entry.rh}`
const unique = (entries) => {
    const seen = new Set()
    return entries.filter((entry) => {
        const key = keyOf(entry)
        if (seen.has(key)) return false
        seen.add(key)
        return true
    })
}

// PATCH /account   (a facility changes its details)
// Phone, address and the lists are free to change. But name, state, city and address say WHO and
// WHERE the facility is, which is what the admin checked before approving. Changing any of them
// takes the approval away and tells every admin, so nobody can be approved as one facility and
// then turn into another. (The database does the same as a second layer.)
const IDENTITY_LABELS = { name: 'name', state: 'state', city: 'city', address: 'address' }

// The part of "a facility changes its details" that touches the database. Used by the facility's own
// PATCH /account and by an admin editing a facility (byAdmin = true: nothing is un-approved and no
// admin is told). Returns { status: 200, needsReapproval } or { status, error, details }.
const applyFacilityUpdate = async (client, id, body, byAdmin = false) => {
    const has = (field) => Object.prototype.hasOwnProperty.call(body, field)

    // NO KEY UPDATE: locks the rows against other edits, but a booking can still be made at
    // this facility at the same moment (a stronger lock could deadlock with it).
    const current = await client.query(
        `SELECT u.name, u.state, u.city, u.phone, f.address, f.website, f.approved, f.components_handled,
                f.stock_available, f.donation_needs, f.open_days, f.daily_limit,
                f.closed_dates::text[] AS closed_dates
           FROM facility_details f
           JOIN users u ON u.id = f.user_id
          WHERE f.user_id = $1
            FOR NO KEY UPDATE OF f, u`,
        [id]
    )
    const row = current.rows[0]
    if (!row) return { status: 404, error: 'Not found' }

    const handled = has('componentsHandled') ? [...new Set(body.componentsHandled)] : row.components_handled
    let stock = has('stockAvailable') ? unique(body.stockAvailable) : row.stock_available
    let needs = has('donationNeeds') ? unique(body.donationNeeds) : row.donation_needs

    // Stock and needs can only mention components the facility handles.
    for (const [label, list] of [['stockAvailable', has('stockAvailable') ? stock : []], ['donationNeeds', has('donationNeeds') ? needs : []]]) {
        const bad = list.find((entry) => !handled.includes(entry.component))
        if (bad) {
            return { status: 400, error: 'Invalid input', details: [{ field: label, message: `${bad.component} is not one of the components you handle` }] }
        }
    }
    // If a component was removed from "handled", its old stock and need entries go too.
    stock = stock.filter((entry) => handled.includes(entry.component))
    needs = needs.filter((entry) => handled.includes(entry.component))

    const openDays = has('openDays') ? [...new Set(body.openDays)].sort((a, b) => a - b) : row.open_days
    const closedDates = has('closedDates') ? body.closedDates : row.closed_dates

    // Which of name / state / city / address really changed? (Sending the same value again is not a change.)
    const next = {
        name: has('name') ? body.name : row.name,
        state: has('state') ? body.state : row.state,
        city: has('city') ? body.city : row.city,
        address: has('address') ? body.address : row.address,
    }
    const changed = Object.keys(IDENTITY_LABELS).filter((key) => next[key] !== row[key])
    // A change made by an admin never takes the approval away (an admin is the one who approves).
    const needsReapproval = !byAdmin && row.approved && changed.length > 0
    if (byAdmin) await client.query("SELECT set_config('afripulse.admin_change', 'on', true)")

    await client.query(
        'UPDATE users SET name = $1, state = $2, city = $3, phone = $4 WHERE id = $5',
        [next.name, next.state, next.city, has('phone') ? body.phone : row.phone, id]
    )
    await client.query(
        `UPDATE facility_details
            SET address = $1,
                components_handled = $2::text[],
                stock_available = $3::jsonb,
                donation_needs = $4::jsonb,
                open_days = $5::smallint[],
                daily_limit = $6,
                -- sorted, no repeats, and dates already in the past are dropped
                closed_dates = ARRAY(SELECT DISTINCT d FROM unnest($7::date[]) AS d
                                      WHERE d >= current_date - 1 ORDER BY d),
                -- the website never affects approval
                website = $10,
                -- a changed name, state, city or address takes the approval away
                approved = (approved AND NOT $8::boolean),
                approved_at = CASE WHEN approved AND NOT $8::boolean THEN approved_at END
          WHERE user_id = $9`,
        [
            next.address,
            handled,
            JSON.stringify(stock),
            JSON.stringify(needs),
            openDays,
            has('dailyLimit') ? body.dailyLimit : row.daily_limit,
            closedDates,
            needsReapproval,
            id,
            has('website') ? body.website : row.website,
        ]
    )

    if (changed.length > 0 && !byAdmin) {
        // The message names what changed (old and new), so an admin can spot a facility turning into another.
        const parts = changed.map((key) => `${IDENTITY_LABELS[key]} "${row[key]}" to "${next[key]}"`)
        await createNotification(client, {
            recipientIds: await adminIds(client),
            type: 'facility_changed',
            facilityId: id,
            message:
                `Facility "${row.name}" (${row.city}, ${row.state}) changed its ${parts.join(', ')}. ` +
                (row.approved ? 'It needs approval again.' : 'It is still waiting for approval.'),
        })
    }
    return { status: 200, needsReapproval }
}

const updateFacility = async (req, res) => {
    const outcome = await db.withTransaction((client) => applyFacilityUpdate(client, req.auth.id, req.body))
    if (outcome.status === 404) return res.status(401).json({ error: 'Please log in' })
    if (outcome.status !== 200) {
        const { status, ...payload } = outcome
        return res.status(status).json(payload)
    }
    res.json({ account: await loadAccount(req.auth.id, 'facility'), needsReapproval: outcome.needsReapproval })
}

const update = (req, res, next) => (req.auth.role === 'facility' ? updateFacility(req, res, next) : updateUser(req, res, next))

// DELETE /account   { password }
// Deletes the logged-in user or facility. Booking history is kept: the deleted account's id in
// those bookings becomes empty and shows as 'deleted'. An account with a PENDING booking (as the
// booker or as the chosen facility) cannot be deleted until that booking is completed or cancelled.
const PENDING_MESSAGE = 'You still have pending bookings. Complete or cancel them before deleting your account.'

const deleteAccount = async (req, res) => {
    const { id, role } = req.auth

    const found = await db.query('SELECT password_hash FROM users WHERE id = $1', [id])
    if (!found.rows[0]) return res.status(401).json({ error: 'Please log in' })
    if (!(await verifyPassword(req.body.password, found.rows[0].password_hash))) {
        return res.status(400).json({ error: 'Password is incorrect' })
    }

    let outcome
    try {
        outcome = await db.withTransaction(async (client) => {
            // Lock in the same order a booking does (the facility's details first, then the account),
            // so a booking made at this very moment either lands before this check or is refused
            // after the account is gone, never in between.
            if (role === 'facility') await client.query('SELECT 1 FROM facility_details WHERE user_id = $1 FOR UPDATE', [id])
            const locked = await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [id])
            if (!locked.rows[0]) return { gone: true }

            // a booking whose date has passed is not really waiting any more
            await expireOverdue(client, id)
            const pending = await client.query(
                `SELECT count(*)::int AS n FROM bookings
                  WHERE status = 'pending' AND (booker_id = $1 OR facility_id = $1)`,
                [id]
            )
            if (pending.rows[0].n > 0) return { pending: pending.rows[0].n }

            await client.query('DELETE FROM users WHERE id = $1', [id])
            return {}
        })
    } catch (err) {
        // The database's own safety check (a pending booking appeared at the last moment).
        if (err.code === '23001') return res.status(409).json({ error: PENDING_MESSAGE })
        throw err
    }

    if (outcome.gone) return res.status(401).json({ error: 'Please log in' })
    if (outcome.pending) return res.status(409).json({ error: PENDING_MESSAGE, pendingBookings: outcome.pending })

    clearRefreshCookie(res)
    res.json({ message: 'Your account has been deleted.' })
}

module.exports = { getAccount, update, deleteAccount, loadAccount, applyUserUpdate, applyFacilityUpdate }