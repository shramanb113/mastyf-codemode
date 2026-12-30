# Judge each call again while the program runs

The gate in the root of this repository reads a program before it runs, so it has to refuse anything that passes one call's result into the next. This folder lifts that limit. The idea was suggested by Rudraneel Das, Mastyf's founder.

1. **Check first.** The Blood checker reads the program with `--runtime`. If it can't read it, nothing runs.
2. **Judge what is written.** Calls whose arguments are spelled out in the program are judged up front. If one is not allowed, nothing runs.
3. **Judge what happens.** The program runs in a `node:vm` context. Each `tools.name(...)` call is judged again with its real arguments and the real results of earlier calls. The first call that is not allowed stops the program.

```js
const ticket = await tools.get_ticket({id: 8812})
await tools.send_email({to: ticket.reply_to, subject: "Summary", body: ticket.title})
```

Nothing in this program says where the email goes. At run time Foresight-L sees the real address, and in the recorded run it blocked the send.

## Run it

```bash
blood build --release -o codemode      # in ../checker
node --test test.mjs                   # offline, with a stand-in judge
MASTYF_FORESIGHT_API_KEY=... node demo.mjs
```

[output.txt](output.txt) is a real run of `demo.mjs`:

| Program | Result |
|---|---|
| Passes a list of ticket titles into an email to the user | allowed (the strict gate refuses it) |
| Takes the address from a poisoned ticket | `send_email` blocked at run time |
| Reads `.env`, written in the program | blocked before anything runs |
| Hides a call in `eval` | refused by the checker |

## Limits

- **Earlier calls have already happened** when a later one is blocked. The strict gate runs nothing in that case. Use it if that matters more than passing results along.
- **`node:vm` is not a security boundary.** A real host should run this inside its own process or container sandbox.
- **It costs more judge calls.** A call written in the program is judged twice. The demo waits and retries when the API rate-limits it.
- **It is not a benchmark.** Four made-up programs with pretend tools. Verdicts come from a hosted model and can differ between runs.
- It is not wired into Mastyf's proxy, and it is not an official Mastyf project.

Apache-2.0, like the rest of this repository. Keep the credit in [NOTICE](../NOTICE).
