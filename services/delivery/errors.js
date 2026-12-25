/**
 * Error thrown when a message could not be delivered to some (or all) of its recipients.
 * - failedRecipients: recipients that didn't receive the message, so that only they are retried
 * - isPartial: true if at least one other recipient did receive it
 */
class DeliveryError extends Error {
  constructor(message, { failedRecipients, isPartial }) {
    super(message);
    this.name = 'DeliveryError';
    this.failedRecipients = failedRecipients;
    this.isPartial = isPartial;
  }
}

module.exports = {
  DeliveryError,
}
