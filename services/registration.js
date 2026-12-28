/**
 * Lets people create their own account. They confirm their email first, and then an
 * administrator has to approve the account before it can be used
 */
const logger = require('../logger');
const usersService = require('./users');
const accountEmailsService = require('./account-emails');
const systemSettings = require('./system').getSystemSettings();

const { TokenType } = accountEmailsService;

// Prevents bots from sending too many emails or filling the list of users
const maxUnconfirmedRegistrations = 20;
const maxPendingUsers = 50;

const isRegistrationEnabled = () => systemSettings.registration.enabled && accountEmailsService.areAccountEmailsEnabled();

if (systemSettings.registration.enabled && !accountEmailsService.areAccountEmailsEnabled()) {
  logger.warn('SELF_REGISTRATION_ENABLED is ignored because SMTP is not configured at the system level (SMTP_HOST, SMTP_PORT and SMTP_FROM)');
}

const requestRegistration = async ({ username, email, password, passwordConfirmation }) => {
  if (password != passwordConfirmation) {
    throw new Error("Password and password confirmation don't match");
  }
  if (!accountEmailsService.isEmailValid(email)) {
    throw new Error('Invalid email');
  }
  await requireAvailableUsername(username);
  if (await usersService.countPendingUsers() >= maxPendingUsers
    || await accountEmailsService.countTokens(TokenType.registration) >= maxUnconfirmedRegistrations) {
    logger.warn('A registration was rejected because there are too many waiting for confirmation or approval');
    throw new Error('Too many people are creating an account at the moment, please try again later');
  }
  const link = { type: TokenType.registration, recipient: email, data: { username, passwordHash: usersService.hashPassword(password) } };
  const token = await accountEmailsService.createToken(link, maxUnconfirmedRegistrations);
  if (!token) {
    throw new Error('We sent a link to that email a few minutes ago, please check your inbox or try again later');
  }
  try {
    await accountEmailsService.sendLink(token, link, systemSettings.accountEmails.confirmRegistration, '/account/register/confirm/');
  } catch (err) {
    logger.error(`Error sending the email to confirm a registration: ${err.message}`);
    throw new Error("The confirmation email couldn't be sent, please try again later");
  }
}

/**
 * Creates the user, who can't log in yet. Returns false if the token is not valid
 */
const confirmRegistration = async (token) => {
  const result = await accountEmailsService.consumeToken(TokenType.registration, token);
  if (!result) {
    return false;
  }
  const { recipient: email, data: { username, passwordHash } } = result;
  // Someone else may have taken it since the link was sent
  await requireAvailableUsername(username);
  await usersService.createPendingUser({ username, email, passwordHash });
  notifyAdmins(username, email);
  return true;
}

const requireAvailableUsername = async (username) => {
  // Names such as "Admin" could be used to impersonate "admin"
  if (await usersService.isSimilarUsernameInUse(username)) {
    throw new Error('Wanted username is not available');
  }
}

const notifyAdmins = async (username, email) => {
  try {
    for (const admin of await usersService.getAllUsers()) {
      if (admin.role == 'ADMIN' && admin.recoveryEmail) {
        await sendNotification(admin.recoveryEmail, systemSettings.accountEmails.approvalNeeded,
          username, email, `${systemSettings.checkin.serverUrl}/users`);
      }
    }
  } catch (err) {
    logger.error(`Error telling the administrators about a new user: ${err.message}`);
  }
}

const approveUser = async (id) => {
  if (!await usersService.approveUser(id)) {
    return;
  }
  const { username, recoveryEmail } = await usersService.getUser(id);
  await sendNotification(recoveryEmail, systemSettings.accountEmails.approved, username,
    `${systemSettings.checkin.serverUrl}/account/login`);
}

const sendNotification = async (...args) => {
  try {
    await accountEmailsService.sendAccountEmail(...args);
  } catch (err) {
    logger.error(`Error sending an email about a new account: ${err.message}`);
  }
}

module.exports = {
  isRegistrationEnabled,
  requestRegistration,
  confirmRegistration,
  approveUser,
}
