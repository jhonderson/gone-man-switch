var express = require('express');
var router = express.Router();
const multer = require('multer');

const messagesController = require("../controllers/messages");
const authMiddleware = require('../middlewares/auth');
const { requireMessageOwner } = require('../middlewares/messages');

const upload = multer({
  storage: messagesController.multerAttachmentFileStorage,
  // Browsers send the file name in UTF-8
  defParamCharset: 'utf8',
});

router.get('/new', [authMiddleware.requireLoggedIn], messagesController.newMessage);
router.post('/new', [authMiddleware.requireLoggedIn, upload.single('emailAttachment'),
                    ...messagesController.messageCreationInputValidations], messagesController.createMessage);

router.get('/decrypt', messagesController.initMessageDecryption);
// Links sent by previous versions
router.get('/decrypt/:encryptionPayload', messagesController.initMessageDecryption);
router.post('/decrypt', messagesController.messageDecryptionInputValidations, messagesController.decryptMessage);

router.get('/:messageId', [authMiddleware.requireLoggedIn, requireMessageOwner], messagesController.viewMessage);
router.get('/:messageId/attachment/download', [authMiddleware.requireLoggedIn, requireMessageOwner], messagesController.downloadAttachment);

router.get('/:messageId/delete', [authMiddleware.requireLoggedIn, requireMessageOwner], messagesController.confirmMessageDeletion);
router.post('/:messageId/delete', [authMiddleware.requireLoggedIn, requireMessageOwner], messagesController.deleteMessage);

router.get('/:messageId/edit', [authMiddleware.requireLoggedIn, requireMessageOwner], messagesController.editMessage);
router.post('/:messageId/edit', [authMiddleware.requireLoggedIn, requireMessageOwner, upload.single('emailAttachment'),
                    ...messagesController.messageUpdateInputValidations], messagesController.updateMessage);

module.exports = router;
