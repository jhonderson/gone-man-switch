const { failing, mockDeliveries, settings, daysAgo, getDb, createUser, createMessage, startApp } = require('./helpers');

const { test } = require('node:test');
const assert = require('node:assert');
const usersService = require('../services/users');
const { sendCheckinNotifications } = require('../jobs/send-checkin-notifications');

test('the home page warns when check-in notifications do not work', async (t) => {
  mockDeliveries();
  const newClient = await startApp(t);
  const userId = await createUser('alice');
  const other = await createUser('other');
  await usersService.updateUserSettings(userId, structuredClone(settings));
  const client = newClient();
  await client.login('alice');
  const warning = async () => (await client.get('/')).text.match(/any check-in destination|could not be sent/)?.[0];
  const notify = async (days, ...failingChannels) => {
    failing.clear();
    failingChannels.forEach((channel) => failing.add(channel));
    await getDb().run('DELETE FROM checkin_notifications');
    await getDb().run('UPDATE users SET last_checkin_at = ?', daysAgo(days));
    await sendCheckinNotifications();
  };

  assert.equal(await warning(), undefined, 'there are no messages yet');
  await createMessage(userId);
  assert.equal(await warning(), 'any check-in destination');

  await usersService.updateUserCheckinDestinations(userId, { email: { recipients: 'alice@example.com' }, telegram: { chatIds: '1' } });
  assert.equal(await warning(), undefined);

  await notify(10);
  assert.equal(await warning(), undefined);
  await notify(11, 'email');
  assert.equal(await warning(), undefined, 'one destination is enough');
  await notify(12, 'email', 'telegram');
  assert.equal(await warning(), 'could not be sent');

  // It worked later, during the same absence
  failing.clear();
  await sendCheckinNotifications();
  assert.equal(await warning(), undefined);

  await notify(13, 'email', 'telegram');
  assert.equal(await warning(), 'could not be sent');
  await createMessage(other);
  await usersService.updateUserCheckinDestinations(other, { telegram: { chatIds: '1' } });
  const otherClient = newClient();
  await otherClient.login('other');
  assert.ok(!(await otherClient.get('/')).text.includes('could not be sent'), 'it belongs to another user');

  await client.post('/history/clear');
  assert.equal(await warning(), undefined);
});
