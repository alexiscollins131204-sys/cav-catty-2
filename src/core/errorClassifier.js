const { FATAL_CLOSE_CODES } = require('../config/constants');

const ERROR_TYPES = {
  AUTH_INVALID: 'AUTH_INVALID',
  INTENT_DISALLOWED: 'INTENT_DISALLOWED',
  FORBIDDEN: 'FORBIDDEN',
  RATE_LIMITED: 'RATE_LIMITED',
  TRANSIENT_NETWORK: 'TRANSIENT_NETWORK',
  DATABASE_TRANSIENT: 'DATABASE_TRANSIENT',
  FATAL_CONFIG: 'FATAL_CONFIG',
  UNKNOWN: 'UNKNOWN'
};

function classifyError(error) {
  if (!error) {
    return { type: ERROR_TYPES.UNKNOWN, retryable: false, isFatalAuth: false };
  }

  if (error.isFatalConfig) {
    return { type: ERROR_TYPES.FATAL_CONFIG, retryable: false, isFatalAuth: false };
  }

  const msg = String(error.message || '');
  const code = error.code;
  const status = error.status;

  if (
    code === 4014 ||
    /disallowed intents/i.test(msg)
  ) {
    return {
      type: ERROR_TYPES.INTENT_DISALLOWED,
      retryable: false,
      isFatalAuth: true,
      action: 'Enable MESSAGE CONTENT INTENT in Discord Developer Portal -> Bot -> Privileged Gateway Intents.'
    };
  }

  if (
    code === 'TokenInvalid' ||
    code === 4004 ||
    status === 401 ||
    /invalid token|authentication failed/i.test(msg)
  ) {
    return {
      type: ERROR_TYPES.AUTH_INVALID,
      retryable: false,
      isFatalAuth: true,
      action: 'Verify DISCORD_TOKEN and CLIENT_ID match an active Discord Bot application.'
    };
  }

  if (status === 403 || code === 50001 || code === 50013) {
    return {
      type: ERROR_TYPES.FORBIDDEN,
      retryable: false,
      isFatalAuth: false
    };
  }

  if (
    status === 429 ||
    code === 1015 ||
    /error code:\s*1015|cloudflare.*rate limit|you are being rate limited/i.test(msg)
  ) {
    return {
      type: ERROR_TYPES.RATE_LIMITED,
      retryable: true,
      isFatalAuth: false
    };
  }

  if (FATAL_CLOSE_CODES.has(code)) {
    return {
      type: ERROR_TYPES.AUTH_INVALID,
      retryable: false,
      isFatalAuth: true
    };
  }

  if (
    (typeof status === 'number' && status >= 500) ||
    ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'AbortError'].includes(code) ||
    /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(msg)
  ) {
    return {
      type: ERROR_TYPES.TRANSIENT_NETWORK,
      retryable: true,
      isFatalAuth: false
    };
  }

  return {
    type: ERROR_TYPES.UNKNOWN,
    retryable: false,
    isFatalAuth: false
  };
}

module.exports = {
  ERROR_TYPES,
  classifyError
};
