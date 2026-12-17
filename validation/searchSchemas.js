const { z } = require('zod')
const { COMPONENTS } = require('../config/components')
const { BLOOD_GROUPS, RH_FACTORS } = require('../config/bloodTypes')
const { MAX_PEOPLE_PER_BOOKING } = require('../config/bookingRules')

const place = z.string().trim().min(1, 'Required').max(60, 'Too long')

// GET /facilities?state=Lagos&city=Ikeja&page=1&limit=50
const listQuery = z.object({
    state: place,
    city: place.optional(),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
})

const person = z
    .object({
        component: z.enum(COMPONENTS, { errorMap: () => ({ message: 'Unknown component' }) }),
        group: z.enum(BLOOD_GROUPS, { errorMap: () => ({ message: 'Blood group must be A, B, AB or O' }) }),
        rh: z.enum(RH_FACTORS, { errorMap: () => ({ message: 'Rh must be + or -' }) }),
    })
    .strict()

// POST /facilities/match: which facilities in a city suit everyone in a booking?
const matchBody = z.object({
    type: z.enum(['donate', 'request'], { errorMap: () => ({ message: 'type must be donate or request' }) }),
    state: place,
    city: place,
    people: z
        .array(person)
        .min(1, 'Add at least one person')
        .max(MAX_PEOPLE_PER_BOOKING, `At most ${MAX_PEOPLE_PER_BOOKING} people per booking`),
})

module.exports = { listQuery, matchBody }
