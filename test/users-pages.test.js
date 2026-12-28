process.env.SMTP_PASSWORD = 'smtp-secret';
process.env.MESSAGE_ENCRYPTION_PASSWORD = 'encryption-secret';
process.env.COOKIE_SESSION_SECRET = 'cookie-secret';
process.env.SMTP_HOST = 'smtp.example.com';
const { createUser, startApp } = require('./helpers');

const { test } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');

const findUser = async (username) => (await usersService.getAllUsers()).find((user) => user.username == username);

test('admins can manage users', async (t) => {
  const client = (await startApp(t))();
  const adminId = await createUser('admin', 'ADMIN');
  await client.login('admin');

  await t.test('create', async () => {
    assert.equal((await client.get('/users/new')).status, 200);
    const form = { username: 'bob', role: 'USER', password: 'a', passwordConfirmation: 'a' };
    assert.equal((await client.post('/users/new', form)).location, '/users');
    assert.match((await client.get('/users')).text, /bob/);
    assert.match((await client.post('/users/new', form)).text, /not available/);
    assert.match((await client.post('/users/new', { ...form, username: 'x', role: 'ROOT' })).text, /Role is not valid/);
    assert.match((await client.post('/users/new')).text, /Username field is mandatory.*Password field is mandatory/s);
    assert.equal((await usersService.getAllUsers()).length, 2);
  });

  await t.test('edit', async () => {
    const { id } = await findUser('bob');
    assert.match((await client.get(`/users/${id}/edit`)).text, /value="bob"/);
    assert.equal((await client.post(`/users/${id}/edit`, { username: 'bob2', role: 'ADMIN', newPassword: 'b', passwordConfirmation: 'b' })).location, '/users');
    assert.equal((await usersService.getUserByUsernameAndPassword('bob2', 'b')).role, 'ADMIN');
    assert.match((await client.post(`/users/${id}/edit`, { username: 'admin', role: 'USER' })).text, /not available/);
    assert.match((await client.post(`/users/${id}/edit`, { username: '', role: 'USER' })).text, /Username field is mandatory/);
    assert.match((await client.get('/users/nope/edit')).text, /There is no user/);
  });

  await t.test('delete', async () => {
    const { id } = await findUser('bob2');
    assert.match((await client.get(`/users/${id}/delete`)).text, /bob2/);
    assert.ok(await findUser('bob2'), 'it needs to be confirmed');
    assert.equal((await client.get(`/users/${id}/delete?confirm=true`)).location, '/users');
    assert.ok(!await findUser('bob2'));
    assert.match((await client.get('/users/nope/delete')).text, /There is no user/);
  });

  await t.test('see the system settings without the secrets', async () => {
    const { status, text } = await client.get('/system');
    assert.equal(status, 200);
    assert.ok(text.includes('smtp.example.com'));
    assert.ok(!text.includes('-secret'));
  });

  await t.test('delete themselves', async () => {
    assert.equal((await client.get(`/users/${adminId}/delete?confirm=true`)).location, '/account/logout');
  });
});
