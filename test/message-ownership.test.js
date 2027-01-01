process.env.SQLITE_DB_PATH = ':memory:';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { initializeDatabase, getDb } = require('../db/sqlite');
const usersService = require('../services/users');
const messagesService = require('../services/messages');

let server, baseUrl, messageId;
const cookies = {};

const request = (user, path, options = {}) => fetch(baseUrl + path,
  { redirect: 'manual', ...options, headers: { cookie: cookies[user] || '' } });

before(async () => {
  await initializeDatabase();
  server = require('../app').listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  for (const [username, role] of [['owner', 'USER'], ['other', 'USER'], ['admin', 'ADMIN']]) {
    await usersService.createUser({ username, password: 'a', passwordConfirmation: 'a', role });
    const res = await request(username, '/account/login', { method: 'POST', body: new URLSearchParams({ username, password: 'a' }) });
    cookies[username] = res.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');
  }
  const { id: userId } = await getDb().get("SELECT id FROM users WHERE username = 'owner'");
  await messagesService.createMessage({
    userId, content: 'top secret', encryption: 'unencrypted', checkinFrequencyDays: 1, checkinWaitingDays: 1,
    destinations: { email: { recipients: 'x@x.com', subject: 's', attachmentName: 'f.txt', attachmentSize: 1, attachmentContent: Buffer.from('f') } }
  });
  ({ id: messageId } = await getDb().get('SELECT id FROM messages'));
});
after(() => server.close());

const editForm = () => {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    content: 'edited', messageContentEncryption: 'unencrypted', emailRecipients: 'x@x.com', emailSubject: 's',
    checkinFrequencyTime: '1', checkinFrequencyTimeUnit: 'Days', checkinWaitingTime: '1', checkinWaitingTimeUnit: 'Days',
  })) {
    form.append(key, value);
  }
  return form;
};
const paths = ['', '/edit', '/delete', '/attachment/download'];
const storedContent = async () => (await messagesService.getMessage(messageId))?.content;

for (const user of ['other', 'admin']) {
  test(`${user} can't access the message of another user`, async () => {
    for (const path of paths) {
      const res = await request(user, `/messages/${messageId}${path}`);
      assert.equal(res.status, 404, path);
      assert.ok(!(await res.text()).includes('top secret'));
    }
    assert.equal((await request(user, `/messages/${messageId}/edit`, { method: 'POST', body: editForm() })).status, 404);
    assert.equal((await request(user, `/messages/${messageId}/delete`, { method: 'POST' })).status, 404);
    assert.equal(await storedContent(), 'top secret');
  });
}

test('the owner has full access', async () => {
  for (const path of paths) {
    assert.equal((await request('owner', `/messages/${messageId}${path}`)).status, 200, path);
  }
  assert.equal((await request('owner', '/messages/new')).status, 200);
  assert.equal((await request('owner', `/messages/${messageId}/edit`, { method: 'POST', body: editForm() })).status, 302);
  assert.equal(await storedContent(), 'edited');
  assert.equal((await request('owner', `/messages/${messageId}/delete`, { method: 'POST' })).status, 302);
  assert.equal(await storedContent(), undefined);
  assert.equal((await request('owner', `/messages/${messageId}`)).status, 404);
});
