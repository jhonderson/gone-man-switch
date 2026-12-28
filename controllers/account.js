const asyncHandler = require("express-async-handler");
const usersService = require('../services/users');
const logger = require('../logger');
const deliveryService = require('../services/delivery/delivery');
const accountEmailsService = require('../services/account-emails');
const registrationService = require('../services/registration');

const systemSettings = require('../services/system').getSystemSettings();
const { body, validationResult } = require('express-validator');

const renderLogin = (res, options) => {
  res.render('login', {
    title: 'Login',
    isForgotPasswordEnabled: accountEmailsService.areAccountEmailsEnabled(),
    isRegistrationEnabled: registrationService.isRegistrationEnabled(),
    ...options
  });
}

exports.startLogin = asyncHandler(async (req, res, next) => {
  renderLogin(res);
});

exports.login = asyncHandler(async (req, res, next) => {
  const validationResults = validationResult(req);
  if (!validationResults.isEmpty()) {
    renderLogin(res, { username: req.body.username, errors: validationResults.errors.map(error => error.msg) });
    return;
  }
  const user = await usersService.getUserByUsernameAndPassword(req.body.username, req.body.password);
  if (user?.status == usersService.UserStatus.pending) {
    renderLogin(res, { username: req.body.username, errors: ['Your account is waiting for the approval of an administrator'] });
  } else if (user) {
    req.session.loggedin = true;
    req.session.userId = user.id;
    req.session.username = user.username;
    req.session.role = user.role;
    res.redirect('/');
  } else {
    renderLogin(res, { username: req.body.username, errors: ['No user found with the provided credentials'] });
  }
});

exports.logout = asyncHandler(async (req, res, next) => {
  req.session.loggedin = false;
  req.session.username = null;
  req.session.role = null;
  req.session.userId = null;
  req.session.lastCheckinAt = null;
  req.session = null;
  res.redirect('/account/login');
});

exports.editAccount = asyncHandler(async (req, res, next) => {
  const user = await getUserInformationForDisplay(req.session.userId);
  if (user) {
    res.render('account', { title: 'Account', user });
  } else {
    res.redirect('/account/logout');
  }
});

exports.updateAccount = asyncHandler(async (req, res, next) => {
  const user = await getUserInformationForDisplay(req.session.userId);
  const validationResults = validationResult(req);
  if (!validationResults.isEmpty()) {
    res.render('account', {
      title: 'Account',
      user,
      errorsUpdatingAccount: validationResults.errors.map(error => error.msg)
    });
    return;
  }
  try {
    await usersService.updateUser({
      id: req.session.userId,
      username: req.body.username,
      currentPassword: req.body.currentPassword,
      newPassword: req.body.newPassword,
      passwordConfirmation: req.body.passwordConfirmation,
      // Role changing not allowed in this operation
      role: user.role
    });
    req.session.username = req.body.username;
    res.redirect('/account');
  } catch (err) {
    res.render('account', {
      title: 'Account',
      user,
      errorsUpdatingAccount: [err.message]
    });
  }
});

exports.requireAccountEmails = (req, res, next) => {
  if (accountEmailsService.areAccountEmailsEnabled()) {
    next();
  } else {
    res.status(404).render('error', { title: 'Not available', message: 'This requires SMTP to be configured at the system level' });
  }
}

const invalidLink = { title: 'Invalid link', message: 'The link is not valid, it was already used or it expired. Please request a new one' };

exports.updateRecoveryEmail = asyncHandler(async (req, res, next) => {
  const recoveryEmail = (req.body.recoveryEmail || '').trim();
  let recoveryEmailResult, errorsUpdatingRecoveryEmail;
  try {
    await accountEmailsService.requestRecoveryEmail(req.session.userId, req.body.recoveryCurrentPassword, recoveryEmail);
    recoveryEmailResult = recoveryEmail ? `Open the link we sent to ${recoveryEmail} to start using it as your recovery email`
      : 'Your account has no recovery email now';
  } catch (err) {
    errorsUpdatingRecoveryEmail = [err.message];
  }
  res.render('account', {
    title: 'Account',
    user: await getUserInformationForDisplay(req.session.userId),
    recoveryEmailResult,
    errorsUpdatingRecoveryEmail,
  });
});

// The links only show a form, since some email clients open them to preview or scan them
exports.startConfirmingRecoveryEmail = asyncHandler(async (req, res, next) => {
  res.render('account_confirm_email', { title: 'Confirm Email', text: 'Do you want to use this email to recover your account?' });
});

exports.confirmRecoveryEmail = asyncHandler(async (req, res, next) => {
  if (await accountEmailsService.confirmRecoveryEmail(req.params.token)) {
    res.redirect('/account');
  } else {
    res.render('error', invalidLink);
  }
});

exports.startForgotPassword = asyncHandler(async (req, res, next) => {
  res.render('account_forgot_password', { title: 'Forgot Password' });
});

exports.forgotPassword = asyncHandler(async (req, res, next) => {
  // It doesn't wait, since a slower response would reveal that the user exists
  accountEmailsService.requestPasswordReset(req.body.username || '')
    .catch(err => logger.error(`Error sending the link to reset a password: ${err.message}`));
  res.render('account_forgot_password', { title: 'Forgot Password', isRequested: true });
});

exports.startResetPassword = asyncHandler(async (req, res, next) => {
  if (await accountEmailsService.isPasswordResetTokenValid(req.params.token)) {
    res.render('account_reset_password', { title: 'New Password' });
  } else {
    res.render('error', invalidLink);
  }
});

exports.resetPassword = asyncHandler(async (req, res, next) => {
  const validationResults = validationResult(req);
  if (!validationResults.isEmpty()) {
    res.render('account_reset_password', { title: 'New Password', errors: validationResults.errors.map(error => error.msg) });
    return;
  }
  try {
    if (await accountEmailsService.resetPassword(req.params.token, req.body.newPassword, req.body.passwordConfirmation)) {
      renderLogin(res, { message: 'Your password was changed, you can log in now' });
    } else {
      res.render('error', invalidLink);
    }
  } catch (err) {
    res.render('account_reset_password', { title: 'New Password', errors: [err.message] });
  }
});

exports.requireRegistration = (req, res, next) => {
  if (registrationService.isRegistrationEnabled()) {
    next();
  } else {
    res.status(404).render('error', { title: 'Not available', message: 'Accounts are created by the administrators' });
  }
}

exports.startRegistration = asyncHandler(async (req, res, next) => {
  res.render('account_register', { title: 'Create Account' });
});

exports.register = asyncHandler(async (req, res, next) => {
  const { username, password, passwordConfirmation } = req.body;
  const email = (req.body.email || '').trim();
  const showErrors = (errors) => res.render('account_register', { title: 'Create Account', username, email, errors });
  const validationResults = validationResult(req);
  if (!validationResults.isEmpty()) {
    showErrors(validationResults.errors.map(error => error.msg));
    return;
  }
  try {
    await registrationService.requestRegistration({ username, email, password, passwordConfirmation });
    res.render('account_register', { title: 'Create Account', message: `Open the link we sent to ${email} to confirm your email` });
  } catch (err) {
    showErrors([err.message]);
  }
});

exports.startConfirmingRegistration = asyncHandler(async (req, res, next) => {
  res.render('account_confirm_email', { title: 'Confirm Email', text: 'Do you want to create an account with this email?' });
});

exports.confirmRegistration = asyncHandler(async (req, res, next) => {
  try {
    if (await registrationService.confirmRegistration(req.params.token)) {
      res.render('account_register', { title: 'Create Account',
        message: "Your email is confirmed. We'll let you know by email when an administrator approves your account" });
    } else {
      res.render('error', invalidLink);
    }
  } catch (err) {
    res.render('error', { title: 'Create Account', message: `${err.message}. Please create your account again` });
  }
});

exports.updateCheckinDestinations = asyncHandler(async (req, res, next) => {
  const checkinDestinations = parseDestinations(req);
  try {
    await usersService.updateUserCheckinDestinations(req.session.userId, checkinDestinations);
  } catch (err) {
    res.render('account', {
      title: 'Account',
      user: await getUserInformationForDisplay(req.session.userId),
      errorsUpdatingCheckinDestinations: [err.message]
    });
    return;
  }
  res.redirect('/account');
});

exports.updateSettings = asyncHandler(async (req, res, next) => {
  const settings = parseSettings(req);
  try {
    await usersService.updateUserSettings(req.session.userId, settings);
  } catch (err) {
    res.render('account', {
      title: 'Account',
      user: await getUserInformationForDisplay(req.session.userId),
      errorsUpdatingSettings: [err.message]
    });
    return;
  }
  res.redirect('/account');
});

exports.sendTestEmail = asyncHandler(async (req, res, next) => {
  sendTestMessageCommonHandler(req, res, async (user) => {
    await deliveryService.sendMessageByEmail(user.settings.smtp || systemSettings.smtp,
      {
        recipients: req.body.testEmailRecipients,
        subject: "Gone Man's Switch - Test Email"
      }, "Hello,\n\nIt looks like your SMTP configuration is correct!\n\nCheers");
    await usersService.updateUserCheckinFailure(user.id, false);
    return `Email test message sent succesfully using ${user.settings.smtp?
      'account-level': 'environment-variable'} SMTP settings`;
  });
});

exports.sendTestSMSMessage = asyncHandler(async (req, res, next) => {
  sendTestMessageCommonHandler(req, res, async (user) => {
    await deliveryService.sendMessageBySMS(user.settings.sms,
      {
        serviceProvider: req.body.testSMSServiceProvider,
        phoneNumbers: req.body.testSMSPhoneNumbers
      }, "Hello,\n\nIt looks like your SMS configuration is correct!\n\nCheers,\nGone Man's Switch");
    await usersService.updateUserCheckinFailure(user.id, false);
    return "SMS test message sent succesfully";
  });
});

exports.sendTestTelegramMessage = asyncHandler(async (req, res, next) => {
  sendTestMessageCommonHandler(req, res, async (user) => {
    await deliveryService.sendMessageByTelegram(user.settings.telegram,
      {
        chatIds: req.body.testTelegramChatIds
      }, "Hello,\n\nIt looks like your Telegram configuration is correct!\n\nCheers,\nGone Man's Switch");
    await usersService.updateUserCheckinFailure(user.id, false);
    return "Telegram test message sent succesfully";
  });
});

exports.sendTestWebhook = asyncHandler(async (req, res, next) => {
  sendTestMessageCommonHandler(req, res, async () => {
    await deliveryService.sendMessageByWebhook({
      url: req.body.testWebhookUrl,
      method: req.body.testWebhookMethod,
      headers: req.body.testWebhookHeaders,
      body: req.body.testWebhookBody,
    }, "Hello,\n\nIt looks like your webhook is correct!\n\nCheers,\nGone Man's Switch");
    return "Test webhook called succesfully";
  });
});

const sendTestMessageCommonHandler = async (req, res, senderFunction) => {
  const user = await getUserInformationForDisplay(req.session.userId);
  const validationResults = validationResult(req);
  if (!validationResults.isEmpty()) {
    res.render('account', {
      title: 'Account',
      user,
      errorSendingTestMessage: validationResults.errors.map(error => error.msg)
    });
    return;
  }
  let errorSendingTestMessage, testMessageResult;
  try {
    testMessageResult = await senderFunction(user);
  } catch (err) {
    logger.error(`Error sending test message: ${err.message}`);
    errorSendingTestMessage = [err.message];
  }
  res.render('account', {
    title: 'Account',
    user,
    testMessageResult,
    errorSendingTestMessage,
  });
}

const getUserInformationForDisplay = async (id) => {
  const user = await usersService.getUser(id);
  if (user) {
    const flattenedDestinationFields = flatDestinations(user.checkinDestinations);
    const flattenedSettingsFields = flatSettings(user.settings);
    return {
      ...user,
      ...flattenedDestinationFields,
      ...flattenedSettingsFields,
      isRecoveryEmailEnabled: accountEmailsService.areAccountEmailsEnabled(),
    };
  }
  return undefined;
}

const flatDestinations = (destinations) => {
  const flattenedDestinationFields = {
    hasEmailDestination: !!destinations.email,
    hasSMSDestination: !!destinations.sms,
    hasTelegramDestination: !!destinations.telegram,
  };
  if (destinations.email) {
    flattenedDestinationFields.emailRecipients = destinations.email.recipients;
  }
  if (destinations.sms) {
    flattenedDestinationFields.smsServiceProvider = destinations.sms.serviceProvider;
    flattenedDestinationFields.smsPhoneNumbers = destinations.sms.phoneNumbers;
  }
  if (destinations.telegram) {
    flattenedDestinationFields.telegramChatIds = destinations.telegram.chatIds;
  }
  return flattenedDestinationFields;
}

const flatSettings = (settings) => {
  const flattenedSettingsFields = {
    hasSMTPPassword: false,
    hasTwilioAuthToken: false,
    hasTelegramBotToken: false,
  };
  if (settings.smtp) {
    flattenedSettingsFields.smtpHost = settings.smtp.host;
    flattenedSettingsFields.smtpPort = settings.smtp.port;
    flattenedSettingsFields.smtpSecure = settings.smtp.secure;
    flattenedSettingsFields.smtpFrom = settings.smtp.from;
    flattenedSettingsFields.smtpUsername = settings.smtp.username;
    flattenedSettingsFields.hasSMTPPassword = !!settings.smtp.password;
    flattenedSettingsFields.smtpAuthMechanism = settings.smtp.authMechanism;
    flattenedSettingsFields.smtpOAuthClientId = settings.smtp.oauth?.clientId;
    flattenedSettingsFields.hasSMTPOAuthClientSecret = !!settings.smtp.oauth?.clientSecret;
    flattenedSettingsFields.hasSMTPOAuthRefreshToken = !!settings.smtp.oauth?.refreshToken;
  }
  if (settings.sms && settings.sms.twilio) {
    flattenedSettingsFields.twilioAccountSid = settings.sms.twilio.accountSid;
    flattenedSettingsFields.hasTwilioAuthToken = !!settings.sms.twilio.authToken;
    flattenedSettingsFields.twilioFrom = settings.sms.twilio.from;
  }
  if (settings.telegram) {
    flattenedSettingsFields.hasTelegramBotToken = !!settings.telegram.botToken;
  }
  return flattenedSettingsFields;
}

const parseDestinations = (req) => {
  const destinations = {};
  if (req.body.emailRecipients) {
    destinations.email = {
      recipients: req.body.emailRecipients
    };
  }
  if (req.body.smsPhoneNumbers) {
    destinations.sms = {
      serviceProvider: req.body.smsServiceProvider,
      phoneNumbers: req.body.smsPhoneNumbers,
    };
  }
  if (req.body.telegramChatIds) {
    destinations.telegram = {
      chatIds: req.body.telegramChatIds,
    };
  }
  return destinations;
}

const parseSettings = (req) => {
  const settings = {};
  if (req.body.smtpHost) {
    settings.smtp = {
      host: req.body.smtpHost,
      port: Number(req.body.smtpPort),
      secure: !!req.body.smtpSecure && req.body.smtpSecure == 'on',
      from: req.body.smtpFrom,
      username: req.body.smtpUsername,
      password: req.body.smtpPassword,
      authMechanism: req.body.smtpAuthMechanism,
    };
    if (req.body.smtpOAuthClientId) {
      settings.smtp.oauth = {
        clientId: req.body.smtpOAuthClientId,
        clientSecret: req.body.smtpOAuthClientSecret,
        refreshToken: req.body.smtpOAuthRefreshToken,
      };
    }
  }
  if (req.body.twilioAccountSid) {
    settings.sms = settings.sms || {};
    settings.sms.twilio = {
      accountSid: req.body.twilioAccountSid,
      authToken: req.body.twilioAuthToken,
      from: req.body.twilioFrom,
    };
  }
  if (req.body.telegramBotToken) {
    settings.telegram = {
      botToken: req.body.telegramBotToken,
    };
  }
  return settings;
}

exports.loginInputValidations = [
  body('username', "Username field is mandatory").notEmpty(),
  body('password', 'Password field is mandatory').notEmpty(),
];

exports.accountInputValidations = [
  body('username', "Username field is mandatory").notEmpty(),
];

exports.sendTestEmailInputValidations = [
  body('testEmailRecipients', "Email recipients are needed to send test email").notEmpty(),
];

exports.sendTestSMSMessageInputValidations = [
  body('testSMSServiceProvider', "SMS service provider is needed to send test SMS message").notEmpty(),
  body('testSMSPhoneNumbers', "Phone numbers are needed to send test SMS message").notEmpty(),
];

exports.sendTestWebhookInputValidations = [
  body('testWebhookUrl', "URL is needed to call the test webhook").notEmpty(),
];

exports.sendTestTelegramMessageInputValidations = [
  body('testTelegramChatIds', "Chat ids are needed to send test Telegram message").notEmpty(),
];

exports.resetPasswordInputValidations = [
  body('newPassword', "New Password field is mandatory").notEmpty(),
];

exports.registrationInputValidations = [
  body('username', "Username must have up to 50 characters: letters, numbers, dots, hyphens, underscores or @").matches(/^[\p{L}\p{N}._@-]{1,50}$/u),
  body('email', "Email field is mandatory").notEmpty(),
  body('password', "Password field is mandatory").notEmpty(),
];
