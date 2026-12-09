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

declare module 'claude-code' {
  interface PluginState {
    switchyard: { live: Shaped<SwitchyardLive | null>; merges: SwitchyardMerge[]; tick: number; broken: boolean; tui: SwitchyardTuiFrame; tuiOpen: boolean; tuiSel: SwitchyardChatTarget; chatNonce: number; chatRows: number; attachments: string[]; chatText: string; chatValue: string };
  }
}
