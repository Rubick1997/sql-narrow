import { runAgent, serializeTranscript } from '../agent/loop.js';
import type { BenchQuestion } from '../data/types.js';
import { loadPlaybook } from '../playbook/index.js';
import { loadPromptSource, playbookHeader, promptHash, stripVersion } from '../prompts.js';
import { agentLimits, agentTools, applyAgentResult, baseResult, describeFinalExecution, evidenceContext } from './common.js';
import type { QuestionResult, Setup, SetupContext, SetupName } from './types.js';

export interface GeneralistOptions {
  name: SetupName;
  /** Put the whole playbook (all rules and patterns for the dialect) in the system prompt. */
  playbook?: boolean;
  /** Keep a session history across questions (setup A). */
  session?: boolean;
}

/** One generalist agent: no schema in the prompt, no deterministic gate, no decision model. */
export function makeGeneralist(opts: GeneralistOptions): Setup {
  const pb = opts.playbook ? loadPlaybook() : null;
  const generalist = stripVersion(loadPromptSource('generalist')).trim();
  const system = pb ? `${generalist}\n\n${playbookHeader(pb.rules, pb.patterns)}` : generalist;
  const hash = promptHash(pb ? ['generalist', 'playbook-header'] : ['generalist'], pb ? { playbookHash: pb.hash } : {});
  return {
    name: opts.name,
    promptHash: hash,
    playbookHash: pb?.hash ?? null,
    async run(q: BenchQuestion, ctx: SetupContext): Promise<QuestionResult> {
      const t0 = performance.now();
      const res = baseResult(opts.name, q, ctx, { promptHash: hash, playbookHash: pb?.hash ?? null });
      if (opts.session && !ctx.session) throw new Error(`${opts.name}: setup A needs ctx.session`);
      const history = opts.session ? ctx.session!.history : [];
      if (opts.session) {
        const chars = serializeTranscript(history).length;
        if (chars + ctx.cfg.contextReserveChars > ctx.cfg.contextBudgetChars) {
          res.sessionStop = { reason: 'context_budget', historyChars: chars };
          res.failure = 'no_answer';
          res.wallMs = performance.now() - t0;
          return res;
        }
      }
      const db = await ctx.dbFor(q);
      const ctxText = evidenceContext(q);
      const a = await runAgent({
        provider: ctx.llm,
        system,
        question: q.question,
        ...(ctxText ? { context: ctxText } : {}),
        tools: agentTools(db),
        emitter: ctx.emitter,
        history,
        limits: agentLimits(ctx),
      });
      applyAgentResult(res, a);
      if (opts.session) a.transcript.push(await describeFinalExecution(db, a.finalSql));
      res.wallMs = performance.now() - t0;
      return res;
    },
  };
}

/** Setup B: generalist, fresh context per question. */
export const makeFresh = (): Setup => makeGeneralist({ name: 'B' });
