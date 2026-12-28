const { createUser, createMessage, getDb } = require('./helpers');

const { test } = require('node:test');
const assert = require('node:assert');
const { initializeDatabase } = require('../db/sqlite');
const messagesService = require('../services/messages');

test('the system encryption needs a password at the system level', async () => {
  await initializeDatabase();
  const userId = await createUser('bob');
  const encryption = 'encrypted_system_encryption_password';
  await assert.rejects(createMessage(userId, { encryption }), /no message encryption password configured/);
  const id = await createMessage(userId);
  await assert.rejects(messagesService.updateMessage({
    id, content: 'x', encryption, checkinFrequencyDays: 1, checkinWaitingDays: 1, destinations: { telegram: { chatIds: '1' } }
  }), /no message encryption password configured/);
  assert.equal((await getDb().get('SELECT content FROM messages')).content, 'hello');
});
