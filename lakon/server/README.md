# Lakon server runtime

Node 22, no dependencies, one SQLite file. See `example/`.

## For generated code

All from `index.ts`:

```ts
step.load(name, table, (vars, data) => id, (step) => [...], { when?, retry?, onFail? })
step.add(name, table, (vars, data) => fields, (step) => [...], { when?, retry?, onFail? })
roundMoney(value: number): number
```

A row missing at `load` stops the flow, or moves the loop on; a false `when` skips the load. `t.money()` and `t.email()` normalise what is stored; a request with part of a penny is refused. `route(..., { before })` runs ahead of the 400 for bad input, so that `ctx.load` can answer 404 first. Screens round in `pure.ts`.

## Sites

`site/index.ts` draws public pages; give the result of `site({...})` as `site` in the config. With a site, it has `/`; a web app beside it is served under `/app` (build it with `"experiments": {"baseUrl": "/app"}`), and other unknown addresses get the site's "not found".

```ts
import { page, site, view as v } from './site/index.ts';

const Recipe = page({
  path: '/recipes/{slug}',
  load: (ctx) => ({ recipe: ctx.api(`/recipes/${encodeURIComponent(ctx.params.slug!)}`) }), // 404: "not found"
  title: ({ recipe }) => recipe.title,
  render: ({ recipe }) => [v.text(recipe.title, { style: 'title' }), v.button('Like', { send: `/recipes/${recipe.id}/like`, toast: 'Thanks' })],
});
await serve({ ...config, site: site({ name: 'Salt', url: 'https://salt.example', pages: [Recipe] }) });
```

- `load` gets `params`, `state`, `now`, `today`, `api(path)`, `found(x)`, `notFound()`: no request and no user, so a kept page is the same for everyone.
- `v.markdown` draws at most 20,000 blocks, cells and marks (200 headings with addresses); the rest is words. Drawn documents are kept within a quarter of `cacheBytes`.
- Addresses made of stored values: `urlPart(value)` instead of `encodeURIComponent`, which throws on half a character and leaves `..`.
- A button or form whose address is a path that cannot be sent to (a `..` from stored data) is drawn disabled and logged once; another site's address is an error.
- An `api` a page loads that refuses is shown with its status and message.
- A page is kept until a table it read changes (triggers count in `lk_site_versions`), a minute if it used `now` or `today`. `keep: false` draws it every time.
- `url` (or `LAKON_SITE_URL`) makes canonical links, `sitemap.xml` and `feed.xml`; `paths(ctx)` lists the addresses of a page with parameters.
- `content(folder, shape)` reads `*.md`; `{ deep: true }` reads folders too, the slug then being the path, and a page path ending `{*slug}` takes it. The fields at the top are a strict part of YAML (quoted text, `[a, b]`, `- item`, `- key: value`); anything else is an error with its line. `readingTime(body)` is minutes. In dev changes are picked up and the browser reloads itself, as it does after a restart. `public: folder` is served under `/files/`.
- `llms.txt` lists the pages. A project started without `site` drops the triggers.
- A `POST` form or button works without scripts: a same-origin urlencoded post to the page, `allow anyone` only, never signed in. Not for `confirm`, other methods or forms with a date and time.
- Under `allow anyone`, `ctx.visitor` tells one visitor from another: see SECURITY.md. Never to pages.
- `theme` takes the app's `Theme` (`light`, `dark`, `shape`), plus `scheme: 'light' | 'dark'` to fix one.

## Crash guarantees

- A request and each database step are one transaction.
- A finished step never runs again.
- `email` and `POST` are at-least-once, keyed `runId:step`, the message fixed at the first attempt. `retry n` means at most n+1 tries, n+2 after a crash. Message functions run on each attempt.
- A 30 s lease stops two processes committing a step; a longer stall can duplicate it.

## Sign-in

`users: {table, email, role}` enables emailed codes.

| Request | Reply |
|---|---|
| `POST /_signin {email}` | `{challenge}`, always |
| `POST /_signin/verify {challenge, code}` | `{token, user: {id, role}}`; 400; 429 |
| `GET /_me` | `{id, role}` or 401 |
| `POST /_signout {all?}` | 204 |

Send `authorization: Bearer <token>`. Tokens last 30 days; past halfway replies carry a new one in `x-lakon-token` until you use it. `addUserCommand(config)` handles `--add-user email role [--field name=value]` and `--sign-out email`.

`serve` uses `LAKON_SECRET` (32+ characters) or keeps one in `<db>.secret` (see SECURITY.md); `createApp` needs it given. With no `users`, no custom `auth`, no secret and every api `allow anyone`, `serve` checks no tokens. For email set `LAKON_EMAIL_WEBHOOK_URL` (HTTPS) and `LAKON_EMAIL_WEBHOOK_KEY`; it receives `{to, subject, body}` with a bearer key. Behind one proxy of yours that appends to `x-forwarded-for`, set `LAKON_TRUST_PROXY=1`.

**`--dev`** is for your own computer. Without `users`, anyone reaching the port can be admin. With them it prints codes (if no webhook), and ignores `x-user` unless the config sets `devHeaders: true`.

**Guessing** 8 digits, for an attacker knowing N accounts, with unlimited networks: wrong guesses settle near the larger of 200 and 120×N a day. That is 0.0002% a day for one account; for 100, 0.012% a day, 0.4% over 30 days; for 1000, 0.12% a day, 3.5% over 30 days. Past 200 the log says so. A flood from fresh networks can still block a first sign-in.

**Timing** The built-in webhook sends from another thread. Guessing from `/_health` timings which emails exist: 100% right before, now 56% (chance 57%; 300 tries, loopback, 18 cores). A custom `sendEmail` still leaks (75%). Unmeasured on one core or a network.

## Operating

- All processes on a database must register the same flows, or unfinished runs fail.
- A run whose flow changed fails. Pass `version` (a source hash), or changes inside step functions go unseen.
- A failure in `for` without `onFail` ends that item, noted in the run's `error`.
- A change from another website's page is refused (see SECURITY.md); list other origins in `cors`.
- Stored text must be well formed. Files served have an `etag` and answer one `range`.
- A custom `authenticate` is asked again after a body arrives, and requires `content-type: application/json` on POSTs.
- Startup refuses rows unlike their types.
- Runs and the outbox are kept `keepDays` (30), in plain text.
- Emails in the users table are unique ignoring case. Other tools cannot write that table.
- The default host is 127.0.0.1.

## Limits

- Rate limits: sign-in, and writes to an `allow anyone` api by a caller not signed in (429 with `Retry-After`): 60 a minute and 600 an hour for one address at one api, three times that at all of them (`perAddressAll`), 1800 and 30000 for everyone together, bodies to 16000 bytes. Held in memory, per process. Set with `openWrites`, or `openWrites: false`. Enough addresses can use up the total.
- Pictures (`t.photo()`): a JPEG of 3 MB and 2,560 px a side; 30 uploads an hour (each picture is one, and a handler that copies a stored one adds one) and 100 MB a person, 1 GB in all. A copy is kept for whoever asks for it (in a flow, for who sent the original), so nobody signed out can make one. A route that takes one allows 4 MB more body for each and `uploadMs` (60 s) for it to arrive; one upload a person at a time, about 64 MB of them at once (429, 503). All else in such a body is held to `bodyLimit`. A flow keeps no picture between steps: it fails rather than lose one. Readers who have not taken them hold `pictureWaitingBytes` at most on public addresses, and as much again on signed links. `/files/_p/` answers no `range`.
- Without `users`, tokens cannot be revoked.
- `list` reads the whole table.
- SQLite is synchronous: another writer can stall this one.
- `every: '1d'` drifts; `every: 'day at 08:00'` and `'monday at 08:00'` follow the server's clock, and a missed run happens once. An unanswered `ask` blocks its schedule.
- `for` rechecks its condition up to an item's first database step.
- `GET` handlers cannot change data.

## Checks

```
node ../../app/node_modules/typescript/bin/tsc -p .
node --test test/*.test.ts     # some need openssl
```
