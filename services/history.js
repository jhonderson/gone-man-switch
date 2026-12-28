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
// Longer errors are cut. It is done before looking for recipients too, since that is slow in huge texts
const maxErrorLength = 500;
const maxErrorLengthToMask = 2000;

/**
 * "sister@example.com" -> "s•••@example.com", "+12846663222" -> "•••222"
 */
const maskRecipient = (recipient) => {
  const separatorIndex = recipient.lastIndexOf('@');
  // Telegram channels (i.e "@channel") start with an "@"
  if (separatorIndex > 0) {
    const [firstCharacter, ...others] = recipient.slice(0, separatorIndex);
    return (others.length ? firstCharacter : '') + mask + recipient.slice(separatorIndex);
  }
  return mask + (recipient.length > 6 ? recipient.slice(-3) : '');
}

const parseRecipients = ({ recipients, phoneNumbers, chatIds }) => {
  return String(recipients || phoneNumbers || chatIds || '').split(',').map(recipient => recipient.trim()).filter(Boolean);
}

const buildRecipientPattern = (recipient) => {
  if (/^[+-]?\d[\d\s().-]*$/.test(recipient)) {
    // Phone numbers may be written differently, i.e "+1 284-666-3222" and "+12846663222"
    return `(?<!\\w)[+-]?${recipient.replace(/\D/g, '').split('').join('[\\s().-]*')}(?!\\w)`;
  }
  return recipient.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Error messages may include the recipients, i.e "550 <sister@example.com> not found"
 */
const maskError = (error, recipients) => {
  let maskedError = String(error?.message ?? error).slice(0, maxErrorLengthToMask);
  for (const recipient of recipients) {
    maskedError = maskedError.replace(new RegExp(buildRecipientPattern(recipient), 'gi'), () => maskRecipient(recipient));
  }
  return maskedError
    .replace(/[^\s<>()[\]"',:;•]+@[^\s<>()[\]"',:;]+/g, maskRecipient)
    .slice(0, maxErrorLength);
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
      ':error': error && maskError(error, recipients),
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

/**
 * Returns whether none of the check-in notifications sent during the last absence of the user
 * reached any destination
 */
const hasLastCheckinFailed = async (userId) => {
  const { attempts, sent } = await getDb().get(`
    SELECT COUNT(*) AS attempts, COALESCE(SUM(status = 'sent'), 0) AS sent
    FROM delivery_history
    WHERE user_id = :user_id AND type = 'checkin' AND last_checkin_at = (
      SELECT last_checkin_at
      FROM delivery_history
      WHERE user_id = :user_id AND type = 'checkin'
      ORDER BY created_at DESC
      LIMIT 1)`, { ':user_id': userId });
  return attempts > 0 && sent == 0;
}

const clearHistoryByUserId = async (userId) => {
  await getDb().run('DELETE FROM delivery_history WHERE user_id = ?', userId);
}

module.exports = {
  HistoryType,
  HistoryStatus,
  recordDelivery,
  getHistoryByUserId,
  hasLastCheckinFailed,
  clearHistoryByUserId,
}
