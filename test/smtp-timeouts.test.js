const { test } = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const { sendEmail } = require('../services/delivery/emails');

test('fails instead of hanging when the SMTP server never answers', { timeout: 20 * 1000 }, async (t) => {
  const sockets = [];
  const server = net.createServer((socket) => sockets.push(socket));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { sockets.forEach((socket) => socket.destroy()); server.close(); });

  const email = { recipients: 'b@b.com', subject: 's', body: 'b' };
  const settings = { host: '127.0.0.1', port: server.address().port, from: 'a@a.com', username: 'u', password: 'p', authMechanism: 'Login' };
  await Promise.all([
    assert.rejects(sendEmail({ ...settings, secure: false }, email), { code: 'ETIMEDOUT' }),
    assert.rejects(sendEmail({ ...settings, secure: true }, email), { code: 'ETIMEDOUT' }),
  ]);
});
