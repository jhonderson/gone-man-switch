const asyncHandler = require("express-async-handler");
const historyService = require('../services/history');

exports.listHistory = asyncHandler(async (req, res, next) => {
  const history = await historyService.getHistoryByUserId(req.session.userId);
  res.render('history', { title: 'History', history });
});

exports.clearHistory = asyncHandler(async (req, res, next) => {
  await historyService.clearHistoryByUserId(req.session.userId);
  res.redirect('/history');
});
