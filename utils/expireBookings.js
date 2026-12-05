const db = require('../config/dbConn')
const rules = require('../config/bookingRules')
const { todayIn, addDays } = require('./dates')
const { createNotification } = require('./notify')
const { logEvents } = require('../middleware/logEvents')

const label = (component) => component.replace(/_/g, ' ')

// A booking still "pending" after its date has passed becomes cancelled, with the note
// "Not completed by due date". Both sides get one notice for each. Pass an account id to
// look only at that account's bookings (as the booker or the facility). Call it inside a
// transaction (client) so the changes and the notices are made together.
// Safe to run at any time and from several places at once: a booking already changed by someone
// else (the facility just completed it, say) is skipped, never changed twice.
const expireOverdue = async (client, accountId = null) => {
    const cutoff = addDays(todayIn(rules.BOOKING_TIMEZONE), -rules.BOOKING_GRACE_DAYS)
    const expired = await client.query(
        `UPDATE bookings SET status = 'cancelled', note = $1
          WHERE status = 'pending' AND booking_date < $2::date
            AND ($3::uuid IS NULL OR booker_id = $3::uuid OR facility_id = $3::uuid)
      RETURNING id`,
        [rules.EXPIRED_NOTE, cutoff, accountId]
    )
    if (expired.rows.length === 0) return 0
    // the details for the notices
    const result = await client.query(
        `SELECT b.id, b.reference, b.type, b.booker_id, b.facility_id, fu.name AS facility_name,
                COALESCE(d.person_name, r.patient_name) AS person_name,
                COALESCE(d.component, r.component) AS component,
                COALESCE(d.blood_group::text, r.blood_group::text) AS blood_group,
                COALESCE(d.rh::text, r.rh::text) AS rh
           FROM bookings b
           LEFT JOIN users fu ON fu.id = b.facility_id
           LEFT JOIN donor_requests d ON d.booking_id = b.id
           LEFT JOIN receiver_requests r ON r.booking_id = b.id
          WHERE b.id = ANY($1::uuid[])
          ORDER BY b.reference, b.arrival`,
        [expired.rows.map((row) => row.id)]
    )
    for (const row of result.rows) {
        const word = row.type === 'donate' ? 'donation' : 'blood request'
        await createNotification(client, {
            recipientIds: [row.booker_id, row.facility_id],
            type: 'booking_expired',
            bookingId: row.id,
            message:
                `Booking ${row.reference}: the ${word} for ${row.person_name} (${label(row.component)}, ${row.blood_group}${row.rh}) ` +
                `at ${row.facility_name} was cancelled automatically. Reason: ${rules.EXPIRED_NOTE}`,
        })
    }
    return expired.rows.length
}

// Runs once when the server starts and then every hour. A failure is logged and the next run tries again.
const startExpirySweep = () => {
    const run = async () => {
        try {
            const n = await db.withTransaction((client) => expireOverdue(client))
            if (n > 0) console.log(`Cancelled ${n} overdue booking(s)`)
        } catch (err) {
            logEvents(`${err.name}: ${err.message}`, 'errLog.txt')
        }
    }
    run()
    return setInterval(run, 60 * 60 * 1000).unref()   // unref: this timer alone never keeps the server alive
}

module.exports = { expireOverdue, startExpirySweep }
