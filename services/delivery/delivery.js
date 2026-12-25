const { sendEmail } = require("./emails");
const { sendMessage } = require("./telegram");
const { getSMSServiceProviderClient } = require("./sms");
const { callWebhook } = require("./webhooks");
const { DeliveryError } = require("./errors");

async function sendMessageByEmail(smtpSettings, { recipients, subject, attachmentName, attachmentContent }, body) {
  if (!smtpSettings) {
    throw new Error("Can't send message by email because SMTP settings are missing");
  }
  const attachments = [];
  if (attachmentContent) {
    attachments.push({
      filename: attachmentName,
      content: attachmentContent
    });
  }
  await sendEmail(smtpSettings, {
    recipients,
    subject,
    body,
    attachments
  });
}

async function sendMessageBySMS(smsSettings, { serviceProvider, phoneNumbers }, body) {
  if (!smsSettings) {
    throw new Error("Can't send message by SMS because SMS settings are missing");
  }
  if (!serviceProvider) {
    throw new Error("Can't send message by SMS because service provider is missing");
  }
  let serviceProviderClient = getSMSServiceProviderClient(serviceProvider);
  await sendToEachRecipient(phoneNumbers, (phoneNumber) => serviceProviderClient.sendText(smsSettings, {
    to: phoneNumber,
    body
  }));
}

async function sendMessageByTelegram(telegramSettings, { parseMode, chatIds }, text) {
  if (!telegramSettings) {
    throw new Error("Can't send message by Telegram because Telegram settings are missing");
  }
  await sendToEachRecipient(chatIds, (chatId) => sendMessage(telegramSettings, {
    chatId,
    text,
    parseMode
  }));
}

async function sendMessageByWebhook(webhook, content) {
  await callWebhook(webhook, content);
}

/**
 * Sends to every recipient of a comma-separated list, even if some of them fail,
 * and throws a DeliveryError at the end if there were failures
 */
async function sendToEachRecipient(commaSeparatedRecipients, send) {
  const recipients = commaSeparatedRecipients.split(',').map(recipient => recipient.trim()).filter(Boolean);
  if (!recipients.length) {
    throw new Error("Can't send message because there are no recipients");
  }
  const failedRecipients = [];
  const errorMessages = [];
  for (const recipient of recipients) {
    try {
      await send(recipient);
    } catch (err) {
      failedRecipients.push(recipient);
      errorMessages.push(`${recipient}: ${err.message}`);
    }
  }
  if (failedRecipients.length) {
    throw new DeliveryError(errorMessages.join('; '),
      { failedRecipients, isPartial: failedRecipients.length < recipients.length });
  }
}

module.exports = {
  sendMessageByEmail,
  sendMessageBySMS,
  sendMessageByTelegram,
  sendMessageByWebhook,
}
