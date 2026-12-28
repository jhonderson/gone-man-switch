const { getDb } = require('../db/sqlite');
const bcrypt = require('bcrypt');

const emailsService = require('./delivery/emails');
const smsService = require('./delivery/sms');
const systemSettings = require('../services/system').getSystemSettings();

const UserStatus = {
  active: 'ACTIVE',
  // Created by the user itself, it can't log in until an administrator approves it
  pending: 'PENDING',
};

const hashPassword = (password) => bcrypt.hashSync(password, 10);

const createUser = async ({username, password, passwordConfirmation, role}) => {
  if (password != passwordConfirmation) {
    throw new Error("Password and password confirmation don't match");
  }
  if (await isUsernameInUse(username)) {
    throw new Error("Wanted username is not available");
  }
  await insertUser({ username, passwordHash: hashPassword(password), role });
}

const createPendingUser = async ({ username, email, passwordHash }) => {
  await insertUser({
    username,
    passwordHash,
    role: 'USER',
    checkinDestinations: { email: { recipients: email } },
    recoveryEmail: email,
    status: UserStatus.pending,
  });
}

const insertUser = async ({ username, passwordHash, role, checkinDestinations = {}, recoveryEmail = null, status = UserStatus.active }) => {
  await getDb().run(`INSERT INTO users(id, username, password_hash, role, created_at, last_checkin_at, checkin_destinations, settings, recovery_email_address, status)
                      VALUES (:id, :username, :password_hash, :role, :created_at, :last_checkin_at, :checkin_destinations, :settings, :recovery_email_address, :status)`, {
    ':id': require('crypto').randomUUID(),
    ':username': username,
    ':password_hash': passwordHash,
    ':role': role,
    ':created_at': new Date().toISOString(),
    ':last_checkin_at': new Date().toISOString(),
    ':checkin_destinations': JSON.stringify(checkinDestinations),
    ':settings': '{}',
    ':recovery_email_address': recoveryEmail,
    ':status': status,
  });
}

const getUser = async (id) => {
  return parseUser(await getDb().get(`
    SELECT id, username, role, created_at AS createdAte, last_checkin_at AS lastCheckinAt,
    checkin_destinations AS checkinDestinations, settings, checkin_failed_at AS checkinFailedAt,
    recovery_email_address AS recoveryEmail
    FROM users WHERE id = ?`, id));
}

/**
 * isPasswordReset: true when an administrator is setting the password of a user,
 * in which case the current password is not required
 */
const updateUser = async ({id, username, currentPassword, newPassword, passwordConfirmation, role, isPasswordReset = false}) => {
  const user = await getDb().get("SELECT username FROM users WHERE id = ?", id);
  if (newPassword || passwordConfirmation) {
    if (newPassword != passwordConfirmation) {
      throw new Error("New password and password confirmation don't match");
    }
    if (!isPasswordReset) {
      await requireCurrentPassword(id, currentPassword);
    }
  }
  if (user.username != username) {
    if (await isUsernameInUse(username)) {
      throw new Error("Wanted username is not available");
    }
  }
  const passwordHashField = {};
  if (newPassword) {
    passwordHashField[':password_hash'] = hashPassword(newPassword);
  }
  await getDb().run(`UPDATE users SET username = :username,
                      ${newPassword ? "password_hash = :password_hash, " : ""}
                      role = :role
                      WHERE id = :id`,
    {
      ':id': id,
      ':username': username,
      ':role': role,
      ...passwordHashField,
    });
}

const requireCurrentPassword = async (id, currentPassword) => {
  const { passwordHash } = await getDb().get("SELECT password_hash AS passwordHash FROM users WHERE id = ?", id);
  if (!bcrypt.compareSync(currentPassword || '', passwordHash)) {
    throw new Error("Invalid current password");
  }
}

const updateUserPassword = async (id, newPassword) => {
  await getDb().run("UPDATE users SET password_hash = ? WHERE id = ?", hashPassword(newPassword), id);
}

const updateUserRecoveryEmail = async (id, recoveryEmail) => {
  await getDb().run("UPDATE users SET recovery_email_address = ? WHERE id = ?", recoveryEmail, id);
}

const updateUserLastCheckin = async (id) => {
  await getDb().run("UPDATE users SET last_checkin_at = ? WHERE id = ?", new Date().toISOString(), id);
}

/**
 * Remembers whether the last check-in notification reached the user, to warn them if it didn't
 */
const updateUserCheckinFailure = async (id, hasFailed) => {
  await getDb().run("UPDATE users SET checkin_failed_at = ? WHERE id = ?", hasFailed ? new Date().toISOString() : null, id);
}

/**
 * Returns whether the user was waiting for approval
 */
const approveUser = async (id) => {
  const { changes } = await getDb().run("UPDATE users SET status = ? WHERE id = ? AND status = ?",
    UserStatus.active, id, UserStatus.pending);
  return changes > 0;
}

const countPendingUsers = async () => {
  const { count } = await getDb().get("SELECT count(*) AS count FROM users WHERE status = ?", UserStatus.pending);
  return count;
}

const deleteUser = async (id) => {
  await getDb().run('DELETE FROM users WHERE id = ?', id);
}

const getAllUsers = async () => {
  return getDb().all("SELECT id, username, role, created_at AS createdAt, recovery_email_address AS recoveryEmail, status FROM users");
}

const getUserByUsernameAndPassword = async (username, password) => {
  const user = await getDb().get("SELECT id, username, password_hash as passwordHash, role, status, created_at AS createdAt, last_checkin_at AS lastCheckinAt FROM users WHERE username = ?", username);
  if (user && bcrypt.compareSync(password, user.passwordHash)) {
    const {passwordHash: _, ...userWithoutPassword } = user;
    return userWithoutPassword;
  }
  return undefined;
}

const getUserByUsername = async (username) => {
  return getDb().get("SELECT id, username, recovery_email_address AS recoveryEmail FROM users WHERE username = ?", username);
}

const areThereAnyUsers = async () => {
  const anyUser = await getDb().get("SELECT id FROM users LIMIT 1");
  return !!anyUser;
}

const generateDefaultUserInformation = () => {
  return {
    id: require('crypto').randomUUID(),
    username: systemSettings.defaultUser.username,
    password: systemSettings.defaultUser.password,
    passwordConfirmation: systemSettings.defaultUser.password,
    role: 'ADMIN',
  };
}

const updateUserCheckinDestinations = async (id, checkinDestinations) => {
  if (checkinDestinations.email) {
    if (checkinDestinations.email.recipients
      && !emailsService.areEmailRecipientsValid(checkinDestinations.email.recipients)) {
      throw new Error('Invalid email recipients');
    }
  }
  if (checkinDestinations.sms) {
    if (!smsService.getSupportedServiceProviders().includes(checkinDestinations.sms.serviceProvider)) {
      throw new Error(`SMS Service provider is not supported: ${checkinDestinations.sms.serviceProvider}`);
    }
  }
  await getDb().run("UPDATE users SET checkin_destinations = ?, checkin_failed_at = NULL WHERE id = ?",
    JSON.stringify(checkinDestinations), id);
}

const updateUserSettings = async (id, settings) => {
  const { currentSettingsStr } = await getDb().get('SELECT settings AS currentSettingsStr FROM users WHERE id = ?', id);
  const currentSettings = JSON.parse(currentSettingsStr);
  // Secrets are kept when they are not entered again, unless the user removed the
  // settings they belong to
  if (settings.smtp && currentSettings.smtp?.password) {
    settings.smtp.password ||= currentSettings.smtp.password;
  }
  if (settings.smtp?.oauth && currentSettings.smtp?.oauth) {
    settings.smtp.oauth.clientSecret ||= currentSettings.smtp.oauth.clientSecret;
    settings.smtp.oauth.refreshToken ||= currentSettings.smtp.oauth.refreshToken;
  }
  if (settings.sms?.twilio && currentSettings.sms?.twilio?.authToken) {
    settings.sms.twilio.authToken ||= currentSettings.sms.twilio.authToken;
  }
  if (currentSettings.telegram && currentSettings.telegram.botToken) {
    settings.telegram = settings.telegram || {};
    settings.telegram.botToken ||= currentSettings.telegram.botToken;
  }
  await getDb().run("UPDATE users SET settings = ?, checkin_failed_at = NULL WHERE id = ?",
    JSON.stringify(settings), id);
}

const isUsernameInUse = async (username) => {
  return !!(await getDb().get("SELECT id FROM users WHERE username = ?", username));
}

const isSimilarUsernameInUse = async (username) => {
  const normalize = (name) => name.normalize('NFKC').toLowerCase();
  return (await getAllUsers()).some(user => normalize(user.username) == normalize(username));
}

const parseUser = (user) => {
  if (!user) {
    return user;
  }
  const settings = JSON.parse(user.settings);
  if (settings.smtp && !settings.smtp.host) {
    // Previous versions kept the password after removing the SMTP settings,
    // which prevented the system settings from being used
    delete settings.smtp;
  }
  return {
    ...user,
    checkinDestinations: JSON.parse(user.checkinDestinations),
    settings,
  };
}

module.exports = {
  UserStatus,
  hashPassword,
  createUser,
  createPendingUser,
  approveUser,
  countPendingUsers,
  isSimilarUsernameInUse,
  getUser,
  updateUser,
  requireCurrentPassword,
  updateUserPassword,
  updateUserRecoveryEmail,
  updateUserLastCheckin,
  updateUserCheckinFailure,
  deleteUser,
  getAllUsers,
  getUserByUsernameAndPassword,
  getUserByUsername,
  areThereAnyUsers,
  generateDefaultUserInformation,
  updateUserCheckinDestinations,
  updateUserSettings,
}