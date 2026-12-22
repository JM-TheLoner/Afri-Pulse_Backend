const { canGive } = require('../config/compatibility')
const { isoWeekday, WEEKDAY_NAMES } = require('./dates')

const label = (component) => component.replace(/_/g, ' ')
const typeText = (person) => `${person.group}${person.rh}`

// Does this facility suit ONE person?   Returns { ok, note, reason, fields }.
//   request: the facility must handle the component AND have blood in stock that can be given to the patient
//   donate : the facility must handle the component AND need the donor's own blood type
// When it does not suit, "reason" is a short code and "fields" says which form fields are the problem
// (component, or group and rh), so the page can highlight them.
const evaluatePerson = (facility, person, type) => {
    if (!facility.componentsHandled.includes(person.component)) {
        return { ok: false, note: `Does not handle ${label(person.component)}`, reason: 'not_handled', fields: ['component'] }
    }
    if (type === 'request') {
        const found = facility.stockAvailable.some(
            (entry) => entry.component === person.component && canGive(person.component, entry, person)
        )
        return found
            ? { ok: true, note: null }
            : { ok: false, note: `No ${label(person.component)} available that suits ${typeText(person)}`, reason: 'no_stock', fields: ['group', 'rh'] }
    }
    const needed = facility.donationNeeds.some(
        (entry) => entry.component === person.component && entry.group === person.group && entry.rh === person.rh
    )
    return needed
        ? { ok: true, note: null }
        : { ok: false, note: `Does not currently need ${typeText(person)} ${label(person.component)}`, reason: 'not_needed', fields: ['group', 'rh'] }
}

// The DATE rules for a DONATION at a facility (a request has a "needed by" date, so none of this applies):
// an open weekday, not a closed date, and room under the daily limit.
//   facility : { name, openDays, closedDates, dailyLimit }
//   taken    : people already booked there that day (pending or completed)
//   count    : how many people are being booked now
// Returns null when the date is fine, or { code, message, ...extra }. The code is also what a booking
// reply uses, so the page and the booking agree.
const checkDate = (facility, date, taken, count = 1) => {
    const weekday = isoWeekday(date)
    if (!facility.openDays.includes(weekday)) {
        return {
            code: 'closed_weekday',
            message: `${facility.name} does not take donation bookings on ${WEEKDAY_NAMES[weekday - 1]}s`,
            openDays: facility.openDays,
        }
    }
    if (facility.closedDates.includes(date)) {
        return { code: 'closed_date', message: `${facility.name} is closed on ${date}` }
    }
    if (facility.dailyLimit !== null && taken + count > facility.dailyLimit) {
        return {
            code: 'day_full',
            message:
                taken >= facility.dailyLimit
                    ? `${facility.name} is fully booked on ${date}`
                    : `${facility.name} has only ${facility.dailyLimit - taken} place(s) left on ${date}`,
            placesLeft: Math.max(facility.dailyLimit - taken, 0),
        }
    }
    return null
}

// Does this facility suit EVERYONE in the group? Notes name the person ("Person 2: ...").
// The date is NOT part of "suits": a facility that is only wrong on the date is still listed. Pass
// { date, taken } for a donation and the answer also carries "date" (null when the date is fine, or
// { code, message, ... } when it is not), so the page can show the date problem on its own.
const evaluateFacility = (facility, people, type, { date = null, taken = 0 } = {}) => {
    const results = people.map((person, i) => ({ person: i + 1, ...evaluatePerson(facility, person, type) }))
    const suitableCount = results.filter((r) => r.ok).length
    const answer = {
        suitable: suitableCount === people.length,
        suitableCount,
        people: results,
        notes: results.flatMap((r, i) => (r.ok ? [] : [people.length > 1 ? `Person ${i + 1}: ${r.note}` : r.note])),
    }
    if (date && type === 'donate') answer.date = checkDate(facility, date, taken, people.length)
    return answer
}

module.exports = { evaluatePerson, evaluateFacility, checkDate }