const { canGive } = require('../config/compatibility')

const label = (component) => component.replace(/_/g, ' ')
const typeText = (person) => `${person.group}${person.rh}`

// Does this facility suit ONE person?   Returns { ok, note }.
//   request: the facility must handle the component AND have blood in stock that can be given to the patient
//   donate : the facility must handle the component AND need the donor's own blood type
const evaluatePerson = (facility, person, type) => {
    if (!facility.componentsHandled.includes(person.component)) {
        return { ok: false, note: `Does not handle ${label(person.component)}` }
    }
    if (type === 'request') {
        const found = facility.stockAvailable.some(
            (entry) => entry.component === person.component && canGive(person.component, entry, person)
        )
        return found ? { ok: true, note: null } : { ok: false, note: `No ${label(person.component)} available that suits ${typeText(person)}` }
    }
    const needed = facility.donationNeeds.some(
        (entry) => entry.component === person.component && entry.group === person.group && entry.rh === person.rh
    )
    return needed ? { ok: true, note: null } : { ok: false, note: `Does not currently need ${typeText(person)} ${label(person.component)}` }
}

// Does this facility suit EVERYONE in the group? Notes name the person ("Person 2: ...").
const evaluateFacility = (facility, people, type) => {
    const results = people.map((person, i) => ({ person: i + 1, ...evaluatePerson(facility, person, type) }))
    const suitableCount = results.filter((r) => r.ok).length
    return {
        suitable: suitableCount === people.length,
        suitableCount,
        people: results,
        notes: results.flatMap((r, i) => (r.ok ? [] : [people.length > 1 ? `Person ${i + 1}: ${r.note}` : r.note])),
    }
}

module.exports = { evaluatePerson, evaluateFacility }
