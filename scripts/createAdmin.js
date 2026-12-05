// Creates an admin account. Run it by hand on the server:   npm run create-admin
// This is the ONLY way an admin comes into existence: no web route can create, promote, edit
// or delete one. Whoever can run this script already controls the server.
const readline = require('readline')
const { Pool } = require('pg')
const config = require('../config/env')
const { hashPassword, passwordProblem } = require('../utils/passwords')

// Uses ADMIN_DATABASE_URL when set (a more powerful database login than the app's own), and
// otherwise DATABASE_URL.
const pool = new Pool({
    connectionString: process.env.ADMIN_DATABASE_URL || config.databaseUrl,
    ssl: config.databaseSsl,
})

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY })
let muted = false
const origWrite = rl._writeToOutput
rl._writeToOutput = function (text) {
    if (muted) return        // hides the password while typing
    origWrite.call(rl, text)
}

// Lines typed (or piped in) are queued, so none is lost if they arrive early.
const lines = []
const waiting = []
rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)))

const ask = (question, { hidden = false } = {}) => {
    process.stdout.write(question)
    muted = hidden
    return new Promise((resolve) => {
        const done = (line) => {
            muted = false
            if (hidden) process.stdout.write('\n')
            resolve(line)
        }
        if (lines.length) done(lines.shift())
        else waiting.push(done)
    })
}

const main = async () => {
    const name = (await ask('Admin name: ')).trim()
    const email = (await ask('Admin email: ')).trim().toLowerCase()
    const password = await ask('Password (at least 10 characters, hidden): ', { hidden: true })
    const again = await ask('Type the password again: ', { hidden: true })

    if (name.length < 2) throw new Error('Name must be at least 2 characters')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That does not look like an email address')
    if (password !== again) throw new Error('The two passwords do not match')
    const problem = passwordProblem(password, email)
    if (problem) throw new Error(problem)

    const taken = await pool.query(
        `SELECT 1 FROM admins WHERE lower(email) = lower($1)
         UNION ALL SELECT 1 FROM users WHERE lower(email) = lower($1)`,
        [email]
    )
    if (taken.rows.length) throw new Error('That email already belongs to an account')

    const passwordHash = await hashPassword(password)
    await pool.query('INSERT INTO admins (name, email, password_hash) VALUES ($1, $2, $3)', [name, email, passwordHash])
    console.log(`Admin created: ${name} <${email}>`)
}

main()
    .catch((err) => {
        console.error(`Not created: ${err.message}`)
        process.exitCode = 1
    })
    .finally(async () => {
        rl.close()
        await pool.end()
    })
