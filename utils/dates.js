// Dates are plain text like "2026-12-10" (no time, no time zone) so they never shift by a day.

// Today's date in the given time zone, as YYYY-MM-DD.
const todayIn = (timeZone) =>
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

const addDays = (text, days) => {
    const d = new Date(`${text}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + days)
    return d.toISOString().slice(0, 10)
}

// 1 = Monday ... 7 = Sunday (the same numbering as a facility's openDays).
const isoWeekday = (text) => {
    const day = new Date(`${text}T00:00:00Z`).getUTCDay()
    return day === 0 ? 7 : day
}

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

module.exports = { todayIn, addDays, isoWeekday, WEEKDAY_NAMES }
