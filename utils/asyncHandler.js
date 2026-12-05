// Express 4 does not catch errors thrown inside async functions. This wrapper sends them to the
// error handler, so a failed database call becomes a quiet 500 and not a hanging request.
// It also refuses to be built with something that is not a function (for example a controller
// that was never exported), so that mistake stops the server at startup instead of becoming a
// confusing "fn is not a function" 500 on the first request.
const asyncHandler = (fn) => {
    if (typeof fn !== 'function') {
        throw new TypeError('asyncHandler was given ' + typeof fn + ' instead of a function. Check that the controller is exported and spelled the same where it is imported.')
    }
    return (req, res, next) => {
        Promise.resolve(fn(req, res, next)).catch(next)
    }
}

module.exports = asyncHandler
