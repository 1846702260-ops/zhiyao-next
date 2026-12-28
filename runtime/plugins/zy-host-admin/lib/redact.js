import { StringDecoder } from 'node:string_decoder';

// Synthetic-test-verifiable secret redaction for host-side backup content.
// Not a claim of perfect secret detection: documented as best-effort pattern + key redaction,
// while full sensitive backups are explicitly unsupported (see README).
const KEY_HINT = /api[_-]?key|secret|password|passwd|credential|token|authorization|cookie|private[_-]?key|access[_-]?key|Bearer\s|gh[pousr]_|github_pat_|sk-|AKIA|xox[baprs]-|AIza|PRIVATE KEY/i;
const KEY_VALUE = /([A-Za-z0-9_.-]{0,64}(?:api[_-]?key|secret|password|passwd|credential|token|authorization|cookie|private[_-]?key|access[_-]?key)[A-Za-z0-9_.-]{0,64})(["']?\s*[:=]\s*)("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^\s,;}\]"']+)/gi;
const BEARER = /(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
];
const PRIVATE_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PRIVATE_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;

export const REDACTION_RULES = [
  'key-value assignments for apiKey/secret/password/token/authorization/cookie/credential/private-key',
  'Bearer tokens',
  'GitHub/Sk/AWS/Slack/Google token prefixes',
  'PEM private key blocks',
];

export function redactLine(line, state = { privateKey: false }) {
  if (state.privateKey) {
    if (PRIVATE_END.test(line)) {
      state.privateKey = false;
      return line;
    }
    return '[REDACTED PRIVATE KEY]';
  }
  if (PRIVATE_BEGIN.test(line)) {
    state.privateKey = !PRIVATE_END.test(line);
    return line;
  }
  if (!KEY_HINT.test(line)) return line;
  let out = line.replace(BEARER, '$1[REDACTED]');
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, '[REDACTED_TOKEN]');
  out = out.replace(KEY_VALUE, (match, key, sep, value) => {
    // Usage/accounting counters end in Tokens (inputTokens, cache_read_tokens, maxTokens...):
    // they are numbers, not credentials, and must keep JSON/YAML structure intact.
    if (/(?:input|output|total|cache|reasoning|max|prompt|completion|count)[_-]?(?:(?:read|write)[_-]?)?tokens$/i.test(key)) return match;
    const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
    if (quote) return key + sep + `${quote}<redacted>${quote}`;
    const keyQuoted = sep[0] === '"' || sep[0] === "'";
    return key + sep + (keyQuoted ? '"<redacted>"' : '<redacted>');
  });
  return out;
}

export function redactText(text) {
  const state = { privateKey: false };
  return String(text).split('\n').map((line) => redactLine(line, state)).join('\n');
}

/**
 * Streaming redactor for UTF-8 text. Binary content (NUL byte in the first chunk) is passed
 * through unchanged; text is redacted line by line with bounded buffering.
 */
export function createStreamRedactor() {
  const decoder = new StringDecoder('utf8');
  let mode = 'unknown'; // unknown | binary | text
  let carry = '';
  const state = { privateKey: false };
  const MAX_LINE = 4 * 1024 * 1024;

  function flushLines(final) {
    let out = '';
    let index;
    while ((index = carry.indexOf('\n')) !== -1) {
      const line = carry.slice(0, index + 1);
      carry = carry.slice(index + 1);
      out += redactLine(line, state);
    }
    if (final && carry.length > 0) {
      out += redactLine(carry, state);
      carry = '';
    } else if (carry.length > MAX_LINE) {
      out += redactLine(carry, state);
      carry = '';
    }
    return out;
  }

  return {
    push(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (mode === 'unknown') {
        mode = buffer.includes(0) ? 'binary' : 'text';
        if (mode === 'binary') return buffer;
      }
      if (mode === 'binary') return buffer;
      carry += decoder.write(buffer);
      return Buffer.from(flushLines(false), 'utf8');
    },
    end() {
      if (mode === 'binary') return Buffer.alloc(0);
      carry += decoder.end();
      return Buffer.from(flushLines(true), 'utf8');
    },
    /** Actual classification used for the manifest: binary is opaque/passed through unscanned. */
    scan() {
      return mode === 'binary' ? 'opaque-binary' : 'text';
    },
  };
}
