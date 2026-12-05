const db = require('../config/dbConn')
const { hashPassword } = require('../utils/passwords')
const { emailInUse } = require('../utils/accounts')
const { createNotification, adminIds } = require('../utils/notify')

const EMAIL_TAKEN = { error: 'An account with this email already exists' }

// A unique violation means the email was taken between our check and the insert (or the
// database trigger refused it because the email belongs to an admin).
const isEmailClash = (err) => err && err.code === '23505'

// POST /register/user   (the individual sign-up sheet)
const registerUser = async (req, res) => {
    const { name, email, password, phone, state, city } = req.body

    if (await emailInUse(email)) return res.status(409).json(EMAIL_TAKEN)

    const passwordHash = await hashPassword(password)
    try {
        await db.query(
            `INSERT INTO users (name, email, password_hash, role, phone, state, city)
             VALUES ($1, $2, $3, 'user', $4, $5, $6)`,
            [name, email, passwordHash, phone ?? null, state ?? null, city ?? null]
        )
    } catch (err) {
        if (isEmailClash(err)) return res.status(409).json(EMAIL_TAKEN)
        throw err
    }
    res.status(201).json({ message: 'Account created. You can now log in.' })
}

// POST /register/facility   (the facility sign-up sheet)
// The facility is created hidden (approved = false) and every admin gets a notification.
const registerFacility = async (req, res) => {
    const { name, email, password, phone, state, city, address, componentsHandled } = req.body

    if (await emailInUse(email)) return res.status(409).json(EMAIL_TAKEN)

    const passwordHash = await hashPassword(password)
    try {
        // One transaction: the account, its details and the admin notification are saved
        // together or not at all.
        await db.withTransaction(async (client) => {
            const created = await client.query(
                `INSERT INTO users (name, email, password_hash, role, phone, state, city)
                 VALUES ($1, $2, $3, 'facility', $4, $5, $6)
                 RETURNING id`,
                [name, email, passwordHash, phone, state, city]
            )
            const facilityId = created.rows[0].id

            await client.query(
                `INSERT INTO facility_details (user_id, address, components_handled)
                 VALUES ($1, $2, $3::text[])`,
                [facilityId, address, componentsHandled]
            )

            await createNotification(client, {
                recipientIds: await adminIds(client),
                type: 'facility_signup',
                facilityId,
                message: `${name} (${city}, ${state}) signed up as a facility and needs approval`,
            })
        })
    } catch (err) {
        if (isEmailClash(err)) return res.status(409).json(EMAIL_TAKEN)
        throw err
    }
    res.status(201).json({
        message: 'Facility account created. You can log in now. It will appear to the public after an admin approves it.',
    })
}

module.exports = { registerUser, registerFacility }
