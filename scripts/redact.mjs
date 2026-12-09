// Credential masking, shared by the TUI (scripts/switchyard.mjs) and the in-session pane (hooks/).
// No imports: the mods runtime has no Node.
// credential masking: applied to every piece of transcript, git and summary text before display or Haiku
export const MASK = '••••';
export const SECRET_RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, `[private key ${MASK}]`],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+\/=-]{8,}/g, `$1 ${MASK}`],
  [/\b(sk-ant-[a-z0-9]*-?|sk-proj-|sk-|rk_live_|sk_live_|pk_live_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|npm_|xox[abprs]-|hf_)[A-Za-z0-9_\-]{8,}/g, `$1${MASK}`],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, `$1${MASK}`],
  [/\bAIza[0-9A-Za-z_\-]{30,}/g, `AIza${MASK}`],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, `jwt:${MASK}`],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@]+:)[^\s@]+@/gi, `$1${MASK}@`],
  [/\b([A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIALS?)[A-Za-z0-9_]*)(\s*[=:]\s*)(["']?)(?!••••)[^\s"',;]+\3/gi, `$1$2$3${MASK}$3`],
  [/("[A-Za-z_-]*(?:password|passwd|secret|token|api_?key|apikey|private_?key|access_?key)[A-Za-z_-]*"\s*:\s*")[^"]+"/gi, `$1${MASK}"`],
  [/(--(?:password|passwd|token|secret|api-key)[= ])\S+/gi, `$1${MASK}`],
];
export const redact = (s) => SECRET_RULES.reduce((t, [re, to]) => t.replace(re, to), String(s ?? ''));
