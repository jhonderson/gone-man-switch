const systemSettings = require('../system').getSystemSettings();

const supportedMethods = ['POST', 'PUT', 'GET'];
const timeoutMs = 30 * 1000;
const contentPlaceholder = '{{content}}';
const defaultBody = `{"content": "${contentPlaceholder}"}`;

/**
 * Parses headers written one per line, i.e "Authorization: Bearer abc"
 */
const parseHeaders = (headersText) => {
  const headers = new Headers();
  for (const line of (headersText || '').split(/\r?\n/).filter(line => line.trim())) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex < 1) {
      throw new Error('Invalid webhook headers, use one "Name: value" per line');
    }
    try {
      headers.set(line.slice(0, separatorIndex).trim(), line.slice(separatorIndex + 1).trim());
    } catch (err) {
      // Don't include the header in the error since it may contain secrets
      throw new Error('Invalid webhook headers, there is a name or value with characters that are not allowed');
    }
  }
  return headers;
}

const validateWebhook = ({ url, method, headers }) => {
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch (err) {
    throw new Error('Invalid webhook URL');
  }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error('Invalid webhook URL, it should start with http:// or https://');
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('Invalid webhook URL, use an Authorization header instead of credentials in the URL');
  }
  const { allowedHosts } = systemSettings.webhook;
  if (allowedHosts.length && !allowedHosts.includes(parsedUrl.hostname.toLowerCase())) {
    throw new Error(`Webhook host is not allowed by the system administrator: ${parsedUrl.hostname}`);
  }
  if (!supportedMethods.includes(method)) {
    throw new Error(`Webhook method is not supported: ${method}`);
  }
  parseHeaders(headers);
}

const buildBody = (template, contentType, content) => {
  // Inside a JSON body the content needs to be escaped (quotes, new lines, etc)
  const value = contentType.includes('json') ? JSON.stringify(content).slice(1, -1) : content;
  return (template || defaultBody).replaceAll(contentPlaceholder, () => value);
}

const callWebhook = async (webhook, content) => {
  validateWebhook(webhook);
  const { url, method, headers: headersText, body } = webhook;
  const headers = parseHeaders(headersText);
  const options = {
    method,
    headers,
    // A redirect could lead to a host that is not allowed
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (method != 'GET') {
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    options.body = buildBody(body, headers.get('content-type'), content);
  }
  let res;
  try {
    res = await fetch(url, options);
  } catch (err) {
    throw new Error(`Webhook request failed: ${err.cause?.code || err.message}`);
  }
  await res.body?.cancel();
  if (!res.ok) {
    throw new Error(`Webhook responded with status ${res.status}`);
  }
}

module.exports = {
  callWebhook,
  validateWebhook,
}
