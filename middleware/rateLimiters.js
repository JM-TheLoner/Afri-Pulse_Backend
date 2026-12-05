// The actual limits. Change the numbers here. Each limiter is used on the routes it names.
const { rateLimit } = require('./rateLimit')

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

const byIp = (req) => req.ip
// The email in the request body, in the same form the account uses (lowercase). Not a real check
// of the email, only a label for counting. A request with no email is not counted here.
const bodyEmail = (req) =>
    req.body && typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : null

module.exports = {
    // Everything, per IP. A high ceiling that stops floods without bothering normal use.
    globalLimiter: rateLimit({ windowMs: 15 * MINUTE, max: 500, key: byIp }),

    // Sign-ups, per IP.
    registerLimiter: rateLimit({ windowMs: HOUR, max: 10, key: byIp }),

    // Login: only FAILED attempts count. 5 wrong tries for one email from one IP, and 30 wrong
    // tries from one IP across all emails (stops one machine trying many accounts).
    // Counted per IP+email, so a stranger cannot lock YOU out by guessing your email elsewhere.
    loginIpLimiter: rateLimit({ windowMs: 15 * MINUTE, max: 30, key: byIp, skipSuccessful: true }),
    loginAccountLimiter: rateLimit({
        windowMs: 15 * MINUTE,
        max: 5,
        key: (req) => (bodyEmail(req) === null ? null : `${req.ip}|${bodyEmail(req)}`),
        skipSuccessful: true,
    }),

    // "Forgot password" sends an email, so it is limited per IP and per email (stops someone
    // flooding one person's inbox). The reply is the same whether or not the email exists.
    forgotIpLimiter: rateLimit({ windowMs: HOUR, max: 5, key: byIp }),
    forgotEmailLimiter: rateLimit({ windowMs: HOUR, max: 3, key: bodyEmail }),

    // Using a reset link: failed tries only.
    resetLimiter: rateLimit({ windowMs: HOUR, max: 10, key: byIp, skipSuccessful: true }),

    // Changing a password while logged in: failed tries only, per account.
    changePasswordLimiter: rateLimit({
        windowMs: 15 * MINUTE,
        max: 5,
        key: (req) => (req.auth ? req.auth.id : null),
        skipSuccessful: true,
    }),

    // Saving changes to My Account, per logged-in account.
    accountWriteLimiter: rateLimit({
        windowMs: 15 * MINUTE,
        max: 60,
        key: (req) => (req.auth ? req.auth.id : null),
    }),

    // Deleting an account: failed password tries only, per account.
    deleteAccountLimiter: rateLimit({
        windowMs: 15 * MINUTE,
        max: 5,
        key: (req) => (req.auth ? req.auth.id : null),
        skipSuccessful: true,
    }),

    // Making bookings, per logged-in account. Each form can make up to 3 bookings, so this is plenty.
    bookingCreateLimiter: rateLimit({
        windowMs: 15 * MINUTE,
        max: 20,
        key: (req) => (req.auth ? req.auth.id : null),
    }),

    // Cancelling or completing a booking, per logged-in account.
    bookingWriteLimiter: rateLimit({
        windowMs: 15 * MINUTE,
        max: 60,
        key: (req) => (req.auth ? req.auth.id : null),
    }),

    // Admin changes (editing accounts, approving, cancelling bookings), per admin.
    adminWriteLimiter: rateLimit({
        windowMs: 15 * MINUTE,
        max: 120,
        key: (req) => (req.auth ? req.auth.id : null),
    }),

    // Removing an account asks for the admin's password again: failed tries only, per admin.
    adminDeleteLimiter: rateLimit({
        windowMs: 15 * MINUTE,
        max: 5,
        key: (req) => (req.auth ? req.auth.id : null),
        skipSuccessful: true,
    }),

    // The public totals on the Home page (no login), per IP.
    publicStatsLimiter: rateLimit({ windowMs: 15 * MINUTE, max: 120, key: byIp }),

    // Searching facilities is public (no login), so it is limited per IP.
    searchLimiter: rateLimit({ windowMs: 15 * MINUTE, max: 120, key: byIp }),

    // The frontend refreshes quietly in the background, so this is generous.
    refreshLimiter: rateLimit({ windowMs: 15 * MINUTE, max: 120, key: byIp }),
}
