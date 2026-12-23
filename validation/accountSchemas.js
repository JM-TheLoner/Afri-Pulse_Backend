const { z } = require('zod')
const { COMPONENTS } = require('../config/components')
const { BLOOD_GROUPS, RH_FACTORS } = require('../config/bloodTypes')

// In an update, a field that is missing means "leave it alone". For optional text, "" or null
// means "clear it".
const clearable = (schema) => z.preprocess((v) => (v === '' ? null : v), schema.nullable().optional())

const name = z.string().trim().min(2, 'Name must be at least 2 characters').max(100, 'Name is too long')
const phone = z.string().trim().regex(/^[0-9+()\-\s]{7,20}$/, 'Enter a valid phone number')
const place = z.string().trim().min(2, 'Too short').max(60, 'Too long')
const address = z.string().trim().min(5, 'Enter the full address').max(200, 'Address is too long')

// A website: "www.example.com", "example.com" or a full "https://..." address. "https://" is added when it is
// missing. Only http and https are allowed, so a "javascript:" address can never be saved.
const WEBSITE_HOST =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i

const isWebAddress = (text) => {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed.length === 0 || trimmed.length > 251) return null

  try {
    const url = new URL(trimmed)
    const isHttp = url.protocol === 'http:' || url.protocol === 'https:'
    const validHost =
      url.hostname.length <= 253 &&
      WEBSITE_HOST.test(url.hostname) &&
      /\.[a-z]{2,}$/i.test(url.hostname)

    if (!isHttp || !validHost || url.username || url.password) {
      return null
    }

    return url.href
  } catch {
    return null
  }
}
const website = z
    .string()
    .trim()
    .max(200, 'Website is too long')
    .regex(/^\S+$/, 'Enter a valid website')
    .transform((text) => (/^https?:\/\//i.test(text) ? text : `https://${text}`))
    .refine(isWebAddress, 'Enter a valid website')

const notEmpty = (obj) => Object.keys(obj).length > 0
const NOTHING = { message: 'Nothing to update' }

// ---- a regular user: name, phone, state and city ----
const updateUser = z
    .object({
        name: name.optional(),
        phone: clearable(phone),
        state: clearable(place),
        city: clearable(place),
    })
    .refine(notEmpty, NOTHING)

// ---- a facility ----
// One stock or need entry: which component, and which blood group and Rh.
//   { "component": "platelets", "group": "A", "rh": "+" }
const bloodEntry = z
    .object({
        component: z.enum(COMPONENTS, { errorMap: () => ({ message: 'Unknown component' }) }),
        group: z.enum(BLOOD_GROUPS, { errorMap: () => ({ message: 'Blood group must be A, B, AB or O' }) }),
        rh: z.enum(RH_FACTORS, { errorMap: () => ({ message: 'Rh must be + or -' }) }),
    })
    .strict()

// The whole list is sent every time and replaces the old one. Repeats are dropped.
const MAX_ENTRIES = COMPONENTS.length * BLOOD_GROUPS.length * RH_FACTORS.length
const bloodList = z.array(bloodEntry).max(MAX_ENTRIES, 'Too many entries')

const isRealDate = (text) => {
    const d = new Date(`${text}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text
}
const closedDate = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
    .refine(isRealDate, 'That is not a real date')
    .refine((text) => text <= new Date(Date.now() + 3 * 366 * 864e5).toISOString().slice(0, 10), 'Too far in the future')

const updateFacility = z
    .object({
        // name, state, city and address say WHO and WHERE the facility is. Changing any of them
        // takes away its approval until an admin approves it again.
        name: name.optional(),
        state: place.optional(),
        city: place.optional(),
        phone: phone.optional(),
        address: address.optional(),
        // optional; "" or null removes it. Changing it never affects approval.
        website: clearable(website),
        componentsHandled: z
            .array(z.enum(COMPONENTS, { errorMap: () => ({ message: 'Unknown component' }) }))
            .min(1, 'Choose at least one component')
            .max(COMPONENTS.length)
            .refine((list) => new Set(list).size === list.length, 'Each component can only be listed once')
            .optional(),
        stockAvailable: bloodList.optional(),
        donationNeeds: bloodList.optional(),
        // 1 = Monday ... 7 = Sunday. An empty list means no days are open for donation bookings.
        openDays: z.array(z.number().int().min(1, 'Days are 1 to 7').max(7, 'Days are 1 to 7')).max(7).optional(),
        // The most people the facility can attend to in a day. null means no limit.
        dailyLimit: z.number().int('Must be a whole number').min(1, 'Must be at least 1').max(100000, 'Too large').nullable().optional(),
        closedDates: z.array(closedDate).max(200, 'Too many dates').optional(),
    })
    .refine(notEmpty, NOTHING)

// Deleting an account asks for the password again.
const deleteAccount = z.object({ password: z.string().min(1, 'Enter your password').max(200, 'Password is too long') })

module.exports = { updateUser, updateFacility, deleteAccount }