import type { Diet } from '../safety.ts';
import type { User } from '../auth.ts';
import type { Db } from '../db.ts';

export interface Constraints { allergens: string[]; diet?: Diet; maxTotal?: number; maxEta?: number; }
export interface AgentState {
  messages: { role: 'user' | 'assistant'; content: string }[];
  constraints: Constraints;
  /** Set only by host code after a preview. A "yes" acts on this and nothing else. */
  pending: null | { kind: 'place'; confirmationId: string; total: number } | { kind: 'high_value'; total: number };
  suggestion: null | { dishId: string; qty: number; name: string };
  /** The request we asked a question about, so the answer can be read together with it. */
  clarifying: string | null;
}
export const freshState = (): AgentState => ({ messages: [], constraints: { allergens: [] }, pending: null, suggestion: null, clarifying: null });

export interface ToolResult { ok: boolean; data: any; error?: { code: string; message: string }; }
export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; args: unknown }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; summary: string; ms: number }
  | { type: 'preview'; preview: any }
  | { type: 'order'; order: any }
  | { type: 'done'; mode: 'llm' | 'rules'; usage: Usage; toolCalls: number };
export interface Usage { input: number; output: number; }

export interface Turn {
  db: Db; user: User; state: AgentState; userText: string; usage: Usage;
  call: (name: string, args: Record<string, unknown>, origin: 'host' | 'model') => Promise<ToolResult>;
  say: (text: string) => void;
}
