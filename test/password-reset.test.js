process.env.SQLITE_DB_PATH = ':memory:';

const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert');
const { initializeDatabase, getDb } = require('../db/sqlite');
const usersService = require('../services/users');

let id;
before(initializeDatabase);
beforeEach(async () => {
  await getDb().run('DELETE FROM users');
  await usersService.createUser({ username: 'bob', password: 'old', passwordConfirmation: 'old', role: 'USER' });
  ({ id } = await getDb().get('SELECT id FROM users'));
});

const update = (fields) => usersService.updateUser({ id, username: 'bob', role: 'USER', ...fields });
const canLogin = async (password) => !!await usersService.getUserByUsernameAndPassword('bob', password);

test('an admin can reset a password without knowing the current one', async () => {
  await update({ newPassword: 'new', passwordConfirmation: 'new', isPasswordReset: true });
  assert.ok(await canLogin('new'));
  assert.ok(!await canLogin('old'));
});

test('the password is kept when the fields are empty', async () => {
  await update({ newPassword: '', passwordConfirmation: '', isPasswordReset: true });
  assert.ok(await canLogin('old'));
});

test('the confirmation has to match', async () => {
  await assert.rejects(update({ newPassword: 'new', passwordConfirmation: 'other', isPasswordReset: true }), /don't match/);
  await assert.rejects(update({ newPassword: '', passwordConfirmation: 'other', isPasswordReset: true }), /don't match/);
  assert.ok(await canLogin('old'));
});

test('users still need their current password', async () => {
  await assert.rejects(update({ newPassword: 'new', passwordConfirmation: 'new' }), /Invalid current password/);
  await update({ currentPassword: 'old', newPassword: 'new', passwordConfirmation: 'new' });
  assert.ok(await canLogin('new'));
});
