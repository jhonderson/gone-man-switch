process.env.SQLITE_DB_PATH = ':memory:';

const { test, before, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const nodemailer = require('nodemailer');
const { initializeDatabase, getDb } = require('../db/sqlite');
const usersService = require('../services/users');
const { sendEmail } = require('../services/delivery/emails');

const oauth = { clientId: 'id', clientSecret: 'secret', refreshToken: 'token' };
const smtp = { host: 'smtp.gmail.com', port: 465, secure: true, from: 'a@a.com', username: 'a@a.com', authMechanism: 'OAuth2', oauth };
const email = { recipients: 'b@b.com', subject: 's', body: 'b' };

before(initializeDatabase);
afterEach(() => mock.restoreAll());

test('authenticates with OAuth2 without a password', async () => {
  let options;
  mock.method(nodemailer, 'createTransport', (opts) => {
    options = opts;
    return { sendMail: async () => ({ rejected: [] }) };
  });
  await sendEmail(smtp, email);
  assert.deepEqual(options.auth, { type: 'OAuth2', user: 'a@a.com', ...oauth });
});

test('fails when an OAuth2 setting is missing', async () => {
  await assert.rejects(sendEmail({ ...smtp, oauth: { ...oauth, refreshToken: '' } }, email), /OAuth2 settings are missing/);
  await assert.rejects(sendEmail({ ...smtp, oauth: undefined }, email), /OAuth2 settings are missing/);
});

test('keeps the stored secrets when they are not entered again', async () => {
  await usersService.createUser({ username: 'bob', password: 'a', passwordConfirmation: 'a', role: 'USER' });
  const { id } = await getDb().get('SELECT id FROM users');
  await usersService.updateUserSettings(id, { smtp });
  await usersService.updateUserSettings(id, { smtp: { ...smtp, oauth: { clientId: 'id2', clientSecret: '', refreshToken: '' } } });
  assert.deepEqual((await usersService.getUser(id)).settings.smtp.oauth, { ...oauth, clientId: 'id2' });
});
