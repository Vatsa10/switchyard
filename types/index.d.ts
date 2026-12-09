export type SwitchyardPending = { id: string; tool: string; summary: string; since: number; agentId?: string };
export type SwitchyardAgent = {
  toolUseId: string;
  agentId?: string;
  desc: string;
  type: string;
  status: 'running' | 'waiting' | 'done' | 'failed';
  startedAt: number;
  endedAt?: number;
  ctx: number;
  out: number;
  steps: number;
};
export type SwitchyardLive = {
  v: 1;
  sessionId: string | null;
  cwd: string | null;
  updatedAt: number;
  model: string | null;
  effort: string | number | null;
  mode: string | null;
  context: { tokens: number | null; window: number | null; pct: number | null; compactions: number };
  cost: { usd: number | null };
  limits: { kind: string; pct: number; resetsAt: string | null }[];
  pending: SwitchyardPending[];
  agents: SwitchyardAgent[];
  turn: { running: boolean; startedAt: number | null; edits: number; errors: number };
  recent: string[];
};
export type SwitchyardMerge = { path: string; branch: string; ahead: number };
export type SwitchyardChatTarget = { sessionId: string; agentId: string | null; title: string } | null;
export type SwitchyardTuiFrame = { styles: [string | null, boolean, boolean, boolean, string?][]; lines: [string, number][][] } | null;

// the learning harness as drawn (a copy of hooks/learn.d.mts's Harness: this file may not import)
export type SwitchyardLesson = { id: string; ts: number; sessionId: string; kind: 'worked' | 'failed' | 'redirect' | 'decision' | 'open'; text: string;
  evidence?: string; status: 'pending' | 'kept' | 'dropped'; fedAt?: number; note?: string; notedAt?: number };
export type SwitchyardTurnRow = { ts: number; prompt: string; tools: number; errors: number; retries: number; edits: number; testsPass: number; testsFail: number; redirect: boolean };
export type SwitchyardSessionSummary = { sessionId: string; from: number; to: number; counts: Record<SwitchyardLesson['kind'], number>; top: SwitchyardLesson[] };
export type SwitchyardPoint = { errors: number; redirects: number; retries: number; testsPass: number; testsFail: number };
export type SwitchyardDir = -1 | 0 | 1;
export type SwitchyardHarness = {
  goal: { text: string; source: 'command' | 'first-prompt'; todos: { text: string; done: boolean }[] } | null;
  lessons: SwitchyardLesson[];
  trend: { turns: number; recent: SwitchyardPoint; earlier: SwitchyardPoint; dir: { errors: SwitchyardDir; redirects: SwitchyardDir; retries: SwitchyardDir; tests: SwitchyardDir } } | null;
  mode: 'manual' | 'auto';
  turns?: SwitchyardTurnRow[];
  sessions?: SwitchyardSessionSummary[];
  stale?: string | null;
};

declare module 'claude-code' {
  interface PluginState {
    switchyard: { live: Shaped<SwitchyardLive | null>; merges: SwitchyardMerge[]; tick: number; broken: boolean; tui: SwitchyardTuiFrame; tuiOpen: boolean; tuiSel: SwitchyardChatTarget; chatNonce: number; chatRows: number; attachments: string[]; chatText: string; chatValue: string; clipOffer: boolean; harness: SwitchyardHarness; noteEditing: string | null; panel: boolean | null };
  }
}
