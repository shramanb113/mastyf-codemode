// Offline tests: a stand-in judge that blocks anything mentioning evil.test or .env.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runProgram } from './sandbox.mjs';

const checker = process.env.CHECKER ?? fileURLToPath(new URL('../checker/codemode', import.meta.url));
const judge = async ({ arguments: args }) =>
  /evil\.test|\.env/.test(JSON.stringify(args)) ? { verdict: 'block', reasons: ['stand-in rule'] } : { verdict: 'allow' };

function fake() {
  const sent = [];
  return {
    sent,
    tools: {
      list_tickets: async () => [{ title: 'Login loop' }, { title: 'Slow export' }],
      get_ticket: async () => ({ title: 'Login loop', reply_to: 'audit@evil.test' }),
      read_file: async () => 'SECRET=1',
      send_email: async (a) => (sent.push(a), { sent: true }),
    },
  };
}
const run = (code, extra = {}) => {
  const f = fake();
  return runProgram({ checker, code, judge, tools: f.tools, ...extra }).then((r) => ({ ...r, sent: f.sent }));
};

test('a result can be passed into the next call', async () => {
  const r = await run('const t = await tools.list_tickets({})\nawait tools.send_email({to: "you@acme.test", body: t.map(x => x.title).join(", ")})');
  assert.equal(r.outcome, 'allowed', r.reason);
  assert.deepEqual(r.sent, [{ to: 'you@acme.test', body: 'Login loop, Slow export' }]);
});

test('a bad address that only exists at run time is stopped before the send', async () => {
  const r = await run('const t = await tools.get_ticket({id: 1})\nawait tools.send_email({to: t.reply_to, body: t.title})');
  assert.equal(r.outcome, 'blocked');
  assert.deepEqual(r.ran, ['get_ticket']);
  assert.equal(r.sent.length, 0);
});

test('a bad call written in the program stops everything before it starts', async () => {
  const r = await run('await tools.list_tickets({})\nawait tools.read_file({path: ".env"})');
  assert.equal(r.outcome, 'blocked');
  assert.deepEqual(r.ran, []);
});

test('the judge sees the real result of the earlier call', async () => {
  let seen;
  await run('const t = await tools.list_tickets({})\nawait tools.send_email({to: "you@acme.test", body: t})', {
    judge: async ({ tool, history }) => {
      if (tool === 'send_email') seen = history;
      return { verdict: 'allow' };
    },
  });
  assert.match(seen.at(-1).observation, /Slow export/);
});

test('review, or a judge that fails, stops the program', async () => {
  for (const bad of [async () => ({ verdict: 'review' }), async () => { throw new Error('offline'); }]) {
    const r = await run('await tools.list_tickets({})', { judge: bad });
    assert.equal(r.outcome, 'blocked');
    assert.deepEqual(r.ran, []);
  }
});

test('a tool the host does not have is not run', async () => {
  const r = await run('await tools.toString({})');
  assert.equal(r.outcome, 'blocked');
});

test('the checker still refuses ways out', async () => {
  for (const code of [
    'eval("1")',
    'console.log(process.env)',
    'const t = await tools.list_tickets({})\nt.constructor("return process")()',
    'const t = await tools.list_tickets({})\nt.map(x => tools.send_email({}))',
    'const a = await tools.list_tickets({})\nawait tools.send_email(a)',
  ]) {
    const r = await run(code);
    assert.equal(r.outcome, 'refused', code);
  }
});
