const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const { getSystemSettings } = require('../services/system');

const originalEnv = process.env;
beforeEach(() => { process.env = {}; });
after(() => { process.env = originalEnv; });

test('has defaults for everything that is needed to start', () => {
  const settings = getSystemSettings();
  assert.equal(settings.sqlite.path, '/app/data/gonemanswitch.db');
  assert.equal(settings.checkin.serverUrl, 'http://localhost:3000');
  assert.equal(settings.checkin.checkinNotificationsJobCron, '0 17 * * *');
  assert.equal(settings.checkin.messagesJobCron, '0 18 * * *');
  assert.equal(settings.cookieSession.maxAgeDays, 2);
  assert.deepEqual(settings.webhook.allowedHosts, []);
  assert.deepEqual(settings.defaultUser, { username: 'admin', password: 'password' });
  assert.equal(settings.smtp.port, undefined);
  assert.equal(settings.smtp.secure, false);
});

test('reads the environment variables', () => {
  Object.assign(process.env, {
    SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_SECURE: 'true',
    SERVER_URL: 'https://gone.example.com/', COOKIE_SESSION_MAX_AGE_DAYS: '7',
    WEBHOOK_ALLOWED_HOSTS: ' A.com, ,b.com ', DEFAULT_ADMIN_USER_PASSWORD: 'other',
  });
  const settings = getSystemSettings();
  assert.equal(settings.smtp.host, 'smtp.example.com');
  assert.equal(settings.smtp.port, 587);
  assert.equal(settings.smtp.secure, true);
  // No trailing slash, otherwise the check-in links would have two
  assert.equal(settings.checkin.serverUrl, 'https://gone.example.com');
  assert.equal(settings.cookieSession.maxAgeDays, 7);
  assert.deepEqual(settings.webhook.allowedHosts, ['a.com', 'b.com']);
  assert.equal(settings.defaultUser.password, 'other');
});

test('the default server URL uses the configured port', () => {
  process.env.PORT = '8080';
  assert.equal(getSystemSettings().checkin.serverUrl, 'http://localhost:8080');
});
