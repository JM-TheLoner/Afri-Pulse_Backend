const { z } = require('zod')

// GET /notifications?page=1&limit=20
const listQuery = z.object({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
})

module.exports = { listQuery }
