const PATTERNS: ReadonlyArray<{ kind: string; pattern: RegExp }> = [
  { kind: 'private-key', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/ },
  { kind: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { kind: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: 'credential-assignment', pattern: /\b(?:password|passwd|pwd|api[_-]?key|secret|token)\s*[:=]\s*["']?[^\s"']{8,}/i },
]

export function sensitiveScriptKinds(content: string): string[] {
  return PATTERNS.filter((entry) => entry.pattern.test(content)).map((entry) => entry.kind)
}
