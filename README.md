# Lakon

**Experimental developer preview · 0.8.0-preview.2**

Use sample data while you explore. Expect breaking changes and review generated code before relying on it. [Known limits](#limits) · [Security](SECURITY.md)

Lakon is a small language for building phone apps, web apps and websites. Describe the screens, data and server in one file. Lakon checks that the pieces fit together and turns them into TypeScript for React Native, the web and Node.

[Install Lakon](#try-it) · [Copy a prompt for your coding assistant](#build-with-a-coding-assistant) · [See a small example](#a-small-example)

## How much code does a budget app take?

We built **[Tally](#meet-tally)**, a sample app for tracking expenses, budgets and subscriptions, to measure how many tokens it takes to write the same product two ways. We built the app, server and public website once in Lakon and once in TypeScript, using the same libraries.

[![Tally used 48% fewer final source tokens in Lakon. App and server, 1,942 versus 3,982. Website, 420 versus 582. Total, 2,362 versus 4,564 in TypeScript.](docs/images/tally-tokens.svg)](showcase/tally/README.md#what-was-measured)

The finished source used **2,362 tokens in Lakon and 4,564 in TypeScript**, a 48% saving. [See what we counted](showcase/tally/README.md#what-was-measured). Prompts and earlier attempts are excluded here.

## Seven models built the same inventory app

We gave each model the same [Stockroom brief](showcase/stockroom/BRIEF.md) twice, once in Lakon and once in TypeScript with React Native. Each had to build **five screens and seven API routes** for a workshop. Members can search products, see what needs restocking and record stock movements. If two devices on the same account request the last item at once, only one request should succeed.

[![Stockroom first answers by model. Lakon used 8,785 source tokens versus 21,995 for TypeScript, saving 60.1%. Including the full prompts and replies, the saving was 10.3%.](docs/images/stockroom-tokens.svg)](showcase/stockroom/README.md)

**60.1% fewer source tokens** across the seven pairs. Including the brief, full guides and replies, the saving was **10.3%**. Both versions started with sign-in, navigation and the same UI and server libraries.

All 14 first answers passed the type and API checks. In Chrome we created a product, searched for it, received eight units, issued two and checked the history in every build. We found display issues, including one history screen that omitted the time. This was one practice app.

<details>
<summary>Compare Sonnet 5.5’s two dashboards with the same five products</summary>

| [Lakon source](showcase/stockroom/answers/claude-sonnet-5-5/stockroom.lakon) | [React Native screens](showcase/stockroom/answers/claude-sonnet-5-5/screens.tsx) and [TypeScript server](showcase/stockroom/answers/claude-sonnet-5-5/server.ts) |
| --- | --- |
| <img src="showcase/stockroom/pictures/lakon-dashboard.png" width="300" alt="Lakon dashboard showing five products, 103 units and two low-stock items"> | <img src="showcase/stockroom/pictures/ts-dashboard.png" width="300" alt="React Native dashboard showing the same inventory totals"> |

</details>

[Compare screenshots and run the code](showcase/stockroom/README.md) · [Inspect all 14 answers](showcase/stockroom/answers) · [Earlier two-feature study](showcase/token-study/README.md)

## A small example

This shared task list lets signed-in users add tasks. Open tasks appear first in bold. Completed tasks appear below in gray. The sample data includes two completed tasks.

<img src="showcase/tasks/tasks.png" width="320" alt="Tasks screen with two open tasks, two completed tasks, a Title field and an Add button">

**145 Lakon tokens vs. 422 TypeScript tokens** for the same screen and two API routes. That's **65.6% fewer source tokens**. Both versions use the same sign-in, navigation and UI components. [Compare the code and reproduce the count](showcase/tasks/README.md).

```lakon
type Task
  id: Id
  title: Text
  done: Bool

table tasks: Task

api GET /tasks
  allow signedIn
  return t in tasks sort t.done, t.title

api POST /tasks
  allow signedIn
  input title: Text max 100
  add task: Task = {title: title, done: false}
  return task

screen Tasks
  title "Tasks"
  data tasks: [Task] = GET /tasks
  list t in tasks
    text t.title muted if t.done else bold
    empty "Nothing to do"
  form "Add" -> POST /tasks
    field title: Text "Title"
```

Lakon loads the list, checks the title, saves the new task and refreshes the screen. This example opts into sign-in. The [app file](showcase/tasks/app.lakon) defines users and makes Tasks the home screen. [Run this exact example](#optional-sign-in).

## Meet Tally

In [Tally](showcase/tally/README.md), you can set a monthly budget, log expenses and see which subscriptions renew next. The [app, server and reminders](showcase/tally/Tally.lakon) share one Lakon file. The [public website](showcase/tally/Site.lakon) has its own file. [Browse the TypeScript version](showcase/tally/react).

| Monthly overview | Spending trends |
| --- | --- |
| ![Tally showing A$104.20 spent and A$2,295.80 remaining](showcase/tally/pictures/lakon-overview.png) | ![Tally showing six months and two spending categories](showcase/tally/pictures/lakon-trends.png) |

[Compare the public previews](https://tally-builds.vercel.app) or [read about receipt privacy](showcase/tally/README.md#use-the-preview).

## Why

- **Small to write.** In the Tally example, Lakon used about half as many source tokens as TypeScript with the same component library.
- **Small to learn.** The rules fit in a prompt: about 5,600 tokens for an app ([SPEC.md](lakon/SPEC.md) and [APP.md](lakon/APP.md), printed by `lakon spec`), about 5,800 for a website ([SPEC.md](lakon/SPEC.md) and [SITE.md](lakon/SITE.md), `lakon spec --site`).
- **One set of types.** A screen that calls an API that doesn't exist, sends the wrong field or loads something its role may not read doesn't compile.
- **Errors for models.** Each names the line and, where it can, what to write instead. `--json` gives them as data.
- **No lock-in.** The output is ordinary TypeScript, and your own components fit in with `use`.

## Try it

Use [Node.js](https://nodejs.org/) 22.18 or later with npm. Check your version with `node -v`. The [developer preview on npm](https://www.npmjs.com/package/@iamlukethedev/lakon) uses the `next` tag.

### Start a new app without signing in

This starter requires `0.8.0-preview.2` or newer. If npm still serves the earlier preview, [build from source](#build-from-source) to try it now.

```bash
npx @iamlukethedev/lakon@next new my-app
cd my-app
npm install
npm run web
```

Open the URL printed after **Open the web app at**. Choose **New task**, add a task, then tap **Finish**. No account, email or code is needed.

**Who can see the tasks?** The starter has one shared list. Its APIs use `allow anyone`, so anyone who can reach the server can read, add and finish tasks. This also applies if you deploy it. Keep it local and use sample data. Existing apps keep their current access rules.

Edit `my-app/lakon/tasks.lakon` to change the screen. Press Ctrl+C to stop the server. Next time run just `npm run web` from `my-app`. Keep the project lockfile to use the same compiler version.

### Optional sign-in

To restrict the list to people with accounts, follow [the steps in the starter README](lakon/template/README.md#choosing-sign-in). Define `users` and set each protected API to `allow signedIn`. For personal lists, also check ownership on every read and change.

<details>
<summary>Run the signed-in example from the screenshot</summary>

The starter includes search and a Finish button. To reproduce the simpler screenshot instead, start with a fresh folder. These commands use Git and Bash.

```bash
git clone https://github.com/iamlukethedev/Lakon.git
npx @iamlukethedev/lakon@next new tasks-demo
cp Lakon/showcase/tasks/*.lakon tasks-demo/lakon/
cd tasks-demo
npm install
npm run check
npx lakon seed ../Lakon/showcase/tasks/seed.json
npm run add-user -- demo@example.com admin
npm run web
```

For this example only, enter `demo@example.com`, choose **Send code**, and use the code printed in the terminal.

</details>

### Build from source

From the repository root, build and install your own copy in a new sibling folder.

```bash
repo="$PWD"
npm ci --prefix app
(cd lakon && npm pack --pack-destination ..)
node lakon/bin/lakon.js new ../local-app
cd ../local-app
npm install --save-dev "$repo/iamlukethedev-lakon-0.8.0-preview.2.tgz"
npm run web
```

### Build with a coding assistant

Copy this prompt into a coding assistant with terminal access.

```text
Check that Node is at least 22.18. Run npx @iamlukethedev/lakon@next new my-app in a
folder where my-app does not exist. From the new project, run npm install,
npm run check and npm run web. Tell me the URL and how to add a task.
Use the shared starter without sign-in. Use only sample data.
Keep everything local and leave existing projects alone.

Then show me where to edit the screen. For my next change, read the project's
AGENTS.md and run npx lakon spec --feature in the app folder. Edit the Lakon
source and run npm run check. Leave generated TypeScript alone.
```

For a whole app, give the assistant `npx lakon spec`. For a website, use `npx lakon spec --site`.

## Websites

A `site` is public pages that the server draws as HTML. It can stand alone or beside an app.

```bash
npx @iamlukethedev/lakon@next new my-site --site
cd my-site
npx @iamlukethedev/lakon@next dev
```

**What works**

- Pages with their own addresses, header, menu and footer; Markdown folders as articles and docs, with a table of contents and a sidebar that marks the page you are on.
- Search and filters that are kept in the address, forms and likes that call the same `api` as an app, with limits on what strangers can send.
- Light and dark, phone and wide screens, gentle movement that stops for people who ask for less.
- Sitemap, feed and social cards, once the site is told its address (`url` in the `site` block, or `LAKON_SITE_URL`).
- Pages read and link without JavaScript; one small script updates them in place.

**What it can't do**

- No pages that need a sign-in: those belong to the app.
- No components or scripts of your own on a page, only the views in [SITE.md](lakon/SITE.md).
- No uploads, payments, live updates, maps, 3D or several languages.
- One server with SQLite. Sites have been tried in Chrome only.

The rules are in [SITE.md](lakon/SITE.md); why they are shaped that way is in [docs/WEB.md](docs/WEB.md).

## Web and phones

From `my-app`, use `npm run web` for the browser. For a phone on the same Wi-Fi, run `npm run dev -- --lan` and follow the printed instructions in a second terminal. See the generated `my-app/README.md` for simulator setup.

Run `npm run build -- --web` to export the web app. The server can then serve it alongside the API.

- APIs are under `/_api` on the server (`api GET /flows` answers at `/_api/flows`), so no API path takes a page's address. Lakon source and screens write `/flows`.
- Every screen has an address, such as `/ticket-detail/…`, that survives a reload and works with Back and Forward.
- Sign-in is kept in a cookie that page scripts cannot read. There is no API address or CORS to set.
- Confirmations, date boxes and sign-in work in the browser; data reloads when you return to the window.

## Limits

The [evaluation notes](docs/EVIDENCE.md) explain the token counts and which workflows we tested and where earlier apps fell short.

- An update to an empty single-row table can report success without saving. Check that the row exists first.
- Release builds of one app ran in the Android emulator and the iOS simulator. Nobody has tried a real phone or a store submission.
- The web app is new and was tried in Chrome only. It is one page drawn in the browser: nothing is rendered on the server, so for pages that search engines must read, write a website (above).
- No payments or maps, and no files except photos. Lists can refresh themselves every few seconds; there is no instant push. Use a TypeScript component, or another tool.
- One server with SQLite. No clustering, and no tool yet for changing a table that already holds data.
- Read [SECURITY.md](SECURITY.md) before putting anything real on it.

## In this repository

| Folder | |
|---|---|
| `lakon/` | language, compiler, server runtime, examples and tests |
| `app/` | component library and its tests |
| `showcase/` | Tasks, Tally, Stockroom and the two-feature token study |
| `editors/vscode/` | syntax highlighting and errors |
| `tools/` | Token counter used by the examples and comparisons |

Other projects share the name Lakon. This project is independent.

[Contributing](CONTRIBUTING.md) · [Release notes](CHANGELOG.md) · [Apache 2.0](LICENSE) · [Third-party notices](THIRD-PARTY.md)
