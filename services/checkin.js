const { getDb } = require('../db/sqlite');
const usersService = require('./users');
const { isSMTPConfigured } = require('./delivery/emails');
const systemSettings = require('./system').getSystemSettings();

const oneDay = 24 * 60 * 60 * 1000;
// The job doesn't run at the exact same millisecond every day
const reminderTolerance = 60 * 60 * 1000;

/**
 * Return a list of users needing check-in. A user needs check-in if 1) it
 * has at least one message for which the check-in frequency days is
 * lower than its days of absence, and 2) has no pending check-in notifications
 */
const getUsersNeedingCheckin = async () => {
  return getDb().all(`
    SELECT DISTINCT users.id AS id
    FROM users
      INNER JOIN messages
        ON users.id = messages.user_id
      LEFT OUTER JOIN checkin_notifications
        ON users.id = checkin_notifications.user_id
    WHERE checkin_notifications.id IS NULL
      AND (julianday('now') - julianday(users.last_checkin_at)) > messages.checkin_frequency_days`);
}

const createCheckinNotificationForUser = async (userId) => {
  const notificationId = require('crypto').randomBytes(64).toString('hex');
  await getDb().run('INSERT INTO checkin_notifications(id, user_id, sent_at) VALUES (:id, :user_id, :sent_at)', {
    ':id': notificationId,
    ':user_id': userId,
    ':sent_at': new Date().toISOString()
  });
  return notificationId;
}

/**
 * Given a notification id, it retrieves its associated user, updates the
 * its last checkin timestamp, and delete the check-in notifications
 */
const doCheckin = async (checkinNotificationId) => {
  const notification = await getDb().get('SELECT user_id AS userId FROM checkin_notifications WHERE id = ?', checkinNotificationId);
  if (!notification) {
    return false;
  }
  await usersService.updateUserLastCheckin(notification.userId);
  await deleteCheckinNotification(checkinNotificationId);
  return true;
}

/**
 * Given an user id, it updates the user last checkin timestamp, and delete
 * its pending check-in notifications
 */
const doCheckinByUserId = async (userId) => {
  await usersService.updateUserLastCheckin(userId);
  await getDb().run('DELETE FROM checkin_notifications WHERE user_id = ?', userId);
}

/**
 * Users are reminded halfway through the waiting time (if it's long enough) and
 * one day before the delivery of each message. Returns the reminders to send now, at most
 * one per user
 */
const getPendingReminders = async () => {
  const rows = await getDb().all(`
    SELECT checkin_notifications.id AS notificationId, checkin_notifications.user_id AS userId,
      checkin_notifications.sent_at AS sentAt, checkin_notifications.reminded_at AS remindedAt,
      users.last_checkin_at AS lastCheckinAt,
      messages.checkin_frequency_days AS checkinFrequencyDays, messages.checkin_waiting_days AS checkinWaitingDays
    FROM checkin_notifications
      INNER JOIN users
        ON checkin_notifications.user_id = users.id
      INNER JOIN messages
        ON users.id = messages.user_id`);
  const now = Date.now();
  const reminders = [];
  for (const [notificationId, messages] of Map.groupBy(rows, (row) => row.notificationId)) {
    const { userId, sentAt, remindedAt } = messages[0];
    const sentTime = Date.parse(sentAt);
    const lastNoticeTime = Date.parse(remindedAt || sentAt);
    // Same conditions used to deliver the messages. The ones in the past could not be delivered
    const deliveryTimes = messages
      .map(message => Math.max(
        sentTime + message.checkinWaitingDays * oneDay,
        Date.parse(message.lastCheckinAt) + message.checkinFrequencyDays * oneDay))
      .filter(time => time > now)
      .sort((a, b) => a - b);
    if (!deliveryTimes.length) {
      continue;
    }
    const halfway = (time) => sentTime + (time - sentTime) / 2;
    const reminderTimes = deliveryTimes.map(time => Math.max(time - oneDay, halfway(time)));
    if (deliveryTimes[0] - sentTime >= 4 * oneDay) {
      reminderTimes.push(halfway(deliveryTimes[0]));
    }
    if (reminderTimes.some(time => time - reminderTolerance > lastNoticeTime && time - reminderTolerance <= now)) {
      reminders.push({ notificationId, userId, daysUntilDelivery: Math.round((deliveryTimes[0] - now) / oneDay) });
    }
  }
  return reminders;
}

const markCheckinNotificationAsReminded = async (id) => {
  await getDb().run('UPDATE checkin_notifications SET reminded_at = ? WHERE id = ?', new Date().toISOString(), id);
}

const CheckinWarning = {
  notConfigured: 'notConfigured',
  failed: 'failed',
};

/**
 * Without a check-in notification the messages are never delivered, so users need to
 * know when the system is not able to reach them
 */
const getCheckinWarning = ({ checkinDestinations, settings, checkinFailedAt }) => {
  const canBeReached = (checkinDestinations.email && isSMTPConfigured(settings.smtp || systemSettings.smtp))
    || (checkinDestinations.sms && settings.sms?.twilio)
    || (checkinDestinations.telegram && settings.telegram?.botToken);
  if (!canBeReached) {
    return CheckinWarning.notConfigured;
  }
  return checkinFailedAt ? CheckinWarning.failed : undefined;
}

const deleteCheckinNotification = async (id) => {
  await getDb().run('DELETE FROM checkin_notifications WHERE id = ?', id);
}

/**
 * Delete the check-in notifications of users with no more messages to deliver
 */
const deleteOrphanCheckinNotifications = async () => {
  const orphanNotifications = await getDb().all(`
    SELECT checkin_notifications.id AS id
    FROM checkin_notifications
      LEFT JOIN messages
        ON checkin_notifications.user_id = messages.user_id
    WHERE messages.user_id IS NULL`);
  for (const { id } of orphanNotifications) {
    await deleteCheckinNotification(id);
  }
}

module.exports = {
  getUsersNeedingCheckin,
  getPendingReminders,
  markCheckinNotificationAsReminded,
  CheckinWarning,
  getCheckinWarning,
  createCheckinNotificationForUser,
  doCheckin,
  doCheckinByUserId,
  deleteCheckinNotification,
  deleteOrphanCheckinNotifications,
}
