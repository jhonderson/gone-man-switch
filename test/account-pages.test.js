process.env.SMTP_HOST = 'system.example.com';
process.env.SMTP_PORT = '25';
process.env.SMTP_FROM = 'system@example.com';
const { sent, failing, mockDeliveries, createUser, startApp, getDb } = require('./helpers');

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');

const afterCallbacks = [];
let newClient, client, id;
before(async () => { newClient = await startApp({ after: (callback) => afterCallbacks.push(callback) }); });
after(() => afterCallbacks.forEach((callback) => callback()));
beforeEach(async () => {
  mockDeliveries();
  await getDb().run('DELETE FROM users');
  id = await createUser('alice');
  client = newClient();
  await client.login('alice');
});

const settingsForm = {
  smtpHost: 'smtp.example.com', smtpPort: '465', smtpSecure: 'on', smtpFrom: 'me@example.com', smtpUsername: 'me',
  smtpPassword: 'smtp-secret', smtpAuthMechanism: 'Login',
  smtpOAuthClientId: 'client', smtpOAuthClientSecret: 'oauth-secret', smtpOAuthRefreshToken: 'refresh-secret',
  twilioAccountSid: 'AC1', twilioAuthToken: 'twilio-secret', twilioFrom: '+100', telegramBotToken: 'telegram-secret',
};

test('login and logout', async () => {
  const visitor = newClient();
  assert.match((await visitor.post('/account/login', { username: '', password: '' })).text, /Username field is mandatory.*Password field is mandatory/s);
  assert.match((await visitor.login('alice', 'nope')).text, /No user found/);
  assert.equal((await visitor.get('/')).location, '/account/login');
  assert.equal((await visitor.login('alice')).location, '/');
  assert.equal((await visitor.get('/')).status, 200);
  assert.equal((await visitor.get('/account/logout')).location, '/account/login');
  assert.equal((await visitor.get('/')).location, '/account/login');
});

test('the session can not be modified', async () => {
  const forge = (fields) => Buffer.from(JSON.stringify({ loggedin: true, userId: id, ...fields })).toString('base64');
  const visitor = newClient();
  visitor.cookies['gonemanswitch-session'] = forge({ role: 'ADMIN' });
  assert.equal((await visitor.get('/users')).location, '/account/login');
  // Reusing the signature of a valid session
  client.cookies['gonemanswitch-session'] = forge({ role: 'ADMIN' });
  assert.equal((await client.get('/users')).location, '/account/login');
});

test('updates the username and password', async () => {
  assert.equal((await client.post('/account', { username: 'alice2', currentPassword: 'password', newPassword: 'new', passwordConfirmation: 'new' })).location, '/account');
  assert.match((await client.get('/account')).text, /Logout \(alice2\)/);
  assert.ok(await usersService.getUserByUsernameAndPassword('alice2', 'new'));
  assert.match((await client.post('/account', { username: '' })).text, /Username field is mandatory/);
  assert.match((await client.post('/account', { username: 'alice2', currentPassword: 'x', newPassword: 'a', passwordConfirmation: 'a' })).text, /Invalid current password/);
});

test('users can not change their own role', async () => {
  await client.post('/account', { username: 'alice', role: 'ADMIN' });
  assert.equal((await usersService.getUser(id)).role, 'USER');
});

test('updates the check-in destinations', async () => {
  const form = { emailRecipients: 'a@b.com', smsServiceProvider: 'twilio', smsPhoneNumbers: '+1', telegramChatIds: '42' };
  assert.equal((await client.post('/account/checkinDestinations', form)).location, '/account');
  assert.deepEqual((await usersService.getUser(id)).checkinDestinations, {
    email: { recipients: 'a@b.com' }, sms: { serviceProvider: 'twilio', phoneNumbers: '+1' }, telegram: { chatIds: '42' }
  });
  const { text } = await client.get('/account');
  for (const value of ['a@b.com', '+1', '42']) {
    assert.ok(text.includes(`value="${value}"`), value);
  }
  assert.match((await client.post('/account/checkinDestinations', { emailRecipients: 'nope' })).text, /Invalid email recipients/);
});

test('updates the settings without showing the secrets again', async () => {
  assert.equal((await client.post('/account/settings', settingsForm)).location, '/account');
  assert.deepEqual((await usersService.getUser(id)).settings, {
    smtp: {
      host: 'smtp.example.com', port: 465, secure: true, from: 'me@example.com', username: 'me', password: 'smtp-secret', authMechanism: 'Login',
      oauth: { clientId: 'client', clientSecret: 'oauth-secret', refreshToken: 'refresh-secret' }
    },
    sms: { twilio: { accountSid: 'AC1', authToken: 'twilio-secret', from: '+100' } },
    telegram: { botToken: 'telegram-secret' },
  });
  const { text } = await client.get('/account');
  assert.ok(text.includes('value="smtp.example.com"'));
  assert.ok(!text.includes('-secret'));
});

test('test messages use the settings of the account', async () => {
  await client.post('/account/settings', settingsForm);
  assert.match((await client.post('/account/sendTestEmail', { testEmailRecipients: 'a@b.com' })).text, /sent succesfully using account-level/);
  assert.equal(sent.emails[0].options.host, 'smtp.example.com');
  assert.match((await client.post('/account/sendTestSMSMessage', { testSMSServiceProvider: 'twilio', testSMSPhoneNumbers: '+1' })).text, /SMS test message sent/);
  assert.equal(sent.sms[0].to, '+1');
  assert.match((await client.post('/account/sendTestTelegramMessage', { testTelegramChatIds: '42' })).text, /Telegram test message sent/);
  assert.equal(sent.telegram[0].chat_id, '42');
  assert.match((await client.post('/account/sendTestWebhook', { testWebhookUrl: 'https://example.com', testWebhookMethod: 'PUT' })).text, /Test webhook called/);
  assert.equal(sent.webhooks[0].method, 'PUT');
});

test('test emails use the system settings when the account has none', async () => {
  assert.match((await client.post('/account/sendTestEmail', { testEmailRecipients: 'a@b.com' })).text, /using environment-variable/);
  assert.equal(sent.emails[0].options.host, 'system.example.com');
});

test('the system settings are used again after removing the SMTP settings', async () => {
  await client.post('/account/settings', settingsForm);
  await client.post('/account/settings', { ...settingsForm, smtpHost: '', smtpPassword: '' });
  assert.match((await client.post('/account/sendTestEmail', { testEmailRecipients: 'a@b.com' })).text, /using environment-variable/);
  assert.equal(sent.emails[0].options.host, 'system.example.com');
});

test('test messages show the errors', async () => {
  for (const [path, error] of [
    ['sendTestEmail', /Email recipients are needed/], ['sendTestSMSMessage', /Phone numbers are needed/],
    ['sendTestTelegramMessage', /Chat ids are needed/], ['sendTestWebhook', /URL is needed/],
  ]) {
    assert.match((await client.post(`/account/${path}`)).text, error);
  }
  failing.add('email');
  const { text } = await client.post('/account/sendTestEmail', { testEmailRecipients: 'a@b.com' });
  assert.match(text, /email is down/);
  assert.ok(!text.includes('succesfully'));
});

test('the session is closed when the user no longer exists', async () => {
  await usersService.deleteUser(id);
  for (const path of ['/', '/account', '/messages/new']) {
    assert.equal((await client.get(path)).location, '/account/login', path);
  }
});
