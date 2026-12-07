const db = require('../db/knex');
const { HttpError } = require('../middleware/errors');
const phone = require('../support/phone');
const mailer = require('./mailer');

async function sendEmail(customer, actor, subject, body, submissionId = null) {
  if (!customer.email) throw new HttpError(422, 'Customer has no email address.');

  const now = new Date();
  const [id] = await db('customer_messages').insert({
    organization_id: customer.organization_id,
    customer_id: customer.id,
    user_id: actor.id,
    submission_id: submissionId,
    channel: 'email',
    to_address: customer.email,
    subject,
    body,
    status: 'queued',
    created_at: now,
    updated_at: now,
  });

  try {
    await mailer.send({ to: customer.email, subject, html: String(body).replace(/\n/g, '<br>') });
    await db('customer_messages').where('id', id).update({ status: 'sent', sent_at: new Date(), updated_at: new Date() });
  } catch (error) {
    await db('customer_messages').where('id', id).update({
      status: 'failed',
      error_message: error.message,
      updated_at: new Date(),
    });
    throw error;
  }

  return db('customer_messages').where('id', id).first();
}

async function prepareWhatsApp(customer, actor, body, submissionId = null) {
  if (!customer.phone) throw new HttpError(422, 'Customer has no phone number.');

  const organization = await db('organizations').where('id', customer.organization_id).first();
  const number = phone.forWhatsApp(customer.phone, organization ? organization.default_country_code : null);
  const link = `https://wa.me/${number}?text=${encodeURIComponent(body)}`;

  const now = new Date();
  const [id] = await db('customer_messages').insert({
    organization_id: customer.organization_id,
    customer_id: customer.id,
    user_id: actor.id,
    submission_id: submissionId,
    channel: 'whatsapp',
    to_address: customer.phone,
    subject: null,
    body,
    status: 'link_ready',
    external_link: link,
    sent_at: now,
    created_at: now,
    updated_at: now,
  });

  return db('customer_messages').where('id', id).first();
}

module.exports = { sendEmail, prepareWhatsApp };
