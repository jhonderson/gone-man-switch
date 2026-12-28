const { sent, failing, mockDeliveries, settings, daysAgo, getDb, createUser, createMessage } = require('./helpers');

const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert');
const { initializeDatabase } = require('../db/sqlite');
const usersService = require('../services/users');
const checkinService = require('../services/checkin');
const { decryptMessageContentFromEncryptionPayload } = require('../services/messages');
const { sendCheckinNotifications } = require('../jobs/send-checkin-notifications');
const { sendMessages } = require('../jobs/send-messages');

const allDestinations = () => ({
  email: { recipients: 'bob@example.com', subject: 'subject' },
  sms: { serviceProvider: 'twilio', phoneNumbers: '+1' },
  telegram: { chatIds: '1', parseMode: 'Markdown' },
  webhook: { url: 'https://example.com/hook', method: 'POST' },
});

let userId;
before(initializeDatabase);
beforeEach(async () => {
  mockDeliveries();
  await getDb().run('DELETE FROM users');
  userId = await createUser('alice');
  await usersService.updateUserSettings(userId, structuredClone(settings));
  await usersService.updateUserCheckinDestinations(userId, { email: { recipients: 'alice@example.com' } });
});

const absentFor = (days, id = userId) => getDb().run('UPDATE users SET last_checkin_at = ? WHERE id = ?', daysAgo(days), id);
const notifiedAgo = (days) => getDb().run('UPDATE checkin_notifications SET sent_at = ?', daysAgo(days));
const notifications = () => getDb().all('SELECT id, user_id AS userId FROM checkin_notifications');
const messageIds = async () => (await getDb().all('SELECT id FROM messages')).map(({ id }) => id);

test('full cycle: notification, waiting time and delivery', async () => {
  await createMessage(userId);

  await absentFor(4.9);
  await sendCheckinNotifications();
  assert.equal(sent.emails.length, 0, 'the user is not absent yet');

  await absentFor(5.1);
  await sendMessages();
  assert.equal(sent.emails.length, 0, 'the message needs a notification first');

  await sendCheckinNotifications();
  await sendCheckinNotifications();
  assert.equal(sent.emails.length, 1, 'only one notification is sent');
  assert.equal(sent.emails[0].to, 'alice@example.com');
  assert.match(sent.emails[0].text, /https:\/\/gone\.example\.com\/checkin\/[0-9a-f]{128}\n/);

  await notifiedAgo(1.9);
  await sendMessages();
  assert.equal(sent.emails.length, 1, 'the waiting time has not passed');

  await notifiedAgo(2.1);
  await sendMessages();
  assert.equal(sent.emails.length, 2);
  assert.equal(sent.emails[1].to, 'bob@example.com');
  assert.equal(sent.emails[1].text, 'hello');
  assert.deepEqual(await messageIds(), []);
  assert.deepEqual(await notifications(), []);

  await sendCheckinNotifications();
  await sendMessages();
  assert.equal(sent.emails.length, 2, 'nothing is sent twice');
});

test('a check-in stops the delivery', async () => {
  const id = await createMessage(userId);
  for (const checkin of [
    async () => assert.ok(await checkinService.doCheckin((await notifications())[0].id)),
    () => checkinService.doCheckinByUserId(userId),
  ]) {
    await absentFor(10);
    await sendCheckinNotifications();
    await notifiedAgo(10);
    await checkin();
    sent.emails.length = 0;
    await sendMessages();
    await sendCheckinNotifications();
    assert.equal(sent.emails.length, 0);
    assert.deepEqual(await messageIds(), [id]);
    assert.deepEqual(await notifications(), []);
  }
  assert.equal(await checkinService.doCheckin('unknown'), false);
});

test('messages are independent from each other', async () => {
  const first = await createMessage(userId, { content: 'first', checkinFrequencyDays: 3 });
  const second = await createMessage(userId, { content: 'second', checkinFrequencyDays: 30 });
  await absentFor(10);
  await sendCheckinNotifications();
  await notifiedAgo(5);
  sent.emails.length = 0;
  await sendMessages();
  assert.deepEqual(sent.emails.map(({ text }) => text), ['first']);
  assert.deepEqual(await messageIds(), [second]);
  assert.notEqual(first, second);
  // The pending message still needs its notification
  assert.equal((await notifications()).length, 1);
});

test('users are independent from each other', async () => {
  const other = await createUser('other');
  await createMessage(userId);
  const otherMessage = await createMessage(other);
  await absentFor(10);
  await sendCheckinNotifications();
  assert.deepEqual((await notifications()).map((notification) => notification.userId), [userId]);
  await notifiedAgo(10);
  await sendMessages();
  assert.deepEqual(await messageIds(), [otherMessage]);
});

test('sends notifications to every check-in destination', async () => {
  await usersService.updateUserCheckinDestinations(userId, {
    email: { recipients: 'alice@example.com' }, sms: { serviceProvider: 'twilio', phoneNumbers: '+9' }, telegram: { chatIds: '9' }
  });
  await createMessage(userId);
  await absentFor(10);
  await sendCheckinNotifications();
  const link = `https://gone.example.com/checkin/${(await notifications())[0].id}`;
  assert.ok(sent.emails[0].text.includes(link));
  assert.ok(sent.sms[0].body.includes(link));
  assert.ok(sent.telegram[0].text.includes(`<a href="${link}">${link}</a>`));
  assert.equal(sent.telegram[0].parse_mode, 'HTML');
});

test('a notification that nobody received does not count', async () => {
  await usersService.updateUserCheckinDestinations(userId, {
    email: { recipients: 'alice@example.com' }, sms: { serviceProvider: 'twilio', phoneNumbers: '+9' }, telegram: { chatIds: '9' }
  });
  const id = await createMessage(userId);
  await absentFor(10);
  ['email', 'sms', 'telegram'].forEach((channel) => failing.add(channel));
  await sendCheckinNotifications();
  assert.deepEqual(await notifications(), []);
  await sendMessages();
  assert.deepEqual(await messageIds(), [id]);

  // One of them is enough
  failing.delete('telegram');
  await sendCheckinNotifications();
  assert.equal((await notifications()).length, 1);
});

test('delivers to every destination', async () => {
  await createMessage(userId, { destinations: allDestinations() });
  await absentFor(10);
  await sendCheckinNotifications();
  await notifiedAgo(10);
  await sendMessages();
  assert.equal(sent.emails.at(-1).text, 'hello');
  assert.equal(sent.sms[0].body, 'hello');
  assert.deepEqual([sent.telegram[0].text, sent.telegram[0].parse_mode], ['hello', 'Markdown']);
  assert.equal(sent.webhooks[0].url, 'https://example.com/hook');
  assert.equal(sent.webhooks[0].body, '{"content": "hello"}');
});

test('a message is kept until at least one destination receives it', async () => {
  const id = await createMessage(userId, { destinations: allDestinations() });
  await absentFor(10);
  await sendCheckinNotifications();
  await notifiedAgo(10);
  ['email', 'sms', 'telegram', 'webhook'].forEach((channel) => failing.add(channel));
  await sendMessages();
  assert.deepEqual(await messageIds(), [id]);
  assert.equal((await notifications()).length, 1);

  failing.delete('webhook');
  await sendMessages();
  assert.equal(sent.webhooks.length, 1);
  assert.deepEqual(await messageIds(), []);
});

test('messages with a custom password are delivered as a link', async () => {
  await createMessage(userId, {
    destinations: allDestinations(),
    encryption: 'encrypted_custom_encryption_password', customEncryptionPassword: 'pass', customEncryptionPasswordHint: 'our dog'
  });
  await absentFor(10);
  await sendCheckinNotifications();
  await notifiedAgo(10);
  await sendMessages();
  const { text } = sent.emails.at(-1);
  assert.ok(text.includes('"our dog"'));
  assert.ok(!text.includes('hello'));
  const payload = text.match(/https:\/\/gone\.example\.com\/messages\/decrypt#(\S+)/)[1];
  assert.equal(decryptMessageContentFromEncryptionPayload(payload, 'pass'), 'hello');
  assert.equal(sent.telegram[0].parse_mode, 'HTML');
  assert.ok(sent.telegram[0].text.includes(`/messages/decrypt#${payload}</a>`));
});

test('messages that can not be delivered are kept', async () => {
  const empty = await createMessage(userId);
  const withoutDestinations = await createMessage(userId);
  await getDb().run("UPDATE messages SET content = '' WHERE id = ?", empty);
  await getDb().run("UPDATE messages SET destinations = '{}' WHERE id = ?", withoutDestinations);
  await absentFor(10);
  await sendCheckinNotifications();
  await notifiedAgo(10);
  sent.emails.length = 0;
  await sendMessages();
  assert.equal(sent.emails.length, 0);
  assert.deepEqual((await messageIds()).sort(), [empty, withoutDestinations].sort());
});

test('reminds the user one day before a delivery', async () => {
  await usersService.updateUserCheckinDestinations(userId, {
    email: { recipients: 'alice@example.com' }, sms: { serviceProvider: 'twilio', phoneNumbers: '+9' }, telegram: { chatIds: '9' }
  });
  const reminders = async () => {
    const before = sent.emails.length;
    await sendCheckinNotifications();
    await sendCheckinNotifications();
    return sent.emails.length - before;
  };
  await createMessage(userId, { checkinWaitingDays: 7 });
  await absentFor(10);
  await sendCheckinNotifications();
  const [{ id }] = await notifications();

  await notifiedAgo(5.9);
  assert.equal(await reminders(), 0);
  // Almost one day before, since the job doesn't run at the exact same time every day
  await notifiedAgo(5.9999);
  failing.add('email').add('sms').add('telegram');
  assert.equal(await reminders(), 0);
  failing.clear();
  assert.equal(await reminders(), 1, 'it is sent only once, and again if nobody received it');
  assert.match(sent.emails.at(-1).subject, /Reminder/);
  for (const text of [sent.emails.at(-1).text, sent.sms.at(-1).body, sent.telegram.at(-1).text]) {
    assert.match(text, /in about one day/);
    assert.ok(text.includes(`/checkin/${id}`), 'it has the same link');
  }

  // Reminders don't extend the waiting time
  await notifiedAgo(7.1);
  assert.equal(await reminders(), 0);
  await sendMessages();
  assert.deepEqual(await messageIds(), []);
});

test('no reminder after a check-in, or when the waiting time is 1 day', async () => {
  await createMessage(userId, { checkinWaitingDays: 1 });
  await absentFor(10);
  await sendCheckinNotifications();
  await notifiedAgo(0.9999);
  await sendCheckinNotifications();
  assert.equal(sent.emails.length, 1);

  await createMessage(userId, { checkinWaitingDays: 2 });
  await checkinService.doCheckinByUserId(userId);
  await sendCheckinNotifications();
  assert.equal(sent.emails.length, 1);
});

test('messages that need a longer absence have their own reminder', async () => {
  await createMessage(userId, { checkinFrequencyDays: 30, checkinWaitingDays: 2 });
  await createMessage(userId, { checkinFrequencyDays: 5, checkinWaitingDays: 2 });
  await absentFor(10);
  await sendCheckinNotifications();
  await notifiedAgo(1);
  await sendCheckinNotifications();
  assert.equal(sent.emails.length, 2);

  await absentFor(29);
  await getDb().run('UPDATE checkin_notifications SET sent_at = ?, reminded_at = ?', daysAgo(20), daysAgo(19));
  await sendCheckinNotifications();
  await sendCheckinNotifications();
  assert.equal(sent.emails.length, 3);
});
