process.env.SQLITE_DB_PATH = ':memory:';
process.env.LOG_LEVEL = 'silent';

const { test, before, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const { initializeDatabase, getDb } = require('../db/sqlite');
const usersService = require('../services/users');
const messagesService = require('../services/messages');
const { sendMessages } = require('../jobs/send-messages');
const { sendMessageByTelegram } = require('../services/delivery/delivery');

const settings = { botToken: 'token' };
let received, rejected;

before(initializeDatabase);
beforeEach(() => {
  received = [];
  rejected = [];
  mock.method(global, 'fetch', async (url) => {
    const chatId = new URL(url).searchParams.get('chat_id');
    if (rejected.includes(chatId)) {
      return new Response('{"ok":false,"description":"Bad Request: chat not found"}', { status: 400 });
    }
    received.push(chatId);
    return new Response('{"ok":true}');
  });
});
afterEach(() => mock.restoreAll());

test('fails with the reason when Telegram rejects the message', async () => {
  rejected = ['1'];
  await assert.rejects(sendMessageByTelegram(settings, { chatIds: '1' }, 'hi'), /status 400: Bad Request: chat not found/);
});

test('a rejected chat does not affect the others', async () => {
  rejected = ['1'];
  await sendMessageByTelegram(settings, { chatIds: '1, 2, 3' }, 'hi');
  assert.deepEqual(received, ['2', '3']);
});

test('a rejected message is kept and retried', async () => {
  await usersService.createUser({ username: 'bob', password: 'a', passwordConfirmation: 'a', role: 'USER' });
  const { id: userId } = await getDb().get('SELECT id FROM users');
  await usersService.updateUserSettings(userId, { telegram: settings });
  await messagesService.createMessage({
    userId, content: 'hello', encryption: 'unencrypted', checkinFrequencyDays: 1, checkinWaitingDays: 1,
    destinations: { telegram: { chatIds: '1' } }
  });
  const past = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
  await getDb().run('UPDATE users SET last_checkin_at = ?', past);
  await getDb().run('INSERT INTO checkin_notifications(id, user_id, sent_at) VALUES (?, ?, ?)', 'n', userId, past);

  rejected = ['1'];
  await sendMessages();
  assert.equal((await messagesService.getMessagesByUserId(userId)).length, 1);

  rejected = [];
  await sendMessages();
  assert.deepEqual(received, ['1']);
  assert.equal((await messagesService.getMessagesByUserId(userId)).length, 0);
});
