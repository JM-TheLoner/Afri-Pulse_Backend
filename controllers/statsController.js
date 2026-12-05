const { userStats, facilityStats, platformStats, publicStats } = require('../utils/stats')

// GET /stats
// Statistics for whoever is logged in (from the token, never from the request):
//   a user      : their own donations and requests
//   a facility  : the bookings made at that facility
//   an admin    : the whole platform
const getStats = async (req, res) => {
    const { id, role } = req.auth
    const stats = role === 'admin' ? await platformStats() : role === 'facility' ? await facilityStats(id) : await userStats(id)
    res.json({ stats })
}

// GET /stats/public   (no login)
// Totals for the Home page, for example "1,240 donations completed across 38 facilities".
const getPublicStats = async (req, res) => {
    res.json({ stats: await publicStats() })
}

module.exports = { getStats, getPublicStats }
