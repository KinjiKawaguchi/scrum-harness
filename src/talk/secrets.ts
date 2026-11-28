/**
 * Whether a reply looks as if it holds a secret. The frame tells the agent that its reply leaves the machine and holds none; this is the second line behind that
 * rule, for the moment the agent forgets it: a reply that matches is held back, and the owner is told that it was, with no part of its text. The patterns are
 * the high-confidence ones, so that a reply is not held for nothing: private key blocks, tokens of GitHub, Anthropic, AWS and Slack, a JSON web token, a bearer
 * token, an AWS secret key next to its name, and a key or seed in the form Agency writes (32 bytes as 64 hex characters or as base64), either next to the word that
 * names it or alone on a line, as a key file is.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{10,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b(?:seed|secret|private[ _-]?key|signing[ _-]?key)\b[^\n]{0,20}?(?:[0-9a-fA-F]{64}\b|[A-Za-z0-9+/]{43}=)/i,
  // A bearer token: the word and a token of 20 or more characters of the set a token is written in.
  /\bbearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  // An AWS secret access key next to its name: 40 characters of base64.
  /\baws_?secret_?access_?key\b\W{0,12}[A-Za-z0-9/+=]{40}\b/i,
  // A key file of Agency's, pasted bare: a key or a seed on a line of its own, 32 bytes as 64 hex characters or as 44 characters of base64, with nothing else on the line.
  /^\s*(?:[0-9a-fA-F]{64}|[A-Za-z0-9+/]{43}=)\s*$/m,
]

export const looksSecret = (text: string): boolean => SECRET_PATTERNS.some((pattern) => pattern.test(text))
