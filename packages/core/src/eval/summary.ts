import { config } from '../../../../config.js';
import type { ResultRow } from './record.js';

export interface SetupStats {
  setup: string;
  n: number;
  correct: number;
  accuracy: number;
  estUsd: number;
  meanUsd: number;
  /** Sum and mean of per-question wall latency. */
  sumLatencyMs: number;
  meanLatencyMs: number;
  llmCalls: number;
  meanLlmCalls: number;
  decisionCalls: number;
  meanDecisionCalls: number;
  invented: number;
  tokensTotal: number;
}

const ORDER = ['A', 'B', 'C', 'D', 'D-nopicker', 'D-nogate', 'D-nochecks'];
const rank = (s: string) => (ORDER.indexOf(s) === -1 ? ORDER.length : ORDER.indexOf(s));

export function summarize(rows: readonly ResultRow[]): SetupStats[] {
  const by = new Map<string, ResultRow[]>();
  for (const r of rows) (by.get(r.setup) ?? by.set(r.setup, []).get(r.setup)!).push(r);
  const sum = (rs: ResultRow[], f: (r: ResultRow) => number) => rs.reduce((s, r) => s + f(r), 0);
  return [...by.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([setup, rs]) => {
      const n = rs.length;
      const correct = rs.filter((r) => r.correct).length;
      const estUsd = sum(rs, (r) => r.estUsd);
      const sumLatencyMs = sum(rs, (r) => r.latencyMs);
      const llmCalls = sum(rs, (r) => r.llmCalls);
      const decisionCalls = sum(rs, (r) => r.decisionCalls);
      return {
        setup,
        n,
        correct,
        accuracy: n ? correct / n : 0,
        estUsd,
        meanUsd: n ? estUsd / n : 0,
        sumLatencyMs,
        meanLatencyMs: n ? sumLatencyMs / n : 0,
        llmCalls,
        meanLlmCalls: n ? llmCalls / n : 0,
        decisionCalls,
        meanDecisionCalls: n ? decisionCalls / n : 0,
        invented: sum(rs, (r) => r.invented),
        tokensTotal: sum(rs, (r) => r.tokensTotal),
      };
    });
}

export interface ProjectionPlan {
  /** Questions per non-A setup in the full run (300 BIRD + 40 custom). */
  questionsPerSetup: number;
  aSessions: number;
  aLength: number;
  /** Setup names projected from D's means when not measured. */
  ablations: string[];
}

export const FULL_PLAN: ProjectionPlan = {
  questionsPerSetup: config.eval.fullBird + 40,
  aSessions: config.session.fullSessions,
  aLength: config.session.length,
  ablations: ['D-nopicker', 'D-nogate', 'D-nochecks'],
};

export interface ProjectionLine {
  setup: string;
  questions: number;
  /** CLI (writer/scout/reviewer) calls. */
  calls: number;
  decisionCalls: number;
  usd: number;
  hours: number;
  basis: 'measured' | 'from D' | 'no data';
}

export interface Projection {
  lines: ProjectionLine[];
  calls: number;
  decisionCalls: number;
  usd: number;
  /** Sequential wall time (concurrency 1). */
  hours: number;
}

/** Project the full run from per-question means measured in the pilot. */
export function projectFullRun(stats: readonly SetupStats[], plan: ProjectionPlan = FULL_PLAN): Projection {
  const get = (s: string) => stats.find((x) => x.setup === s && x.n > 0);
  const lines: ProjectionLine[] = [];
  const add = (setup: string, questions: number, src: SetupStats | undefined, basis: ProjectionLine['basis']) => {
    lines.push({
      setup,
      questions,
      calls: src ? Math.round(src.meanLlmCalls * questions) : 0,
      decisionCalls: src ? Math.round(src.meanDecisionCalls * questions) : 0,
      usd: src ? src.meanUsd * questions : 0,
      hours: src ? (src.meanLatencyMs * questions) / 3_600_000 : 0,
      basis: src ? basis : 'no data',
    });
  };
  add('A', plan.aSessions * plan.aLength, get('A'), 'measured');
  for (const s of ['B', 'C', 'D']) add(s, plan.questionsPerSetup, get(s), 'measured');
  for (const s of plan.ablations) {
    const own = get(s);
    add(s, plan.questionsPerSetup, own ?? get('D'), own ? 'measured' : 'from D');
  }
  return {
    lines,
    calls: lines.reduce((s, l) => s + l.calls, 0),
    decisionCalls: lines.reduce((s, l) => s + l.decisionCalls, 0),
    usd: lines.reduce((s, l) => s + l.usd, 0),
    hours: lines.reduce((s, l) => s + l.hours, 0),
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function formatReport(stats: readonly SetupStats[], opts: { processWallMs?: number; projection?: Projection } = {}): string {
  const out: string[] = [];
  out.push(`${'setup'.padEnd(12)}${'n'.padStart(5)}${'accuracy'.padStart(10)}${'est $'.padStart(10)}${'CLI calls'.padStart(11)}${'decision'.padStart(10)}${'invented'.padStart(10)}${'mean s/q'.padStart(10)}`);
  for (const s of stats) {
    out.push(
      `${s.setup.padEnd(12)}${String(s.n).padStart(5)}${pct(s.accuracy).padStart(10)}${`$${s.estUsd.toFixed(2)}`.padStart(10)}${String(s.llmCalls).padStart(11)}${String(s.decisionCalls).padStart(10)}${String(s.invented).padStart(10)}${(s.meanLatencyMs / 1000).toFixed(1).padStart(10)}`,
    );
  }
  const totalUsd = stats.reduce((s, x) => s + x.estUsd, 0);
  const totalCalls = stats.reduce((s, x) => s + x.llmCalls, 0);
  const totalMs = stats.reduce((s, x) => s + x.sumLatencyMs, 0);
  out.push('');
  out.push(`total: $${totalUsd.toFixed(2)} (${config.priceLabel}, not a bill), ${totalCalls} CLI calls, ${(totalMs / 60_000).toFixed(1)} min of question time` + (opts.processWallMs !== undefined ? ` (this process: ${(opts.processWallMs / 60_000).toFixed(1)} min wall)` : ''));
  const p = opts.projection;
  if (p) {
    out.push('');
    out.push(`Projection for the full run (${FULL_PLAN.questionsPerSetup} questions x B/C/D + 3 ablations, A = ${FULL_PLAN.aSessions} x ${FULL_PLAN.aLength}); per-question means from this pilot:`);
    out.push(`${'setup'.padEnd(12)}${'questions'.padStart(10)}${'CLI calls'.padStart(11)}${'est $'.padStart(10)}${'hours'.padStart(8)}  basis`);
    for (const l of p.lines) out.push(`${l.setup.padEnd(12)}${String(l.questions).padStart(10)}${String(l.calls).padStart(11)}${`$${l.usd.toFixed(2)}`.padStart(10)}${l.hours.toFixed(1).padStart(8)}  ${l.basis}`);
    out.push(`${'TOTAL'.padEnd(12)}${''.padStart(10)}${String(p.calls).padStart(11)}${`$${p.usd.toFixed(2)}`.padStart(10)}${p.hours.toFixed(1).padStart(8)}  (+ ${p.decisionCalls} decision-model calls; ${config.priceLabel}; hours at concurrency 1)`);
    out.push('Note: setup A cost per question grows with position; the pilot covers one 40-question session.');
  }
  return out.join('\n');
}
