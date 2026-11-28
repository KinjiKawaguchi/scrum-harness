/**
 * Whether a reply looks as if it holds a secret. The frame tells the agent that its reply leaves the machine and holds none; this is the second line behind that
 * rule, for the moment the agent forgets it: a reply that matches is held back, and the owner is told that it was, with no part of its text. The patterns are
 * the high-confidence ones, so that a reply is not held for nothing: private key blocks, tokens of GitHub, Anthropic, AWS and Slack, a JSON web token, and a key or
 * seed in the form Agency writes next to the word that names it.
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
]

export const looksSecret = (text: string): boolean => SECRET_PATTERNS.some((pattern) => pattern.test(text))
