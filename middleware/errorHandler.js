const { logEvents } = require('./logEvents')

// The full error goes to the server log; the client only ever sees a short, safe message, never a stack trace, database details or internal wording.
const errorHandler = (err, req, res, next) => {
    logEvents(`${err.name}: ${err.message}`, 'errLog.txt')
    console.error(err.stack)

    if (res.headersSent) return next(err)

    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Invalid JSON' })
    }
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Request too large' })
    }

    const status = err.status >= 400 && err.status < 600 ? err.status : 500
    const message = status < 500 && err.expose ? err.message : 'Something went wrong'
    res.status(status).json({ error: message })
}

module.exports = { errorHandler }