const { getDb } = require('../db/sqlite');
const logger = require('../logger');

const HistoryType = {
  message: 'message',
  checkin: 'checkin',
};

const HistoryStatus = {
  sent: 'sent',
  partial: 'partial',
  failed: 'failed',
};

const maxEntriesToShow = 200;

/**
 * Records an attempt to deliver a message or check-in notification. The message content
 * is deliberately not stored. It never throws, since a problem with the history should
 * not affect deliveries
 */
const recordDelivery = async ({ userId, type, channel, destination, error }) => {
  try {
    await getDb().run(`
      INSERT INTO delivery_history(id, user_id, type, channel, recipients, subject, status, error, last_checkin_at, created_at)
      VALUES (:id, :user_id, :type, :channel, :recipients, :subject, :status, :error,
        (SELECT last_checkin_at FROM users WHERE id = :user_id), :created_at)`, {
      ':id': require('crypto').randomUUID(),
      ':user_id': userId,
      ':type': type,
      ':channel': channel,
      ':recipients': destination.recipients || destination.phoneNumbers || destination.chatIds
        // Only the host, since webhook URLs may contain secrets
        || (destination.url && new URL(destination.url).host),
      ':subject': destination.subject,
      ':status': !error ? HistoryStatus.sent : (error.isPartial ? HistoryStatus.partial : HistoryStatus.failed),
      ':error': error?.message,
      ':created_at': new Date().toISOString(),
    });
  } catch (err) {
    logger.error(`Error recording delivery in the history: ${err.message}`);
  }
}

const getHistoryByUserId = async (userId) => {
  return getDb().all(`
    SELECT type, channel, recipients, subject, status, error,
      last_checkin_at AS lastCheckinAt, created_at AS createdAt
    FROM delivery_history
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT ?`, userId, maxEntriesToShow);
}

const clearHistoryByUserId = async (userId) => {
  await getDb().run('DELETE FROM delivery_history WHERE user_id = ?', userId);
}

module.exports = {
  HistoryType,
  HistoryStatus,
  recordDelivery,
  getHistoryByUserId,
  clearHistoryByUserId,
}
