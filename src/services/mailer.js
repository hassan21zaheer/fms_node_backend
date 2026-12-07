const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const config = require('../config');

let transporter = null;

function transport() {
  if (transporter) return transporter;

  if (config.mail.mailer === 'smtp') {
    transporter = nodemailer.createTransport({
      host: config.mail.host,
      port: config.mail.port,
      secure: config.mail.port === 465,
      auth: config.mail.username ? { user: config.mail.username, pass: config.mail.password } : undefined,
    });
  } else {
    transporter = nodemailer.createTransport({ jsonTransport: true });
  }

  return transporter;
}

function logMail(message) {
  try {
    fs.mkdirSync(config.logDir, { recursive: true });
    const line = JSON.stringify({
      at: new Date().toISOString(),
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    fs.appendFileSync(path.join(config.logDir, 'mail.log'), `${line}\n`);
  } catch (error) {
    console.error('Could not write mail log', error.message);
  }
}

async function send({ to, subject, text = null, html = null }) {
  const message = {
    from: `"${config.mail.fromName}" <${config.mail.fromAddress}>`,
    to,
    subject,
    text: text || undefined,
    html: html || undefined,
  };

  if (config.mail.mailer === 'log') logMail(message);

  return transport().sendMail(message);
}

module.exports = { send };
