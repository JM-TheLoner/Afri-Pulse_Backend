// Use after verifyJWT:   router.get('/x', verifyJWT, verifyRoles(ROLES.ADMIN), handler)
// Lets the request through only if the logged-in account has one of the allowed roles.
const verifyRoles = (...allowedRoles) => {
  const middleware = (req, res, next) => {
    if (!req.auth) return res.status(401).json({ error: 'Please log in' })
    if (!allowedRoles.includes(req.auth.role)) {
        return res.status(403).json({ error: 'You do not have permission to do this' })
    }
    next()
  }
  middleware.allowedRoles = allowedRoles   // lets scripts/checkRoutes.js see who a route is limited to
  return middleware
}

module.exports = verifyRoles