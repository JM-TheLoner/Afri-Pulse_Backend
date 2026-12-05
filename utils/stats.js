const db = require('../config/dbConn')
const rules = require('../config/bookingRules')
const { todayIn } = require('./dates')

// Statistics are COUNTS OF PEOPLE (one booking row = one person = one donation or one unit of care).
// The site never records quantities. "Completed" is what counts as really donated or received.
//
// "where" is a fixed piece of SQL chosen in this file (never from a request), written against the
// alias b for bookings. The id, when there is one, is always passed as $1.
const typeLabel = { donate: 'donations', request: 'requests' }

const last12Months = () => {
    const [year, month] = todayIn(rules.BOOKING_TIMEZONE).split('-').map(Number)
    const months = []
    for (let i = 11; i >= 0; i--) {
        const d = new Date(Date.UTC(year, month - 1 - i, 1))
        months.push(d.toISOString().slice(0, 7))
    }
    return months
}

const bookingBlocks = async (where, params) => {
    const byStatus = await db.query(
        `SELECT b.type, b.status, count(*)::int AS n FROM bookings b WHERE ${where} GROUP BY b.type, b.status`,
        params
    )
    const byComponent = await db.query(
        `SELECT b.type, COALESCE(d.component, r.component) AS component, count(*)::int AS n
           FROM bookings b
           LEFT JOIN donor_requests d ON d.booking_id = b.id
           LEFT JOIN receiver_requests r ON r.booking_id = b.id
          WHERE ${where} AND b.status = 'completed'
          GROUP BY b.type, COALESCE(d.component, r.component)
          ORDER BY n DESC, component`,
        params
    )
    // Where it happened: the facility's state and city (spelling and capitals do not split a place).
    // A facility that has since been deleted has no location, so it comes out as null / null.
    const byLocation = await db.query(
        `SELECT b.type, min(fu.state) AS state, min(fu.city) AS city, count(*)::int AS n
           FROM bookings b
           LEFT JOIN users fu ON fu.id = b.facility_id
          WHERE ${where} AND b.status = 'completed'
          GROUP BY b.type, lower(fu.state), lower(fu.city)
          ORDER BY n DESC, min(fu.state), min(fu.city)`,
        params
    )
    const lastDone = await db.query(
        `SELECT b.type, max(b.booking_date)::text AS last FROM bookings b WHERE ${where} AND b.status = 'completed' GROUP BY b.type`,
        params
    )
    const monthly = await db.query(
        `SELECT to_char(b.booking_date, 'YYYY-MM') AS month, b.type, count(*)::int AS n
           FROM bookings b
          WHERE ${where} AND b.status = 'completed'
            AND b.booking_date >= (date_trunc('month', $${params.length + 1}::date) - interval '11 months')::date
          GROUP BY 1, 2`,
        [...params, todayIn(rules.BOOKING_TIMEZONE)]
    )

    const out = { monthly: last12Months().map((month) => ({ month, donations: 0, requests: 0 })) }
    for (const type of Object.keys(typeLabel)) {
        const block = { total: 0, pending: 0, completed: 0, cancelled: 0 }
        for (const row of byStatus.rows) if (row.type === type) { block[row.status] = row.n; block.total += row.n }
        block.lastCompleted = (lastDone.rows.find((x) => x.type === type) || {}).last || null
        block.byComponent = byComponent.rows.filter((x) => x.type === type).map((x) => ({ component: x.component, count: x.n }))
        block.byLocation = byLocation.rows.filter((x) => x.type === type).map((x) => ({ state: x.state, city: x.city, count: x.n }))
        out[typeLabel[type]] = block
    }
    for (const row of monthly.rows) {
        const slot = out.monthly.find((m) => m.month === row.month)
        if (slot) slot[typeLabel[row.type]] = row.n
    }
    return out
}

// A regular user: the bookings this user MADE (including people booked for, who may have no account).
const userStats = async (id) => ({ scope: 'user', ...(await bookingBlocks('b.booker_id = $1', [id])) })

// A facility: the bookings made AT this facility.
const facilityStats = async (id) => ({ scope: 'facility', ...(await bookingBlocks('b.facility_id = $1', [id])) })

// Everything on the platform (admins only).
const platformStats = async () => {
    const people = await db.query(
        `SELECT count(*) FILTER (WHERE u.role = 'user')::int AS users,
                count(*) FILTER (WHERE u.role = 'facility')::int AS facilities,
                count(*) FILTER (WHERE u.role = 'facility' AND f.approved)::int AS approved,
                count(*) FILTER (WHERE u.role = 'facility' AND NOT f.approved)::int AS pending,
                count(*) FILTER (WHERE u.created_at >= now() - interval '30 days')::int AS new_last_30_days
           FROM users u LEFT JOIN facility_details f ON f.user_id = u.id`
    )
    const p = people.rows[0]
    return {
        scope: 'platform',
        users: { total: p.users, newLast30Days: p.new_last_30_days },
        facilities: { total: p.facilities, approved: p.approved, pending: p.pending },
        ...(await bookingBlocks('true', [])),
    }
}

// The few numbers anyone may see (for the Home page). Totals only: no names, no places of individuals,
// nothing about any account. Only approved facilities are counted.
const publicStats = async () => {
    const result = await db.query(
        `SELECT
            (SELECT count(*)::int FROM bookings WHERE type = 'donate' AND status = 'completed') AS donations_completed,
            (SELECT count(*)::int FROM bookings WHERE type = 'request' AND status = 'completed') AS requests_completed,
            (SELECT count(*)::int FROM facility_details WHERE approved) AS facilities,
            (SELECT count(DISTINCT lower(u.state))::int FROM users u JOIN facility_details f ON f.user_id = u.id
              WHERE f.approved AND u.state IS NOT NULL) AS states`
    )
    const row = result.rows[0]
    return {
        donationsCompleted: row.donations_completed,
        requestsCompleted: row.requests_completed,
        facilities: row.facilities,
        states: row.states,
    }
}

module.exports = { userStats, facilityStats, platformStats, publicStats }
