const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gone-man-switch-'));
process.env.SQLITE_DB_PATH = path.join(dir, 'old.db');
const { getDb } = require('./helpers');

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const sqlite = require('sqlite');
const sqlite3 = require('sqlite3');
const { initializeDatabase } = require('../db/sqlite');
const usersService = require('../services/users');
const messagesService = require('../services/messages');
const checkinService = require('../services/checkin');

// Schema and data of v0.1.0
before(async () => {
  const db = await sqlite.open({ filename: process.env.SQLITE_DB_PATH, driver: sqlite3.Database });
  await db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, email TEXT, password_hash TEXT, role TEXT, created_at TEXT);
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, user_id TEXT, recipients TEXT, subject TEXT, body TEXT, encryption TEXT,
      custom_encryption_pass_hint TEXT, attachment_name TEXT, attachment_content BLOB, checkin_status TEXT,
      checkin_frequency_days INTEGER, checkin_waiting_days INTEGER, last_checkin_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE ON UPDATE NO ACTION);
    CREATE TABLE checkin_notifications (
      id TEXT PRIMARY KEY, message_id TEXT, sent_at TEXT,
      FOREIGN KEY (message_id) REFERENCES messages (id) ON DELETE CASCADE ON UPDATE NO ACTION);
    INSERT INTO users VALUES ('u1', 'alice', 'alice@example.com', 'hash', 'ADMIN', '2023-01-01T00:00:00.000Z');
    INSERT INTO users VALUES ('u2', 'bob', NULL, 'hash', 'USER', '2023-01-01T00:00:00.000Z');
    INSERT INTO messages VALUES ('m1', 'u1', 'a@b.com', 's1', 'body 1', 'unencrypted', NULL, 'a.txt', 'file', 'x', 5, 2, '2023-02-01T00:00:00.000Z');
    INSERT INTO messages VALUES ('m2', 'u1', 'c@d.com', 's2', 'body 2', 'unencrypted', NULL, NULL, NULL, 'x', 6, 3, '2023-03-01T00:00:00.000Z');
    INSERT INTO checkin_notifications VALUES ('n1', 'm1', '2023-02-10T00:00:00.000Z');`);
  await db.close();
  await initializeDatabase();
});
after(async () => {
  await getDb().close();
  fs.rmSync(dir, { recursive: true });
});

test('keeps the users', async () => {
  const alice = await usersService.getUser('u1');
  assert.deepEqual([alice.username, alice.role, alice.settings], ['alice', 'ADMIN', {}]);
  assert.deepEqual(alice.checkinDestinations, { email: { recipients: 'alice@example.com' } });
  // The most recent check-in of its messages
  assert.equal(alice.lastCheckinAt, '2023-03-01T00:00:00.000Z');
  const bob = await usersService.getUser('u2');
  assert.deepEqual(bob.checkinDestinations, {});
  assert.ok(bob.lastCheckinAt, 'users without messages also need a check-in date');
});

test('keeps the messages', async () => {
  const message = await messagesService.getMessage('m1');
  assert.deepEqual([message.content, message.checkinFrequencyDays, message.checkinWaitingDays], ['body 1', 5, 2]);
  assert.deepEqual([message.destinations.email.recipients, message.destinations.email.subject, message.destinations.email.attachmentName], ['a@b.com', 's1', 'a.txt']);
  assert.equal((await messagesService.getMessagesByUserId('u1')).length, 2);
});

test('keeps the pending notifications', async () => {
  assert.deepEqual((await messagesService.getMessagesReadyToBeDelivered()).map(({ id }) => id).sort(), ['m1', 'm2']);
  assert.ok(await checkinService.doCheckin('n1'));
});

test('the migrated database has the same columns as a new one', async () => {
  const columns = async (db, table) => (await db.all(`PRAGMA table_info(${table})`)).map(({ name }) => name).sort();
  const expected = {
    users: ['checkin_destinations', 'checkin_failed_at', 'created_at', 'id', 'last_checkin_at', 'password_hash', 'recovery_email_address', 'role', 'settings', 'status', 'username'],
    messages: ['attachment_content', 'attachment_name', 'checkin_frequency_days', 'checkin_waiting_days', 'content',
      'custom_encryption_pass_hint', 'destinations', 'encryption', 'id', 'user_id'],
    checkin_notifications: ['id', 'reminded_at', 'sent_at', 'user_id'],
  };
  for (const [table, names] of Object.entries(expected)) {
    assert.deepEqual(await columns(getDb(), table), names, table);
  }
});

test('starting again does not change anything', async () => {
  const dump = async (db) => ({ users: await db.all('SELECT * FROM users'), messages: await db.all('SELECT * FROM messages') });
  const before = await dump(getDb());
  const modulePath = require.resolve('../db/sqlite');
  const original = require.cache[modulePath];
  delete require.cache[modulePath];
  const restarted = require('../db/sqlite');
  require.cache[modulePath] = original;
  await restarted.initializeDatabase();
  assert.deepEqual(await dump(restarted.getDb()), before);
  await restarted.getDb().close();
});
