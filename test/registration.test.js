process.env.SMTP_HOST = 'system.example.com';
process.env.SMTP_PORT = '25';
process.env.SMTP_FROM = 'system@example.com';
process.env.SELF_REGISTRATION_ENABLED = 'true';
const { sent, failing, mockDeliveries, createUser, startApp, getDb } = require('./helpers');

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');

const afterCallbacks = [];
let newClient, admin, visitor;
before(async () => { newClient = await startApp({ after: (callback) => afterCallbacks.push(callback) }); });
after(() => afterCallbacks.forEach((callback) => callback()));
beforeEach(async () => {
  mockDeliveries();
  await getDb().run('DELETE FROM users');
  await getDb().run('DELETE FROM account_tokens');
  await usersService.updateUserRecoveryEmail(await createUser('admin', 'ADMIN'), 'admin@example.com');
  await createUser('other', 'ADMIN');
  await usersService.updateUserRecoveryEmail(await createUser('user'), 'user@example.com');
  admin = newClient();
  await admin.login('admin');
  visitor = newClient();
});

const form = { username: 'bob', email: 'bob@example.com', password: 'secret', passwordConfirmation: 'secret' };
const register = async (fields) => (await visitor.post('/account/register', { ...form, ...fields })).text;
const lastLink = () => sent.emails.at(-1).text.match(/https:\/\/gone\.example\.com(\/account\/\S+)/)[1];
const findUser = async (username) => (await usersService.getAllUsers()).find((user) => user.username == username);
const waitForEmails = async (count) => {
  for (let i = 0; i < 100 && sent.emails.length < count; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(sent.emails.length, count);
};

test('confirm the email, wait for approval, and log in', async () => {
  assert.match((await visitor.get('/account/login')).text, /href="\/account\/register"/);
  assert.equal((await visitor.get('/account/register')).status, 200);
  assert.match(await register(), /Open the link we sent to bob@example.com/);
  assert.equal(sent.emails[0].to, 'bob@example.com');
  assert.ok(!sent.emails[0].text.includes('bob'), 'strangers can not choose what the email says');
  assert.equal(await findUser('bob'), undefined);

  const link = lastLink();
  assert.match((await visitor.get(link)).text, /Do you want to create an account/);
  assert.equal(await findUser('bob'), undefined, 'opening the link is not enough');
  assert.match((await visitor.post(link)).text, /when an administrator approves/);
  assert.match((await visitor.post(link)).text, /The link is not valid/);
  const { id, role, status } = await findUser('bob');
  assert.deepEqual({ role, status }, { role: 'USER', status: 'PENDING' });

  // Only the administrators with a recovery email
  await waitForEmails(2);
  assert.equal(sent.emails[1].to, 'admin@example.com');
  assert.match(sent.emails[1].text, /Username: bob\n - Email: bob@example.com/);

  assert.match((await visitor.login('bob', 'nope')).text, /No user found/);
  assert.match((await visitor.login('bob', 'secret')).text, /waiting for the approval/);
  assert.equal((await visitor.get('/')).location, '/account/login');

  assert.match((await admin.get('/')).text, /waiting for your approval: 1/);
  assert.match((await admin.get('/users')).text, /Waiting for approval \(bob@example.com\)/);
  assert.equal((await admin.post(`/users/${id}/approve`)).location, '/users');
  await admin.post(`/users/${id}/approve`);
  assert.equal(sent.emails.length, 3, 'approving twice does nothing');
  assert.equal(sent.emails[2].to, 'bob@example.com');
  assert.match(sent.emails[2].text, /"bob" was approved.*\/account\/login/);
  assert.ok(!(await admin.get('/')).text.includes('waiting for your approval'));

  assert.equal((await visitor.login('bob', 'secret')).location, '/');
  const user = await usersService.getUser(id);
  assert.deepEqual([user.checkinDestinations, user.recoveryEmail], [{ email: { recipients: 'bob@example.com' } }, 'bob@example.com']);
});

test('only administrators can approve', async () => {
  await register();
  await visitor.post(lastLink());
  const { id } = await findUser('bob');
  const user = newClient();
  await user.login('user');
  assert.equal((await user.post(`/users/${id}/approve`)).status, 401);
  assert.equal((await visitor.post(`/users/${id}/approve`)).location, '/account/login');
  assert.equal((await findUser('bob')).status, 'PENDING');
  assert.ok(!(await user.get('/')).text.includes('waiting for your approval'));
});

test('invalid information is rejected', async () => {
  for (const [fields, error] of [
    [{ passwordConfirmation: 'x' }, /don(&#39;|')t match/],
    [{ password: '', passwordConfirmation: '' }, /Password field is mandatory/],
    [{ email: '' }, /Email field is mandatory/],
    [{ email: 'a@example.com,b@example.com' }, /Invalid email/],
    [{ username: '' }, /up to 50 characters/],
    [{ username: 'x'.repeat(51) }, /up to 50 characters/],
    [{ username: 'http://spam.example.com' }, /up to 50 characters/],
    [{ username: 'a\nb' }, /up to 50 characters/],
    [{ username: 'user' }, /not available/],
    [{ username: 'Admin' }, /not available/],
  ]) {
    assert.match(await register(fields), error);
  }
  assert.equal(sent.emails.length, 0);
  // The role can't be chosen
  await register({ username: 'josé', role: 'ADMIN', status: 'ACTIVE' });
  await visitor.post(lastLink());
  const { role, status } = await findUser('josé');
  assert.deepEqual({ role, status }, { role: 'USER', status: 'PENDING' });
});

test('the username may be taken before confirming', async () => {
  await register();
  await createUser('bob');
  assert.match((await visitor.post(lastLink())).text, /not available. Please create your account again/);
});

test('limits', async (t) => {
  await t.test('one email per address', async () => {
    await register();
    assert.match(await register({ username: 'bob2', email: 'BOB@example.com' }), /a few minutes ago/);
    assert.equal(sent.emails.length, 1);
  });
  await t.test('unconfirmed accounts', async () => {
    await Promise.all(Array.from({ length: 30 }, (_, i) => register({ username: `bot${i}`, email: `bot${i}@example.com` })));
    assert.equal(sent.emails.length, 20);
    assert.match(await register(), /Too many people/);
  });
  await t.test('accounts waiting for approval', async () => {
    for (let i = 0; i < 50; i++) {
      await usersService.createPendingUser({ username: `bot${i}`, email: `bot${i}@example.com`, passwordHash: 'x' });
    }
    assert.match(await register(), /Too many people/);
    assert.equal(sent.emails.length, 0);
  });
});

test('SMTP errors', async () => {
  failing.add('email');
  assert.match(await register(), /couldn(&#39;|')t be sent/);
  failing.clear();
  assert.match(await register(), /Open the link/);
  const link = lastLink();
  // Neither the user nor the administrator are affected by the emails that notify them
  failing.add('email');
  assert.match((await visitor.post(link)).text, /when an administrator approves/);
  await admin.post(`/users/${(await findUser('bob')).id}/approve`);
  assert.equal((await visitor.login('bob', 'secret')).location, '/');
});
