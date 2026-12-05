const config = require('./config/env')
const express = require('express')
const cors = require('cors')
const cookieParser = require ('cookie-parser')
const { logger } = require ('./middleware/logEvents')
const credentials = require('./middleware/credentials')
const corsOptions = require ('./config/corsOptions')
const { errorHandler } = require ('./middleware/errorHandler')
const { globalLimiter } = require('./middleware/rateLimiters')
const db = require ('./config/dbConn')
const { startExpirySweep } = require('./utils/expireBookings')

const app = express()
if (config.trustProxy) app.set('trust proxy', config.trustProxy)

app.use(logger)
app.use(credentials)
app.use(cors(corsOptions))
app.use(globalLimiter)       // after cors, so the browser can read a 429 reply


app.use(express.urlencoded({ extended: false }))                    //since this works as a waterfall, this is at the top so it affects everything
app.use(express.json())                                             //middleware to handle json files
app.use(cookieParser())                                             //middleware to handle cookies

app.use('/health', require('./routes/health'))


app.use('/register', require('./routes/register'))
app.use('/login', require('./routes/auth'))
app.use('/refresh', require('./routes/refresh'))
app.use('/logout', require('./routes/logout'))
app.use('/password', require('./routes/password'))

app.use('/account', require('./routes/account'))

app.use('/facilities', require('./routes/facilities'))

app.use('/bookings', require('./routes/bookings'))

app.use('/notifications', require('./routes/notifications'))

app.use('/stats', require('./routes/stats'))
app.use('/admin', require('./routes/admin'))


// app.use(verifyJWT)

// app.all('*', (req, res)=>{                                          
//     res.status(404)
//     if (req.accepts('html')) {
//         res.sendFile(path.join(__dirname, 'views', '404.html')) 
//     } else if (req.accepts('json')) {
//         res.json({error: "404 Not Found"}) 
//     } else {
//         res.type('txt').send('404 Not Found')
//     }
// })


app.all('*', (req, res) => {
    res.status(404).json({ error: '404 Not Found' })
})


app.use(errorHandler)

const start = async () => {
    try {
        await db.checkConnection()
        console.log('Connected to PostgreSQL')
    } catch (err) {
        console.error('Could not connect to PostgreSQL:', err.message)
        process.exit(1)
    }

    const server = app.listen(config.port, () => {
        console.log(`Server running on port ${config.port}`)
    })

    startExpirySweep()   // cancels bookings that were not completed by their date (now, then every hour)

    const shutdown = (signal) => {
        console.log(`${signal} received, shutting down`)
        server.close(async () => {
            await db.close()
            process.exit(0)
        })
    }
    process.on('SIGINT', () => shutdown('SIGINT'))
    process.on('SIGTERM', () => shutdown('SIGTERM'))
}

start()