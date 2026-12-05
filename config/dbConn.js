const { Pool } = require('pg')
const config = require('./env')
const { logEvents } = require('../middleware/logEvents')

const pool = new Pool({
    connectionString: config.databaseUrl,
    ssl: config.databaseSsl,
    max: 10,
})

// An idle connection dropping must not crash the server.
pool.on('error', (err) => {
    logEvents(`${err.name}: ${err.message}`, 'errLog.txt')
})

// Run one query. 
// ALWAYS pass values in the params array ($1, $2, ...) and never build the SQL text by joining strings with user input. 
// That is what stops SQL injection.
const query = (text, params) => pool.query(text, params)

// Run several queries as one all-or-nothing unit 
// If one part of the function throws, everything it did is undone.
const withTransaction = async (work) => {
    const client = await pool.connect()
    try {
        await client.query('BEGIN')
        const result = await work(client)
        await client.query('COMMIT')
        return result
    } catch (err) {
        try {
            await client.query('ROLLBACK')
        } catch (rollbackErr) {
            logEvents(`${rollbackErr.name}: ${rollbackErr.message}`, 'errLog.txt')
        }
        throw err
    } finally {
        client.release()
    }
}

const checkConnection = () => pool.query('SELECT 1')
const close = () => pool.end()

module.exports = { query, withTransaction, checkConnection, close }
