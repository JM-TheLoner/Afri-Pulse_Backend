// Loads .env and checks it before anything else starts, so a missing setting stops the server with a clear message instead of failing later in a confusing way.
// Every other file reads settings from here, not from process.env directly.

require('dotenv').config()

const required = ['DATABASE_URL', 'ACCESS_TOKEN_SECRET', 'REFRESH_TOKEN_SECRET']
const missing = required.filter((name) => !process.env[name])
if (missing.length) {
    console.error(`Missing settings in .env: ${missing.join(', ')}`)
    process.exit(1)
}

for (const name of ['ACCESS_TOKEN_SECRET', 'REFRESH_TOKEN_SECRET']) {
    if (process.env[name].length < 32) {
        console.error(`${name} is too short. Use at least 32 random characters.`)
        process.exit(1)
    }
}
if (process.env.ACCESS_TOKEN_SECRET === process.env.REFRESH_TOKEN_SECRET) {
    console.error('ACCESS_TOKEN_SECRET and REFRESH_TOKEN_SECRET must be different.')
    process.exit(1)
}

const nodeEnv = process.env.NODE_ENV || 'development'

const sameSite = (process.env.COOKIE_SAMESITE || 'lax').toLowerCase()
if (!['lax', 'strict', 'none'].includes(sameSite)) {
    console.error('COOKIE_SAMESITE must be lax, strict or none.')
    process.exit(1)
}

// How many proxies sit between the internet and this server (0 when running on your own computer). 
// Needed so rate limits see each visitor's real IP and not the host's proxy.
const rawTrustProxy = process.env.TRUST_PROXY
const trustProxy = rawTrustProxy === undefined || rawTrustProxy.trim() === '' ? 0 : Number(rawTrustProxy)
if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 5) {
    console.error('TRUST_PROXY must be a whole number from 0 to 5.')
    process.exit(1)
}

const smtp = {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.MAIL_FROM,
}
smtp.configured = Boolean(smtp.host && smtp.user && smtp.pass && smtp.from)

module.exports = Object.freeze({
    port: Number(process.env.PORT) || 1002,
    nodeEnv,
    databaseUrl: process.env.DATABASE_URL,
    databaseSsl: process.env.DATABASE_SSL === 'true',
    accessTokenSecret: process.env.ACCESS_TOKEN_SECRET,
    refreshTokenSecret: process.env.REFRESH_TOKEN_SECRET,
    extraOrigins: (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    frontendUrl: (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, ''),
    cookieSameSite: sameSite,
    // Browsers require "secure" when SameSite is none. Always secure in production.
    cookieSecure: nodeEnv === 'production' || sameSite === 'none',
    smtp: Object.freeze(smtp),
})
