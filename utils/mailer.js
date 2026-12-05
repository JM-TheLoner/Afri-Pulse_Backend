const nodemailer = require('nodemailer')
const config = require('../config/env')
const { logEvents } = require('../middleware/logEvents')

const transporter = config.smtp.configured
    ? nodemailer.createTransport({
          host: config.smtp.host,
          port: config.smtp.port,
          secure: config.smtp.port === 465,
          auth: { user: config.smtp.user, pass: config.smtp.pass },
      })
    : null

const sendMail = async ({ to, subject, text }) => {
    if (transporter) {
        await transporter.sendMail({ from: config.smtp.from, to, subject, text })
        return
    }
    if (config.nodeEnv !== 'production') {
        // Development without an email account: show the message here so you can use the link.
        console.log(`\n[email not configured, showing it here]\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`)
    } else {
        logEvents('Email is not configured, so a message was not sent', 'errLog.txt')
    }
}

const sendPasswordResetEmail = ({ to, name, link }) =>
    sendMail({
        to,
        subject: 'Reset your AfriPulse password',
        text:
            `Hello ${name},\n\n` +
            `Use this link to choose a new password. It works once and expires in 10 minutes:\n\n${link}\n\n` +
            `If you did not ask for this, you can ignore this email and your password stays the same.\n`,
    })

module.exports = { sendPasswordResetEmail }
