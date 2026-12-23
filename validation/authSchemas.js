const { z } = require('zod')
const { COMPONENTS } = require('../config/components')
const { passwordProblem } = require('../utils/passwords')

// Empty text boxes arrive as "". Treat them as "not provided".
const optional = (schema) =>
    z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional())

const name = z.string().trim().min(2, 'Name must be at least 2 characters').max(100, 'Name is too long')
const email = z.string().trim().toLowerCase().max(254, 'Email is too long').email('Enter a valid email address')
const phone = z.string().trim().regex(/^[0-9+()\-\s]{7,20}$/, 'Enter a valid phone number')
const place = z.string().trim().min(2, 'Too short').max(60, 'Too long')
const anyPassword = z.string().min(1, 'Enter a password').max(200, 'Password is too long')

// The password rules (length, common passwords, same as email) live in utils/passwords.js.
const checkPassword = (data, ctx, field) => {
    const problem = passwordProblem(data[field], data.email)
    if (problem) ctx.addIssue({ code: 'custom', path: [field], message: problem })
}

const registerUser = z
    .object({
        name,
        email,
        password: anyPassword,
        phone: optional(phone),
        state: optional(place),
        city: optional(place),
    })
    .superRefine((data, ctx) => checkPassword(data, ctx, 'password'))

const registerFacility = z
    .object({
        name,
        email,
        password: anyPassword,
        phone,
        state: place,
        city: place,
        address: z.string().trim().min(5, 'Enter the full address').max(200, 'Address is too long'),
        componentsHandled: z
            .array(z.enum(COMPONENTS), { invalid_type_error: 'Choose the components you handle' })
            .min(1, 'Choose at least one component')
            .max(COMPONENTS.length)
            .refine((list) => new Set(list).size === list.length, 'Each component can only be listed once')
    })
    .superRefine((data, ctx) => checkPassword(data, ctx, 'password'))

const login = z.object({ email, password: anyPassword })

const forgot = z.object({ email })

const reset = z
    .object({
        token: z.string().regex(/^[0-9a-f]{96}$/, 'This reset link is not valid'),
        password: anyPassword,
    })
    .superRefine((data, ctx) => checkPassword(data, ctx, 'password'))

const changePassword = z
    .object({ currentPassword: anyPassword, newPassword: anyPassword })
    .superRefine((data, ctx) => {
        checkPassword(data, ctx, 'newPassword')
        if (data.currentPassword === data.newPassword) {
            ctx.addIssue({ code: 'custom', path: ['newPassword'], message: 'Choose a password different from the current one' })
        }
    })

module.exports = { registerUser, registerFacility, login, forgot, reset, changePassword }
