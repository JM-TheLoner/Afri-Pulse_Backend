const { z } = require('zod')

const page = z.coerce.number().int().min(1).max(10000).default(1)
const text = (max) => z.string().trim().min(1).max(max)

// GET /admin/users?role=&status=&q=&state=&city=&page=&limit=
//   status is for facilities: pending (waiting for approval, or not approved) or approved
const listUsers = z
    .object({
        role: z.enum(['user', 'facility']).optional(),
        status: z.enum(['pending', 'approved']).optional(),
        q: text(100).optional(),
        state: text(60).optional(),
        city: text(60).optional(),
        page,
        limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .refine((q) => !(q.role === 'user' && q.status), { message: 'status only applies to facilities', path: ['status'] })

// GET /admin/bookings?status=&type=&date=&facilityId=&bookerId=&accountId=&bookedBy=&reference=&page=&limit=
//   bookedBy: in_house (a facility booked at itself) or cross (someone else booked)
//   accountId: bookings made by OR at this account
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isRealDate = (t) => {
    const d = new Date(`${t}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t
}
const listBookings = z.object({
    status: z.enum(['pending', 'completed', 'cancelled']).optional(),
    type: z.enum(['donate', 'request']).optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealDate, 'That is not a real date').optional(),
    facilityId: z.string().regex(UUID, 'Not a valid id').optional(),
    bookerId: z.string().regex(UUID, 'Not a valid id').optional(),
    accountId: z.string().regex(UUID, 'Not a valid id').optional(),
    bookedBy: z.enum(['in_house', 'cross']).optional(),
    reference: text(20).optional(),
    page,
    limit: z.coerce.number().int().min(1).max(100).default(20),
})

// POST /admin/facilities/:id/reject  { reason }   (the reason is sent to the facility)
const reject = z.object({ reason: z.string().trim().min(3, 'Please give a reason').max(300, 'The reason is too long') })

// DELETE /admin/users/:id  { password }   (the admin's own password, asked again for this)
const removeAccount = z.object({ password: z.string().min(1, 'Enter your password').max(200, 'Password is too long') })

module.exports = { listUsers, listBookings, reject, removeAccount, UUID }