const { createUser, startApp } = require('./helpers');

const { test } = require('node:test');
const assert = require('node:assert');

test('without SMTP at the system level there is no account recovery', async (t) => {
  const client = (await startApp(t))();
  await createUser('alice');
  assert.ok(!(await client.get('/account/login')).text.includes('forgotPassword'));
  assert.equal((await client.get('/account/forgotPassword')).status, 404);
  assert.equal((await client.post('/account/forgotPassword', { username: 'alice' })).status, 404);
  await client.login('alice');
  assert.ok(!(await client.get('/account')).text.includes('Recovery Email'));
  assert.equal((await client.post('/account/recoveryEmail', { recoveryEmail: 'a@example.com' })).status, 404);
});
