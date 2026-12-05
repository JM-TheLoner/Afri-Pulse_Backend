const whitelist = require('./allowedOrigins')

const corsOptions = {
    origin: (origin, callback) => {
        // No Origin header means a tool such as Postman or a server-to-server call, not a browser page.
        if (!origin || whitelist.includes(origin)) {
            callback(null, true)
        } else {
            const err = new Error('Not allowed by CORS')
            err.status = 403
            err.expose = true          // safe to show the client
            callback(err)
        }
    },
    optionsSuccessStatus: 200,
}

module.exports = corsOptions
