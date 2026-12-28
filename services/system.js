
/**
 * @returns All system settings except the following environment variables:
 * NODE_ENV, PORT, SSL_KEY, SSL_CERT, SSL_KEY_PASSPHRASE, LOG_LEVEL
 * Why? Those settings will most likely always come from environment variables.
 * Everything else should be provided by this service component, so that it may come
 * from a different source later one (i.e database or config file)
 *
 * Warning: This returns sensitive content, be careful when sending this to logs or user interface
 */
const getSystemSettings = () => {
  return {
    smtp: {
      host: process.env.SMTP_HOST,
      port: process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : undefined,
      secure: process.env.SMTP_SECURE == 'true',
      from: process.env.SMTP_FROM,
      username: process.env.SMTP_USERNAME,
      authMechanism: process.env.SMTP_AUTH_MECHANISM,
      password: process.env.SMTP_PASSWORD,
      oauth: {
        clientId: process.env.SMTP_OAUTH_CLIENT_ID,
        clientSecret: process.env.SMTP_OAUTH_CLIENT_SECRET,
        refreshToken: process.env.SMTP_OAUTH_REFRESH_TOKEN,
      },
    },
    sqlite: {
      path: process.env.SQLITE_DB_PATH || "/app/data/gonemanswitch.db"
    },
    checkin: {
      serverUrl: (process.env.SERVER_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, ""),
      checkinNotificationsJobCron: process.env.CHECKIN_NOTIFICATIONS_JOB_CRON || '0 17 * * *',
      messagesJobCron: process.env.MESSAGES_JOB_CRON || '0 18 * * *',
      email: {
        subject: "Gone Man's Switch - Check-in Notification",
        bodyFormat: "Hello,\n\nCould you please confirm you are still available using the following link?: %s\n\nThanks,\nGone Man's Switch",
        reminderSubject: "Gone Man's Switch - Reminder: Please Check In",
        reminderBodyFormat: "Hello,\n\nYou haven't responded to your check-in notification yet, and your next message will be delivered in %s.\n\nIf you are still available, please confirm it using the following link: %s\n\nThanks,\nGone Man's Switch",
      }
    },
    registration: {
      enabled: process.env.SELF_REGISTRATION_ENABLED == 'true',
    },
    accountEmails: {
      confirmRegistration: {
        subject: "Gone Man's Switch - Confirm Your Email",
        bodyFormat: "Hello,\n\nSomeone used this email to create an account. If it was you, please use the following link to confirm it: %s\n\nThe link can be used for one hour. If it wasn't you, you can ignore this email.\n\nThanks,\nGone Man's Switch",
      },
      approvalNeeded: {
        subject: "Gone Man's Switch - New Account Waiting for Approval",
        bodyFormat: "Hello,\n\nSomeone created an account and needs your approval to use it:\n\n - Username: %s\n - Email: %s\n\nYou can approve or delete it here: %s\n\nThanks,\nGone Man's Switch",
      },
      approved: {
        subject: "Gone Man's Switch - Your Account Is Ready",
        bodyFormat: "Hello,\n\nYour account \"%s\" was approved. You can log in here: %s\n\nThanks,\nGone Man's Switch",
      },
      confirmRecoveryEmail: {
        subject: "Gone Man's Switch - Confirm Your Recovery Email",
        bodyFormat: "Hello,\n\nPlease use the following link to confirm that you want to use this email to recover your account: %s\n\nThe link can be used for one hour. If you didn't request this you can ignore this email.\n\nThanks,\nGone Man's Switch",
      },
      passwordReset: {
        subject: "Gone Man's Switch - Choose a New Password",
        bodyFormat: "Hello,\n\nSomeone asked to change the password of your account \"%s\". If it was you, please use the following link to choose a new one: %s\n\nThe link can be used once, for one hour. If you didn't request this you can ignore this email, your password has not changed.\n\nThanks,\nGone Man's Switch",
      },
    },
    message: {
      maxAttachmentSizeInMB: 20,
      encryptionPassword: process.env.MESSAGE_ENCRYPTION_PASSWORD,
      customEncryptionBodyFormat: 'Hello,\n\nYou received an important encrypted message from someone you know, please decrypt it using the link provided below. You will be asked for a password to decrypt the message, please use the password hint below to guess the password:\n\n - Link: %s\n - Encryption Password Hint: "%s"\n\nRegards',
    },
    webhook: {
      // Empty means that any host is allowed
      allowedHosts: (process.env.WEBHOOK_ALLOWED_HOSTS || '').split(',')
        .map(host => host.trim().toLowerCase()).filter(Boolean),
    },
    cookieSession: {
      secret: process.env.COOKIE_SESSION_SECRET || 'default-gonemanswitch-session-cookie-secret',
      maxAgeDays: process.env.COOKIE_SESSION_MAX_AGE_DAYS ? Number(process.env.COOKIE_SESSION_MAX_AGE_DAYS) : 2,
    },
    defaultUser: {
      username: 'admin',
      password: process.env.DEFAULT_ADMIN_USER_PASSWORD || 'password',
    }
  };
}

module.exports = {
  getSystemSettings,
}
