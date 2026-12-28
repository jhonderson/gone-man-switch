process.env.SMTP_HOST = 'smtp.example.com';
process.env.SMTP_PORT = '25';
process.env.SMTP_FROM = 'system@example.com';
process.env.SELF_REGISTRATION_ENABLED = 'true';
const { createUser, startApp } = require('./helpers');

const { test } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');

const publicRoutes = ['GET /account/login', 'POST /account/login', 'GET /messages/decrypt', 'GET /messages/decrypt/x', 'POST /messages/decrypt', 'GET /checkin/x',
  'GET /account/forgotPassword', 'POST /account/forgotPassword', 'GET /account/resetPassword/x', 'POST /account/resetPassword/x',
  'GET /account/recoveryEmail/confirm/x', 'POST /account/recoveryEmail/confirm/x',
  'GET /account/register', 'POST /account/register', 'GET /account/register/confirm/x', 'POST /account/register/confirm/x'];
const adminPrefixes = ['/users', '/system'];

// Taken from the routers, so routes added in the future are tested too
const routes = Object.entries({
  '': require('../routes/index'),
  '/messages': require('../routes/messages'),
  '/account': require('../routes/account'),
  '/users': require('../routes/users'),
  '/system': require('../routes/system'),
  '/checkin': require('../routes/checkin'),
}).flatMap(([prefix, router]) => router.stack.flatMap(({ route }) => Object.keys(route.methods)
  .map((method) => ({ method, path: (prefix + route.path).replace(/:\w+/g, 'x') }))));

test('only the expected routes are public and only admins can use the admin routes', async (t) => {
  const newClient = await startApp(t);
  await createUser('bob');
  const anonymous = newClient(), user = newClient();
  await user.login('bob');
  assert.ok(routes.length >= 25);

  for (const { method, path } of routes) {
    const name = `${method.toUpperCase()} ${path}`;
    const res = await anonymous[method](path);
    if (publicRoutes.includes(name)) {
      assert.equal(res.status, 200, name);
    } else {
      assert.deepEqual([res.status, res.location], [302, '/account/login'], name);
      if (adminPrefixes.some((prefix) => path.startsWith(prefix))) {
        assert.equal((await user[method](path)).status, 401, name);
      }
    }
  }
});

test('changes made by an admin apply to the open sessions', async (t) => {
  const newClient = await startApp(t);
  const id = await createUser('admin', 'ADMIN');
  const client = newClient();
  await client.login('admin');
  assert.equal((await client.get('/users')).status, 200);

  await usersService.updateUser({ id, username: 'renamed', role: 'USER' });
  assert.equal((await client.get('/users')).status, 401);
  assert.match((await client.get('/')).text, /Logout \(renamed\)/);

  await usersService.updateUser({ id, username: 'renamed', role: 'ADMIN' });
  assert.equal((await client.get('/users')).status, 200);

  await usersService.deleteUser(id);
  const { cookies } = client;
  const session = { ...cookies };
  for (const path of ['/users', '/system', '/account', '/']) {
    // An old cookie is not valid either
    Object.assign(cookies, session);
    assert.equal((await client.get(path)).location, '/account/login', path);
  }
});

test('unknown pages return 404', async (t) => {
  const client = (await startApp(t))();
  const { status, text } = await client.get('/nope');
  assert.equal(status, 404);
  assert.ok(!text.includes('node_modules'), 'the stack trace is not shown');
});
