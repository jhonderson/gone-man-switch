const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawn } = require('node:child_process');

const startApp = (t, env) => new Promise((resolve) => {
  const app = spawn(process.execPath, ['bin/www'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production', PORT: '0', SQLITE_DB_PATH: ':memory:', DEBUG: 'gone-man-switch:server', ...env },
  });
  t.after(() => app.kill());
  let output = '';
  app.stderr.on('data', (data) => {
    output += data;
    if (output.includes('Listening on')) {
      resolve({ started: true, output });
    }
  });
  app.on('exit', () => resolve({ started: false, output }));
});

test('starts with steps that have a starting value (i.e 5/10)', { timeout: 20 * 1000 }, async (t) => {
  const { started, output } = await startApp(t, {
    CHECKIN_NOTIFICATIONS_JOB_CRON: '5/10 * * * *',
    MESSAGES_JOB_CRON: '0 5/6 * * *',
  });
  assert.ok(started, output);
});

test('does not start with an invalid cron expression', { timeout: 20 * 1000 }, async (t) => {
  const { started } = await startApp(t, { MESSAGES_JOB_CRON: 'nope' });
  assert.ok(!started);
});
