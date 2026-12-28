const { settings, createUser, createMessage, getDb } = require('./helpers');

const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert');
const { initializeDatabase } = require('../db/sqlite');
const usersService = require('../services/users');
const { initializeDatabaseData } = require('../jobs/initialize-db-data');

let id;
before(initializeDatabase);
beforeEach(async () => {
  await getDb().run('DELETE FROM users');
  id = await createUser('bob');
});

test('usernames are unique', async () => {
  const other = await createUser('other');
  await assert.rejects(createUser('bob'), /not available/);
  await assert.rejects(usersService.updateUser({ id: other, username: 'bob', role: 'USER' }), /not available/);
  await usersService.updateUser({ id: other, username: 'other2', role: 'ADMIN' });
  const { username, role } = await usersService.getUser(other);
  assert.deepEqual({ username, role }, { username: 'other2', role: 'ADMIN' });
});

test('the password has to be confirmed', async () => {
  await assert.rejects(usersService.createUser({ username: 'x', password: 'a', passwordConfirmation: 'b', role: 'USER' }), /don't match/);
});

test('finds users by their credentials and never returns the password', async () => {
  const user = await usersService.getUserByUsernameAndPassword('bob', 'password');
  assert.equal(user.id, id);
  assert.ok(!('passwordHash' in user));
  assert.equal(await usersService.getUserByUsernameAndPassword('bob', 'Password'), undefined);
  assert.equal(await usersService.getUserByUsernameAndPassword('nobody', 'password'), undefined);
  const { password_hash: hash } = await getDb().get('SELECT password_hash FROM users');
  assert.ok(!hash.includes('password'));
  assert.ok(!JSON.stringify([await usersService.getUser(id), await usersService.getAllUsers()]).includes(hash));
});

test('deleting a user deletes its messages and check-in notifications only', async () => {
  const other = await createUser('other');
  await createMessage(id);
  const otherMessage = await createMessage(other);
  await getDb().run("INSERT INTO checkin_notifications(id, user_id, sent_at) VALUES ('n', ?, '')", id);
  await usersService.deleteUser(id);
  assert.equal(await usersService.getUser(id), undefined);
  assert.deepEqual(await getDb().all('SELECT id FROM messages'), [{ id: otherMessage }]);
  assert.deepEqual(await getDb().all('SELECT id FROM checkin_notifications'), []);
});

test('updates the check-in destinations', async () => {
  const destinations = { email: { recipients: 'a@b.com' }, sms: { serviceProvider: 'twilio', phoneNumbers: '+1' }, telegram: { chatIds: '1' } };
  await usersService.updateUserCheckinDestinations(id, destinations);
  await assert.rejects(usersService.updateUserCheckinDestinations(id, { email: { recipients: 'nope' } }), /Invalid email recipients/);
  await assert.rejects(usersService.updateUserCheckinDestinations(id, { sms: { serviceProvider: 'other', phoneNumbers: '+1' } }), /not supported: other/);
  assert.deepEqual((await usersService.getUser(id)).checkinDestinations, destinations);
});

test('keeps the stored secrets when they are not entered again', async () => {
  await usersService.updateUserSettings(id, structuredClone(settings));
  await usersService.updateUserSettings(id, {
    smtp: { ...settings.smtp, host: 'new.example.com', password: '' },
    sms: { twilio: { ...settings.sms.twilio, from: '+200', authToken: '' } },
  });
  const { settings: updated } = await usersService.getUser(id);
  assert.deepEqual(updated.smtp, { ...settings.smtp, host: 'new.example.com' });
  assert.deepEqual(updated.sms.twilio, { ...settings.sms.twilio, from: '+200' });
  assert.deepEqual(updated.telegram, settings.telegram);
});

test('replaces the stored secrets when they are entered again', async () => {
  await usersService.updateUserSettings(id, structuredClone(settings));
  await usersService.updateUserSettings(id, { smtp: { ...settings.smtp, password: 'new' }, sms: { twilio: { ...settings.sms.twilio, authToken: 'new' } }, telegram: { botToken: 'new' } });
  const { settings: updated } = await usersService.getUser(id);
  assert.deepEqual([updated.smtp.password, updated.sms.twilio.authToken, updated.telegram.botToken], ['new', 'new', 'new']);
});

test('removes the secrets together with their settings', async () => {
  await usersService.updateUserSettings(id, structuredClone(settings));
  await usersService.updateUserSettings(id, {});
  assert.deepEqual((await usersService.getUser(id)).settings, { telegram: settings.telegram });
});

test('ignores the SMTP password left by previous versions', async () => {
  await getDb().run('UPDATE users SET settings = ?', JSON.stringify({ smtp: { password: 'x' } }));
  assert.deepEqual((await usersService.getUser(id)).settings, {});
});

test('the default admin is created only when there are no users', async () => {
  await initializeDatabaseData();
  assert.equal((await usersService.getAllUsers()).length, 1);
  await usersService.deleteUser(id);
  await initializeDatabaseData();
  const admin = await usersService.getUserByUsernameAndPassword('admin', 'password');
  assert.equal(admin.role, 'ADMIN');
});
