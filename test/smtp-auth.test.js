const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const nodemailer = require('nodemailer');
const { sendEmail } = require('../services/delivery/emails');

const server = { host: 'localhost', port: 25, secure: false, from: 'a@a.com' };
const email = { recipients: 'b@b.com', subject: 's', body: 'b' };

let options;
beforeEach(() => {
  options = undefined;
  mock.method(nodemailer, 'createTransport', (opts) => {
    options = opts;
    return { sendMail: async () => ({ rejected: [] }) };
  });
});
afterEach(() => mock.restoreAll());

test('uses no authentication when there is no username', async () => {
  await sendEmail(server, email);
  assert.equal(options.auth, undefined);
});

test('uses no authentication when the mechanism is None', async () => {
  await sendEmail({ ...server, username: 'u', password: 'p', authMechanism: 'None' }, email);
  assert.equal(options.auth, undefined);
});

test('uses the credentials when provided', async () => {
  await sendEmail({ ...server, username: 'u', password: 'p', authMechanism: 'Login' }, email);
  assert.deepEqual(options.auth, { type: 'Login', user: 'u', pass: 'p' });
});

test('fails when there is a username but no password', async () => {
  await assert.rejects(sendEmail({ ...server, username: 'u', authMechanism: 'Login' }, email), /password/);
  assert.equal(options, undefined);
});
