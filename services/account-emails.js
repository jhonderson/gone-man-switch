/**
 * Emails about the account itself, i.e to recover it. They are sent using the system SMTP
 * settings, so none of this is available when they are not configured
 */
const crypto = require('crypto');
const util = require('util');
const { getDb } = require('../db/sqlite');
const logger = require('../logger');
const usersService = require('./users');
const { areEmailRecipientsValid, isSMTPConfigured } = require('./delivery/emails');
const deliveryService = require('./delivery/delivery');
const systemSettings = require('./system').getSystemSettings();

const TokenType = {
  recoveryEmail: 'recoveryEmail',
  passwordReset: 'passwordReset',
  registration: 'registration',
};

const tokenDurationMs = 60 * 60 * 1000;
// Prevents someone from flooding the inbox of a user
const minTimeBetweenEmailsMs = 5 * 60 * 1000;

const areAccountEmailsEnabled = () => isSMTPConfigured(systemSettings.smtp);

// Only the hash is stored, so the links can't be obtained from the database
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * Returns undefined if a link of the same type was sent to the recipient recently, or
 * if there are too many of that type
 */
const createToken = async ({ type, userId, recipient, data }, maxTokens = Infinity) => {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const toDate = (time) => new Date(time).toISOString();
  await getDb().run('DELETE FROM account_tokens WHERE expires_at <= ?', toDate(now));
  const { changes } = await getDb().run(`
    INSERT INTO account_tokens(token_hash, type, user_id, recipient, data, created_at, expires_at)
    SELECT :token_hash, :type, :user_id, :recipient, :data, :created_at, :expires_at
    WHERE NOT EXISTS (
      SELECT 1 FROM account_tokens
      WHERE type = :type AND lower(recipient) = lower(:recipient) AND created_at > :min_created_at)
      AND (SELECT count(*) FROM account_tokens WHERE type = :type) < :max_tokens`, {
    ':token_hash': hashToken(token),
    ':type': type,
    ':user_id': userId,
    ':recipient': recipient,
    ':data': data && JSON.stringify(data),
    ':created_at': toDate(now),
    ':expires_at': toDate(now + tokenDurationMs),
    ':min_created_at': toDate(now - minTimeBetweenEmailsMs),
    ':max_tokens': maxTokens,
  });
  return changes ? token : undefined;
}

const getToken = async (type, token) => {
  const row = await getDb().get(`
    SELECT user_id AS userId, recipient, data
    FROM account_tokens
    WHERE token_hash = ? AND type = ? AND expires_at > ?`, hashToken(token), type, new Date().toISOString());
  return row && { ...row, data: JSON.parse(row.data || '{}') };
}

const countTokens = async (type) => {
  const { count } = await getDb().get('SELECT count(*) AS count FROM account_tokens WHERE type = ? AND expires_at > ?',
    type, new Date().toISOString());
  return count;
}

/**
 * Same as getToken, but the token can't be used again
 */
const consumeToken = async (type, token) => {
  const result = await getToken(type, token);
  if (result) {
    const { changes } = await getDb().run('DELETE FROM account_tokens WHERE token_hash = ?', hashToken(token));
    return changes ? result : undefined;
  }
  return undefined;
}

const deleteTokens = async (type, userId) => {
  await getDb().run('DELETE FROM account_tokens WHERE type = ? AND user_id = ?', type, userId);
}

const sendAccountEmail = async (recipient, { subject, bodyFormat }, ...values) => {
  await deliveryService.sendMessageByEmail(systemSettings.smtp, { recipients: recipient, subject },
    util.format(bodyFormat, ...values));
}

/**
 * Sends an email with a link that includes a token
 */
const sendLink = async (token, { type, recipient }, email, path, ...values) => {
  try {
    await sendAccountEmail(recipient, email, ...values, `${systemSettings.checkin.serverUrl}${path}${token}`);
  } catch (err) {
    // Another one can be requested without waiting
    await consumeToken(type, token);
    throw err;
  }
}

const isEmailValid = (email) => email.length <= 254 && !email.includes(',') && areEmailRecipientsValid(email);

/**
 * The email is not used until the user opens the link sent to it, otherwise a typo
 * would let someone else take over the account
 */
const requestRecoveryEmail = async (userId, currentPassword, email) => {
  await usersService.requireCurrentPassword(userId, currentPassword);
  if (!email) {
    await setRecoveryEmail(userId, null);
    return;
  }
  if (!isEmailValid(email)) {
    throw new Error('Invalid recovery email');
  }
  const link = { type: TokenType.recoveryEmail, userId, recipient: email };
  const token = await createToken(link);
  if (!token) {
    throw new Error('We sent a link to that email a few minutes ago, please check your inbox or try again later');
  }
  try {
    await sendLink(token, link, systemSettings.accountEmails.confirmRecoveryEmail, '/account/recoveryEmail/confirm/');
  } catch (err) {
    logger.error(`Error sending the email to confirm a recovery email: ${err.message}`);
    throw new Error("The confirmation email couldn't be sent, please try again later");
  }
}

const confirmRecoveryEmail = async (token) => {
  const result = await consumeToken(TokenType.recoveryEmail, token);
  if (result) {
    await setRecoveryEmail(result.userId, result.recipient);
  }
  return !!result;
}

const setRecoveryEmail = async (userId, email) => {
  await usersService.updateUserRecoveryEmail(userId, email);
  // Links sent to the previous email are not valid anymore
  await deleteTokens(TokenType.recoveryEmail, userId);
  await deleteTokens(TokenType.passwordReset, userId);
}

/**
 * Nothing tells the visitor whether the email was sent, to not reveal which usernames exist
 */
const requestPasswordReset = async (username) => {
  const user = await usersService.getUserByUsername(username);
  if (!user?.recoveryEmail) {
    return;
  }
  const link = { type: TokenType.passwordReset, userId: user.id, recipient: user.recoveryEmail };
  const token = await createToken(link);
  if (token) {
    await sendLink(token, link, systemSettings.accountEmails.passwordReset, '/account/resetPassword/', user.username);
  }
}

const isPasswordResetTokenValid = async (token) => !!await getToken(TokenType.passwordReset, token);

const resetPassword = async (token, newPassword, passwordConfirmation) => {
  if (newPassword != passwordConfirmation) {
    throw new Error("New password and password confirmation don't match");
  }
  const result = await consumeToken(TokenType.passwordReset, token);
  if (!result) {
    return false;
  }
  await usersService.updateUserPassword(result.userId, newPassword);
  await deleteTokens(TokenType.passwordReset, result.userId);
  return true;
}

module.exports = {
  TokenType,
  createToken,
  consumeToken,
  countTokens,
  sendAccountEmail,
  sendLink,
  isEmailValid,
  areAccountEmailsEnabled,
  requestRecoveryEmail,
  confirmRecoveryEmail,
  requestPasswordReset,
  isPasswordResetTokenValid,
  resetPassword,
}
