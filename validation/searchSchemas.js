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

const isRealDate = (text) => {
    const d = new Date(`${text}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text
}
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD').refine(isRealDate, 'That is not a real date')
const type = z.enum(['donate', 'request'], { errorMap: () => ({ message: 'type must be donate or request' }) })

const person = z
    .object({
        component: z.enum(COMPONENTS, { errorMap: () => ({ message: 'Unknown component' }) }),
        group: z.enum(BLOOD_GROUPS, { errorMap: () => ({ message: 'Blood group must be A, B, AB or O' }) }),
        rh: z.enum(RH_FACTORS, { errorMap: () => ({ message: 'Rh must be + or -' }) }),
    })
    .strict()

// POST /facilities/match: which facilities in a city suit the people in a booking?
// date (optional, donations only): the answer also says, for each facility, whether the date is a problem.
// The date never removes a facility from the list.
const matchBody = z.object({
    type,
    state: place,
    city: place,
    date: date.optional(),
    people: z
        .array(person)
        .min(1, 'Add at least one person')
        .max(MAX_PEOPLE_PER_BOOKING, `At most ${MAX_PEOPLE_PER_BOOKING} people per booking`),
})

// GET /facilities/:id?type=&component=&group=&rh=&date=   (all optional, but the first four go together)
// Without them the facility is returned as before. With them the reply also has a "check" for that
// one person (and the date, if given). A "+" that arrived as a space in the address is read as "+".
const oneQuery = z
    .object({
        type: type.optional(),
        component: z.enum(COMPONENTS, { errorMap: () => ({ message: 'Unknown component' }) }).optional(),
        group: z.enum(BLOOD_GROUPS, { errorMap: () => ({ message: 'Blood group must be A, B, AB or O' }) }).optional(),
        rh: z.preprocess((v) => (v === ' ' ? '+' : v), z.enum(RH_FACTORS, { errorMap: () => ({ message: 'Rh must be + or -' }) }).optional()),
        date: date.optional(),
    })
    .superRefine((q, ctx) => {
        const given = ['type', 'component', 'group', 'rh'].filter((key) => q[key] !== undefined)
        if (given.length > 0 && given.length < 4) {
            for (const key of ['type', 'component', 'group', 'rh']) {
                if (q[key] === undefined) ctx.addIssue({ code: 'custom', path: [key], message: 'Required with the other check fields' })
            }
        }
        if (q.date !== undefined && given.length === 0) {
            ctx.addIssue({ code: 'custom', path: ['type'], message: 'A date needs type, component, group and rh too' })
        }
    })

module.exports = { listQuery, matchBody, oneQuery }