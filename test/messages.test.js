process.env.MESSAGE_ENCRYPTION_PASSWORD = 'system-password';
const { createUser, createMessage, getDb } = require('./helpers');

const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert');
const { initializeDatabase } = require('../db/sqlite');
const messagesService = require('../services/messages');

const email = { recipients: 'a@b.com', subject: 's' };
const custom = { encryption: 'encrypted_custom_encryption_password', customEncryptionPassword: 'pass', customEncryptionPasswordHint: 'hint' };

let userId;
before(async () => {
  await initializeDatabase();
  userId = await createUser('bob');
});
beforeEach(() => getDb().run('DELETE FROM messages'));

const update = (id, fields) => messagesService.updateMessage({
  id, content: 'edited', encryption: 'unencrypted', checkinFrequencyDays: 1, checkinWaitingDays: 1, destinations: { email: { ...email } }, ...fields
});
const storedContent = async () => (await getDb().get('SELECT content FROM messages')).content;

test('needs at least one complete destination', async () => {
  for (const destinations of [undefined, {}, { email: { recipients: 'a@b.com' } }, { email: { subject: 's' } },
    { sms: { serviceProvider: 'twilio' } }, { telegram: {} }, { webhook: {} }]) {
    await assert.rejects(createMessage(userId, { destinations }), /At least one message destination is required/, JSON.stringify(destinations));
  }
});

test('validates the destinations when creating and updating', async () => {
  const id = await createMessage(userId);
  for (const [destinations, error] of [
    [{ email: { ...email, recipients: 'nope' } }, /Invalid email recipients/],
    [{ email: { ...email, attachmentContent: Buffer.from('x'), attachmentSize: 20 * 1000 * 1000 + 1 } }, /max supported size is 20MB/],
    [{ sms: { serviceProvider: 'other', phoneNumbers: '1' } }, /not supported: other/],
    [{ webhook: { url: 'ftp://example.com', method: 'POST' } }, /Invalid webhook URL/],
  ]) {
    await assert.rejects(createMessage(userId, { destinations: structuredClone(destinations) }), error);
    await assert.rejects(update(id, { destinations: structuredClone(destinations) }), error);
  }
  assert.equal(await storedContent(), 'hello');
});

test('stores every destination', async () => {
  const destinations = {
    email, sms: { serviceProvider: 'twilio', phoneNumbers: '+1' }, telegram: { chatIds: '1', parseMode: 'HTML' },
    webhook: { url: 'https://example.com', method: 'POST', headers: 'A: b', body: '' }
  };
  const id = await createMessage(userId, { destinations: structuredClone(destinations) });
  const message = await messagesService.getMessage(id);
  assert.deepEqual(message.destinations, destinations);
  assert.deepEqual([message.userId, message.content, message.checkinFrequencyDays, message.checkinWaitingDays], [userId, 'hello', 5, 2]);
});

test('encrypts with the system password', async () => {
  const id = await createMessage(userId, { encryption: 'encrypted_system_encryption_password' });
  assert.ok(!(await storedContent()).includes('hello'));
  assert.equal((await messagesService.getMessage(id)).content, 'hello');
  // i.e the system password was changed
  await getDb().run("UPDATE messages SET content = 'aes-256-cbc:00:00'");
  assert.equal((await messagesService.getMessage(id)).content, undefined);
});

test('encrypts with a custom password that is not stored', async () => {
  const id = await createMessage(userId, custom);
  assert.ok(!JSON.stringify(await getDb().get('SELECT * FROM messages')).includes('"pass"'));
  const message = await messagesService.getMessage(id);
  assert.equal(message.content, undefined);
  assert.equal(message.customEncryptionPasswordHint, 'hint');
  assert.equal(messagesService.decryptMessageContentFromEncryptionPayload(message.encryptionPayload, 'pass'), 'hello');
});

test('the hint is only stored with a custom password', async () => {
  const id = await createMessage(userId, { customEncryptionPasswordHint: 'hint' });
  assert.equal((await messagesService.getMessage(id)).customEncryptionPasswordHint, null);
});

test('the content can only be omitted to keep the one with a custom password', async () => {
  const id = await createMessage(userId);
  await assert.rejects(update(id, { content: '' }), /content is required/);
  await assert.rejects(update(id, { ...custom, content: '' }), /content is required/);
  await update(id, custom);
  const before = await storedContent();
  await update(id, { ...custom, content: '', customEncryptionPassword: '', customEncryptionPasswordHint: 'new hint' });
  assert.equal(await storedContent(), before);
  assert.equal((await messagesService.getMessage(id)).customEncryptionPasswordHint, 'new hint');
});

test('the attachment is kept until it is replaced or the email is removed', async () => {
  const attachment = (name) => ({ ...email, attachmentName: name, attachmentSize: 1, attachmentContent: Buffer.from(name) });
  const stored = async () => (await messagesService.getMessage(id)).destinations.email;
  const id = await createMessage(userId, { destinations: { email: attachment('a.txt') } });
  assert.deepEqual(await stored(), { ...email, attachmentName: 'a.txt', attachmentContent: Buffer.from('a.txt') });
  await update(id);
  assert.equal((await stored()).attachmentName, 'a.txt');
  await update(id, { destinations: { email: attachment('b.txt') } });
  assert.deepEqual((await stored()).attachmentContent, Buffer.from('b.txt'));
  await update(id, { destinations: { telegram: { chatIds: '1' } } });
  await update(id);
  assert.deepEqual(await stored(), email);
});
