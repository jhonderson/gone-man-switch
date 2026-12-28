const { daysAgo, createUser, createMessage, startApp, getDb } = require('./helpers');

const { test, mock } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');
const checkinService = require('../services/checkin');

test('check-in', async (t) => {
  const newClient = await startApp(t);
  const userId = await createUser('alice');
  await createMessage(userId);
  const isAbsent = async () => new Date(await lastCheckin()) < new Date(daysAgo(1));
  const lastCheckin = async () => (await usersService.getUser(userId)).lastCheckinAt;
  const setAbsent = async () => {
    await getDb().run('DELETE FROM checkin_notifications');
    await getDb().run('UPDATE users SET last_checkin_at = ?', daysAgo(10));
    return checkinService.createCheckinNotificationForUser(userId);
  };
  const pending = async () => (await getDb().all('SELECT id FROM checkin_notifications')).length;

  await t.test('with the link of the notification, without logging in', async () => {
    const id = await setAbsent();
    const visitor = newClient();
    // Email clients open the links to preview them, which should not count as a check-in
    assert.match((await visitor.get(`/checkin/${id}`)).text, /follow=true/);
    assert.ok(await isAbsent());
    assert.match((await visitor.get(`/checkin/${id}?follow=true`)).text, /Checked In!/);
    assert.ok(!await isAbsent());
    assert.equal(await pending(), 0);
  });

  await t.test('an unknown link does nothing', async () => {
    await setAbsent();
    assert.equal((await newClient().get('/checkin/nope?follow=true')).status, 200);
    assert.ok(await isAbsent());
    assert.equal(await pending(), 1);
  });

  await t.test('by using the application, at most once per hour', async (t) => {
    const client = newClient();
    await client.login('alice');
    await setAbsent();
    await client.get('/');
    assert.ok(!await isAbsent());
    assert.equal(await pending(), 0);

    await setAbsent();
    await client.get('/');
    assert.ok(await isAbsent(), 'it was updated recently');

    const now = Date.now();
    t.mock.timers.enable({ apis: ['Date'], now: now + 61 * 60 * 1000 });
    await client.get('/');
    t.mock.timers.reset();
    assert.ok(!await isAbsent());
  });

  await t.test('visitors do not check in', async () => {
    await setAbsent();
    await newClient().get('/account/login');
    assert.ok(await isAbsent());
  });

  await t.test('an error does not affect the page', async () => {
    const client = newClient();
    await client.login('alice');
    mock.method(usersService, 'updateUserLastCheckin', async () => { throw new Error('database is locked'); });
    assert.equal((await client.get('/')).status, 200);
    mock.restoreAll();
  });
});
