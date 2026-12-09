// Pure learning core for the pane: turn signals, trend, lessons and their store format. No imports: the mods
// runtime has no Node, and node --test runs this file as is.

const KINDS = new Set(['worked', 'failed', 'redirect', 'decision', 'open']);
const MAX_LESSONS = 5;

export function newTurn(prompt) {
  const p = String(prompt ?? '');
  return { prompt: p, tools: [], answer: '', redirect: isRedirect(p), tests: { pass: 0, fail: 0 } };
}

/** Appends a tool call; a test command counts as a pass or a fail by its error flag. */
export function addTool(sig, t) {
  const tests = isTestCommand(t.summary)
    ? { pass: sig.tests.pass + (t.isError ? 0 : 1), fail: sig.tests.fail + (t.isError ? 1 : 0) }
    : sig.tests;
  return { ...sig, tools: [...sig.tools, t], tests };
}

// Opening "no"/"stop"/"wait" or correction words anywhere. \b keeps "know"/"now" out.
const REDIRECT = [
  /^\s*(no|nope|stop|wait|undo|revert)\b/i,
  /\b(don'?t|do not|instead|wrong|why did you|that'?s not|not what i|shouldn'?t have)\b/i,
];
export const isRedirect = (prompt) => REDIRECT.some((r) => r.test(String(prompt ?? '')));

const TEST = /\b(npm|pnpm|yarn|bun)\s+(run\s+)?test\b|\bnode\s+(.*\s)?--test\b|\bpytest\b|\bgo\s+test\b|\bcargo\s+(nextest|test)\b|\bjest\b|\bvitest\b|\bmocha\b/i;
export const isTestCommand = (summary) => TEST.test(String(summary ?? ''));

const keyOf = (t) => `${t.tool}\u0000${t.summary}`;

/** Calls that repeat a tool+summary which errored earlier in the turn. */
export function retries(tools) {
  const failed = new Set();
  let n = 0;
  for (const t of tools) {
    if (failed.has(keyOf(t))) n++;
    if (t.isError) failed.add(keyOf(t));
  }
  return n;
}

export const pointOf = (sig) => ({
  errors: sig.tools.filter((t) => t.isError).length,
  redirects: sig.redirect ? 1 : 0,
  retries: retries(sig.tools),
  testsPass: sig.tests.pass,
  testsFail: sig.tests.fail,
});

const sum = (ps) => ps.reduce((a, p) => ({
  errors: a.errors + p.errors, redirects: a.redirects + p.redirects, retries: a.retries + p.retries,
  testsPass: a.testsPass + p.testsPass, testsFail: a.testsFail + p.testsFail,
}), { errors: 0, redirects: 0, retries: 0, testsPass: 0, testsFail: 0 });
const sign = (x) => (Math.abs(x) < 1e-9 ? 0 : x < 0 ? -1 : 1);
const failRate = (p) => p.testsFail / (p.testsPass + p.testsFail);

/** Last 3 turns against the ones before, per turn (windows differ in size). -1 is always fewer, i.e. better. */
export function trendOf(points) {
  if (!Array.isArray(points) || points.length < 4) return null;
  const recent = sum(points.slice(-3));
  const earlierPts = points.slice(0, -3);
  const earlier = sum(earlierPts);
  const rate = (k) => sign(recent[k] / 3 - earlier[k] / earlierPts.length);
  const ran = (p) => p.testsPass + p.testsFail > 0;
  return {
    turns: points.length, recent, earlier,
    dir: {
      errors: rate('errors'), redirects: rate('redirects'), retries: rate('retries'),
      tests: ran(recent) && ran(earlier) ? sign(failRate(recent) - failRate(earlier)) : 0,
    },
  };
}

export const isTrivial = (sig) => sig.tools.length === 0 && !sig.redirect;

export const LESSON_PROMPT = `You read one turn of a coding session: the user's message, the tool calls the agent made (✗ marks a call that errored, ✓ one that succeeded), and the assistant's final answer.
Return ONLY a JSON array of 0 to 5 items, no prose and no code fence. Each item is:
{"kind": "worked" | "failed" | "redirect" | "decision" | "open", "text": "...", "evidence": "..."}
- worked: an approach that succeeded, especially after failures.
- failed: an approach that did not work and should not be retried as is.
- redirect: the user corrected the direction.
- decision: an architecture or design choice, and its reason.
- open: something unresolved or blocked.
"text" is one sentence a future agent can act on. Be specific: name the files, commands or approaches.
"evidence" is a short quote or tool summary from the turn.
No generic advice. Return [] when nothing in the turn is worth remembering.`;

const head = (s, n) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s);
const tail = (s, n) => (s.length > n ? '…' + s.slice(s.length - Math.max(0, n - 1)) : s);

/** The turn as text for the model: the start of the prompt, the tool lines, the end of the answer. */
export function digest(sig, maxChars = 6000) {
  const user = head(sig.prompt.trim(), Math.floor(maxChars * 0.25));
  const answer = tail(sig.answer.trim(), Math.floor(maxChars * 0.35));
  const lines = sig.tools.map((t) => `${t.isError ? '✗' : '✓'} ${t.tool} ${head(t.summary, 120)}${t.agentId ? ` [agent ${t.agentId}]` : ''}`);
  let room = maxChars - user.length - answer.length - 'USER:\n\n\nTOOLS:\n\n\nANSWER:\n'.length;
  const kept = [];
  for (const [i, l] of lines.entries()) {
    const more = `… ${lines.length - i} more`;
    if (l.length + 1 > room - (i < lines.length - 1 ? more.length + 1 : 0)) { if (room > more.length) kept.push(more); break; }
    kept.push(l);
    room -= l.length + 1;
  }
  const out = `USER:\n${user}\n\nTOOLS:\n${kept.join('\n') || '(none)'}\n\nANSWER:\n${answer}`;
  return out.slice(0, maxChars);
}

const hash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36).slice(0, 4);
};
const lesson = (kind, text, evidence, meta, i) => ({
  id: `${meta.now.toString(36)}-${i}-${hash(text)}`, ts: meta.now, sessionId: meta.sessionId, kind, text,
  ...(evidence && { evidence }), status: 'pending',
});

/** The model's reply as lessons. Tolerates fences and prose around the array; anything else gives []. */
export function parseLessons(text, meta) {
  const s = String(text ?? '');
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a < 0 || b <= a) return [];
  let arr;
  try { arr = JSON.parse(s.slice(a, b + 1)); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x) => x && KINDS.has(x.kind) && typeof x.text === 'string' && x.text.trim())
    .slice(0, MAX_LESSONS)
    .map((x, i) => lesson(x.kind, x.text.trim(), typeof x.evidence === 'string' ? x.evidence.trim() : '', meta, i));
}

/** Lessons from the signals alone, for when the model call fails. */
export function heuristicLessons(sig, meta) {
  const out = [];
  const seen = new Map(); // key -> { t, errors, okAfter }
  for (const t of sig.tools) {
    const r = seen.get(keyOf(t)) ?? { t, errors: 0, okAfter: false };
    if (t.isError) r.errors++;
    else if (r.errors) r.okAfter = true;
    seen.set(keyOf(t), r);
  }
  for (const { t, errors, okAfter } of seen.values()) {
    const what = `${t.tool} ${t.summary}`;
    if (errors && okAfter) out.push(['worked', `${what} worked after ${errors} failed ${errors === 1 ? 'try' : 'tries'}`, t.summary]);
    else if (errors >= 2) out.push(['failed', `${what} failed ${errors} times and never succeeded`, t.summary]);
  }
  if (sig.redirect) out.push(['redirect', `User redirected: "${sig.prompt.trim().slice(0, 160)}"`, '']);
  const lastTest = sig.tools.filter((t) => isTestCommand(t.summary)).at(-1);
  if (lastTest?.isError) out.push(['open', `Tests still failing at the end of the turn: ${lastTest.summary}`, lastTest.summary]);
  return out.map(([k, text, ev], i) => lesson(k, text, ev, meta, i));
}

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s.!?;:,]+$/, '');

/** Appends incoming lessons whose text is new; an existing lesson (and its status) wins. */
export function mergeLessons(have, incoming) {
  const seen = new Set(have.map((l) => norm(l.text)));
  const out = [...have];
  for (const l of incoming) {
    const k = norm(l.text);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return out;
}

/**
 * Another session in the same project may have written the store since we read it: a keep or drop made there
 * wins over our pending, the later fedAt wins, and lessons only it has are added.
 */
export function mergeStore(mine, disk) {
  const byId = new Map(disk.map((l) => [l.id, l]));
  const out = mine.map((l) => {
    const d = byId.get(l.id);
    if (!d) return l;
    const status = l.status === 'pending' ? d.status : l.status;
    const fedAt = Math.max(l.fedAt ?? 0, d.fedAt ?? 0) || undefined;
    return { ...l, status, ...(fedAt && { fedAt }) };
  });
  const ids = new Set(mine.map((l) => l.id));
  return mergeLessons(out, disk.filter((l) => !ids.has(l.id)));
}

const str = (x) => (typeof x === 'string' && x.trim() ? x.trim() : '');

/** Goal progress from the todo tools. Odd input leaves the list as it was. */
export function todosFrom(tool, input, prev) {
  const i = input && typeof input === 'object' ? input : {};
  const list = Array.isArray(prev) ? prev : [];
  if (tool === 'TodoWrite') {
    if (!Array.isArray(i.todos)) return list;
    return i.todos
      .map((t) => ({ text: str(t?.content) || str(t?.subject) || str(t?.activeForm), done: t?.status === 'completed' }))
      .filter((t) => t.text);
  }
  if (tool === 'TaskCreate') {
    const text = str(i.subject) || str(i.description);
    return text ? [...list, { text, done: false }] : list;
  }
  if (tool === 'TaskUpdate') {
    if (typeof i.status !== 'string') return list;
    // Task ids count up from 1 in creation order; a subject match is the fallback.
    const n = Number(i.taskId);
    const at = Number.isInteger(n) && n >= 1 && n <= list.length ? n - 1 : list.findIndex((t) => t.text === str(i.subject));
    if (at < 0) return list;
    return list.map((t, j) => (j === at ? { ...t, done: i.status === 'completed' } : t));
  }
  return list;
}

/** Kept lessons as a block for Claude, oldest first, in full. '' when none. */
export function feedText(lessons, limit = 30) {
  const kept = lessons.filter((l) => l.status === 'kept').sort((a, b) => a.ts - b.ts).slice(-limit);
  if (!kept.length) return '';
  return ['Lessons from earlier work in this project (switchyard; kept by the user):', ...kept.map((l) => `- [${l.kind}] ${l.text}`)].join('\n');
}

export const toJsonl = (lessons) => lessons.map((l) => JSON.stringify(l) + '\n').join('');

export function fromJsonl(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const l = JSON.parse(line);
      if (l && typeof l.id === 'string' && typeof l.text === 'string' && KINDS.has(l.kind)) out.push(l);
    } catch { /* a torn line from a crash: skip it */ }
  }
  return out;
}
