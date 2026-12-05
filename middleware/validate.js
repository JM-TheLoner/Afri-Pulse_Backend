// Checks req.body against a zod schema before the route runs. Anything that does not match is
// refused with a 400 and a short list of what is wrong. Fields the schema does not list are dropped,
// so a request can never sneak in extra values such as "role".
const validate = (schema) => (req, res, next) => {
    const result = schema.safeParse(req.body === undefined ? {} : req.body)
    if (!result.success) {
        const details = result.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
        }))
        return res.status(400).json({ error: 'Invalid input', details })
    }
    req.body = result.data
    next()
}

// Same check, but the schema depends on who is logged in:  validate.byRole({ user: schemaA, facility: schemaB })
// Use after verifyJWT. A role with no schema listed (an admin, for example) is refused with 403.
validate.byRole = (schemasByRole) => (req, res, next) => {
    const schema = req.auth && schemasByRole[req.auth.role]
    if (!schema) return res.status(403).json({ error: 'You do not have permission to do this' })
    return validate(schema)(req, res, next)
}

// Same check for the query string (?a=1&b=2). The cleaned values replace req.query.
validate.query = (schema) => (req, res, next) => {
    const result = schema.safeParse(req.query || {})
    if (!result.success) {
        const details = result.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message }))
        return res.status(400).json({ error: 'Invalid input', details })
    }
    req.query = result.data
    next()
}

module.exports = validate