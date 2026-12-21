const db = require('../config/dbConn')
const { verifyPassword } = require('../utils/passwords')
const { createNotification, adminIds } = require('../utils/notify')
const { expireOverdue } = require('../utils/expireBookings')
const { userStats, facilityStats } = require('../utils/stats')
const { logEvents } = require('../middleware/logEvents')
const { loadAccount, applyUserUpdate, applyFacilityUpdate } = require('./accountController')
const { changeStatus, RuleError, sendRuleError, ROW_SELECT, toCards } = require('./bookingController')
const accountSchemas = require('../validation/accountSchemas')
const { UUID } = require('../validation/adminSchemas')

// Everything here is for admins only (the routes check that). An admin can look after regular users and
// facilities, never other admins: every query below reads the users table, and admins are not in it, so
// an admin's id simply is not found ("Not found"), the same as an id that does not exist.
// Each change an admin makes is written to logs/adminLog.txt (who, what, which account).

const NOT_FOUND = { error: 'Not found' }
const audit = (req, action, target = '') => logEvents(`admin ${req.auth.id}\t${action}\t${target}`, 'adminLog.txt')

// ---------------------------------------------------------------------------
// Users and facilities
// ---------------------------------------------------------------------------

// GET /admin/users?role=&status=&q=&state=&city=&page=&limit=
const listUsers = async (req, res) => {
    const { role = null, status = null, q = null, state = null, city = null, page, limit } = req.query
    // "status" is about facilities, so it only ever matches facility rows (users have no facility_details).
    const approved = status === null ? null : status === 'approved'
    // The search text is matched anywhere in the name or email; % and _ typed by the admin are plain characters.
    const pattern = q === null ? null : `%${q.replace(/[\\%_]/g, '\\$&')}%`

    const where = `($1::text IS NULL OR u.role::text = $1)
        AND ($2::text IS NULL OR u.name ILIKE $2 ESCAPE '\\' OR u.email ILIKE $2 ESCAPE '\\')
        AND ($3::boolean IS NULL OR f.approved = $3)
        AND ($4::text IS NULL OR lower(u.state) = lower($4))
        AND ($5::text IS NULL OR lower(u.city) = lower($5))`
    const params = [role, pattern, approved, state, city]

    const total = await db.query(`SELECT count(*)::int AS n FROM users u LEFT JOIN facility_details f ON f.user_id = u.id WHERE ${where}`, params)
    const result = await db.query(
        `SELECT u.id, u.name, u.email, u.role, u.phone, u.state, u.city, u.created_at, f.approved, f.approved_at
           FROM users u LEFT JOIN facility_details f ON f.user_id = u.id
          WHERE ${where}
          ORDER BY u.created_at DESC, u.id
          LIMIT $6 OFFSET $7`,
        [...params, limit, (page - 1) * limit]
    )
    res.json({
        total: total.rows[0].n,
        page,
        limit,
        users: result.rows.map((row) => {
            const user = { id: row.id, name: row.name, email: row.email, role: row.role, phone: row.phone, state: row.state, city: row.city, createdAt: row.created_at }
            if (row.role === 'facility') Object.assign(user, { approved: row.approved, approvedAt: row.approved_at })
            return user
        }),
    })
}

// The role of a user or facility account, or null (also for an admin's id, a missing id or a malformed id).
const roleOf = async (id, client = db) => {
    if (!UUID.test(id)) return null
    const found = await client.query('SELECT role FROM users WHERE id = $1', [id])
    return found.rows[0] ? found.rows[0].role : null
}

// GET /admin/users/:id   the whole account (as the owner sees it) plus how many bookings it has
const getUser = async (req, res) => {
    const role = await roleOf(req.params.id)
    if (!role) return res.status(404).json(NOT_FOUND)
    const account = await loadAccount(req.params.id, role)
    const counts = await db.query(
        `SELECT 'made' AS side, status, count(*)::int AS n FROM bookings WHERE booker_id = $1 GROUP BY status
         UNION ALL
         SELECT 'incoming', status, count(*)::int FROM bookings WHERE facility_id = $1 GROUP BY status`,
        [req.params.id]
    )
    const bookings = { made: { pending: 0, completed: 0, cancelled: 0 } }
    if (role === 'facility') bookings.incoming = { pending: 0, completed: 0, cancelled: 0 }
    for (const row of counts.rows) {
        const bucket = row.side === 'made' ? bookings.made : bookings.incoming
        if (bucket) bucket[row.status] = row.n
    }
    res.json({ account, bookings })
}

// PATCH /admin/users/:id   change any user or facility (not email or password)
// Same fields as the owner can change. A facility's name, state, city or address can be changed
// without losing its approval. The account's owner gets a notice that an administrator changed it.
const updateUser = async (req, res) => {
    const id = req.params.id
    const role = await roleOf(id)
    if (!role) return res.status(404).json(NOT_FOUND)

    const parsed = (role === 'facility' ? accountSchemas.updateFacility : accountSchemas.updateUser).safeParse(req.body === undefined ? {} : req.body)
    if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid input', details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) })
    }

    const outcome = await db.withTransaction(async (client) => {
        let result
        if (role === 'facility') {
            result = await applyFacilityUpdate(client, id, parsed.data, true)
        } else {
            result = (await applyUserUpdate(client, id, parsed.data)) ? { status: 200 } : { status: 404, error: 'Not found' }
        }
        if (result.status === 200) {
            await createNotification(client, {
                recipientIds: [id],
                type: 'account_updated',
                message: 'An administrator updated the details of this account.',
            })
        }
        return result
    })
    if (outcome.status === 404) return res.status(404).json(NOT_FOUND)
    if (outcome.status !== 200) {
        const { status, ...payload } = outcome
        return res.status(status).json(payload)
    }
    audit(req, 'update', id)
    res.json({ account: await loadAccount(id, role) })
}

// DELETE /admin/users/:id   { password }   (the admin's own password)
// Removes a user or facility. Its booking history stays (the id shows as 'deleted'). Unlike the owner, an
// admin can remove an account that still has pending bookings: they are cancelled first, with the note
// "Account removed by an administrator", and the other side of each booking is told.
const REMOVED_NOTE = 'Account removed by an administrator'

const removeUser = async (req, res) => {
    const id = req.params.id
    if (!UUID.test(id)) return res.status(404).json(NOT_FOUND)

    const admin = await db.query('SELECT password_hash FROM admins WHERE id = $1', [req.auth.id])
    if (!admin.rows[0]) return res.status(401).json({ error: 'Please log in' })
    if (!(await verifyPassword(req.body.password, admin.rows[0].password_hash))) {
        return res.status(400).json({ error: 'Password is incorrect' })
    }

    try {
        const outcome = await db.withTransaction(async (client) => {
            // same lock order as a booking and as an owner's own deletion: the facility's details first, then the account
            await client.query('SELECT 1 FROM facility_details WHERE user_id = $1 FOR UPDATE', [id])
            const locked = await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [id])
            if (!locked.rows[0]) return null

            await expireOverdue(client, id)
            const pending = await client.query(
                `SELECT id FROM bookings WHERE status = 'pending' AND (booker_id = $1 OR facility_id = $1) ORDER BY arrival`,
                [id]
            )
            for (const row of pending.rows) {
                await changeStatus(client, { id: row.id, status: 'cancelled', reason: REMOVED_NOTE, actor: req.auth, notifyAdmins: false })
            }
            await client.query('DELETE FROM users WHERE id = $1', [id])
            return { cancelledBookings: pending.rows.length }
        })
        if (!outcome) return res.status(404).json(NOT_FOUND)
        audit(req, 'delete', `${id}\tcancelled ${outcome.cancelledBookings} pending`)
        res.json({ message: 'The account has been deleted.', cancelledBookings: outcome.cancelledBookings })
    } catch (err) {
        if (err instanceof RuleError) return sendRuleError(res, err)
        throw err
    }
}

// GET /admin/users/:id/stats
const userStatsFor = async (req, res) => {
    const role = await roleOf(req.params.id)
    if (!role) return res.status(404).json(NOT_FOUND)
    res.json({ stats: role === 'facility' ? await facilityStats(req.params.id) : await userStats(req.params.id) })
}

// ---------------------------------------------------------------------------
// Approving facilities
// ---------------------------------------------------------------------------

// A facility stays hidden (approved = false) until an admin approves it. "afripulse.admin_change" tells the
// database this change comes from an admin. Both routes write to the facility's own notifications.
const facilityRow = async (client, id) => {
    if (!UUID.test(id)) return null
    const found = await client.query(
        `SELECT u.id, u.name, f.approved
           FROM facility_details f JOIN users u ON u.id = f.user_id
          WHERE f.user_id = $1 AND u.role = 'facility'
            FOR NO KEY UPDATE OF f`,
        [id]
    )
    return found.rows[0] || null
}

// A record for every admin that names the admin who made the change (text = before + name + after)
const tellAdmins = async (client, adminId, type, facilityId, before, after) => {
    const name = (await client.query('SELECT name FROM admins WHERE id = $1', [adminId])).rows[0]?.name || 'An administrator'
    await createNotification(client, { recipientIds: await adminIds(client), type, facilityId, message: before + name + after })
}

// POST /admin/facilities/:id/approve
const approveFacility = async (req, res) => {
    const outcome = await db.withTransaction(async (client) => {
        const facility = await facilityRow(client, req.params.id)
        if (!facility) return null
        if (facility.approved) return { changed: false }
        await client.query("SELECT set_config('afripulse.admin_change', 'on', true)")
        await client.query('UPDATE facility_details SET approved = true, approved_at = now() WHERE user_id = $1', [facility.id])
        await createNotification(client, {
            recipientIds: [facility.id],
            type: 'facility_approved',
            facilityId: facility.id,
            message: `Facility "${facility.name}" was approved. It is now visible in searches and can receive bookings.`,
        })
        await tellAdmins(client, req.auth.id, 'admin_facility_approved', facility.id, `Facility "${facility.name}" was approved by admin `, '.')
        return { changed: true }
    })
    if (!outcome) return res.status(404).json(NOT_FOUND)
    if (outcome.changed) audit(req, 'approve', req.params.id)
    res.json({ facility: { id: req.params.id, approved: true }, changed: outcome.changed })
}

// POST /admin/facilities/:id/reject   { reason }
// The facility is not approved (or loses its approval) and is told why, in its notifications. It stays
// signed in, can correct its details (which tells the admins again) and can be approved later.
const rejectFacility = async (req, res) => {
    const { reason } = req.body
    const outcome = await db.withTransaction(async (client) => {
        const facility = await facilityRow(client, req.params.id)
        if (!facility) return null
        await client.query("SELECT set_config('afripulse.admin_change', 'on', true)")
        await client.query('UPDATE facility_details SET approved = false, approved_at = NULL WHERE user_id = $1', [facility.id])
        await createNotification(client, {
            recipientIds: [facility.id],
            type: 'facility_rejected',
            facilityId: facility.id,
            message: `Facility "${facility.name}" was not approved. Reason: ${reason}`,
        })
        await tellAdmins(client, req.auth.id, 'admin_facility_rejected', facility.id, `Facility "${facility.name}" was rejected by admin `, `. Reason: ${reason}`)
        return true
    })
    if (!outcome) return res.status(404).json(NOT_FOUND)
    audit(req, 'reject', req.params.id)
    res.json({ facility: { id: req.params.id, approved: false } })
}

// ---------------------------------------------------------------------------
// Bookings: every booking on the platform
// ---------------------------------------------------------------------------

// GET /admin/bookings?status=&type=&date=&facilityId=&bookerId=&accountId=&bookedBy=&reference=&page=&limit=
// accountId: made by OR at this account. bookedBy: in_house (facility booked at itself) or cross (anyone else)
// reference: any part of the booking number, upper or lower case
const listBookings = async (req, res) => {
    const { status = null, type = null, date = null, facilityId = null, bookerId = null, accountId = null, bookedBy = null, reference = null, page, limit } = req.query
    const where = `($1::booking_type IS NULL OR type = $1::booking_type)
        AND ($2::date IS NULL OR booking_date = $2::date)
        AND ($3::uuid IS NULL OR facility_id = $3::uuid)
        AND ($4::uuid IS NULL OR booker_id = $4::uuid)
        AND ($5::text IS NULL OR reference ILIKE '%' || $5::text || '%' ESCAPE '\\')
        AND ($7::uuid IS NULL OR booker_id = $7::uuid OR facility_id = $7::uuid)
        AND ($8::text IS NULL
             OR ($8::text = 'in_house' AND booker_id = facility_id)
             OR ($8::text = 'cross' AND (booker_id IS NULL OR facility_id IS NULL OR booker_id <> facility_id)))`
    const having = '($6::booking_status IS NULL OR bool_or(status = $6::booking_status))'
    // Part of a booking number, from anywhere in it ("K3F" finds AP-K3F9...). % and _ are taken as plain characters.
    const referencePart = reference ? reference.replace(/[\\%_]/g, '\\$&') : null
    const filters = [type, date, facilityId, bookerId, referencePart, status, accountId, bookedBy]

    const total = await db.query(`SELECT count(*)::int AS n FROM (SELECT 1 FROM bookings WHERE ${where} GROUP BY reference HAVING ${having}) AS g`, filters)
    const refs = await db.query(
        `SELECT reference FROM bookings WHERE ${where} GROUP BY reference HAVING ${having} ORDER BY max(arrival) DESC LIMIT $9 OFFSET $10`,
        [...filters, limit, (page - 1) * limit]
    )
    const references = refs.rows.map((r) => r.reference)
    let cards = []
    if (references.length) {
        const rows = await db.query(`${ROW_SELECT} WHERE b.reference = ANY($2::text[]) ORDER BY b.arrival`, [req.auth.id, references])
        cards = toCards(rows.rows, references, { admin: true })
    }
    res.json({ total: total.rows[0].n, page, limit, bookings: cards })
}

// GET /admin/bookings/:reference
const getBooking = async (req, res) => {
    const reference = req.params.reference
    if (typeof reference !== 'string' || reference.length > 20) return res.status(404).json(NOT_FOUND)
    const rows = await db.query(`${ROW_SELECT} WHERE b.reference = $2 ORDER BY b.arrival`, [req.auth.id, reference])
    if (rows.rows.length === 0) return res.status(404).json(NOT_FOUND)
    res.json({ booking: toCards(rows.rows, [reference], { admin: true })[0] })
}

// PATCH /admin/bookings/:id/status   { status: "completed" } or { status: "cancelled", reason }
// An admin can complete or cancel any person's booking, for example for a facility that cannot do it
// itself. Both sides get the usual notice, which says it was done by an administrator.
const setBookingStatus = async (req, res) => {
    const id = req.params.id
    if (!UUID.test(id)) return res.status(404).json(NOT_FOUND)
    const { status, reason } = req.body
    try {
        const updated = await db.withTransaction((client) => changeStatus(client, { id, status, reason, actor: req.auth }))
        audit(req, status, id)
        res.json({ booking: updated })
    } catch (err) {
        if (err instanceof RuleError) return sendRuleError(res, err)
        if (err.code === '23514') return res.status(409).json({ error: 'This booking cannot change', code: 'rejected' })
        throw err
    }
}

module.exports = {
    listUsers, getUser, updateUser, removeUser, userStatsFor,
    approveFacility, rejectFacility,
    listBookings, getBooking, setBookingStatus,
}