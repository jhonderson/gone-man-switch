const { createUser, startApp } = require('./helpers');

const { test } = require('node:test');
const assert = require('node:assert');

const publicRoutes = ['GET /account/login', 'POST /account/login', 'GET /messages/decrypt', 'GET /messages/decrypt/x', 'POST /messages/decrypt', 'GET /checkin/x'];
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

test('unknown pages return 404', async (t) => {
  const client = (await startApp(t))();
  const { status, text } = await client.get('/nope');
  assert.equal(status, 404);
  assert.ok(!text.includes('node_modules'), 'the stack trace is not shown');
});
