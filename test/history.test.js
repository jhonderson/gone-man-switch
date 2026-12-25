process.env.SQLITE_DB_PATH = ':memory:';
process.env.LOG_LEVEL = 'silent';

const { test, before, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const nodemailer = require('nodemailer');

const { initializeDatabase, getDb } = require('../db/sqlite');
const usersService = require('../services/users');
const messagesService = require('../services/messages');
const historyService = require('../services/history');
const { sendMessages } = require('../jobs/send-messages');
const { sendCheckinNotifications } = require('../jobs/send-checkin-notifications');

const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
let userId;

before(initializeDatabase);
beforeEach(async () => {
  await getDb().run('DELETE FROM users');
  await usersService.createUser({ username: 'bob', password: 'a', passwordConfirmation: 'a', role: 'USER' });
  ({ id: userId } = await getDb().get('SELECT id FROM users'));
  await usersService.updateUserSettings(userId, {
    smtp: { host: 'h', port: 25, from: 'a@a.com', username: 'u', password: 'p', authMechanism: 'Login' },
  });
  await usersService.updateUserCheckinDestinations(userId, { email: { recipients: 'me@x.com' } });
  await getDb().run('UPDATE users SET last_checkin_at = ?', tenDaysAgo);
  await messagesService.createMessage({
    userId, content: 'top secret', encryption: 'unencrypted', checkinFrequencyDays: 1, checkinWaitingDays: 1,
    destinations: { email: { recipients: 'x@x.com', subject: 'subj' }, sms: { serviceProvider: 'twilio', phoneNumbers: '1' }, webhook: { url: 'https://example.com/a?token=x', method: 'POST' } }
  });
  mock.method(nodemailer, 'createTransport', () => ({ sendMail: async () => ({ rejected: [] }) }));
  mock.method(global, 'fetch', async () => new Response('ok'));
});
afterEach(() => mock.restoreAll());

const deliverEverything = async () => {
  await sendCheckinNotifications();
  await getDb().run('UPDATE checkin_notifications SET sent_at = ?', tenDaysAgo);
  await sendMessages();
};

test('records check-ins and messages without their content', async () => {
  await deliverEverything();
  const history = await historyService.getHistoryByUserId(userId);
  assert.equal(history.length, 4);
  const find = (type, channel) => history.find((entry) => entry.type == type && entry.channel == channel);

  assert.equal(find('checkin', 'email').status, 'sent');
  assert.equal(find('checkin', 'email').recipients, 'me@x.com');
  assert.equal(find('message', 'email').status, 'sent');
  assert.equal(find('message', 'email').subject, 'subj');
  assert.equal(find('message', 'email').lastCheckinAt, tenDaysAgo);
  assert.equal(find('message', 'webhook').recipients, 'example.com');
  assert.equal(find('message', 'sms').status, 'failed');
  assert.match(find('message', 'sms').error, /SMS settings are missing/);
  assert.ok(!JSON.stringify(await getDb().all('SELECT * FROM delivery_history')).includes('top secret'));
});

test('is cleared by its user, or when the user is deleted', async () => {
  await deliverEverything();
  await historyService.clearHistoryByUserId('other');
  assert.equal((await historyService.getHistoryByUserId(userId)).length, 4);
  await historyService.clearHistoryByUserId(userId);
  assert.equal((await historyService.getHistoryByUserId(userId)).length, 0);
  await deliverEverything();
  await usersService.deleteUser(userId);
  assert.equal((await getDb().all('SELECT * FROM delivery_history')).length, 0);
});

test('a history failure does not affect deliveries', async () => {
  await assert.doesNotReject(historyService.recordDelivery({ userId: 'missing', type: 'message', channel: 'sms', destination: {} }));
});
