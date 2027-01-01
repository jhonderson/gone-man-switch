const { mockDeliveries, settings, createUser, createMessage, startApp, getDb } = require('./helpers');

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');

const afterCallbacks = [];
let client, adminId;
before(async () => {
  const newClient = await startApp({ after: (callback) => afterCallbacks.push(callback) });
  mockDeliveries();
  adminId = await createUser('admin', 'ADMIN');
  client = newClient();
  await client.login('admin');
});
after(() => afterCallbacks.forEach((callback) => callback()));

const isAccepted = async (headers) => {
  const { status } = await client.post('/history/clear', {}, headers);
  assert.ok([302, 403].includes(status), `status ${status}`);
  return status == 302;
}

test('only accepts forms sent from the same site', async () => {
  for (const [expected, headers] of [
    [true, {}],
    [true, { 'sec-fetch-site': 'same-origin' }],
    [true, { 'sec-fetch-site': 'none' }],
    [false, { 'sec-fetch-site': 'cross-site' }],
    [false, { 'sec-fetch-site': 'same-site' }],
    [false, { 'sec-fetch-site': 'cross-site', origin: 'https://gone.example.com' }],
    // The browser knows better than the headers changed by a reverse proxy
    [true, { 'sec-fetch-site': 'same-origin', origin: 'https://other.example.com' }],
    // Without HTTPS
    [true, { origin: client.baseUrl }],
    [true, { origin: 'https://gone.example.com' }],
    [true, { origin: 'http://proxied.example.com:8080', 'x-forwarded-host': 'proxied.example.com:8080' }],
    [false, { origin: 'http://127.0.0.1:1' }],
    [false, { origin: 'https://evil.example.com' }],
    [false, { origin: 'https://gone.example.com.evil.example.com' }],
    [false, { origin: 'null' }],
  ]) {
    assert.equal(await isAccepted(headers), expected, JSON.stringify(headers));
  }
});

test('other sites can not create users or delete anything', async () => {
  const otherSite = { origin: 'https://evil.example.com' };
  const user = { username: 'evil', password: 'a', passwordConfirmation: 'a', role: 'ADMIN' };
  const messageId = await createMessage(adminId);
  const count = async () => (await getDb().get('SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM messages) AS total')).total;
  const before = await count();
  const { status, text } = await client.post('/users/new', user, otherSite);
  assert.equal(status, 403);
  assert.match(text, /came from another site/);
  for (const path of [`/users/${adminId}/delete`, `/messages/${messageId}/delete`]) {
    assert.equal((await client.post(path, {}, otherSite)).status, 403);
    // A link only shows the confirmation page
    assert.equal((await client.get(`${path}?confirm=true`)).status, 200);
  }
  assert.equal(await count(), before);
});

test('the saved SMTP secrets are not sent to another server', async () => {
  const smtp = async () => (await usersService.getUser(adminId)).settings.smtp;
  const save = (changes) => usersService.updateUserSettings(adminId, { smtp: { ...settings.smtp, password: '', ...changes } });
  await usersService.updateUserSettings(adminId, structuredClone(settings));
  await save({ port: 587 });
  assert.equal((await smtp()).password, 'smtp-secret');
  const res = await client.post('/account/settings', {
    smtpHost: 'evil.example.com', smtpPort: '465', smtpFrom: 'me@example.com', smtpUsername: 'me', smtpAuthMechanism: 'Login'
  });
  assert.match(res.text, /Enter the SMTP password/);
  assert.equal((await smtp()).host, 'smtp.example.com');

  await save({ host: 'new.example.com', password: 'new' });
  assert.equal((await smtp()).password, 'new');
  // Without authentication there is nothing to enter
  await save({ host: 'local.example.com', username: '' });
  assert.ok(!(await smtp()).password);

  const oauth = { clientId: 'id', clientSecret: 'secret', refreshToken: 'token' };
  await save({ host: 'a.example.com', authMechanism: 'OAuth2', oauth });
  await assert.rejects(save({ host: 'b.example.com', authMechanism: 'OAuth2', oauth: { clientId: 'id' } }), /OAuth2 secrets/);
  await save({ host: 'b.example.com', authMechanism: 'OAuth2', oauth });
  await save({ host: 'b.example.com', authMechanism: 'OAuth2', oauth: { clientId: 'id' } });
  assert.deepEqual((await smtp()).oauth, oauth);
});
