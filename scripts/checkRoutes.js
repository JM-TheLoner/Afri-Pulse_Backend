// Safety net: lists every route in the app and FAILS if a route that should need a login does not.
//   npm run check-routes
// Every route must have verifyJWT, unless it is in PUBLIC below. Every /admin route must also be
// limited to admins. If you add a route and forget verifyJWT, this fails and names the route.
// To make a new route public on purpose, add it to PUBLIC (that is the point: it is a decision).
const fs = require('fs')
const path = require('path')
const verifyJWT = require('../middleware/verifyJWT')
const { ADMIN } = require('../config/roles_list')

const PUBLIC = new Set([
    'GET /health',
    'POST /register/user',
    'POST /register/facility',
    'POST /login',
    'POST /refresh',
    'POST /logout',
    'POST /password/forgot',
    'POST /password/reset',
    'GET /facilities/locations',
    'POST /facilities/match',
    'GET /facilities',
    'GET /facilities/:id',
    'GET /stats/public',
])

const root = path.join(__dirname, '..')
const indexText = fs.readFileSync(path.join(root, 'index.js'), 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')

// read the mounts straight from index.js:  app.use('/bookings', require('./routes/bookings'))
const mounts = [...indexText.matchAll(/app\.use\(\s*'([^']+)'\s*,\s*require\(\s*'\.\/routes\/([\w-]+)'\s*\)\s*\)/g)]
    .map((m) => ({ base: m[1], file: m[2] }))

const problems = []
const seen = new Set()
let count = 0

for (const { base, file } of mounts) {
    seen.add(file)
    let router
    try {
        router = require(path.join(root, 'routes', file))
    } catch (err) {
        // for example a controller that is not exported: the route file cannot even be loaded
        problems.push(`routes/${file}.js cannot be loaded: ${err.message}`)
        continue
    }
    let guarded = false                         // a router.use(verifyJWT) protects everything after it
    for (const layer of router.stack) {
        if (!layer.route) { if (layer.handle === verifyJWT) guarded = true; continue }
        const handlers = layer.route.stack.map((s) => s.handle)
        if (handlers.some((h) => typeof h !== 'function')) {
            problems.push(`${base}${layer.route.path} has a handler that is not a function`)
            continue
        }
        const hasJwt = guarded || handlers.includes(verifyJWT)
        const roleGuards = handlers.filter((h) => h.allowedRoles)
        const adminOnly = roleGuards.some((h) => h.allowedRoles.length === 1 && h.allowedRoles[0] === ADMIN)
        for (const method of Object.keys(layer.route.methods)) {
            const sub = layer.route.path === '/' ? '' : layer.route.path
            const id = `${method.toUpperCase()} ${base}${sub}`
            count++
            if (PUBLIC.has(id)) {
                if (hasJwt) problems.push(`${id} is listed as public but also has verifyJWT (remove it from PUBLIC?)`)
                continue
            }
            if (!hasJwt) problems.push(`${id} has no verifyJWT and is not on the PUBLIC list`)
            if (base === '/admin' && !adminOnly) problems.push(`${id} is under /admin but is not limited to admins`)
        }
    }
}

// a routes file that exists but is never mounted is dead code (or a forgotten mount)
for (const f of fs.readdirSync(path.join(root, 'routes'))) {
    if (f.endsWith('.js') && !seen.has(f.slice(0, -3))) problems.push(`routes/${f} is not mounted in index.js`)
}

// a PUBLIC entry that matches no route means the list is out of date
const all = new Set()
for (const { base, file } of mounts) {
    if (!seen.has(file)) continue
    let r
    try { r = require(path.join(root, 'routes', file)) } catch (err) { continue }
    for (const l of r.stack) {
        if (l.route) for (const m of Object.keys(l.route.methods)) {
            all.add(`${m.toUpperCase()} ${base}${l.route.path === '/' ? '' : l.route.path}`)
        }
    }
}
const loadFailed = problems.some((p) => p.includes('cannot be loaded'))
if (!loadFailed) for (const id of PUBLIC) if (!all.has(id)) problems.push(`PUBLIC lists "${id}" but no such route exists`)

if (problems.length) {
    console.error(`Route check FAILED (${problems.length}):`)
    for (const p of problems) console.error('  - ' + p)
    process.exit(1)
}
console.log(`Route check passed: ${count} routes, ${PUBLIC.size} public by design, all others need a login.`)
process.exit(0)
