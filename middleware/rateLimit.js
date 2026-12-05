// A simple "too many requests" guard that keeps its counts in memory.
//
//   rateLimit({ windowMs, max, key, skipSuccessful, message })
//     windowMs        how long one counting period lasts
//     max             how many requests one key may make in that period
//     key(req)        who is being counted (an IP address, an email, an account id). Return
//                     null to skip counting this request.
//     skipSuccessful  count only FAILED requests: a request that ends with a status below 400
//                     is taken back off the count when it finishes. Used on login, so normal
//                     logins never add up but wrong passwords do.
//
// The request is counted the moment it ARRIVES (not when it finishes), so 100 wrong passwords
// sent at the same instant cannot all slip in before the first one is counted.
//
// Counts live in this server's memory: a restart clears them, and two copies of the server would
// each count separately. That is fine for one server. If the site ever runs on several servers,
// the counts need to move to a shared store such as Redis.
const registry = []

const rateLimit = ({ windowMs, max, key, skipSuccessful = false, message, maxKeys = 10000 }) => {
    const hits = new Map()                       // key -> { count, resetAt }

    const sweep = () => {
        const now = Date.now()
        for (const [k, entry] of hits) if (entry.resetAt <= now) hits.delete(k)
    }
    // Remove finished periods every minute so memory does not grow. unref() lets the server
    // shut down normally even though this timer exists.
    setInterval(sweep, 60 * 1000).unref()

    const middleware = (req, res, next) => {
        const k = key(req)
        if (k === null || k === undefined) return next()

        const now = Date.now()
        let entry = hits.get(k)
        if (!entry || entry.resetAt <= now) {
            if (!entry && hits.size >= maxKeys) {
                sweep()
                // Still full: drop the oldest key so memory stays bounded.
                if (hits.size >= maxKeys) hits.delete(hits.keys().next().value)
            }
            entry = { count: 0, resetAt: now + windowMs }
            hits.set(k, entry)
        }

        if (entry.count >= max) {
            const seconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
            const minutes = Math.ceil(seconds / 60)
            res.setHeader('Retry-After', String(seconds))
            return res.status(429).json({
                error: message || 'Too many attempts. Please try again later.',
            })
        }

        entry.count++
        if (skipSuccessful) {
            res.on('finish', () => {
                if (res.statusCode < 400 && entry.count > 0 && hits.get(k) === entry) entry.count--
            })
        }
        next()
    }

    middleware.reset = () => hits.clear()        // used by tests
    registry.push(middleware)
    return middleware
}

const resetAllLimiters = () => registry.forEach((limiter) => limiter.reset())

module.exports = { rateLimit, resetAllLimiters }
