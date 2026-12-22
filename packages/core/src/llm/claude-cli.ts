import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, estimateCostUsd } from '../../../../config.js';
import {
  FormatError,
  ProviderError,
  RateLimitError,
  UsageLimitError,
  requestToPrompt,
  type CompleteRequest,
  type CompleteResult,
  type LlmProvider,
} from './provider.js';

export interface SpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export interface SpawnOptions {
  cwd: string;
  input: string;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
}

/** Injected in tests so no real CLI is ever started. */
export type SpawnFn = (command: string, args: string[], opts: SpawnOptions) => Promise<SpawnResult>;

export const defaultSpawn: SpawnFn = (command, args, opts) =>
  new Promise((resolve, reject) => {
    const child = nodeSpawn(command, args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs);
    const onAbort = () => child.kill('SIGKILL');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new ProviderError(`failed to spawn ${command}: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ stdout, stderr, exitCode: code });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input);
  });

export interface ClaudeCliOptions {
  command?: string;
  spawn?: SpawnFn;
  timeoutMs?: number;
  /** Parent for the per-call empty temp dir. */
  tmpRoot?: string;
}

/** Parse "resets 3pm", "reset at 2026-12-14T18:00:00Z", or a trailing `|<epoch>` into a Date. */
export function parseResetAt(text: string, now: Date = new Date()): Date | undefined {
  const epoch = /\|\s*(\d{10,13})\b/.exec(text);
  if (epoch?.[1]) {
    const n = Number(epoch[1]);
    return new Date(epoch[1].length === 10 ? n * 1000 : n);
  }
  const iso = /(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)/.exec(text);
  if (iso?.[1]) {
    const d = new Date(iso[1]);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const clock = /reset[s]?\s*(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(text);
  if (clock?.[1] && clock[3]) {
    let h = Number(clock[1]) % 12;
    if (clock[3].toLowerCase() === 'pm') h += 12;
    const d = new Date(now);
    d.setHours(h, clock[2] ? Number(clock[2]) : 0, 0, 0);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    return d;
  }
  return undefined;
}

const USAGE_LIMIT_RE = /usage limit|limit reached|reached your .*limit|limit will reset/i;
const RATE_LIMIT_RE = /rate_limit|rate limit|overloaded|too many requests/i;

interface CliJson {
  is_error?: boolean;
  subtype?: string;
  api_error_status?: number | string | null;
  structured_output?: unknown;
  result?: string;
  total_cost_usd?: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
  modelUsage?: Record<string, { costUSD?: number }>;
}

/** Build the argv. Exactly the flags verified in docs/PLAN.md; never --bare/--continue/--resume. */
export function buildArgs(req: CompleteRequest): string[] {
  return [
    '-p',
    '--model', req.model,
    '--tools', '',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--no-session-persistence',
    '--system-prompt', req.system,
    '--output-format', 'json',
    '--json-schema', JSON.stringify(req.jsonSchema),
  ];
}

export class ClaudeCliProvider implements LlmProvider {
  readonly name = 'claude-cli';
  private readonly command: string;
  private readonly spawn: SpawnFn;
  private readonly timeoutMs: number;
  private readonly tmpRoot: string;

  constructor(opts: ClaudeCliOptions = {}) {
    this.command = opts.command ?? 'claude';
    this.spawn = opts.spawn ?? defaultSpawn;
    this.timeoutMs = opts.timeoutMs ?? config.cli.callTimeoutMs;
    this.tmpRoot = opts.tmpRoot ?? tmpdir();
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const sysBytes = Buffer.byteLength(req.system, 'utf8');
    if (sysBytes > config.cli.maxSystemPromptBytes) {
      throw new ProviderError(`system prompt is ${sysBytes} bytes, over the ${config.cli.maxSystemPromptBytes} byte argv limit`);
    }
    const dir = await mkdtemp(join(this.tmpRoot, 'narrow-sql-cli-'));
    const t0 = Date.now();
    try {
      const res = await this.spawn(this.command, buildArgs(req), {
        cwd: dir,
        input: requestToPrompt(req),
        signal: req.signal,
        timeoutMs: this.timeoutMs,
      });
      return this.parse(res, req, Date.now() - t0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private parse(res: SpawnResult, req: CompleteRequest, latencyMs: number): CompleteResult {
    const detail = { exitCode: res.exitCode, stderr: res.stderr.slice(0, 500) };
    let json: CliJson | null = null;
    try {
      json = JSON.parse(res.stdout) as CliJson;
    } catch {
      json = null;
    }
    const text = [json?.result, res.stderr, json ? '' : res.stdout].filter(Boolean).join('\n');
    const status = json?.api_error_status;
    const failed = res.exitCode !== 0 || json?.is_error === true || (status !== undefined && status !== null);

    if (failed) {
      if (USAGE_LIMIT_RE.test(text)) {
        const resetAt = parseResetAt(text);
        throw new UsageLimitError(`usage limit: ${text.slice(0, 200)}`, resetAt, detail);
      }
      if (RATE_LIMIT_RE.test(text) || status === 429 || status === 529 || status === 503) {
        throw new RateLimitError(`rate limited: ${text.slice(0, 200)}`, detail);
      }
      // Killed by a signal (our call timeout, or the OS) with no output: transient, so retry with backoff.
      if (res.exitCode === null && !json) {
        throw new RateLimitError(`claude CLI was killed (timeout ${this.timeoutMs} ms or signal); retrying`, detail);
      }
      throw new ProviderError(`claude CLI failed (exit ${res.exitCode}): ${text.slice(0, 300)}`, detail);
    }
    if (!json) throw new FormatError('claude CLI output was not JSON', res.stdout.slice(0, 500));
    // A non-error result whose text announces a limit is still a limit.
    if (json.structured_output === undefined && USAGE_LIMIT_RE.test(text)) {
      throw new UsageLimitError(`usage limit: ${text.slice(0, 200)}`, parseResetAt(text), detail);
    }
    if (json.structured_output === undefined && RATE_LIMIT_RE.test(text)) {
      throw new RateLimitError(`rate limited: ${text.slice(0, 200)}`, detail);
    }

    const usage = {
      inputTokens: json.usage?.input_tokens ?? 0,
      outputTokens: json.usage?.output_tokens ?? 0,
      cacheRead: json.usage?.cache_read_input_tokens ?? 0,
      cacheWrite: json.usage?.cache_creation_input_tokens ?? 0,
    };
    const model = Object.keys(json.modelUsage ?? {})[0] ?? req.model;
    const costUsd = typeof json.total_cost_usd === 'number' ? json.total_cost_usd : estimateCostUsd(model, usage);
    const partial = { usage, costUsd, latencyMs, model, provider: this.name };
    if (json.structured_output === undefined || json.structured_output === null) {
      throw new FormatError('missing structured_output in claude CLI result', json.result ?? '', partial);
    }
    return { structured: json.structured_output, rawText: json.result ?? JSON.stringify(json.structured_output), ...partial };
  }
}
