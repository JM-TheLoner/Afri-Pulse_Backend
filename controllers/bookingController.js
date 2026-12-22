const crypto = require('crypto')
const db = require('../config/dbConn')
const rules = require('../config/bookingRules')
const { evaluateFacility, checkDate } = require('../utils/matching')
const { createNotification, adminIds } = require('../utils/notify')
const { expireOverdue } = require('../utils/expireBookings')
const { todayIn, addDays } = require('../utils/dates')
const { UUID } = require('../validation/bookingSchemas')

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// A booking rule was broken. Thrown inside a transaction so everything done so far is undone,
// then turned into a reply. "body" is what the browser receives.
class RuleError extends Error {
    constructor(status, body) {
        super(body.error)
        this.status = status
        this.body = body
    }
}

const REFERENCE = /^AP-[A-HJKMNP-Z2-9]{8}$/
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'   // no I, L, O, 0 or 1: easy to read out over the phone
const newReference = () => 'AP-' + Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('')

const label = (component) => component.replace(/_/g, ' ')
const typeWord = (type) => (type === 'donate' ? 'donation' : 'blood request')
const mapsUrl = (address, city, state) =>
    address ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(`${address}, ${city}, ${state}`) : null

const sendRuleError = (res, err) => res.status(err.status).json(err.body)

// ---------------------------------------------------------------------------
// POST /bookings
//   { type, groups: [ { facilityId, date, people: [ { name, component, group, rh } ] } ] }
// One group = one facility, one date, one booking number. People for the same facility and date share a
// group; the same facility on another date is another group. All groups are made together: if any group
// is refused, nothing is booked.
// ---------------------------------------------------------------------------
const create = async (req, res) => {
    const { type, groups } = req.body
    const me = req.auth

    const today = todayIn(rules.BOOKING_TIMEZONE)
    const lastDay = addDays(today, rules.MAX_DAYS_AHEAD)
    const dateProblems = []
    groups.forEach((g, i) => {
        if (g.date < today) dateProblems.push({ field: `groups.${i}.date`, message: 'That date has already passed' })
        else if (g.date > lastDay) dateProblems.push({ field: `groups.${i}.date`, message: `Bookings can be made up to ${rules.MAX_DAYS_AHEAD} days ahead` })
    })
    if (dateProblems.length) return res.status(400).json({ error: 'Invalid input', details: dateProblems })

    const totalPeople = groups.reduce((sum, g) => sum + g.people.length, 0)
    // Always lock facilities in the same order (by id, then date), so two people booking the same two facilities
    // at once cannot wait for each other forever.
    const order = groups
        .map((group, index) => ({ group, index }))
        .sort((a, b) =>
            a.group.facilityId === b.group.facilityId
                ? (a.group.date < b.group.date ? -1 : 1)
                : (a.group.facilityId < b.group.facilityId ? -1 : 1)
        )

    try {
        const made = await db.withTransaction(async (client) => {
            // ---- who is booking ----
            let booker
            if (me.role === 'user') {
                // locking the user's own row makes two forms from the same account run one after another
                booker = (await client.query('SELECT name FROM users WHERE id = $1 FOR NO KEY UPDATE', [me.id])).rows[0]
            } else {
                booker = (
                    await client.query(
                        `SELECT u.name, f.approved FROM users u JOIN facility_details f ON f.user_id = u.id
                          WHERE u.id = $1 AND u.role = 'facility'`,
                        [me.id]
                    )
                ).rows[0]
            }
            if (!booker) throw new RuleError(401, { error: 'Please log in' })
            if (me.role === 'facility' && !booker.approved) {
                throw new RuleError(403, { error: 'Your facility must be approved before it can make bookings', code: 'not_approved' })
            }
            if (me.role === 'user') {
                await expireOverdue(client, me.id)   // overdue bookings no longer count as waiting
                const waiting = (await client.query(`SELECT count(*)::int AS n FROM bookings WHERE booker_id = $1 AND status = 'pending'`, [me.id])).rows[0].n
                if (waiting + totalPeople > rules.MAX_PENDING_PEOPLE_PER_USER) {
                    throw new RuleError(409, {
                        error: `You can have at most ${rules.MAX_PENDING_PEOPLE_PER_USER} people waiting at once. Complete or cancel some bookings first.`,
                        code: 'too_many_pending',
                    })
                }
            }

            const results = new Array(groups.length)

            for (const { group, index } of order) {
                const fail = (status, body) => new RuleError(status, { ...body, groupIndex: index })
                const own = group.facilityId === me.id   // a facility recording its own walk-in donor

                // The facility row is locked while we check and insert (the database does the same),
                // so the last place on a day goes to exactly one booking.
                const facility = (
                    await client.query(
                        `SELECT u.id, u.name, u.state, u.city, u.phone, f.address,
                                f.components_handled, f.stock_available, f.donation_needs, f.open_days, f.daily_limit,
                                ARRAY(SELECT to_char(d, 'YYYY-MM-DD') FROM unnest(f.closed_dates) AS d) AS closed_dates
                           FROM facility_details f JOIN users u ON u.id = f.user_id
                          WHERE f.user_id = $1 AND u.role = 'facility' AND f.approved
                            FOR UPDATE OF f`,
                        [group.facilityId]
                    )
                ).rows[0]
                if (!facility) throw fail(404, { error: 'Facility not found', code: 'facility_not_found', facilityId: group.facilityId })

                if (own && type === 'request') {
                    throw fail(400, { error: 'A facility cannot make a blood request to itself', code: 'own_request' })
                }

                if (!own) {
                    const verdict = evaluateFacility(
                        {
                            componentsHandled: facility.components_handled,
                            stockAvailable: facility.stock_available,
                            donationNeeds: facility.donation_needs,
                        },
                        group.people,
                        type
                    )
                    if (!verdict.suitable) {
                        throw fail(409, {
                            error: `${facility.name} cannot take everyone in this group`,
                            code: 'not_suitable',
                            facilityId: facility.id,
                            notes: verdict.notes,
                        })
                    }
                }

                // Donations: the facility's open days, closed dates and daily limit. (A request has a
                // "needed by" date, so these do not apply. Walk-ins recorded by the facility itself are exempt.)
                if (type === 'donate' && !own) {
                    const taken =
                        facility.daily_limit === null
                            ? 0
                            : (
                                  await client.query(
                                      `SELECT count(*)::int AS n FROM bookings
                                        WHERE facility_id = $1 AND booking_date = $2 AND type = 'donate' AND status IN ('pending', 'completed')`,
                                      [facility.id, group.date]
                                  )
                              ).rows[0].n
                    const wrong = checkDate(
                        { name: facility.name, openDays: facility.open_days, closedDates: facility.closed_dates, dailyLimit: facility.daily_limit },
                        group.date,
                        taken,
                        group.people.length
                    )
                    if (wrong) {
                        const { code, message, ...extra } = wrong
                        throw fail(409, { error: message, code, facilityId: facility.id, ...extra })
                    }
                }

                // The same person already waiting with the same details (a double click, for example).
                const detailTable = type === 'donate' ? 'donor_requests' : 'receiver_requests'
                const nameColumn = type === 'donate' ? 'person_name' : 'patient_name'
                for (const p of group.people) {
                    const again = await client.query(
                        `SELECT 1 FROM bookings b JOIN ${detailTable} d ON d.booking_id = b.id
                          WHERE b.booker_id = $1 AND b.facility_id = $2 AND b.booking_date = $3 AND b.status = 'pending'
                            AND lower(d.${nameColumn}) = lower($4) AND d.component = $5 AND d.blood_group = $6 AND d.rh = $7
                          LIMIT 1`,
                        [me.id, facility.id, group.date, p.name, p.component, p.group, p.rh]
                    )
                    if (again.rows.length) {
                        throw fail(409, { error: `${p.name} already has a waiting booking at ${facility.name} on ${group.date}`, code: 'duplicate', facilityId: facility.id })
                    }
                }

                // ---- all clear: one row per person, all sharing one booking number ----
                let reference
                for (let tries = 0; ; tries++) {
                    reference = newReference()
                    const taken = await client.query('SELECT 1 FROM bookings WHERE reference = $1 LIMIT 1', [reference])
                    if (taken.rows.length === 0) break
                    if (tries >= 5) throw new Error('Could not make a booking number')
                }

                const people = []
                for (const p of group.people) {
                    const row = (
                        await client.query(
                            `INSERT INTO bookings (reference, booker_id, booker_role, facility_id, type, booking_date)
                             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
                            [reference, me.id, me.role, facility.id, type, group.date]
                        )
                    ).rows[0]
                    await client.query(
                        `INSERT INTO ${detailTable} (booking_id, ${nameColumn}, blood_group, rh, component) VALUES ($1, $2, $3, $4, $5)`,
                        [row.id, p.name, p.group, p.rh, p.component]
                    )
                    people.push({ bookingId: row.id, name: p.name, component: p.component, group: p.group, rh: p.rh, status: 'pending', note: null })
                }

                // One notice for both sides (the booker and the facility). The text has no "you", because
                // both of them read the same row.
                await createNotification(client, {
                    recipientIds: [me.id, facility.id],
                    type: 'booking_created',
                    bookingId: people[0].bookingId,
                    message:
                        `New ${typeWord(type)} booking ${reference} at ${facility.name}: ` +
                        `${people.length} ${people.length === 1 ? 'person' : 'people'} on ${group.date}, booked by ${booker.name}.`,
                })

                results[index] = {
                    reference,
                    type,
                    date: group.date,
                    facility: {
                        id: facility.id,
                        name: facility.name,
                        state: facility.state,
                        city: facility.city,
                        address: facility.address,
                        phone: facility.phone,
                        mapsUrl: mapsUrl(facility.address, facility.city, facility.state),
                    },
                    people,
                }
            }
            return results
        })
        res.status(201).json({ bookings: made })
    } catch (err) {
        if (err instanceof RuleError) return sendRuleError(res, err)
        // The database's own checks (second layer) refused something the backend did not expect.
        if (err.code === '23514') return res.status(409).json({ error: 'The facility could not accept this booking', code: 'rejected' })
        throw err
    }
}

// ---------------------------------------------------------------------------
// Reading bookings
// ---------------------------------------------------------------------------

// One line per person. A deleted facility or booker shows the word 'deleted' in place of the id,
// and its other details are empty. (LEFT JOINs, so history never disappears.)
const ROW_SELECT = `
    SELECT b.id, b.reference, b.type, b.booking_date::text AS booking_date, b.status, b.note, b.created_at,
           COALESCE(b.booker_id = $1, false) AS i_booked, COALESCE(b.facility_id = $1, false) AS i_am_facility,
           COALESCE(b.facility_id::text, 'deleted') AS facility_id, fu.name AS facility_name, fu.state AS facility_state,
           fu.city AS facility_city, fu.phone AS facility_phone, fd.address AS facility_address,
           COALESCE(b.booker_id::text, 'deleted') AS booker_id, b.booker_role, bu.name AS booker_name, bu.phone AS booker_phone,
           COALESCE(d.person_name, r.patient_name) AS person_name,
           COALESCE(d.component, r.component) AS component,
           COALESCE(d.blood_group::text, r.blood_group::text) AS blood_group,
           COALESCE(d.rh::text, r.rh::text) AS rh
      FROM bookings b
      LEFT JOIN users fu ON fu.id = b.facility_id
      LEFT JOIN facility_details fd ON fd.user_id = b.facility_id
      LEFT JOIN users bu ON bu.id = b.booker_id
      LEFT JOIN donor_requests d ON d.booking_id = b.id
      LEFT JOIN receiver_requests r ON r.booking_id = b.id`

// Rows (one per person) into booking cards (one per booking number), keeping the order of `references`.
const toCards = (rows, references, { admin = false } = {}) => {
    const cards = new Map(references.map((ref) => [ref, null]))
    for (const row of rows) {
        let card = cards.get(row.reference)
        if (!card) {
            card = {
                reference: row.reference,
                type: row.type,
                date: row.booking_date,
                createdAt: row.created_at,
                yourRole: admin ? 'admin' : row.i_booked && row.i_am_facility ? 'both' : row.i_booked ? 'booker' : 'facility',
                facility: {
                    id: row.facility_id,
                    name: row.facility_name,
                    state: row.facility_state,
                    city: row.facility_city,
                    address: row.facility_address,
                    phone: row.facility_phone,
                    mapsUrl: mapsUrl(row.facility_address, row.facility_city, row.facility_state),
                },
                people: [],
            }
            // A facility looking at a booking someone else made also sees who booked.
            if (admin || (row.i_am_facility && !row.i_booked)) {
                card.booker = { id: row.booker_id, role: row.booker_role, name: row.booker_name, phone: row.booker_phone }
            }
            cards.set(row.reference, card)
        }
        card.people.push({
            bookingId: row.id,
            name: row.person_name,
            component: row.component,
            group: row.blood_group,
            rh: row.rh,
            status: row.status,
            note: row.note,
        })
    }
    return [...cards.values()].filter(Boolean)
}

// The shared list: bookings the account MADE (made = true) or bookings AT this facility (made = false).
const listFor = (made) => async (req, res) => {
    const column = made ? 'booker_id' : 'facility_id'   // a fixed word chosen here, never from the request
    const { status = null, type = null, date = null, page, limit } = req.query
    const where = `${column} = $1 AND ($2::booking_type IS NULL OR type = $2::booking_type) AND ($3::date IS NULL OR booking_date = $3::date)`
    const having = `($4::booking_status IS NULL OR bool_or(status = $4::booking_status))`

    const total = await db.query(
        `SELECT count(*)::int AS n FROM (SELECT 1 FROM bookings WHERE ${where} GROUP BY reference HAVING ${having}) AS g`,
        [req.auth.id, type, date, status]
    )
    const refs = await db.query(
        `SELECT reference FROM bookings WHERE ${where} GROUP BY reference HAVING ${having}
          ORDER BY max(arrival) DESC LIMIT $5 OFFSET $6`,
        [req.auth.id, type, date, status, limit, (page - 1) * limit]
    )
    const references = refs.rows.map((r) => r.reference)
    let cards = []
    if (references.length) {
        const rows = await db.query(
            `${ROW_SELECT} WHERE b.${column} = $1 AND b.reference = ANY($2::text[]) ORDER BY b.arrival`,
            [req.auth.id, references]
        )
        cards = toCards(rows.rows, references)
    }
    res.json({ total: total.rows[0].n, page, limit, bookings: cards })
}
const listMade = listFor(true)
const listIncoming = listFor(false)

// GET /bookings/:reference: one booking with all its people. Only the booker and the facility chosen can see it.
const getOne = async (req, res) => {
    const reference = req.params.reference
    if (!REFERENCE.test(reference)) return res.status(404).json({ error: 'Booking not found' })
    const rows = await db.query(
        `${ROW_SELECT} WHERE b.reference = $2 AND (b.booker_id = $1 OR b.facility_id = $1) ORDER BY b.arrival`,
        [req.auth.id, reference]
    )
    if (rows.rows.length === 0) return res.status(404).json({ error: 'Booking not found' })
    res.json({ booking: toCards(rows.rows, [reference])[0] })
}

// GET /bookings/pending-count: how many people this account has waiting, and how many more it may add.
// Regular users are limited (MAX_PENDING_PEOPLE_PER_USER); facilities are not, so limit and remaining are null.
const pendingCount = async (req, res) => {
    const pending = await db.withTransaction(async (client) => {
        await expireOverdue(client, req.auth.id)   // overdue bookings no longer count as waiting
        return (await client.query(`SELECT count(*)::int AS n FROM bookings WHERE booker_id = $1 AND status = 'pending'`, [req.auth.id])).rows[0].n
    })
    if (req.auth.role !== 'user') return res.json({ pending, limit: null, remaining: null })
    const limit = rules.MAX_PENDING_PEOPLE_PER_USER
    res.json({ pending, limit, remaining: Math.max(limit - pending, 0) })
}

// GET /bookings/people: the people this user has booked before, newest first, for quick repeat bookings.
// Read straight from past bookings; nothing is stored separately. A person is a name + blood group + Rh.
const people = async (req, res) => {
    const result = await db.query(
        `SELECT name, blood_group, rh, component AS last_component, last_booked, times_booked
           FROM (
             SELECT DISTINCT ON (lower(p.name), p.blood_group, p.rh)
                    p.name, p.blood_group::text AS blood_group, p.rh::text AS rh, p.component,
                    b.created_at AS last_booked,
                    count(*) OVER (PARTITION BY lower(p.name), p.blood_group, p.rh)::int AS times_booked
               FROM bookings b
               JOIN (SELECT booking_id, person_name AS name, blood_group, rh, component FROM donor_requests
                     UNION ALL
                     SELECT booking_id, patient_name, blood_group, rh, component FROM receiver_requests) p
                 ON p.booking_id = b.id
              WHERE b.booker_id = $1
              ORDER BY lower(p.name), p.blood_group, p.rh, b.arrival DESC
           ) latest
          ORDER BY last_booked DESC
          LIMIT 50`,
        [req.auth.id]
    )
    res.json({
        people: result.rows.map((r) => ({
            name: r.name,
            group: r.blood_group,
            rh: r.rh,
            lastComponent: r.last_component,
            lastBooked: r.last_booked,
            timesBooked: r.times_booked,
        })),
    })
}

// ---------------------------------------------------------------------------
// PATCH /bookings/:id/status   { status: "cancelled", reason } or { status: "completed" }
// :id is ONE person's booking row, so a group is handled person by person.
//   cancel   : the booker (a reason is needed) or the facility chosen (turning the person away)
//   complete : only the facility chosen
// A completed or cancelled booking is final.
// ---------------------------------------------------------------------------
// The change itself, used by the booker or facility (PATCH /bookings/:id/status) and by an admin
// (PATCH /admin/bookings/:id/status). Call inside a transaction. actor = { id, role }.
// An admin can complete or cancel any booking. The booker and the facility are told "an administrator"
// (no name). Every admin gets a second notice that names the admin who did it, unless notifyAdmins is
// false (used when deleting an account cancels many bookings at once).
const changeStatus = async (client, { id, status, reason, actor, notifyAdmins = true }) => {
    const row = (
        await client.query(
            `SELECT b.id, b.reference, b.type, b.status, b.booker_id, b.facility_id,
                    COALESCE(d.person_name, r.patient_name) AS person_name,
                    COALESCE(d.component, r.component) AS component,
                    COALESCE(d.blood_group::text, r.blood_group::text) AS blood_group,
                    COALESCE(d.rh::text, r.rh::text) AS rh
               FROM bookings b
               LEFT JOIN donor_requests d ON d.booking_id = b.id
               LEFT JOIN receiver_requests r ON r.booking_id = b.id
              WHERE b.id = $1
                FOR UPDATE OF b`,
            [id]
        )
    ).rows[0]

    const isAdmin = actor.role === 'admin'
    const isBooker = row && row.booker_id === actor.id
    const isFacility = row && row.facility_id === actor.id
    // Someone else's booking looks exactly like a booking that does not exist.
    if (!row || (!isAdmin && !isBooker && !isFacility)) throw new RuleError(404, { error: 'Booking not found' })
    if (status === 'completed' && !isAdmin && !isFacility) {
        throw new RuleError(403, { error: 'Only the facility can mark a booking as completed' })
    }
    if (row.status !== 'pending') {
        throw new RuleError(409, { error: `This booking is already ${row.status} and cannot change`, status: row.status })
    }

    await client.query('UPDATE bookings SET status = $2, note = $3 WHERE id = $1', [id, status, status === 'cancelled' ? reason : null])

    const actorName = isAdmin ? 'an administrator' : (await client.query('SELECT name FROM users WHERE id = $1', [actor.id])).rows[0].name
    const who = `${row.person_name} (${label(row.component)}, ${row.blood_group}${row.rh})`
    const message =
        status === 'cancelled'
            ? `Booking ${row.reference}: the ${typeWord(row.type)} for ${who} was cancelled by ${actorName}. Reason: ${reason}`
            : `Booking ${row.reference}: the ${typeWord(row.type)} for ${who} was marked completed by ${actorName}.`
    await createNotification(client, {
        recipientIds: [row.booker_id, row.facility_id],
        type: status === 'cancelled' ? 'booking_cancelled' : 'booking_completed',
        bookingId: id,
        message,
    })

    // The record for the admins: which admin did it, so the others can see it
    if (isAdmin && notifyAdmins) {
        const adminName = (await client.query('SELECT name FROM admins WHERE id = $1', [actor.id])).rows[0]?.name || 'An administrator'
        await createNotification(client, {
            recipientIds: await adminIds(client),
            type: status === 'cancelled' ? 'admin_booking_cancelled' : 'admin_booking_completed',
            bookingId: id,
            message:
                status === 'cancelled'
                    ? `Booking ${row.reference}: the ${typeWord(row.type)} for ${who} was cancelled by admin ${adminName}. Reason: ${reason}`
                    : `Booking ${row.reference}: the ${typeWord(row.type)} for ${who} was marked completed by admin ${adminName}.`,
        })
    }

    return { bookingId: id, reference: row.reference, status, note: status === 'cancelled' ? reason : null }
}

// PATCH /bookings/:id/status   { status: "cancelled", reason } or { status: "completed" }
// :id is ONE person's booking row, so a group is handled person by person.
//   cancel   : the booker (a reason is needed) or the facility chosen (turning the person away)
//   complete : only the facility chosen
// A completed or cancelled booking is final.
const setStatus = async (req, res) => {
    const id = req.params.id
    if (!UUID.test(id)) return res.status(404).json({ error: 'Booking not found' })
    const { status, reason } = req.body

    try {
        const updated = await db.withTransaction((client) => changeStatus(client, { id, status, reason, actor: req.auth }))
        res.json({ booking: updated })
    } catch (err) {
        if (err instanceof RuleError) return sendRuleError(res, err)
        if (err.code === '23514') return res.status(409).json({ error: 'This booking cannot change', code: 'rejected' })
        throw err
    }
}

module.exports = { create, listMade, listIncoming, getOne, pendingCount, people, setStatus, changeStatus, RuleError, sendRuleError, ROW_SELECT, toCards }