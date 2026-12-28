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
  const usersNeedingReminder = await checkinService.getUsersNeedingReminder();
  for (const user of [...usersNeedingCheckin, ...usersNeedingReminder]) {
    await sendMessageCheckinNotification(user);
  }
  logger.debug('[checkin-notifications] done');
}

/**
 * pendingNotificationId and daysUntilDelivery: only when reminding the user of a notification
 * that was already sent
 */
const sendMessageCheckinNotification = async ({ id, pendingNotificationId, daysUntilDelivery }) => {
  const { settings: userSettings, checkinDestinations: destinations } = await usersService.getUser(id);
  const checkinNotificationId = pendingNotificationId || await checkinService.createCheckinNotificationForUser(id);
  const { subject, bodyFormat, reminderSubject, reminderBodyFormat } = systemSettings.checkin.email;
  const notificationFormat = pendingNotificationId
    ? util.format(reminderBodyFormat, daysUntilDelivery == 1 ? 'one day' : `${daysUntilDelivery} days`, '%s') : bodyFormat;
  const notificationContent = util.format(notificationFormat, buildCheckinUrl(checkinNotificationId));

  const record = (channel, error) => historyService.recordDelivery({
    userId: id, type: historyService.HistoryType.checkin, channel, destination: destinations[channel], error
  });

  let notificationDelivered = false;
  if (destinations.email) {
    try {
      await deliveryService.sendMessageByEmail(userSettings.smtp || systemSettings.smtp, {
          ...destinations.email,
          subject: pendingNotificationId ? reminderSubject : subject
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
    const htmlFormattedNotificationContent = util.format(notificationFormat,
      formatLinkUsingHTML(buildCheckinUrl(checkinNotificationId)));
    try {
      await deliveryService.sendMessageByTelegram(userSettings.telegram, {
          ...destinations.telegram,
          parseMode: 'HTML'
        }, htmlFormattedNotificationContent);
      notificationDelivered = true;
      await record('telegram');
    } catch(err) {
      logger.error(`Error delivering check-in notification by Telegram: ${err.message}`);
      await record('telegram', err);
    }
  }

  if (!notificationDelivered) {
    logger.error(`Check-in notification for message with id ${id} could not be delivered`);
    if (!pendingNotificationId) {
      await checkinService.deleteCheckinNotification(checkinNotificationId);
    }
  } else {
    if (pendingNotificationId) {
      await checkinService.markCheckinNotificationAsReminded(pendingNotificationId);
    }
    logger.info(`Notification sent succesfully for user with id ${id}`);
  }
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
