var express = require('express');
var router = express.Router();

const accountController = require("../controllers/account");
const authMiddleware = require('../middlewares/auth');

router.get("/login", accountController.startLogin);
router.post("/login", accountController.loginInputValidations, accountController.login);
router.get("/logout", [authMiddleware.requireLoggedIn], accountController.logout);

router.get("/register", [accountController.requireRegistration], accountController.startRegistration);
router.post("/register", [accountController.requireRegistration,
  ...accountController.registrationInputValidations], accountController.register);
router.get("/register/confirm/:token", [accountController.requireRegistration], accountController.startConfirmingRegistration);
router.post("/register/confirm/:token", [accountController.requireRegistration], accountController.confirmRegistration);

router.get("/forgotPassword", [accountController.requireAccountEmails], accountController.startForgotPassword);
router.post("/forgotPassword", [accountController.requireAccountEmails], accountController.forgotPassword);
router.get("/resetPassword/:token", [accountController.requireAccountEmails], accountController.startResetPassword);
router.post("/resetPassword/:token", [accountController.requireAccountEmails,
  ...accountController.resetPasswordInputValidations], accountController.resetPassword);
router.post("/recoveryEmail", [authMiddleware.requireLoggedIn, accountController.requireAccountEmails], accountController.updateRecoveryEmail);
router.get("/recoveryEmail/confirm/:token", [accountController.requireAccountEmails], accountController.startConfirmingRecoveryEmail);
router.post("/recoveryEmail/confirm/:token", [accountController.requireAccountEmails], accountController.confirmRecoveryEmail);

router.get("/", [authMiddleware.requireLoggedIn], accountController.editAccount);
router.post("/", [authMiddleware.requireLoggedIn,
  ...accountController.accountInputValidations], accountController.updateAccount);

router.post("/checkinDestinations", [authMiddleware.requireLoggedIn], accountController.updateCheckinDestinations);
router.post("/settings", [authMiddleware.requireLoggedIn], accountController.updateSettings);
router.post("/sendTestEmail", [authMiddleware.requireLoggedIn,
  ...accountController.sendTestEmailInputValidations], accountController.sendTestEmail);
router.post("/sendTestSMSMessage", [authMiddleware.requireLoggedIn,
  ...accountController.sendTestSMSMessageInputValidations], accountController.sendTestSMSMessage);
router.post("/sendTestTelegramMessage", [authMiddleware.requireLoggedIn,
  ...accountController.sendTestTelegramMessageInputValidations], accountController.sendTestTelegramMessage);
router.post("/sendTestWebhook", [authMiddleware.requireLoggedIn,
  ...accountController.sendTestWebhookInputValidations], accountController.sendTestWebhook);

module.exports = router;
