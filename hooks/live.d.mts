import type { SwitchyardLive } from '../types';

export const LIVE_VERSION: 1;
export const WRITE_MS: number;
export const HEARTBEAT_MS: number;
export const STALE_MS: number;
export type LiveEvent = { t: string; now?: number; [k: string]: unknown };
export function summarize(tool: string, input: unknown): string;
export function initState(sessionId?: string | null, cwd?: string | null): SwitchyardLive;
export function reduce(s: SwitchyardLive, ev: LiveEvent): SwitchyardLive;
export function createWriter(o: { now: () => number; after: (ms: number, fn: () => unknown) => unknown; write: (text: string) => unknown; minMs?: number }): {
  push(st: SwitchyardLive): unknown;
  touch(st: SwitchyardLive): unknown;
};
export function staleFiles(entries: readonly { name: string; kind: string; mtimeMs: number }[], now: number): string[];
export function parseWorktrees(out: string): { path: string; branch: string | null }[];
export function ago(ms: number): string;
export function headline(s: SwitchyardLive, now: number): {
  model: string;
  pct: number | null;
  usd: string | null;
  limits: { label: string; pct: number; resets: string | null }[];
  counts: [string, number][];
};
export function matchCommands<C extends { name: string }>(list: readonly C[], typed: string, max?: number): C[];
