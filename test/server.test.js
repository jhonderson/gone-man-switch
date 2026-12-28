const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

/**
 * Starts the real server. The result has the port when it starts, or the exit code otherwise
 */
const start = (t, env) => new Promise((resolve) => {
  const server = spawn(process.execPath, ['bin/www'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production', PORT: '0', SQLITE_DB_PATH: ':memory:', DEBUG: 'gone-man-switch:server', ...env },
  });
  t.after(() => server.kill());
  let output = '';
  const onData = (data) => {
    output += data;
    const port = output.match(/Listening on port (\d+)/)?.[1];
    if (port) {
      resolve({ port, output });
    }
  };
  server.stdout.on('data', onData);
  server.stderr.on('data', onData);
  server.on('close', (code) => resolve({ code, output }));
});

const timeout = 20 * 1000;

test('a new installation starts and the default admin can log in', { timeout }, async (t) => {
  const { port, output } = await start(t, { DEFAULT_ADMIN_USER_PASSWORD: 'secret' });
  assert.ok(port, output);
  const login = () => fetch(`http://127.0.0.1:${port}/account/login`, {
    method: 'POST', redirect: 'manual', body: new URLSearchParams({ username: 'admin', password: 'secret' })
  });
  // The admin is created in the background
  let res = await login();
  for (let attempt = 0; attempt < 50 && res.status != 302; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    res = await login();
  }
  assert.equal(res.status, 302);
});

test('supports HTTPS', { timeout }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gone-man-switch-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  const { status } = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost']);
  if (status !== 0) {
    return t.skip('openssl is not available');
  }
  const { port, output } = await start(t, { SSL_KEY: key, SSL_CERT: cert });
  assert.ok(port, output);
  const statusCode = await new Promise((resolve, reject) => https.get({ port, host: '127.0.0.1', path: '/account/login', ca: fs.readFileSync(cert), servername: 'localhost' },
    (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
  assert.equal(statusCode, 200);
});

test('fails with a clear message when the port is in use', { timeout }, async (t) => {
  const other = net.createServer().listen(0);
  await new Promise((resolve) => other.once('listening', resolve));
  t.after(() => other.close());
  const { code, output } = await start(t, { PORT: String(other.address().port) });
  assert.equal(code, 1);
  assert.match(output, /already in use/);
});

test('does not start when the database can not be opened', { timeout }, async (t) => {
  const { port, output } = await start(t, { SQLITE_DB_PATH: '/nope/nope.db' });
  assert.equal(port, undefined);
  assert.match(output, /Error initializing database/);
});
