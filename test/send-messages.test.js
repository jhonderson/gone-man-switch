process.env.SQLITE_DB_PATH = ':memory:';
process.env.LOG_LEVEL = 'silent';

const { test, before, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const nodemailer = require('nodemailer');

const { initializeDatabase, getDb } = require('../db/sqlite');
const usersService = require('../services/users');
const messagesService = require('../services/messages');
const { sendMessages } = require('../jobs/send-messages');
const { sendCheckinNotifications } = require('../jobs/send-checkin-notifications');
const { sendMessageByTelegram } = require('../services/delivery/delivery');

const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

let userId, sentEmails, telegramChats, rejectedChats, sendMail;

before(initializeDatabase);

beforeEach(async () => {
  await getDb().run('DELETE FROM checkin_notifications');
  await getDb().run('DELETE FROM users');
  await usersService.createUser({ username: 'bob', password: 'a', passwordConfirmation: 'a', role: 'USER' });
  ({ id: userId } = await getDb().get('SELECT id FROM users'));
  await usersService.updateUserSettings(userId, {
    smtp: { host: 'h', port: 25, from: 'a@a.com', username: 'u', password: 'p', authMechanism: 'Login' },
    telegram: { botToken: 'token' },
  });
  await getDb().run('UPDATE users SET last_checkin_at = ?', daysAgo(10));

  sentEmails = [];
  telegramChats = [];
  rejectedChats = [];
  sendMail = async (options) => { sentEmails.push(options); return { rejected: [] }; };
  mock.method(nodemailer, 'createTransport', () => ({ sendMail: (options) => sendMail(options) }));
  mock.method(global, 'fetch', async (url) => {
    const chatId = new URL(url).searchParams.get('chat_id');
    if (rejectedChats.includes(chatId)) {
      return new Response(JSON.stringify({ ok: false, description: 'chat not found' }), { status: 400 });
    }
    telegramChats.push(chatId);
    return new Response('{"ok":true}');
  });
});

afterEach(() => mock.restoreAll());

const createReadyMessage = async (destinations) => {
  await messagesService.createMessage({
    userId, content: 'hello', encryption: 'unencrypted', checkinFrequencyDays: 1, checkinWaitingDays: 1, destinations
  });
  await getDb().run('INSERT INTO checkin_notifications(id, user_id, sent_at) VALUES (?, ?, ?)', 'n', userId, daysAgo(5));
};

const storedMessages = () => messagesService.getMessagesByUserId(userId);
const email = () => ({ recipients: 'x@x.com, y@y.com', subject: 's', attachmentName: 'f.txt', attachmentSize: 1, attachmentContent: Buffer.from('f') });

test('deletes the message once every destination received it', async () => {
  await createReadyMessage({ email: email(), telegram: { chatIds: '1, 2, 3' } });
  await sendMessages();
  assert.equal(sentEmails.length, 1);
  assert.deepEqual(telegramChats, ['1', '2', '3']);
  assert.equal((await storedMessages()).length, 0);
});

test('keeps the message when Telegram rejects it', async () => {
  rejectedChats = ['1'];
  await createReadyMessage({ telegram: { chatIds: '1' } });
  await sendMessages();
  assert.equal((await storedMessages())[0].destinations.telegram.chatIds, '1');
});

test('retries only the pending recipients', async () => {
  rejectedChats = ['2'];
  await createReadyMessage({ email: email(), telegram: { chatIds: '1, 2' } });
  await sendMessages();
  assert.deepEqual((await storedMessages())[0].destinations, { telegram: { chatIds: '2' } });

  rejectedChats = [];
  await sendMessages();
  assert.equal(sentEmails.length, 1);
  assert.deepEqual(telegramChats, ['1', '2']);
  assert.equal((await storedMessages()).length, 0);
});

test('keeps the attachment while the email is pending', async () => {
  sendMail = async () => { throw new Error('smtp down'); };
  await createReadyMessage({ email: email(), telegram: { chatIds: '1' } });
  await sendMessages();
  const [{ destinations }] = await storedMessages();
  assert.deepEqual(Object.keys(destinations), ['email']);
  assert.equal(destinations.email.attachmentContent.toString(), 'f');
  assert.equal(destinations.email.attachmentName, 'f.txt');
  const { destinations: raw } = await getDb().get('SELECT destinations FROM messages');
  assert.deepEqual(JSON.parse(raw), { email: { recipients: 'x@x.com, y@y.com', subject: 's' } });
});

test('retries only the rejected email recipients', async () => {
  sendMail = async () => ({ rejected: ['y@y.com'] });
  await createReadyMessage({ email: email() });
  await sendMessages();
  assert.equal((await storedMessages())[0].destinations.email.recipients, 'y@y.com');
});

test('test messages surface the Telegram error', async () => {
  rejectedChats = ['1'];
  await assert.rejects(sendMessageByTelegram({ botToken: 't' }, { chatIds: '1' }, 'hi'), /chat not found/);
});

test('a check-in notification that reached someone stays valid', async () => {
  rejectedChats = ['2'];
  await createReadyMessage({ telegram: { chatIds: '1' } });
  await getDb().run('DELETE FROM checkin_notifications');
  await usersService.updateUserCheckinDestinations(userId, { telegram: { chatIds: '1, 2' } });
  await sendCheckinNotifications();
  assert.equal((await getDb().all('SELECT id FROM checkin_notifications')).length, 1);

  // but it's discarded if it reached nobody
  await getDb().run('DELETE FROM checkin_notifications');
  await usersService.updateUserCheckinDestinations(userId, { telegram: { chatIds: '2' } });
  await sendCheckinNotifications();
  assert.equal((await getDb().all('SELECT id FROM checkin_notifications')).length, 0);
});
