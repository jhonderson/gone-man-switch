const logger = require("../../logger");
const { sendEmail } = require("./emails");
const { sendMessage } = require("./telegram");
const { getSMSServiceProviderClient } = require("./sms");
const { callWebhook } = require("./webhooks");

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
  for (const phoneNumber of phoneNumbers.replace(' ', '').split(',')) {
    await serviceProviderClient.sendText(smsSettings, {
      to: phoneNumber,
      body
    });
  }
}

async function sendMessageByTelegram(telegramSettings, { parseMode, chatIds }, text) {
  if (!telegramSettings) {
    throw new Error("Can't send message by Telegram because Telegram settings are missing");
  }
  // A wrong chat id should not prevent the others from receiving the message,
  // so it fails only if nobody received it
  const errors = [];
  const chatIdList = chatIds.split(',').map(chatId => chatId.trim()).filter(Boolean);
  for (const chatId of chatIdList) {
    try {
      await sendMessage(telegramSettings, {
        chatId,
        text,
        parseMode
      });
    } catch (err) {
      logger.error(`Error sending Telegram message to chat ${chatId}: ${err.message}`);
      errors.push(`${chatId}: ${err.message}`);
    }
  }
  if (errors.length == chatIdList.length) {
    throw new Error(errors.join('; ') || "Can't send message by Telegram because there are no chat ids");
  }
}

async function sendMessageByWebhook(webhook, content) {
  await callWebhook(webhook, content);
}

module.exports = {
  sendMessageByEmail,
  sendMessageBySMS,
  sendMessageByTelegram,
  sendMessageByWebhook,
}
