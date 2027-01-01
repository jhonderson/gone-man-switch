/**
 * Require this file before any other file of the project, since the settings are read
 * from the environment when the services are loaded. Every test file runs in its own process
 */
process.env.NODE_ENV = 'production';
process.env.SQLITE_DB_PATH ||= ':memory:';
process.env.LOG_LEVEL ||= 'silent';
process.env.SERVER_URL ||= 'https://gone.example.com';

const { mock } = require('node:test');
const nodemailer = require('nodemailer');

// Tests replace the global fetch to simulate external services
const realFetch = global.fetch;

const sent = { emails: [], sms: [], telegram: [], webhooks: [] };
// Channels that fail when they are used
const failing = new Set();

const failIfNeeded = (channel) => {
  if (failing.has(channel)) {
    throw new Error(`${channel} is down`);
  }
}

// The Twilio client is replaced, so no SMS is ever sent
require.cache[require.resolve('twilio')] = {
  exports: (accountSid, authToken) => ({
    messages: {
      create: async (message) => {
        failIfNeeded('sms');
        sent.sms.push({ accountSid, authToken, ...message });
        return { sid: 'sid' };
      }
    }
  })
};

/**
 * Simulates all the external services and forgets what was sent before
 */
const mockDeliveries = () => {
  mock.restoreAll();
  failing.clear();
  Object.values(sent).forEach((list) => list.length = 0);
  mock.method(nodemailer, 'createTransport', (options) => ({
    sendMail: async (email) => {
      failIfNeeded('email');
      sent.emails.push({ ...email, options });
      return { rejected: [] };
    }
  }));
  mock.method(global, 'fetch', async (url, options) => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (hostname == 'api.telegram.org') {
      failIfNeeded('telegram');
      sent.telegram.push({ pathname, ...Object.fromEntries(searchParams) });
    } else {
      failIfNeeded('webhook');
      sent.webhooks.push({ url, ...options });
    }
    return new Response('{"ok":true}');
  });
}

const settings = {
  smtp: { host: 'smtp.example.com', port: 465, secure: true, from: 'me@example.com', username: 'me', password: 'smtp-secret', authMechanism: 'Login' },
  sms: { twilio: { accountSid: 'AC1', authToken: 'twilio-secret', from: '+100' } },
  telegram: { botToken: 'telegram-secret' },
};

const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

const getDb = () => require('../db/sqlite').getDb();

/**
 * Creates an user and returns its id
 */
const createUser = async (username, role = 'USER') => {
  await require('../services/users').createUser({ username, password: 'password', passwordConfirmation: 'password', role });
  return (await getDb().get('SELECT id FROM users WHERE username = ?', username)).id;
}

/**
 * Creates a message and returns its id
 */
const createMessage = async (userId, fields = {}) => {
  const existing = (await getDb().all('SELECT id FROM messages')).map(({ id }) => id);
  await require('../services/messages').createMessage({
    userId, content: 'hello', encryption: 'unencrypted', checkinFrequencyDays: 5, checkinWaitingDays: 2,
    destinations: { email: { recipients: 'bob@example.com', subject: 'subject' } },
    ...fields
  });
  return (await getDb().all('SELECT id FROM messages')).find(({ id }) => !existing.includes(id)).id;
}

/**
 * Starts the application in a random port. The returned function creates a client
 * that keeps its own session, like a browser
 */
const startApp = async (t) => {
  await require('../db/sqlite').initializeDatabase();
  const server = require('../app').listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  return () => {
    const cookies = {};
    const request = async (method, path, body, headers) => {
      const res = await realFetch(baseUrl + path, {
        method,
        body,
        redirect: 'manual',
        headers: { ...headers, cookie: Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ') }
      });
      for (const cookie of res.headers.getSetCookie()) {
        const [name, value] = cookie.split(';')[0].split(/=(.*)/);
        cookies[name] = value;
      }
      return { status: res.status, location: res.headers.get('location'), headers: res.headers, text: await res.text() };
    }
    const client = {
      baseUrl,
      cookies,
      get: (path) => request('GET', path),
      post: (path, fields = {}, headers) => request('POST', path, new URLSearchParams(fields), headers),
      // Used by the forms that can have an attachment
      postMultipart: (path, fields, file) => {
        const form = new FormData();
        Object.entries(fields).forEach(([name, value]) => form.append(name, value));
        if (file) {
          form.append('emailAttachment', new Blob([file.content]), file.name);
        }
        return request('POST', path, form);
      },
      login: (username, password = 'password') => client.post('/account/login', { username, password }),
    };
    return client;
  };
}

module.exports = {
  sent,
  failing,
  mockDeliveries,
  settings,
  daysAgo,
  getDb,
  createUser,
  createMessage,
  startApp,
};
