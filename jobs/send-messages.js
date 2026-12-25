const util = require('util');
const logger = require('../logger');

const messagesService = require("../services/messages");
const checkinService = require("../services/checkin");
const deliveryService = require("../services/delivery/delivery");
const usersService = require("../services/users");
const historyService = require("../services/history");
const systemSettings = require('../services/system').getSystemSettings();

const sendMessages = async () => {
  logger.debug('[send-messages] starting...');
  const messagesReadyToBeSent = await messagesService.getMessagesReadyToBeDelivered();
  const usersById = {};
  for (const message of messagesReadyToBeSent) {
    let user;
    if (message.userId in usersById) {
      user = usersById[message.userId];
    } else { 
      user = await usersService.getUser(message.userId);
      usersById[message.userId] = user;
    }
    await sendMessage(message, user);
  }
  // If a user has no more messages, delete its notifications
  await checkinService.deleteOrphanCheckinNotifications();
  logger.debug('[send-messages] done');
}

const sendMessage = async (message, { settings: userSettings }) => {
  const { id, userId, destinations } = message;
  const record = (channel, error) => historyService.recordDelivery({
    userId, type: historyService.HistoryType.message, channel, destination: destinations[channel], error
  });
  const { content, telegramContent, telegramParseMode } = extractMessageContent(message);
  if (!content) {
    logger.error(`Message with id ${id} won't be delivered because it has an empty body`);
    return;
  }
  if (!destinations || !Object.keys(destinations).length) {
    logger.error(`Message with id ${id} won't be delivered because it has no destinations`);
    return;
  }
  const deliveries = {
    email: () => deliveryService.sendMessageByEmail(userSettings.smtp || systemSettings.smtp,
      destinations.email, content),
    sms: () => deliveryService.sendMessageBySMS(userSettings.sms, destinations.sms, content),
    telegram: () => deliveryService.sendMessageByTelegram(userSettings.telegram, {
      ...destinations.telegram,
      parseMode: telegramParseMode
    }, telegramContent),
  };

  // Destinations that still have to receive the message
  const pendingDestinations = {};
  let anyRecipientReached = false;
  for (const [channel, deliver] of Object.entries(deliveries)) {
    if (!destinations[channel]) {
      continue;
    }
    try {
      await deliver();
      anyRecipientReached = true;
      await record(channel);
    } catch(err) {
      logger.error(`Error delivering message with id ${id} by ${channel}: ${err.message}`);
      await record(channel, err);
      anyRecipientReached ||= !!err.isPartial;
      pendingDestinations[channel] = err.isPartial
        ? withRecipients(channel, destinations[channel], err.failedRecipients)
        : destinations[channel];
    }
  }

  if (!Object.keys(pendingDestinations).length) {
    await messagesService.deleteMessage(id);
    logger.info(`Message with id ${id} sent succesfully and deleted`);
  } else if (anyRecipientReached) {
    // Keep only what is missing, so that the next run doesn't send it twice to anyone
    await messagesService.updatePendingDestinations(id, pendingDestinations);
    logger.error(`Message with id ${id} was partially delivered, pending destinations (${
      Object.keys(pendingDestinations).join(', ')}) will be retried in the next run`);
  } else {
    logger.error(`Message with id ${id} could not be delivered, it will be retried in the next run`);
  }
}

const recipientsFieldByChannel = {
  email: 'recipients',
  sms: 'phoneNumbers',
  telegram: 'chatIds',
};

const withRecipients = (channel, destination, recipients) => {
  return { ...destination, [recipientsFieldByChannel[channel]]: recipients.join(', ') };
}

const extractMessageContent = (message) => {
  if (message.encryption == messagesService.MessageContentEncryption.encrypted_custom_encryption_password) {
    const decryptionUrl = buildMessageBodyDecryptionUrl(message.encryptionPayload);
    return {
      content: util.format(systemSettings.message.customEncryptionBodyFormat,
        decryptionUrl, message.customEncryptionPasswordHint),
      telegramContent: util.format(systemSettings.message.customEncryptionBodyFormat,
        formatLinkUsingHTML(decryptionUrl), message.customEncryptionPasswordHint),
      telegramParseMode: 'HTML'
    };
  } else {
    return {
      content: message.content,
      telegramContent: message.content,
      telegramParseMode: message.destinations?.telegram?.parseMode
    };
  }
}

function buildMessageBodyDecryptionUrl(encryptionPayload) {
  return `${systemSettings.checkin.serverUrl}/messages/decrypt/${encryptionPayload}`
}

function formatLinkUsingHTML(link) {
  return `<a href="${link}">${link}</a>`;
}

module.exports = {
  sendMessages,
};
