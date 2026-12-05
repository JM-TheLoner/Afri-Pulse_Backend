const { extraOrigins } = require('./env')


const whitelist = [
    "https://www.yoursite.com",
    'http://localhost:5173',     // Vite dev server
    'http://127.0.0.1:5173',
    'http://localhost:1002',    
    'http://127.0.0.1:1002',
    ...extraOrigins,
]

module.exports = whitelist
