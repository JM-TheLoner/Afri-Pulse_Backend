// WHO CAN GIVE TO WHOM. Used to decide which facilities suit a blood REQUEST.
//
// !! These are the standard textbook transfusion rules, written down as plain data so they are
// !! easy to read and change. AfriPulse only uses them to grey out facilities that probably
// !! cannot help; it does not decide who is treated. Before real use, have a blood service or
// !! doctor check every line below, above all platelets and whole blood (practice differs).
//
// For each component:
//   abo : for a RECIPIENT's ABO group, the donor ABO groups that may give to them
//   rh  : 'respect' = an Rh-negative recipient only accepts Rh-negative blood
//                     (an Rh-positive recipient accepts either)
//         'ignore'  = Rh does not matter for this component (plasma has no red cells)
const { COMPONENTS } = require('./components')

// Red cells (and white cells, which carry red cells with them): O gives to everyone, AB receives from everyone.
const RED_CELL_DONORS = { O: ['O'], A: ['A', 'O'], B: ['B', 'O'], AB: ['AB', 'A', 'B', 'O'] }
// Plasma runs the other way: AB plasma suits everyone, O plasma only suits O.
const PLASMA_DONORS = { O: ['O', 'A', 'B', 'AB'], A: ['A', 'AB'], B: ['B', 'AB'], AB: ['AB'] }
// Same ABO group only (the careful choice for platelets and whole blood).
const SAME_GROUP = { O: ['O'], A: ['A'], B: ['B'], AB: ['AB'] }

const RULES = Object.freeze({
    red_cells: { abo: RED_CELL_DONORS, rh: 'respect' },
    white_cells: { abo: RED_CELL_DONORS, rh: 'respect' },
    plasma: { abo: PLASMA_DONORS, rh: 'ignore' },
    platelets: { abo: SAME_GROUP, rh: 'respect' },
    whole_blood: { abo: SAME_GROUP, rh: 'respect' },
})

// Every component in config/components.js needs a rule here. If you add a component and forget
// this, the server stops at startup with a clear message instead of matching wrongly later.
for (const component of COMPONENTS) {
    if (!RULES[component]) {
        console.error(`config/compatibility.js has no rule for the component "${component}". Add one.`)
        process.exit(1)
    }
}

// Can blood of type "donor" ({ group, rh }) be given to a recipient of type "recipient" for this component?
const canGive = (component, donor, recipient) => {
    const rule = RULES[component]
    if (!rule) return false
    if (!(rule.abo[recipient.group] || []).includes(donor.group)) return false
    if (rule.rh === 'respect' && recipient.rh === '-' && donor.rh === '+') return false
    return true
}

module.exports = { canGive, RULES }
