const db = require('../config/dbConn')
const { evaluateFacility, evaluatePerson, checkDate } = require('../utils/matching')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// What anyone may see about an APPROVED facility. No email, no hashes, no approval details.
// Closed dates that are already past are left out.
const FACILITY_COLUMNS = `
    u.id, u.name, u.state, u.city, u.phone,
    f.address, f.website, f.components_handled, f.stock_available, f.donation_needs, f.open_days, f.daily_limit,
    ARRAY(SELECT to_char(d, 'YYYY-MM-DD') FROM unnest(f.closed_dates) AS d WHERE d >= current_date ORDER BY d) AS closed_dates`

const mapsUrl = (row) =>
    'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(`${row.address}, ${row.city}, ${row.state}`)

const publicFacility = (row) => ({
    id: row.id,
    name: row.name,
    state: row.state,
    city: row.city,
    address: row.address,
    website: row.website,
    phone: row.phone,
    mapsUrl: mapsUrl(row),
    componentsHandled: row.components_handled,
    stockAvailable: row.stock_available,
    donationNeeds: row.donation_needs,
    openDays: row.open_days,
    dailyLimit: row.daily_limit,
    closedDates: row.closed_dates,
})

// The matching code wants camelCase lists; publicFacility already has them.

// GET /facilities/locations
// The states and cities that have at least one approved facility, for the two dropdowns.
// Spelling and capital letters do not split a place in two ("lagos" and "Lagos" are one).
const locations = async (req, res) => {
    const result = await db.query(
        `SELECT min(u.state) AS state, min(u.city) AS city, count(*)::int AS facilities
           FROM users u
           JOIN facility_details f ON f.user_id = u.id
          WHERE u.role = 'facility' AND f.approved
          GROUP BY lower(u.state), lower(u.city)
          ORDER BY lower(u.state), lower(u.city)`
    )
    const byState = new Map()
    for (const row of result.rows) {
        const key = row.state.toLowerCase()
        if (!byState.has(key)) byState.set(key, { state: row.state, cities: [] })
        byState.get(key).cities.push({ city: row.city, facilities: row.facilities })
    }
    res.json({ locations: [...byState.values()] })
}

// GET /facilities?state=&city=&page=&limit=
const list = async (req, res) => {
    const { state, city, page, limit } = req.query

    const total = await db.query(
        `SELECT count(*)::int AS n
           FROM users u JOIN facility_details f ON f.user_id = u.id
          WHERE u.role = 'facility' AND f.approved
            AND lower(u.state) = lower($1) 
            AND ($2::text IS NULL OR lower(u.city) = lower($2))`,
        [state, city || null]
    )
    const found = await db.query(
        `SELECT ${FACILITY_COLUMNS}
           FROM users u JOIN facility_details f ON f.user_id = u.id
          WHERE u.role = 'facility' AND f.approved
            AND lower(u.state) = lower($1) 
            AND ($2::text IS NULL OR lower(u.city) = lower($2))
          ORDER BY lower(u.name), u.id
          LIMIT $3 OFFSET $4`,
        [state, city || null, limit, (page - 1) * limit]
    )
    res.json({ total: total.rows[0].n, page, limit, facilities: found.rows.map(publicFacility) })
}

// How many people are already booked for a donation at each facility on a date (pending or completed).
// Returns a Map: facility id -> number. Used for the "fully booked" rule.
const takenOn = async (facilityIds, date) => {
    if (!date || facilityIds.length === 0) return new Map()
    const result = await db.query(
        `SELECT facility_id, count(*)::int AS n FROM bookings
          WHERE facility_id = ANY($1::uuid[]) AND booking_date = $2::date AND type = 'donate' AND status IN ('pending', 'completed')
          GROUP BY facility_id`,
        [facilityIds, date]
    )
    return new Map(result.rows.map((row) => [row.facility_id, row.n]))
}

// GET /facilities/:id   (only approved facilities; anything else looks like it does not exist)
// With ?type=&component=&group=&rh= (and optionally &date=) the reply also has "check": does this facility
// suit that one person, and is the date fine? Each problem says which form fields it is about:
//   check: { suitable, problems: [ { fields: ['component'] | ['group','rh'] | ['date'], reason, message } ] }
// A date is only checked for a donation (a request has a "needed by" date, so no open-day rules apply).
const getOne = async (req, res) => {
    const { id } = req.params
    if (!UUID.test(id)) return res.status(404).json({ error: 'Facility not found' })

    const found = await db.query(
        `SELECT ${FACILITY_COLUMNS}
           FROM users u JOIN facility_details f ON f.user_id = u.id
          WHERE u.id = $1 AND u.role = 'facility' AND f.approved`,
        [id]
    )
    if (!found.rows[0]) return res.status(404).json({ error: 'Facility not found' })
    const facility = publicFacility(found.rows[0])

    const { type, component, group, rh, date } = req.query
    if (!type) return res.json({ facility })

    const verdict = evaluatePerson(facility, { component, group, rh }, type)
    const problems = verdict.ok ? [] : [{ fields: verdict.fields, reason: verdict.reason, message: verdict.note }]
    if (date && type === 'donate') {
        const taken = (await takenOn([facility.id], date)).get(facility.id) || 0
        const wrong = checkDate(facility, date, taken, 1)
        if (wrong) problems.push({ fields: ['date'], reason: wrong.code, message: wrong.message })
    }
    res.json({ facility, check: { suitable: problems.length === 0, problems } })
}

// POST /facilities/match   { type, state, city, date?, people: [{ component, group, rh }] }
// Approved facilities in the city that suit AT LEAST ONE person in the group. Each one says which people
// it suits (match.people, in the same order as the request) and why not for the others. A facility that
// suits everyone is marked suitable: true and comes first. Facilities that suit nobody are left out.
// The date (donations only) never decides who is listed: a facility that is only wrong on the date is
// still returned, with match.date = { code, message } saying why (closed_weekday, closed_date, day_full).
const match = async (req, res) => {
    const { type, state, city, date, people } = req.body

    const found = await db.query(
        `SELECT ${FACILITY_COLUMNS}
           FROM users u JOIN facility_details f ON f.user_id = u.id
          WHERE u.role = 'facility' AND f.approved
            AND lower(u.state) = lower($1) AND lower(u.city) = lower($2)
          ORDER BY lower(u.name), u.id
          LIMIT 200`,
        [state, city]
    )

    const taken = type === 'donate' ? await takenOn(found.rows.map((row) => row.id), date) : new Map()

    const facilities = found.rows
        .map(publicFacility)
        .map((facility) => ({ ...facility, match: evaluateFacility(facility, people, type, { date, taken: taken.get(facility.id) || 0 }) }))
        .filter((facility) => facility.match.suitableCount > 0)
        // suits everyone first, then the ones that suit most people, then by name (the list is already by name)
        .sort((a, b) => Number(b.match.suitable) - Number(a.match.suitable) || b.match.suitableCount - a.match.suitableCount)

    res.json({
        type,
        anySuitable: facilities.some((facility) => facility.match.suitable),   // someone suits the whole group
        anyMatch: facilities.length > 0,                                        // someone suits at least one person
        facilities,
    })
}

module.exports = { locations, list, getOne, match }