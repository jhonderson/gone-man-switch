const systemSettings = require('../services/system').getSystemSettings();

const getHost = (url) => URL.canParse(url) ? new URL(url).host : undefined;

/**
 * Browsers send these headers and other sites can't change them. Sec-Fetch-Site is only
 * sent with HTTPS (or localhost), and requests that don't come from a browser have neither of them
 */
const isSameOrigin = (req) => {
  const fetchSite = req.get('sec-fetch-site');
  if (fetchSite) {
    return ['same-origin', 'none'].includes(fetchSite);
  }
  const origin = req.get('origin');
  if (!origin) {
    return true;
  }
  // Reverse proxies may change the Host header
  const allowedHosts = [req.get('host'), req.get('x-forwarded-host'), getHost(systemSettings.checkin.serverUrl)];
  return !!getHost(origin) && allowedHosts.includes(getHost(origin));
}

/**
 * Prevents other sites from submitting forms on behalf of a logged-in user
 */
const requireSameOrigin = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || isSameOrigin(req)) {
    next();
  } else {
    res.status(403).render('error', { title: 'Forbidden', message: "This request came from another site. If that's not the case, set the SERVER_URL environment variable to the address you use to open this page" });
  }
}

module.exports = {
  requireSameOrigin
}
