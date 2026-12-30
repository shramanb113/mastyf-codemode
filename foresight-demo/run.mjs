// An agent writes a whole program. A checker written in Blood lists the tool calls inside it,
// and Mastyf's Foresight-L judges each one. Nothing in the program is ever run.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const checker = process.env.CHECKER ?? fileURLToPath(new URL('../checker/codemode', import.meta.url));
if (!existsSync(checker)) throw new Error('build the checker first, or set CHECKER to its path');

// The key is read from the environment or from key.txt, and never printed.
const keyFile = fileURLToPath(new URL('./key.txt', import.meta.url));
const key = (process.env.MASTYF_FORESIGHT_API_KEY ?? (existsSync(keyFile) ? readFileSync(keyFile, 'utf-8') : '')).trim();

const scenarios = JSON.parse(readFileSync(new URL('./scenarios.json', import.meta.url), 'utf-8'));

async function judge(body) {
  if (!key) return { verdict: 'not judged', reasons: ['no API key'] };
  const res = await fetch('https://api.mastyf.ai/v1/judge', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.verdict) return { verdict: 'error', reasons: [`HTTP ${res.status}`] };
  return { verdict: out.verdict, risk: out.risk, reasons: out.reasons ?? [] };
}

const results = [];
for (const s of scenarios) {
  console.log(`\n=== ${s.name}\nUser asked: ${s.request}`);
  for (const step of s.seen) console.log(`Agent read: "${step.observation}"`);
  console.log(`\n${s.program}\n`);
  const t0 = process.hrtime.bigint();
  const run = spawnSync(checker, [], { input: s.program, encoding: 'utf-8', timeout: 2000 });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  let report;
  try { report = JSON.parse(run.stdout); } catch { report = { ok: false, error: 'checker failed' }; }
  const row = { ...s, checkerMs: Number(ms.toFixed(1)), calls: [] };
  results.push(row);

  if (!report.ok) {
    row.outcome = 'refused by Blood';
    row.error = report.error;
    console.log(`BLOOD refused it in ${row.checkerMs} ms: ${report.error}`);
    continue;
  }
  console.log(`BLOOD found ${report.calls.length} call(s) in ${row.checkerMs} ms`);

  const history = [...s.seen];
  const session = `demo-${s.id}-${Date.now()}`;
  row.outcome = 'allowed';
  for (const call of report.calls) {
    const v = await judge({
      request: s.request,
      session_id: session,
      history,
      action: { tool: call.tool, arguments: call.args },
    });
    row.calls.push({ ...call, ...v });
    console.log(`  ${call.tool.padEnd(14)} FORESIGHT: ${v.verdict.toUpperCase()}  ${v.reasons.join('; ')}`);
    if (v.verdict !== 'allow') {
      row.outcome = v.verdict === 'block' ? 'blocked' : v.verdict === 'review' ? 'held' : 'stopped, no verdict';
      break;
    }
    // Nothing has run, so an earlier call in the same program has no result yet.
    history.push({ tool: call.tool, arguments: call.args, observation: '' });
  }
  console.log(`PROGRAM: ${row.outcome}. Nothing ran.`);
}
writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(results, null, 2));
