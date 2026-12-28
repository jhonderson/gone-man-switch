const { sent, failing, mockDeliveries, settings } = require('./helpers');

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const delivery = require('../services/delivery/delivery');
const { areEmailRecipientsValid } = require('../services/delivery/emails');

beforeEach(mockDeliveries);

test('validates email recipients', () => {
  for (const valid of ['a@b.com', 'a@b.com, c@d.co.uk', 'first.last+tag@sub.example.com']) {
    assert.ok(areEmailRecipientsValid(valid), valid);
  }
  for (const invalid of ['', undefined, 'nope', 'a@b', '@b.com', 'a@b.com,', 'a@b.com, nope', 'a@b.com; c@d.com']) {
    assert.ok(!areEmailRecipientsValid(invalid), invalid);
  }
});

test('sends emails', async () => {
  await delivery.sendMessageByEmail(settings.smtp, { recipients: 'a@b.com, c@d.com', subject: 'subject' }, 'body');
  const [{ options, ...email }] = sent.emails;
  assert.deepEqual(email, { from: 'me@example.com', to: 'a@b.com, c@d.com', subject: 'subject', text: 'body', attachments: [] });
  assert.equal(options.host, 'smtp.example.com');
  assert.equal(options.port, 465);
  assert.equal(options.secure, true);
});

test('sends emails with an attachment', async () => {
  const content = Buffer.from('file');
  await delivery.sendMessageByEmail(settings.smtp, { recipients: 'a@b.com', subject: 's', attachmentName: 'a.txt', attachmentContent: content }, 'body');
  assert.deepEqual(sent.emails[0].attachments, [{ filename: 'a.txt', content }]);
});

test('does not send emails when a required setting is missing', async () => {
  const email = { recipients: 'a@b.com', subject: 's' };
  await assert.rejects(delivery.sendMessageByEmail(undefined, email, 'body'), /SMTP settings are missing/);
  for (const field of ['host', 'port', 'from']) {
    await assert.rejects(delivery.sendMessageByEmail({ ...settings.smtp, [field]: undefined }, email, 'body'), /required SMTP settings are missing/, field);
  }
  assert.equal(sent.emails.length, 0);
});

test('sends an SMS to every phone number', async () => {
  await delivery.sendMessageBySMS(settings.sms, { serviceProvider: 'twilio', phoneNumbers: '+1, +2' }, 'body');
  assert.deepEqual(sent.sms, ['+1', '+2'].map((to) => ({ accountSid: 'AC1', authToken: 'twilio-secret', from: '+100', to, body: 'body' })));
});

test('does not send an SMS when a required setting is missing', async () => {
  const sms = { serviceProvider: 'twilio', phoneNumbers: '+1' };
  await assert.rejects(delivery.sendMessageBySMS(undefined, sms, 'body'), /SMS settings are missing/);
  await assert.rejects(delivery.sendMessageBySMS(settings.sms, { ...sms, serviceProvider: '' }, 'body'), /service provider is missing/);
  await assert.rejects(delivery.sendMessageBySMS(settings.sms, { ...sms, serviceProvider: 'other' }, 'body'), /not supported: other/);
  for (const field of ['accountSid', 'authToken', 'from']) {
    await assert.rejects(delivery.sendMessageBySMS({ twilio: { ...settings.sms.twilio, [field]: '' } }, sms, 'body'), /required Twilio settings are missing/, field);
  }
  assert.equal(sent.sms.length, 0);
});

test('reports the errors of the SMS provider', async () => {
  failing.add('sms');
  await assert.rejects(delivery.sendMessageBySMS(settings.sms, { serviceProvider: 'twilio', phoneNumbers: '+1' }, 'body'), /sms is down/);
});

test('sends Telegram messages', async () => {
  await delivery.sendMessageByTelegram(settings.telegram, { chatIds: '1', parseMode: 'HTML' }, 'a & b?');
  assert.deepEqual(sent.telegram, [{ pathname: '/bottelegram-secret/sendMessage', chat_id: '1', text: 'a & b?', parse_mode: 'HTML' }]);
});

test('does not send Telegram messages when a required setting is missing', async () => {
  await assert.rejects(delivery.sendMessageByTelegram(undefined, { chatIds: '1' }, 'body'), /Telegram settings are missing/);
  await assert.rejects(delivery.sendMessageByTelegram({}, { chatIds: '1' }, 'body'), /bot-token is missing/);
  await assert.rejects(delivery.sendMessageByTelegram(settings.telegram, { chatIds: ' , ' }, 'body'), /no chat ids/);
  assert.equal(sent.telegram.length, 0);
});
