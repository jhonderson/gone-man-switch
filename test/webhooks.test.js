process.env.WEBHOOK_ALLOWED_HOSTS = '127.0.0.1, example.com';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { callWebhook, validateWebhook } = require('../services/delivery/webhooks');

let server, url, requests, status;
before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => body += chunk).on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(status, status == 302 ? { location: '/other' } : {}).end('x');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}/hook`;
});
after(() => server.close());
beforeEach(() => { requests = []; status = 200; });

const content = 'line "1"\nline 2 $& {{content}}';

test('posts the content as JSON by default', async () => {
  await callWebhook({ url, method: 'POST', headers: 'Authorization: Bearer a:b\r\n\r\nX-A: 1', body: '' }, content);
  assert.deepEqual(JSON.parse(requests[0].body), { content });
  assert.equal(requests[0].headers['content-type'], 'application/json');
  assert.equal(requests[0].headers.authorization, 'Bearer a:b');
  assert.equal(requests[0].headers['x-a'], '1');
});

test('supports custom bodies', async () => {
  await callWebhook({ url, method: 'PUT', body: '{"a": {"b": "> {{content}}"}}' }, content);
  assert.deepEqual(JSON.parse(requests[0].body), { a: { b: `> ${content}` } });
  await callWebhook({ url, method: 'POST', headers: 'content-type: text/plain', body: 'Hi: {{content}}' }, content);
  assert.equal(requests[1].body, `Hi: ${content}`);
});

test('GET has no body', async () => {
  await callWebhook({ url, method: 'GET', body: 'ignored' }, content);
  assert.equal(requests[0].method, 'GET');
  assert.equal(requests[0].body, '');
});

test('fails on errors and redirects', async () => {
  status = 500;
  await assert.rejects(callWebhook({ url, method: 'POST' }, content), /status 500/);
  status = 302;
  await assert.rejects(callWebhook({ url, method: 'POST' }, content), /status 302/);
  assert.equal(requests.length, 2);
  await assert.rejects(callWebhook({ url: 'http://127.0.0.1:1/', method: 'POST' }, content), /Webhook request failed/);
});

test('validates the configuration', () => {
  const valid = { url: 'https://example.com', method: 'POST', headers: '' };
  validateWebhook(valid);
  assert.throws(() => validateWebhook({ ...valid, url: 'nope' }), /Invalid webhook URL/);
  assert.throws(() => validateWebhook({ ...valid, url: 'file:///etc/passwd' }), /Invalid webhook URL/);
  assert.throws(() => validateWebhook({ ...valid, url: 'http://localhost' }), /not allowed/);
  assert.throws(() => validateWebhook({ ...valid, method: 'DELETE' }), /not supported/);
  assert.throws(() => validateWebhook({ ...valid, headers: 'nope' }), /Invalid webhook headers/);
  assert.throws(() => validateWebhook({ ...valid, headers: 'a b: secret' }), (err) => !err.message.includes('secret'));
});
