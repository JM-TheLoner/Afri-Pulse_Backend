const { z } = require('zod')
const { COMPONENTS } = require('../config/components')
const { BLOOD_GROUPS, RH_FACTORS } = require('../config/bloodTypes')
const { MAX_PEOPLE_PER_BOOKING } = require('../config/bookingRules')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isRealDate = (text) => {
    const d = new Date(`${text}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text
}
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD').refine(isRealDate, 'That is not a real date')

// One person being booked. For a donation this is the donor; for a request it is the patient.
const person = z.object({
    name: z.string().trim().min(2, 'Enter the full name').max(100, 'Name is too long'),
    component: z.enum(COMPONENTS, { errorMap: () => ({ message: 'Unknown component' }) }),
    group: z.enum(BLOOD_GROUPS, { errorMap: () => ({ message: 'Blood group must be A, B, AB or O' }) }),
    rh: z.enum(RH_FACTORS, { errorMap: () => ({ message: 'Rh must be + or -' }) }),
})

// POST /bookings
// One facility and one date per group (one booking number). People for the same facility and date go in one
// group; the same facility on a different date is a different group. At most 3 people in total.
const createBooking = z
    .object({
        type: z.enum(['donate', 'request'], { errorMap: () => ({ message: 'type must be donate or request' }) }),
        groups: z
            .array(
                z.object({
                    facilityId: z.string().regex(UUID, 'Not a valid facility id').transform((s) => s.toLowerCase()),
                    date,
                    people: z.array(person).min(1, 'Add at least one person').max(MAX_PEOPLE_PER_BOOKING, `At most ${MAX_PEOPLE_PER_BOOKING} people`),
                })
            )
            .min(1, 'Add at least one facility')
            .max(MAX_PEOPLE_PER_BOOKING, `At most ${MAX_PEOPLE_PER_BOOKING} bookings at a time`),
    })
    .superRefine((body, ctx) => {
        const total = body.groups.reduce((sum, g) => sum + g.people.length, 0)
        if (total > MAX_PEOPLE_PER_BOOKING) {
            ctx.addIssue({ code: 'custom', path: ['groups'], message: `At most ${MAX_PEOPLE_PER_BOOKING} people in total` })
        }
        const seenGroups = new Set()
        const seenPeople = new Set()
        body.groups.forEach((g, i) => {
            const groupKey = `${g.facilityId}|${g.date}`
            if (seenGroups.has(groupKey)) {
                ctx.addIssue({ code: 'custom', path: ['groups', i, 'date'], message: 'This facility and date appear twice; put its people in one group' })
            }
            seenGroups.add(groupKey)
            g.people.forEach((p, j) => {
                const key = [p.name.toLowerCase(), p.component, p.group, p.rh].join('|')
                if (seenPeople.has(key)) ctx.addIssue({ code: 'custom', path: ['groups', i, 'people', j], message: 'This person is listed twice' })
                seenPeople.add(key)
            })
        })
    })

// PATCH /bookings/:id/status   (:id is one person's booking row)
const setStatus = z.discriminatedUnion(
    'status',
    [
        z.object({ status: z.literal('completed') }),
        z.object({
            status: z.literal('cancelled'),
            reason: z.string().trim().min(3, 'Please give a reason').max(300, 'The reason is too long'),
        }),
    ],
    { errorMap: () => ({ message: 'status must be completed or cancelled' }) }
)

// GET /bookings and GET /bookings/incoming
const listQuery = z.object({
    status: z.enum(['pending', 'completed', 'cancelled']).optional(),
    type: z.enum(['donate', 'request']).optional(),
    date: date.optional(),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
})

module.exports = { createBooking, setStatus, listQuery, UUID }