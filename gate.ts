// Judges a code-mode program call by call: the Blood checker lists the calls, and Mastyf's own
// PolicyEngine decides each one. Anything that cannot be listed is blocked.
import { spawnSync } from 'node:child_process';

export interface Engine {
  evaluate(ctx: Record<string, unknown>): Promise<{ action: string; rule?: string }> | { action: string; rule?: string };
}

export interface GateResult {
  action: 'block' | 'pass';
  reason: string;
  /** Who decided: the checker could not read the program, or Mastyf's policy judged its calls. */
  by: 'checker' | 'policy';
}

export async function gateProgram(engine: Engine, checker: string, code: string, serverName = 's'): Promise<GateResult> {
  const run = spawnSync(checker, [], { input: code, encoding: 'utf-8', timeout: 2000, maxBuffer: 1 << 20 });
  let report: { ok: boolean; error?: string; calls?: { tool: string; args: Record<string, unknown> }[] };
  try {
    if (run.status !== 0) throw new Error('checker failed');
    report = JSON.parse(run.stdout);
  } catch {
    return { action: 'block', reason: 'checker failed', by: 'checker' };
  }
  if (!report.ok || !report.calls) return { action: 'block', reason: report.error ?? 'refused', by: 'checker' };

  for (const [i, call] of report.calls.entries()) {
    const verdict = await engine.evaluate({
      serverName,
      toolName: call.tool,
      arguments: call.args,
      requestId: `codemode-${i}`,
      timestamp: new Date().toISOString(),
    });
    if (verdict.action === 'block') return { action: 'block', reason: `${call.tool}: ${verdict.rule}`, by: 'policy' };
  }
  return { action: 'pass', reason: `${report.calls.length} call(s) allowed`, by: 'policy' };
}
