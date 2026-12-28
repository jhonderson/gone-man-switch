process.env.MESSAGE_ENCRYPTION_PASSWORD = 'system-password';
const { createUser, startApp, getDb } = require('./helpers');

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');
const messagesService = require('../services/messages');

const afterCallbacks = [];
let newClient, client, userId;
before(async () => {
  newClient = await startApp({ after: (callback) => afterCallbacks.push(callback) });
  userId = await createUser('alice');
  client = newClient();
  await client.login('alice');
});
after(() => afterCallbacks.forEach((callback) => callback()));
beforeEach(() => getDb().run('DELETE FROM messages'));

const form = {
  content: 'hello', messageContentEncryption: 'unencrypted', emailRecipients: 'bob@example.com', emailSubject: 'subject',
  checkinFrequencyTime: '2', checkinFrequencyTimeUnit: 'Months', checkinWaitingTime: '3', checkinWaitingTimeUnit: 'Days',
};
const allDestinations = {
  smsServiceProvider: 'twilio', smsPhoneNumbers: '+1555', telegramParseMode: 'HTML', telegramChatIds: '4242',
  webhookUrl: ' https://example.com/hook ', webhookMethod: 'PUT', webhookHeaders: 'X-Test: 1', webhookBody: '{{content}}!',
};
const custom = { messageContentEncryption: 'encrypted_custom_encryption_password', customEncryptionPassword: 'pass', customEncryptionPasswordHint: 'our dog' };

const create = async (fields = {}, file) => {
  const res = await client.postMultipart('/messages/new', { ...form, ...fields }, file);
  assert.equal(res.location, '/', res.text);
  return (await getDb().get('SELECT id FROM messages')).id;
}

test('creates a message with every destination', async () => {
  const id = await create(allDestinations);
  const message = await messagesService.getMessage(id);
  assert.equal(message.userId, userId);
  assert.deepEqual([message.checkinFrequencyDays, message.checkinWaitingDays], [60, 3]);
  assert.deepEqual(message.destinations, {
    email: { recipients: 'bob@example.com', subject: 'subject' },
    sms: { serviceProvider: 'twilio', phoneNumbers: '+1555' },
    telegram: { parseMode: 'HTML', chatIds: '4242' },
    webhook: { url: 'https://example.com/hook', method: 'PUT', headers: 'X-Test: 1', body: '{{content}}!' },
  });
  assert.match((await client.get('/')).text, /hello.*Email.*SMS.*Telegram.*Webhook/s);
  for (const page of ['', '/edit', '/delete']) {
    const { status, text } = await client.get(`/messages/${id}${page}`);
    assert.equal(status, 200);
    for (const value of ['hello', 'bob@example.com', '+1555', '4242', 'https://example.com/hook', 'X-Test: 1']) {
      assert.ok(text.includes(value), `${page} ${value}`);
    }
  }
});

test('shows the time in the biggest unit', async () => {
  for (const [time, unit, expectedDays, expected] of [
    ['1', 'Days', 1, /1 Days/], ['60', 'Days', 60, /2 Months/], ['2', 'Years', 730, /2 Years/], ['31', 'Days', 31, /31 Days/],
  ]) {
    await getDb().run('DELETE FROM messages');
    const id = await create({ checkinFrequencyTime: time, checkinFrequencyTimeUnit: unit });
    assert.equal((await messagesService.getMessage(id)).checkinFrequencyDays, expectedDays);
    assert.match((await client.get(`/messages/${id}`)).text, expected);
  }
});

test('plain text is the default Telegram format', async () => {
  const id = await create({ telegramParseMode: 'Plain Text', telegramChatIds: '1' });
  assert.deepEqual((await messagesService.getMessage(id)).destinations.telegram, { chatIds: '1' });
});

test('validates the form when creating and updating', async () => {
  const id = await create();
  for (const [fields, error] of [
    [{ content: '' }, /Message content is mandatory/],
    [{ messageContentEncryption: 'nope' }, /Invalid encryption specified/],
    [{ ...custom, customEncryptionPassword: '' }, /Custom encryption password is required/],
    [{ emailSubject: '' }, /provide recipients and subject/],
    [{ emailRecipients: '' }, /provide recipients and subject/],
    [{ emailRecipients: 'nope' }, /Invalid email recipients/],
    [{ emailRecipients: '', emailSubject: '' }, /At least one message destination is required/],
    [{ webhookUrl: 'nope', webhookMethod: 'POST' }, /Invalid webhook URL/],
    [{ checkinFrequencyTime: '0' }, /frequency time is not valid/],
    [{ checkinFrequencyTimeUnit: 'Hours' }, /frequency time unit is not valid/],
    [{ checkinWaitingTime: '1.5' }, /waiting time is not valid/],
    [{ checkinWaitingTimeUnit: '' }, /waiting time unit is not valid/],
  ]) {
    for (const path of ['new', `${id}/edit`]) {
      const res = await client.postMultipart(`/messages/${path}`, { ...form, ...fields });
      assert.equal(res.status, 200);
      assert.match(res.text, error, path);
    }
  }
  assert.equal((await getDb().get('SELECT count(*) AS count FROM messages')).count, 1);
  assert.equal((await messagesService.getMessage(id)).content, 'hello');
});

test('updates a message', async () => {
  const id = await create();
  const res = await client.postMultipart(`/messages/${id}/edit`, { ...form, content: 'edited', emailRecipients: '', emailSubject: '', telegramParseMode: 'Markdown', telegramChatIds: '1' });
  assert.equal(res.location, '/');
  const message = await messagesService.getMessage(id);
  assert.equal(message.content, 'edited');
  assert.deepEqual(message.destinations, { telegram: { parseMode: 'Markdown', chatIds: '1' } });
});

test('messages are deleted only after confirming', async () => {
  const id = await create();
  await client.get(`/messages/${id}/delete`);
  assert.ok(await messagesService.getMessage(id));
  assert.equal((await client.get(`/messages/${id}/delete?confirm=true`)).location, '/');
  assert.match((await client.get('/')).text, /You have no messages/);
});

test('the attachment can be downloaded', async () => {
  const id = await create({}, { name: 'will.txt', content: 'the file' });
  const res = await client.get(`/messages/${id}/attachment/download`);
  assert.equal(res.text, 'the file');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename=will.txt');
  await getDb().run('DELETE FROM messages');
  assert.match((await client.get(`/messages/${await create()}/attachment/download`)).text, /no email attachment/);
});

test('the attachment name can have any character', async () => {
  for (const name of ['my résumé.txt', '遺言 🎉.pdf', 'a; b.txt']) {
    await getDb().run('DELETE FROM messages');
    const id = await create({}, { name, content: 'x' });
    assert.equal((await messagesService.getMessage(id)).destinations.email.attachmentName, name);
    const res = await client.get(`/messages/${id}/attachment/download`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/plain/);
    const disposition = res.headers.get('content-disposition');
    const encodedName = disposition.match(/filename\*=UTF-8''(.*)$/)?.[1];
    assert.equal(encodedName ? decodeURIComponent(encodedName) : disposition.match(/filename="(.*)"/)[1], name);
  }
});

test('the content is escaped', async () => {
  const id = await create({ content: '<script>alert(1)</script>' });
  for (const path of ['/', `/messages/${id}`, `/messages/${id}/edit`, `/messages/${id}/delete`]) {
    const { text } = await client.get(path);
    assert.ok(text.includes('&lt;script&gt;alert'), path);
    assert.ok(!text.includes('<script>alert'), path);
  }
});

test('anyone with the link and the password can decrypt a message', async () => {
  const id = await create(custom);
  for (const page of ['', '/edit']) {
    assert.ok(!(await client.get(`/messages/${id}${page}`)).text.includes('>hello<'));
  }
  const { encryptionPayload } = await messagesService.getMessage(id);
  const visitor = newClient();
  assert.ok((await client.get(`/messages/${id}`)).text.includes(`/messages/decrypt#${encryptionPayload}`));
  assert.match((await visitor.get('/messages/decrypt')).text, /messagesDecrypt\.js/);
  // Links sent by previous versions
  const { status, text } = await visitor.get(`/messages/decrypt/${encryptionPayload}`);
  assert.equal(status, 200);
  assert.ok(text.includes(`value="${encryptionPayload}"`));
  assert.match((await visitor.post('/messages/decrypt', { encryptionPayload, encryptionPassword: 'pass' })).text, /<pre>hello<\/pre>/);
  assert.match((await visitor.post('/messages/decrypt', { encryptionPayload, encryptionPassword: '' })).text, /password field is mandatory/);
  assert.match((await visitor.post('/messages/decrypt', { encryptionPayload: 'nope', encryptionPassword: 'pass' })).text, /Error decrypting message/);
});

test('long messages can be decrypted', async () => {
  const content = 'x'.repeat(900 * 1000);
  const { encryptionPayload } = await messagesService.getMessage(await create({ ...custom, content }));
  const { status, text } = await newClient().post('/messages/decrypt', { encryptionPayload, encryptionPassword: 'pass' });
  assert.equal(status, 200);
  assert.ok(text.includes(content));
});

test('warns when the system password can not decrypt the message', async () => {
  const id = await create({ messageContentEncryption: 'encrypted_system_encryption_password' });
  assert.match((await client.get(`/messages/${id}`)).text, /hello/);
  await getDb().run("UPDATE messages SET content = 'aes-256-cbc:00:00'");
  assert.match((await client.get(`/messages/${id}`)).text, /Unable to decrypt message content/);
});

test('warns when there is no check-in destination', async () => {
  assert.match((await client.get('/messages/new')).text, /doesn't have any check-in destination/);
  await usersService.updateUserCheckinDestinations(userId, { telegram: { chatIds: '1' } });
  assert.ok(!(await client.get('/messages/new')).text.includes('any check-in destination'));
});
