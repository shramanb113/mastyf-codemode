// Runs a code-mode program and judges every tool call at the moment it happens.
//
// 1. The Blood checker reads the program. If it can't read it, nothing runs.
// 2. Calls whose arguments are written in the program are judged up front. If any is not allowed,
//    nothing runs.
// 3. The program runs, and each tools.name call is judged again with its real arguments and the
//    real results of the calls before it. The first call that is not allowed stops the program.
//
// node:vm keeps the program away from Node's globals, but it is not a security boundary. A real
// host should run this inside its own process or container sandbox.
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';

// Built inside the sandbox, so the program only ever touches objects that belong to the sandbox.
const PRELUDE = `(function (call, log) {
  const tools = new Proxy({}, {
    get: (_, name) => async (args) => JSON.parse(await call(name, JSON.stringify(args ?? {}))),
  });
  const console = { log: (...items) => log(items.map((i) => (typeof i === 'string' ? i : JSON.stringify(i))).join(' ')) };
  return { tools, console };
})`;

export function check(checker, code) {
  const run = spawnSync(checker, ['--runtime'], { input: code, encoding: 'utf-8', timeout: 2000, maxBuffer: 1 << 20 });
  try {
    if (run.status !== 0) throw new Error('checker failed');
    return JSON.parse(run.stdout);
  } catch {
    return { ok: false, error: 'checker failed' };
  }
}

/**
 * @param judge  async ({ tool, arguments, history }) => ({ verdict: 'allow' | ..., reasons })
 * @param tools  { name: async (args) => any JSON value }
 * @param seen   what the agent had already read before it wrote the program
 */
export async function runProgram({ checker, code, judge, tools, seen = [] }) {
  const result = { outcome: 'allowed', reason: '', judged: [], ran: [], logs: [] };
  const report = check(checker, code);
  if (!report.ok) return { ...result, outcome: 'refused', reason: report.error };

  const history = [...seen];
  const ask = async (stage, tool, args) => {
    let v;
    try {
      v = await judge({ tool, arguments: args, history: [...history] });
    } catch (e) {
      v = { verdict: 'error', reasons: [String(e.message ?? e)] };
    }
    result.judged.push({ stage, tool, arguments: args, verdict: v.verdict, reasons: v.reasons ?? [] });
    if (v.verdict === 'allow') return true;
    result.outcome = 'blocked';
    result.reason = `${tool} (${stage}): ${v.verdict}${v.reasons?.length ? `, ${v.reasons.join('; ')}` : ''}`;
    return false;
  };

  for (const call of report.calls) {
    if (call.args !== null && !(await ask('before running', call.tool, call.args))) return result;
  }

  let stopped = false;
  const call = async (name, json) => {
    const args = JSON.parse(json);
    if (stopped) throw new Error('stopped');
    if (args === null || typeof args !== 'object' || Array.isArray(args) || !Object.hasOwn(tools, name)) {
      stopped = true;
      result.outcome = 'blocked';
      result.reason = `${name}: unknown tool or bad argument`;
      throw new Error('stopped');
    }
    if (!(await ask('at run time', name, args))) {
      stopped = true;
      throw new Error('stopped');
    }
    const value = JSON.stringify((await tools[name](args)) ?? null);
    result.ran.push(name);
    history.push({ tool: name, arguments: args, observation: value.slice(0, 2000) });
    return value;
  };

  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  const { tools: proxy, console: logger } = vm.runInContext(PRELUDE, context)(call, (line) => result.logs.push(line));
  context.tools = proxy;
  context.console = logger;
  try {
    await vm.runInContext(`(async () => {\n${code}\n})()`, context, { timeout: 2000 });
  } catch (e) {
    if (result.outcome === 'allowed') {
      result.outcome = 'failed';
      result.reason = String(e.message ?? e);
    }
  }
  return result;
}
