const db = require('../config/dbConn')

// GET /notifications?page=&limit=
// The notifications addressed to the logged-in account (a user, a facility or an admin), newest first.
// Who you are comes from the token. A notification is one row shared by everyone it is addressed to,
// so recipient_ids (other people's ids) is never sent: only the text and what it is about.
const list = async (req, res) => {
    const { page, limit } = req.query
    const me = req.auth.id

    const total = await db.query('SELECT count(*)::int AS n FROM notifications WHERE recipient_ids @> ARRAY[$1]::uuid[]', [me])
    const result = await db.query(
        `SELECT n.id, n.type, n.message, n.created_at, n.facility_id, b.reference AS booking_reference
           FROM notifications n
           LEFT JOIN bookings b ON b.id = n.booking_id
          WHERE n.recipient_ids @> ARRAY[$1]::uuid[]
          ORDER BY n.created_at DESC, n.id DESC
          LIMIT $2 OFFSET $3`,
        [me, limit, (page - 1) * limit]
    )

    res.json({
        total: total.rows[0].n,
        page,
        limit,
        notifications: result.rows.map((row) => ({
            id: row.id,
            type: row.type,
            message: row.message,
            createdAt: row.created_at,
            // lets the frontend open the booking (booking notices) or the facility (admin notices)
            bookingReference: row.booking_reference,
            facilityId: row.facility_id,
        })),
    })
}

module.exports = { list }
