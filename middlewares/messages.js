const messagesService = require('../services/messages');

/**
 * Users (including admins) can only access their own messages. The response is the same
 * whether the message doesn't exist or belongs to someone else
 */
const requireMessageOwner = async (req, res, next) => {
  if (await messagesService.isMessageOwner(req.params.messageId, req.session.userId)) {
    next();
  } else {
    res.status(404).render('error', { title: 'Message not found', message: `There is no message with id "${req.params.messageId}"` });
  }
}

module.exports = {
  requireMessageOwner
}
