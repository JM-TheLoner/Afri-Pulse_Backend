const bcrypt = require('bcrypt')
const common = require('./commonPasswords')

// bcrypt cost 10: each check repeats the hashing 2^10 times, which keeps a login fast for a
// person but makes guessing millions of passwords slow. The salt is created automatically and
// stored inside the hash string.
const COST = 10
const MIN_LENGTH = 10
const MAX_BYTES = 72     // bcrypt silently ignores anything after 72 bytes, so we refuse longer ones

const hashPassword = (password) => bcrypt.hash(password, COST)
const verifyPassword = (password, hash) => bcrypt.compare(password, hash)

// A real hash of a throwaway string. When someone logs in with an email that does not exist, we
// still compare against this, so a wrong email takes as long as a wrong password and the response
// time does not reveal which emails are registered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-just-for-timing', COST)

// Returns a short message saying what is wrong with the password, or null if it is acceptable.
// "email" is optional; when given, the password may not be the same as the email.
const passwordProblem = (password, email) => {
    if (typeof password !== 'string') return 'Enter a password'
    if (password.length < MIN_LENGTH) return `Password must be at least ${MIN_LENGTH} characters`
    if (Buffer.byteLength(password, 'utf8') > MAX_BYTES) {
        return `Password is too long (at most ${MAX_BYTES} bytes; some symbols and letters count as more than one)`
    }
    const lower = password.toLowerCase()
    if (common.has(lower) || /^(.)\1+$/.test(password)) return 'That password is too common. Choose another'
    if (email && lower === String(email).toLowerCase()) return 'Password cannot be the same as your email'
    return null
}

module.exports = { hashPassword, verifyPassword, passwordProblem, DUMMY_HASH, MIN_LENGTH, MAX_BYTES }
