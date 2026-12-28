const { sent, failing, mockDeliveries, settings, daysAgo, getDb, createUser, createMessage, startApp } = require('./helpers');

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');
const checkinService = require('../services/checkin');
const { sendCheckinNotifications } = require('../jobs/send-checkin-notifications');
const { sendMessages } = require('../jobs/send-messages');

const oneDay = 24 * 60 * 60 * 1000;
const afterCallbacks = [];
let client, userId;
before(async () => {
  const newClient = await startApp({ after: (callback) => afterCallbacks.push(callback) });
  userId = await createUser('alice');
  client = newClient();
  await client.login('alice');
});
after(() => afterCallbacks.forEach((callback) => callback()));
beforeEach(async () => {
  mockDeliveries();
  await getDb().run('DELETE FROM messages');
  await getDb().run('DELETE FROM checkin_notifications');
  await usersService.updateUserSettings(userId, structuredClone(settings));
  await usersService.updateUserCheckinDestinations(userId, { email: { recipients: 'alice@example.com' } });
});

const absentFor = (days) => getDb().run('UPDATE users SET last_checkin_at = ?', daysAgo(days));

/**
 * Runs both jobs once a day, one hour apart as they do by default, and returns the days
 * in which something was sent. Day 0 is when the check-in notification is sent
 */
const simulate = async (t, days, onDay = () => {}) => {
  const start = Date.now();
  const log = {};
  t.mock.timers.enable({ apis: ['Date'], now: start });
  for (let day = 0; day <= days; day++) {
    // The jobs never run at the exact same millisecond
    const jitter = day % 2 ? -50 : 50;
    t.mock.timers.setTime(start + day * oneDay + (day && jitter));
    await onDay(day);
    await sendCheckinNotifications();
    const now = Date.now();
    // sqlite doesn't use the simulated time
    const messages = await getDb().all(`
      SELECT messages.id FROM messages, checkin_notifications, users
      WHERE julianday(?) - julianday(sent_at) > checkin_waiting_days
        AND julianday(?) - julianday(last_checkin_at) > checkin_frequency_days`,
      new Date(now + oneDay / 24).toISOString(), new Date(now + oneDay / 24).toISOString());
    for (const { id } of messages) {
      sent.emails.push({ subject: 'delivery' });
      await getDb().run('DELETE FROM messages WHERE id = ?', id);
    }
    if (sent.emails.length) {
      log[day] = sent.emails.map(({ subject, text }) => subject == 'delivery' ? 'delivery'
        : subject.includes('Reminder') ? text.match(/delivered in (.*)\./)[1] : 'notification');
    }
    sent.emails.length = 0;
  }
  t.mock.timers.reset();
  return log;
}

for (const [waitingDays, expected] of [
  [1, { 0: ['notification'], 1: ['less than a day', 'delivery'] }],
  [2, { 0: ['notification'], 1: ['about 1 day'], 2: ['delivery'] }],
  [3, { 0: ['notification'], 2: ['about 1 day'], 3: ['delivery'] }],
  [4, { 0: ['notification'], 2: ['about 2 days'], 3: ['about 1 day'], 4: ['delivery'] }],
  [7, { 0: ['notification'], 4: ['about 3 days'], 6: ['about 1 day'], 7: ['delivery'] }],
  [30, { 0: ['notification'], 15: ['about 15 days'], 29: ['about 1 day'], 30: ['delivery'] }],
]) {
  test(`reminders when the waiting time is ${waitingDays} day(s)`, async (t) => {
    await createMessage(userId, { checkinWaitingDays: waitingDays });
    await absentFor(10);
    assert.deepEqual(await simulate(t, waitingDays + 3), expected);
  });
}

test('every message is preceded by a reminder', async (t) => {
  await createMessage(userId, { checkinFrequencyDays: 5, checkinWaitingDays: 2 });
  // This one needs a longer absence, so it is delivered 20 days after the notification
  await createMessage(userId, { checkinFrequencyDays: 30, checkinWaitingDays: 2 });
  await absentFor(10);
  assert.deepEqual(await simulate(t, 25), {
    0: ['notification'], 1: ['about 1 day'], 2: ['delivery'],
    10: ['about 10 days'], 19: ['about 1 day'], 20: ['delivery'],
  });
});

test('a check-in stops the reminders', async (t) => {
  await createMessage(userId, { checkinFrequencyDays: 60, checkinWaitingDays: 7 });
  await absentFor(70);
  assert.deepEqual(await simulate(t, 10, (day) => day == 2 && checkinService.doCheckinByUserId(userId)), { 0: ['notification'] });
});

test('reminders use the same link and every check-in destination', async () => {
  await usersService.updateUserCheckinDestinations(userId, {
    email: { recipients: 'alice@example.com' }, sms: { serviceProvider: 'twilio', phoneNumbers: '+9' }, telegram: { chatIds: '9' }
  });
  await createMessage(userId);
  await absentFor(10);
  await sendCheckinNotifications();
  const link = sent.emails[0].text.match(/https:\S+/)[0];
  await getDb().run('UPDATE checkin_notifications SET sent_at = ?', daysAgo(1.1));

  // It is sent again if nobody received it
  ['email', 'sms', 'telegram'].forEach((channel) => failing.add(channel));
  await sendCheckinNotifications();
  failing.clear();
  await sendCheckinNotifications();
  await sendCheckinNotifications();
  assert.equal(sent.emails.length, 2);
  assert.ok(sent.emails[1].text.includes(link));
  assert.ok(sent.sms[1].body.includes(link));
  assert.ok(sent.telegram[1].text.includes(`<a href="${link}">`));

  // Reminders don't extend the waiting time
  await getDb().run('UPDATE checkin_notifications SET sent_at = ?', daysAgo(2.1));
  await sendMessages();
  assert.equal(sent.emails.at(-1).to, 'bob@example.com');
});

test('messages that could not be delivered are not announced again', async () => {
  await createMessage(userId);
  await absentFor(10);
  await sendCheckinNotifications();
  await getDb().run('UPDATE checkin_notifications SET sent_at = ?', daysAgo(5));
  await sendCheckinNotifications();
  assert.equal(sent.emails.length, 1);
});

test('warns when the user can not be reached', async (t) => {
  const warning = async (path) => (await client.get(path)).text.match(/has no way to send|could not be sent/)?.[0];

  await usersService.updateUserCheckinDestinations(userId, {});
  assert.equal(await warning('/messages/new'), 'has no way to send');
  assert.equal(await warning('/'), undefined, 'there are no messages yet');
  await createMessage(userId);
  assert.equal(await warning('/'), 'has no way to send');

  await t.test('a destination without its settings is not enough', async () => {
    const id = await createUser('bob');
    const isReachable = async () => !checkinService.getCheckinWarning(await usersService.getUser(id));
    for (const [destinations, channelSettings] of [
      [{ email: { recipients: 'bob@example.com' } }, { smtp: settings.smtp }],
      [{ sms: { serviceProvider: 'twilio', phoneNumbers: '+1' } }, { sms: settings.sms }],
      [{ telegram: { chatIds: '1' } }, { telegram: settings.telegram }],
    ]) {
      await usersService.updateUserCheckinDestinations(id, destinations);
      await usersService.updateUserSettings(id, {});
      assert.equal(await isReachable(), false);
      await usersService.updateUserSettings(id, structuredClone(channelSettings));
      assert.equal(await isReachable(), true);
      await getDb().run("UPDATE users SET settings = '{}' WHERE id = ?", id);
    }
  });

  await t.test('the last notification failed', async () => {
    await createMessage(userId);
    await usersService.updateUserCheckinDestinations(userId, { email: { recipients: 'alice@example.com' } });
    assert.equal(await warning('/'), undefined);
    const fail = async () => {
      failing.add('email');
      await absentFor(10);
      await sendCheckinNotifications();
      failing.clear();
      assert.equal(await warning('/'), 'could not be sent');
    };

    // It goes away with a notification, a test message, or new settings
    await fail();
    await sendCheckinNotifications();
    assert.equal(await warning('/'), undefined);
    await getDb().run('DELETE FROM checkin_notifications');
    await fail();
    await client.post('/account/sendTestEmail', { testEmailRecipients: 'alice@example.com' });
    assert.equal(await warning('/'), undefined);
    await fail();
    await usersService.updateUserSettings(userId, structuredClone(settings));
    assert.equal(await warning('/'), undefined);
  });
});
