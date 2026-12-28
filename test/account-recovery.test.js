process.env.SMTP_HOST = 'system.example.com';
process.env.SMTP_PORT = '25';
process.env.SMTP_FROM = 'system@example.com';
const { sent, failing, mockDeliveries, daysAgo, createUser, startApp, getDb } = require('./helpers');

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');

const afterCallbacks = [];
let newClient, client, visitor, id;
before(async () => { newClient = await startApp({ after: (callback) => afterCallbacks.push(callback) }); });
after(() => afterCallbacks.forEach((callback) => callback()));
beforeEach(async () => {
  mockDeliveries();
  await getDb().run('DELETE FROM users');
  id = await createUser('alice');
  client = newClient();
  visitor = newClient();
});

const recoveryEmail = async () => (await usersService.getUser(id)).recoveryEmail;
const hasPassword = async (password) => !!await usersService.getUserByUsernameAndPassword('alice', password);
const lastLink = () => sent.emails.at(-1).text.match(/https:\/\/gone\.example\.com(\/account\/\S+)/)[1];
const update = (fields) => client.post('/account/recoveryEmail', { recoveryEmail: 'alice@example.com', recoveryCurrentPassword: 'password', ...fields });
// The email is sent after responding
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const forgot = async (username = 'alice') => {
  const { text } = await visitor.post('/account/forgotPassword', { username });
  await settle();
  return text;
};
const minutesLater = (minutes) => getDb().run('UPDATE account_tokens SET created_at = ?, expires_at = ?',
  new Date(Date.now() - minutes * 6e4).toISOString(), new Date(Date.now() + (60 - minutes) * 6e4).toISOString());

test('the recovery email is used once confirmed', async () => {
  await client.login('alice');
  assert.match((await update()).text, /Open the link we sent to alice@example.com/);
  assert.equal(await recoveryEmail(), null);
  assert.equal(sent.emails[0].to, 'alice@example.com');
  assert.equal(sent.emails[0].options.host, 'system.example.com');

  // Email clients may open the link, which should not confirm it
  assert.match((await visitor.get(lastLink())).text, /Confirm/);
  assert.equal(await recoveryEmail(), null);
  assert.equal((await visitor.post(lastLink())).location, '/account');
  assert.equal(await recoveryEmail(), 'alice@example.com');
  assert.match((await client.get('/account')).text, /value="alice@example.com"/);
  assert.match((await visitor.post(lastLink())).text, /The link is not valid/);

  assert.match((await update({ recoveryEmail: ' ' })).text, /has no recovery email now/);
  assert.equal(await recoveryEmail(), null);
});

test('changing the recovery email is protected', async () => {
  await client.login('alice');
  await usersService.updateUserRecoveryEmail(id, 'alice@example.com');
  for (const [fields, error] of [
    [{ recoveryCurrentPassword: 'nope' }, /Invalid current password/],
    [{ recoveryCurrentPassword: 'nope', recoveryEmail: '' }, /Invalid current password/],
    [{ recoveryEmail: 'nope' }, /Invalid recovery email/],
    [{ recoveryEmail: 'a@example.com, b@example.com' }, /Invalid recovery email/],
    [{ recoveryEmail: `${'a'.repeat(250)}@example.com` }, /Invalid recovery email/],
  ]) {
    assert.match((await update(fields)).text, error);
  }
  assert.equal(sent.emails.length, 0);
  assert.equal(await recoveryEmail(), 'alice@example.com');

  failing.add('email');
  assert.match((await update({ recoveryEmail: 'new@example.com' })).text, /couldn&#39;t be sent|couldn't be sent/);
  failing.clear();
  assert.match((await update({ recoveryEmail: 'new@example.com' })).text, /Open the link/);
  assert.match((await update({ recoveryEmail: 'NEW@example.com' })).text, /a few minutes ago/);
  assert.equal(sent.emails.length, 1);
});

test('forgot password', async () => {
  await usersService.updateUserRecoveryEmail(id, 'alice@example.com');
  await getDb().run('UPDATE users SET last_checkin_at = ?', daysAgo(10));
  assert.match((await visitor.get('/account/login')).text, /href="\/account\/forgotPassword"/);
  assert.equal((await visitor.get('/account/forgotPassword')).status, 200);
  assert.match(await forgot(), /If the account exists/);
  assert.equal(sent.emails[0].to, 'alice@example.com');
  assert.match(sent.emails[0].text, /your account "alice"/);
  const link = lastLink();
  assert.ok(!JSON.stringify(await getDb().all('SELECT * FROM account_tokens')).includes(link.split('/').pop()), 'the token is not stored');

  assert.match((await visitor.get(link)).text, /New Password/);
  assert.match((await visitor.post(link, { newPassword: 'a', passwordConfirmation: 'b' })).text, /don(&#39;|')t match/);
  assert.match((await visitor.post(link, { newPassword: '', passwordConfirmation: '' })).text, /New Password field is mandatory/);
  assert.match((await visitor.post(link, { newPassword: 'new', passwordConfirmation: 'new' })).text, /password was changed/);
  assert.ok(await hasPassword('new'));
  // Anyone can ask for the link, so only logging in counts as a check-in
  assert.ok((await usersService.getUser(id)).lastCheckinAt < daysAgo(9));

  assert.match((await visitor.get(link)).text, /The link is not valid/);
  assert.match((await visitor.post(link, { newPassword: 'x', passwordConfirmation: 'x' })).text, /The link is not valid/);
  assert.ok(await hasPassword('new'));
});

test('the response does not reveal which users exist', async () => {
  await usersService.updateUserRecoveryEmail(id, 'alice@example.com');
  await createUser('bob');
  const expected = await forgot();
  assert.equal(await forgot('bob'), expected, 'without a recovery email');
  assert.equal(await forgot('nobody'), expected);
  assert.equal(await forgot(''), expected);
  assert.equal(sent.emails.length, 1);
  await minutesLater(6);
  failing.add('email');
  assert.equal(await forgot(), expected);
});

test('links can not be used to flood an inbox', async () => {
  await usersService.updateUserRecoveryEmail(id, 'alice@example.com');
  await Promise.all(Array.from({ length: 20 }, () => forgot()));
  assert.equal(sent.emails.length, 1);
  await minutesLater(6);
  await forgot();
  assert.equal(sent.emails.length, 2);
});

test('links stop working', async (t) => {
  const isValid = async (link) => (await visitor.get(link)).text.includes('Change Password');
  const request = async () => {
    await getDb().run('DELETE FROM account_tokens');
    await usersService.updateUserRecoveryEmail(id, 'alice@example.com');
    await forgot();
    return lastLink();
  };
  await t.test('after one hour', async () => {
    const link = await request();
    await minutesLater(59);
    assert.ok(await isValid(link));
    await minutesLater(61);
    assert.ok(!await isValid(link));
  });
  await t.test('after changing the recovery email', async () => {
    const link = await request();
    await client.login('alice');
    await update({ recoveryEmail: '' });
    assert.ok(!await isValid(link));
  });
  await t.test('after deleting the user', async () => {
    const link = await request();
    await usersService.deleteUser(id);
    assert.ok(!await isValid(link));
  });
  await t.test('for something else', async () => {
    const link = await request();
    await visitor.post(link.replace('resetPassword', 'recoveryEmail/confirm'));
    assert.ok(await isValid(link));
  });
});
