// The value of the examples is public, so it must be ignored
process.env.COOKIE_SESSION_SECRET = 'any-secret-random-string-will-do';
const { createUser, startApp, getDb, daysAgo } = require('./helpers');

const { test, before, beforeEach, after, mock } = require('node:test');
const assert = require('node:assert');
const Keygrip = require('keygrip');
const usersService = require('../services/users');
const { getOrCreateSecret } = require('../db/sqlite');

const afterCallbacks = [];
let newClient, client, id;
before(async () => { newClient = await startApp({ after: (callback) => afterCallbacks.push(callback) }); });
after(() => afterCallbacks.forEach((callback) => callback()));
beforeEach(async () => {
  await getDb().run('DELETE FROM users');
  id = await createUser('admin', 'ADMIN');
  client = newClient();
  const { headers } = await client.login('admin');
  assert.match(headers.getSetCookie()[0], /samesite=lax/i);
});

const isLoggedIn = async (client) => (await client.get('/account')).status == 200;
const copyOf = (client) => {
  const copy = newClient();
  Object.assign(copy.cookies, client.cookies);
  return copy;
}

test('sessions signed with a public secret are not valid', async () => {
  const signedWith = (secret) => {
    const visitor = copyOf(client);
    visitor.cookies['gonemanswitch-session.sig'] = new Keygrip([secret]).sign(`gonemanswitch-session=${client.cookies['gonemanswitch-session']}`);
    return visitor;
  };
  for (const secret of ['default-gonemanswitch-session-cookie-secret', 'any-secret-random-string-will-do']) {
    assert.ok(!await isLoggedIn(signedWith(secret)), secret);
  }
  const secret = await getOrCreateSecret('cookie-session');
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.ok(await isLoggedIn(signedWith(secret)), 'the secret does not change');
});

test('a copied session expires, and then it does not count as a check-in', async (t) => {
  const copy = copyOf(client);
  const lastCheckinAt = async () => (await usersService.getUser(id)).lastCheckinAt;
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 1.9 * 24 * 60 * 60 * 1000 });
  // Using it doesn't extend it
  assert.ok(await isLoggedIn(copy));
  mock.timers.tick(0.2 * 24 * 60 * 60 * 1000);
  await getDb().run('UPDATE users SET last_checkin_at = ?', daysAgo(10));
  const before = await lastCheckinAt();
  assert.ok(!await isLoggedIn(copy));
  assert.ok(!await isLoggedIn(client));
  assert.equal(await lastCheckinAt(), before);
  await client.login('admin');
  assert.ok(await isLoggedIn(client));
});

test('changing the password closes the other sessions', async () => {
  const other = copyOf(client);
  await client.post('/account', { username: 'admin', currentPassword: 'password', newPassword: 'new', passwordConfirmation: 'new' });
  assert.ok(await isLoggedIn(client));
  assert.ok(!await isLoggedIn(other));

  await usersService.updateUser({ id, username: 'admin', role: 'ADMIN', newPassword: 'reset', passwordConfirmation: 'reset', isPasswordReset: true });
  assert.ok(!await isLoggedIn(client));
});

test('sessions of previous versions are closed', async () => {
  const session = JSON.parse(Buffer.from(client.cookies['gonemanswitch-session'], 'base64'));
  delete session.loggedInAt;
  delete session.passwordFingerprint;
  const value = Buffer.from(JSON.stringify(session)).toString('base64');
  client.cookies['gonemanswitch-session'] = value;
  client.cookies['gonemanswitch-session.sig'] = new Keygrip([await getOrCreateSecret('cookie-session')]).sign(`gonemanswitch-session=${value}`);
  assert.ok(!await isLoggedIn(client));
});
