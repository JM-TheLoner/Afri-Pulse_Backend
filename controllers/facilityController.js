const db = require('../config/dbConn')
const { evaluateFacility } = require('../utils/matching')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// What anyone may see about an APPROVED facility. No email, no hashes, no approval details.
// Closed dates that are already past are left out.
const FACILITY_COLUMNS = `
    u.id, u.name, u.state, u.city, u.phone,
    f.address, f.components_handled, f.stock_available, f.donation_needs, f.open_days, f.daily_limit,
    ARRAY(SELECT to_char(d, 'YYYY-MM-DD') FROM unnest(f.closed_dates) AS d WHERE d >= current_date ORDER BY d) AS closed_dates`

const mapsUrl = (row) =>
    'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(`${row.address}, ${row.city}, ${row.state}`)

const publicFacility = (row) => ({
    id: row.id,
    name: row.name,
    state: row.state,
    city: row.city,
    address: row.address,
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
// GET /facilities?state=&city=&page=&limit=
// City is optional. With no city, every approved facility in the state is returned.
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

// GET /facilities/:id   (only approved facilities; anything else looks like it does not exist)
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
    res.json({ facility: publicFacility(found.rows[0]) })
}

// POST /facilities/match   { type, state, city, people: [{ component, group, rh }] }
// Approved facilities in the city that suit AT LEAST ONE person in the group. Each one says which people
// it suits (match.people, in the same order as the request) and why not for the others. A facility that
// suits everyone is marked suitable: true and comes first. Facilities that suit nobody are left out.
const match = async (req, res) => {
    const { type, state, city, people } = req.body

    const found = await db.query(
        `SELECT ${FACILITY_COLUMNS}
           FROM users u JOIN facility_details f ON f.user_id = u.id
          WHERE u.role = 'facility' AND f.approved
            AND lower(u.state) = lower($1) AND lower(u.city) = lower($2)
          ORDER BY lower(u.name), u.id
          LIMIT 200`,
        [state, city]
    )

    const facilities = found.rows
        .map(publicFacility)
        .map((facility) => ({ ...facility, match: evaluateFacility(facility, people, type) }))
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
