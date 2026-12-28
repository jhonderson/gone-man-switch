const { getDb } = require('../db/sqlite');
const logger = require('../logger');

const HistoryType = {
  message: 'message',
  checkin: 'checkin',
};

const HistoryStatus = {
  sent: 'sent',
  failed: 'failed',
};

const maxEntriesToShow = 200;

const mask = '•••';

/**
 * "sister@example.com" -> "s•••@example.com", "+12846663222" -> "•••222"
 */
const maskRecipient = (recipient) => {
  const separatorIndex = recipient.lastIndexOf('@');
  // Telegram channels (i.e "@channel") start with an "@"
  if (separatorIndex > 0) {
    return (separatorIndex > 1 ? recipient[0] : '') + mask + recipient.slice(separatorIndex);
  }
  return mask + (recipient.length > 6 ? recipient.slice(-3) : '');
}

const parseRecipients = ({ recipients, phoneNumbers, chatIds }) => {
  return (recipients || phoneNumbers || chatIds || '').split(',').map(recipient => recipient.trim()).filter(Boolean);
}

/**
 * Error messages may include the recipients, i.e "550 <sister@example.com> not found"
 */
const maskError = (error, recipients) => {
  let maskedError = error.replace(/[^\s<>()[\]"',:;]+@[^\s<>()[\]"',:;]+/g, maskRecipient);
  for (const recipient of recipients.filter(recipient => recipient.lastIndexOf('@') < 1)) {
    // Phone numbers may be written differently, i.e "+1 284-666-3222" and "+12846663222"
    const isNumber = /^[+-]?[\d\s().-]+$/.test(recipient);
    const pattern = isNumber ? recipient.replace(/\D/g, '').split('').join('[\\s().-]*') : recipient.replace(/[^\w\s]/g, '\\$&');
    if (pattern) {
      maskedError = maskedError.replace(new RegExp(`(?<!\\w)[+-]?${pattern}(?!\\w)`, 'gi'), maskRecipient(recipient));
    }
  }
  return maskedError;
}

/**
 * Records an attempt to deliver a message or check-in notification. The history remains after
 * the message is deleted, so the content and subject are deliberately not stored, and the
 * recipients are masked. It never throws, since a problem with the history should
 * not affect deliveries
 */
const recordDelivery = async ({ userId, type, channel, destination, error }) => {
  try {
    const recipients = parseRecipients(destination);
    await getDb().run(`
      INSERT INTO delivery_history(id, user_id, type, channel, recipients, status, error, last_checkin_at, created_at)
      VALUES (:id, :user_id, :type, :channel, :recipients, :status, :error,
        (SELECT last_checkin_at FROM users WHERE id = :user_id), :created_at)`, {
      ':id': require('crypto').randomUUID(),
      ':user_id': userId,
      ':type': type,
      ':channel': channel,
      ':recipients': recipients.map(maskRecipient).join(', ')
        // Only the host, since webhook URLs may contain secrets
        || (destination.url && new URL(destination.url).host),
      ':status': error ? HistoryStatus.failed : HistoryStatus.sent,
      ':error': error && maskError(error.message, recipients),
      ':created_at': new Date().toISOString(),
    });
  } catch (err) {
    logger.error(`Error recording delivery in the history: ${err.message}`);
  }
}

const getHistoryByUserId = async (userId) => {
  return getDb().all(`
    SELECT type, channel, recipients, status, error,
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
