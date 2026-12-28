const { getDb } = require('../db/sqlite');
const usersService = require('./users');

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

/**
 * Return the users to remind that they have a pending check-in notification: halfway through
 * the time left for the next delivery (if it's 4 days or longer), and one day before the delivery
 * of each message. Reminders are due one hour earlier because the job doesn't run at
 * the exact same time every day
 */
const getUsersNeedingReminder = async () => {
  return getDb().all(`
    WITH deliveries AS (
      SELECT users.id AS userId, checkin_notifications.id AS notificationId, julianday(sent_at) AS sentAt,
        julianday(COALESCE(reminded_at, sent_at)) + 1 / 24.0 AS lastNoticeAt,
        julianday('now') + 1 / 24.0 AS currentTime,
        MAX(julianday(sent_at) + checkin_waiting_days, julianday(last_checkin_at) + checkin_frequency_days) AS deliveryAt
      FROM checkin_notifications
        INNER JOIN users
          ON checkin_notifications.user_id = users.id
        INNER JOIN messages
          ON users.id = messages.user_id
    ), pendingDeliveries AS (
      SELECT *, MIN(deliveryAt) OVER (PARTITION BY notificationId) AS nextDeliveryAt
      FROM deliveries
      WHERE deliveryAt > julianday('now')
    ), reminders AS (
      SELECT *, deliveryAt - 1 AS remindAt FROM pendingDeliveries
      UNION ALL
      SELECT *, (sentAt + nextDeliveryAt) / 2 AS remindAt FROM pendingDeliveries WHERE nextDeliveryAt - sentAt > 3.9
    )
    SELECT DISTINCT userId AS id, notificationId AS pendingNotificationId,
      MAX(1, CAST(ROUND(nextDeliveryAt - julianday('now')) AS INTEGER)) AS daysUntilDelivery
    FROM reminders
    WHERE lastNoticeAt < remindAt AND remindAt <= currentTime`);
}

const markCheckinNotificationAsReminded = async (id) => {
  await getDb().run('UPDATE checkin_notifications SET reminded_at = ? WHERE id = ?', new Date().toISOString(), id);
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
  getUsersNeedingReminder,
  markCheckinNotificationAsReminded,
  createCheckinNotificationForUser,
  doCheckin,
  doCheckinByUserId,
  deleteCheckinNotification,
  deleteOrphanCheckinNotifications,
}
