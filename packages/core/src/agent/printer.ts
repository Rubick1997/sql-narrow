import type { AgentEvent, EventEmitter } from './events.js';

/** Example subscriber. This is the only place in agent/ allowed to use console. */
export function attachPrinter(emitter: EventEmitter, out: (line: string) => void = (l) => console.log(l)): () => void {
  return emitter.subscribe((e: AgentEvent) => {
    switch (e.type) {
      case 'run.started': out(`> ${e.question}`); break;
      case 'step.started': out(`  step ${e.step}`); break;
      case 'llm.response': out(`    llm ${e.model} $${e.costUsd.toFixed(4)} ${e.latencyMs}ms${e.formatOk ? '' : ' (bad format)'}`); break;
      case 'sql.proposed': out(`    sql[${e.kind}] ${e.sql.replace(/\s+/g, ' ').slice(0, 120)}`); break;
      case 'sql.checked': if (e.violations.length) out(`    violations: ${e.violations.map((v) => v.ruleId).join(', ')}`); break;
      case 'sql.executed': out(`    executed ${e.ok ? `${e.rowCount} rows` : `error: ${e.error}`}`); break;
      case 'gate.checked': out(`    gate ${e.ok ? 'ok' : e.willRepair ? 'repair' : 'rejected (out of repairs)'}`); break;
      case 'answer.submitted': out(`  answer: ${e.sql.replace(/\s+/g, ' ').slice(0, 160)}`); break;
      case 'run.finished': out(`= done in ${e.steps} steps, ${e.repairs} repairs, $${e.totals.costUsd.toFixed(4)}`); break;
      case 'run.failed': out(`! failed (${e.reason}): ${e.message}`); break;
      default: break;
    }
  });
}
