const { sendCheckinNotifications } = require("./send-checkin-notifications");
const { sendMessages } = require("./send-messages");
const { initializeDatabaseData } = require("./initialize-db-data");
const { Cron } = require('croner');

const logger = require('../logger');

const systemSettings = require('../services/system').getSystemSettings();

const recurrentJobs = [
    {
        interval: systemSettings.checkin.checkinNotificationsJobCron,
        jobFunc: sendCheckinNotifications,
        jobInstance: null,
    },
    {
        interval: systemSettings.checkin.messagesJobCron,
        jobFunc: sendMessages,
        jobInstance: null,
    }
];

const initBackgroundJobs = async function () {
    for (const job of recurrentJobs) {
        job.jobInstance = new Cron(job.interval, {
            // Allow steps with a starting value, i.e "5/10 * * * *"
            sloppyRanges: true,
            catch: (err) => logger.error(`Error running job ${job.jobFunc.name}: ${err.message}`),
        }, job.jobFunc);
    }
    initializeDatabaseData();
};

module.exports = {
    initBackgroundJobs
};
