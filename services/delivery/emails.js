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

/**
 * Returns undefined (i.e no authentication) when there is no username or when
 * the authentication mechanism is explicitly set to "None"
 */
const buildAuth = ({ username, authMechanism, password }) => {
  if (!username || (authMechanism || '').toLowerCase() == 'none') {
    return undefined;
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

const sendEmail = async ({ host, port, secure, from, username, authMechanism, password }, { recipients, subject, body, attachments }) => {
  if (!host || !port || !from) {
    throw new Error("Can't send email because some required SMTP settings are missing");
  }
  const transporter = nodemailer.createTransport({
    ...smtpTimeouts,
    host,
    port,
    secure,
    auth: buildAuth({ username, authMechanism, password }),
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
  sendEmail,
}
