// One notification is one row with a list of everyone who receives it (recipient_ids).
// Call this inside the same transaction as the thing that caused the notification.
// "client" is the transaction client from db.withTransaction, or the db module itself.
const createNotification = async (client, { recipientIds, type, message, bookingId = null, facilityId = null }) => {
    const ids = [...new Set(recipientIds)]
    if (ids.length === 0) return
    await client.query(
        `INSERT INTO notifications (recipient_ids, booking_id, facility_id, type, message)
         VALUES ($1::uuid[], $2, $3, $4, $5)`,
        [ids, bookingId, facilityId, type, message]
    )
}

// The ids of every admin, for notifications that go to all of them.
const adminIds = async (client) => {
    const result = await client.query('SELECT id FROM admins')
    return result.rows.map((row) => row.id)
}

module.exports = { createNotification, adminIds }
