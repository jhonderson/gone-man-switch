const util = require('util');
const logger = require('../logger');

const checkinService = require("../services/checkin");
const usersService = require("../services/users");
const historyService = require("../services/history");
const deliveryService = require("../services/delivery/delivery");
const systemSettings = require('../services/system').getSystemSettings();

const sendCheckinNotifications = async () => {
  logger.debug('[checkin-notifications] starting...');
  const usersNeedingCheckin = await checkinService.getUsersNeedingCheckin();
  for (const user of usersNeedingCheckin) {
    await sendMessageCheckinNotification(user);
  }
  for (const reminder of await checkinService.getPendingReminders()) {
    await sendReminder(reminder);
  }
  logger.debug('[checkin-notifications] done');
}

const sendMessageCheckinNotification = async ({ id }) => {
  const checkinNotificationId = await checkinService.createCheckinNotificationForUser(id);
  const url = buildCheckinUrl(checkinNotificationId);
  const delivered = await notifyUser(id, systemSettings.checkin.email.subject,
    (formatLink) => util.format(systemSettings.checkin.email.bodyFormat, formatLink(url)));
  if (!delivered) {
    logger.error(`Check-in notification for user with id ${id} could not be delivered`);
    await checkinService.deleteCheckinNotification(checkinNotificationId);
  } else {
    logger.info(`Notification sent succesfully for user with id ${id}`);
  }
}

const sendReminder = async ({ notificationId, userId, daysUntilDelivery }) => {
  const url = buildCheckinUrl(notificationId);
  const remainingTime = daysUntilDelivery < 1 ? 'less than a day'
    : `about ${daysUntilDelivery} day${daysUntilDelivery > 1 ? 's' : ''}`;
  const delivered = await notifyUser(userId, systemSettings.checkin.email.reminderSubject,
    (formatLink) => util.format(systemSettings.checkin.email.reminderBodyFormat, remainingTime, formatLink(url)));
  if (!delivered) {
    // It is sent again the next time the job runs
    logger.error(`Check-in reminder for user with id ${userId} could not be delivered`);
  } else {
    await checkinService.markCheckinNotificationAsReminded(notificationId);
    logger.info(`Reminder sent succesfully for user with id ${userId}`);
  }
}

/**
 * Sends a text to all the check-in destinations of the user. Returns whether at least one received it
 */
const notifyUser = async (id, subject, buildContent) => {
  const { settings: userSettings, checkinDestinations: destinations } = await usersService.getUser(id);
  const notificationContent = buildContent((link) => link);

  const record = (channel, error) => historyService.recordDelivery({
    userId: id, type: historyService.HistoryType.checkin, channel, destination: destinations[channel], error
  });

  let notificationDelivered = false;
  if (destinations.email) {
    try {
      await deliveryService.sendMessageByEmail(userSettings.smtp || systemSettings.smtp, {
          ...destinations.email,
          subject
        }, notificationContent);
      notificationDelivered = true;
      await record('email');
    } catch(err) {
      logger.error(`Error delivering check-in notification by email: ${err.message}`);
      await record('email', err);
    }
  }
  if (destinations.sms) {
    try {
      await deliveryService.sendMessageBySMS(userSettings.sms, destinations.sms, notificationContent);
      notificationDelivered = true;
      await record('sms');
    } catch(err) {
      logger.error(`Error delivering check-in notification by SMS: ${err.message}`);
      await record('sms', err);
    }
  }
  if (destinations.telegram) {
    try {
      await deliveryService.sendMessageByTelegram(userSettings.telegram, {
          ...destinations.telegram,
          parseMode: 'HTML'
        }, buildContent(formatLinkUsingHTML));
      notificationDelivered = true;
      await record('telegram');
    } catch(err) {
      logger.error(`Error delivering check-in notification by Telegram: ${err.message}`);
      await record('telegram', err);
    }
  }

  await usersService.updateUserCheckinFailure(id, !notificationDelivered);
  return notificationDelivered;
}

function buildCheckinUrl(checkinNotificationId) {
  return `${systemSettings.checkin.serverUrl}/checkin/${checkinNotificationId}`
}

function formatLinkUsingHTML(link) {
  return `<a href="${link}">${link}</a>`;
}

module.exports = {
  sendCheckinNotifications,
};
