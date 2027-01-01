const cookieSession = require('cookie-session');
const { getOrCreateSecret } = require('../db/sqlite');
const systemSettings = require('../services/system').getSystemSettings();

let sessionMiddleware;

/**
 * Created with the first request, because the secret may be in the database
 */
const session = async (req, res, next) => {
  sessionMiddleware ||= cookieSession({
    name: 'gonemanswitch-session',
    keys: [systemSettings.cookieSession.secret || await getOrCreateSecret('cookie-session')],
    httpOnly: true,
    sameSite: 'lax',
    maxAge: systemSettings.cookieSession.maxAgeDays * 24 * 60 * 60 * 1000
  });
  sessionMiddleware(req, res, next);
}

module.exports = {
  session
}
