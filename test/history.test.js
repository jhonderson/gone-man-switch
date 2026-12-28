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

test('records check-ins and messages without their content, subject and recipients', async () => {
  await deliverEverything();
  const history = await historyService.getHistoryByUserId(userId);
  assert.equal(history.length, 4);
  const find = (type, channel) => history.find((entry) => entry.type == type && entry.channel == channel);

  assert.equal(find('checkin', 'email').status, 'sent');
  assert.equal(find('checkin', 'email').recipients, 'm•••@x.com');
  assert.equal(find('message', 'email').status, 'sent');
  assert.equal(find('message', 'email').recipients, '•••@x.com');
  assert.equal(find('message', 'email').lastCheckinAt, tenDaysAgo);
  assert.equal(find('message', 'webhook').recipients, 'example.com');
  assert.equal(find('message', 'sms').status, 'failed');
  assert.match(find('message', 'sms').error, /SMS settings are missing/);
  const stored = JSON.stringify(await getDb().all('SELECT * FROM delivery_history'));
  for (const value of ['top secret', 'subj', 'me@x.com', 'x@x.com', 'token=x']) {
    assert.ok(!stored.includes(value), value);
  }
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

test('hides the recipients, also in the errors', async () => {
  const record = async (destination, message) => {
    await historyService.clearHistoryByUserId(userId);
    await historyService.recordDelivery({ userId, type: 'message', channel: 'x', destination, error: new Error(message) });
    const [{ recipients, error }] = await historyService.getHistoryByUserId(userId);
    return [recipients, error];
  };
  assert.deepEqual(await record({ recipients: 'sister@example.com, brother@example.com' }, '550 5.1.1 <Sister@example.com>: unknown (brother@example.com, me@example.com)'),
    ['s•••@example.com, b•••@example.com', '550 5.1.1 <s•••@example.com>: unknown (b•••@example.com, m•••@example.com)']);
  assert.deepEqual(await record({ phoneNumbers: '+12846663222,+1 (575) 867-8418' }, "The 'To' number +12846663222 is not valid, 15758678418 neither"),
    ['•••222, •••418', "The 'To' number •••222 is not valid, •••418 neither"]);
  assert.deepEqual(await record({ chatIds: '-1155263894, 40, @mychannel' }, '-1155263894: status 400; 40: status 400; @mychannel: status 400'),
    ['•••894, •••, •••nel', '•••894: status 400; •••: status 400; •••nel: status 400']);
});

test('unexpected recipients and errors are recorded too', async () => {
  const record = async (destination, error) => {
    await historyService.clearHistoryByUserId(userId);
    await historyService.recordDelivery({ userId, type: 'message', channel: 'x', destination, error });
    const history = await historyService.getHistoryByUserId(userId);
    assert.equal(history.length, 1);
    return [history[0].recipients, history[0].error];
  };
  assert.deepEqual(await record({ recipients: '"john doe"@x.com, 🎉ñ@x.com' }, new Error('no "john doe"@x.com nor 🎉ñ@x.com')),
    ['"•••@x.com, 🎉•••@x.com', 'no "•••@x.com nor 🎉•••@x.com']);
  assert.deepEqual(await record({ chatIds: "@abcd$&x, a+b(c[d*\\, (((, $', @" }, new Error("@abcd$&x a+b(c[d*\\ ((( $'")),
    ['•••$&x, •••d*\\, •••, •••, •••', '•••$&x •••d*\\ ••• •••']);
  assert.deepEqual(await record({ recipients: ['a@b.com', 'cd@e.com'] }, 'plain text cd@e.com'), ['•••@b.com, c•••@e.com', 'plain text c•••@e.com']);
  assert.deepEqual(await record({ phoneNumbers: 12846663222 }, {}), ['•••222', '[object Object]']);
  assert.deepEqual(await record({ chatIds: ' , ' }, new Error('')), [null, '']);
  const start = Date.now();
  assert.equal((await record({ recipients: 'a@b.com' }, new Error('x'.repeat(1000 * 1000))))[1].length, 500);
  assert.ok(Date.now() - start < 1000, 'huge errors do not block the application');
});

test('a history failure does not affect deliveries', async () => {
  await assert.doesNotReject(historyService.recordDelivery({ userId: 'missing', type: 'message', channel: 'sms', destination: {} }));
});
