// Booking rules. Change the numbers here and every check that uses them follows.

// A project limit, not a facility limit: one booking form covers at most this many people in total
// (even when they are split across several facilities).
const MAX_PEOPLE_PER_BOOKING = 3

// Which dates can be picked: from today up to this many days ahead. PROVISIONAL (still to be decided).
const MAX_DAYS_AHEAD = 90

// "Today" is worked out in this time zone (Nigeria), not the server's.
const BOOKING_TIMEZONE = 'Africa/Lagos'

// Stops one account from reserving every place on a day: a regular user can have at most this many
// people waiting (pending) at once. Facilities are not limited (they record walk-ins).
const MAX_PENDING_PEOPLE_PER_USER = 15

// A booking still pending after its date is cancelled automatically with this note.
// BOOKING_GRACE_DAYS = 0 means the day after the booking date; 1 gives the facility one extra day to complete it.
const EXPIRED_NOTE = 'Not Completed by Due Date'
const BOOKING_GRACE_DAYS = 7

module.exports = { MAX_PEOPLE_PER_BOOKING, MAX_DAYS_AHEAD, BOOKING_TIMEZONE, MAX_PENDING_PEOPLE_PER_USER, EXPIRED_NOTE, BOOKING_GRACE_DAYS }
