const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert');

const smtp = { SMTP_HOST: 'smtp.example.com', SMTP_PORT: '25', SMTP_FROM: 'me@example.com' };

// The settings are read when the services are loaded, so each case needs its own process
const run = (env) => {
  const { stdout } = spawnSync(process.execPath, ['-e', `
    const { startApp } = require('./test/helpers');
    let close;
    startApp({ after: (callback) => close = callback }).then(async (newClient) => {
      const client = newClient();
      const { text } = await client.get('/account/login');
      const statuses = [];
      for (const path of ['/account/register', '/account/register/confirm/x']) {
        statuses.push((await client.get(path)).status, (await client.post(path)).status);
      }
      console.log('RESULT' + JSON.stringify({ hasLink: text.includes('/account/register'), statuses }));
      close();
    });`], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { PATH: process.env.PATH, LOG_LEVEL: 'warn', ...env } });
  return { ...JSON.parse(stdout.match(/RESULT(.*)/)[1]), warned: stdout.includes('SELF_REGISTRATION_ENABLED is ignored') };
}

const disabled = { hasLink: false, statuses: [404, 404, 404, 404] };

test('registration is disabled by default', () => {
  assert.deepEqual(run(smtp), { ...disabled, warned: false });
  assert.deepEqual(run({ ...smtp, SELF_REGISTRATION_ENABLED: 'false' }), { ...disabled, warned: false });
});

test('registration needs SMTP', () => {
  assert.deepEqual(run({ SELF_REGISTRATION_ENABLED: 'true' }), { ...disabled, warned: true });
  assert.deepEqual(run({ ...smtp, SELF_REGISTRATION_ENABLED: 'true' }), { hasLink: true, statuses: [200, 200, 200, 200], warned: false });
});
