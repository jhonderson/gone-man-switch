var nodemailer = require('nodemailer');

// Nodemailer waits for minutes by default, which is longer than what most reverse proxies
// tolerate (i.e 502 errors) when the SMTP server is not reachable
const smtpTimeouts = {
  connectionTimeout: 10 * 1000,
  greetingTimeout: 10 * 1000,
};

const areEmailRecipientsValid = (recipients) => {
  const emails = (recipients || '').replace(/\s/g, '').split(",");
  for (const email of emails) {
    const isEmailValid = String(email)
      .toLowerCase()
      .match(
        /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|.(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/
      );
    if (!isEmailValid) {
      return false;
    }
  }
  return emails.length > 0;
};

const isSMTPConfigured = (smtp) => !!(smtp?.host && smtp.port && smtp.from);

const isOAuth2 = (authMechanism) => (authMechanism || '').toLowerCase() == 'oauth2';

/**
 * Returns undefined (i.e no authentication) when there is no username or when
 * the authentication mechanism is explicitly set to "None"
 */
const buildAuth = ({ username, authMechanism, password, oauth }) => {
  if (!username || (authMechanism || '').toLowerCase() == 'none') {
    return undefined;
  }
  if (isOAuth2(authMechanism)) {
    const { clientId, clientSecret, refreshToken } = oauth || {};
    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error("Can't send email because some required OAuth2 settings are missing (client id, client secret or refresh token)");
    }
    // Nodemailer uses the refresh token to get access tokens from Google
    return {
      type: 'OAuth2',
      user: username,
      clientId,
      clientSecret,
      refreshToken,
    };
  }
  if (!authMechanism || !password) {
    throw new Error("Can't send email because the SMTP password or authentication mechanism is missing");
  }
  return {
    type: authMechanism,
    user: username,
    pass: password,
  };
}

const sendEmail = async (smtp, { recipients, subject, body, attachments }) => {
  if (!isSMTPConfigured(smtp)) {
    throw new Error("Can't send email because some required SMTP settings are missing");
  }
  const { host, port, secure, from, username, authMechanism, password, oauth } = smtp;
  const transporter = nodemailer.createTransport({
    ...smtpTimeouts,
    host,
    port,
    secure,
    auth: buildAuth({ username, authMechanism, password, oauth }),
  });

  var mailOptions = {
    from,
    to: recipients,
    subject,
    text: body,
    attachments
  };

  await transporter.sendMail(mailOptions);
}

module.exports = {
  areEmailRecipientsValid,
  isSMTPConfigured,
  sendEmail,
}
