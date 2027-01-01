# Lakon

**Experimental developer preview · 0.8.0**

Use sample data while you explore. Expect breaking changes and review generated code before relying on it. [Known limits](#limits) · [Security](SECURITY.md)

Lakon is a small language for building phone apps, web apps and websites. Describe the screens, data and server in one file. Lakon checks that the pieces fit together and turns them into TypeScript for React Native, the web and Node.

[Install Lakon](#try-it) · [Copy a prompt for your coding assistant](#build-with-a-coding-assistant) · [See a small example](#a-small-example)

## How much code does a budget app take?

We built **[Tally](#meet-tally)**, a sample app for tracking expenses, budgets and subscriptions, to measure how many tokens it takes to write the same product two ways. We built the app, server and public website once in Lakon and once in TypeScript, using the same libraries.

[![Tally used 48% fewer final source tokens in Lakon. App and server, 1,942 versus 3,982. Website, 420 versus 582. Total, 2,362 versus 4,564 in TypeScript.](docs/images/tally-tokens.svg)](showcase/tally/README.md#what-was-measured)

The finished source used **2,362 tokens in Lakon and 4,564 in TypeScript**, a 48% saving. [See what we counted](showcase/tally/README.md#what-was-measured). Prompts and earlier attempts are excluded here.

## Token savings by model

[![Seven models built two practice features. With the short guide, Lakon used 2,282 source tokens versus 6,850 in TypeScript, saving 66.7%. Prompts plus replies used 19,376 versus 75,625 tokens, saving 74.4%.](docs/images/feature-tokens.svg)](showcase/token-study/README.md#shorter-prompts)

All seven models built a reading list and a locker claim screen with their APIs. **14 of 14 answers in each language passed the type checks and API tests on the first try.** We did not test screen interactions.

The chart compares 14 fresh answers using [`lakon spec --feature`](lakon/FEATURE.md) with the original TypeScript answers. Only Lakon got a shorter guide. With the [original full guides](showcase/token-study/README.md), Lakon used 12.9% more tokens including prompts and replies. The 74.4% saving applies to this particular setup.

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

Lakon loads the list, checks the title, saves the new task and refreshes the screen. The [app file](showcase/tasks/app.lakon) supplies sign-in and makes Tasks the home screen. [Run this exact example](#try-it).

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

You'll need Git, access to this repository and [Node.js](https://nodejs.org/) 22.18 or later with npm. Run `node -v` to check your version. Lakon isn't on npm yet. These commands build it locally and install it only in your new app.

### 1. Build Lakon

Start in a folder where you can create two new folders, `Lakon` and `my-app`. Use Terminal on macOS or Linux, or Git Bash on Windows. If you already have the repository, start in its root and skip the first two lines.

```bash
git clone https://github.com/iamlukethedev/Lakon.git
cd Lakon
npm ci --prefix app
(cd lakon && npm pack --pack-destination ..)
```

### 2. Create the example

From the repository root, create a fresh project. The two copy commands replace its starter screens with the smaller example above. Run the block together so the shell remembers where the repository is. Skip both copies and the seed command if you prefer the starter with search and a Finish button.

```bash
repo="$PWD"
node lakon/bin/lakon.js new ../my-app
cp showcase/tasks/app.lakon ../my-app/lakon/app.lakon
cp showcase/tasks/tasks.lakon ../my-app/lakon/tasks.lakon
cd ../my-app
npm install
npm install --save-dev "$repo/lakon-0.8.0.tgz"
npm run check
npx lakon seed "$repo/showcase/tasks/seed.json"
npm run add-user -- demo@example.com admin
```

### 3. Open the app

```bash
npm run web
```

Open the URL printed after **Open the web app at**. Enter `demo@example.com` and choose **Send code**. In local development the eight-digit code appears in the terminal running the app. Enter it in the browser, type a title and press **Add**. The new task should appear in alphabetical order.

Edit `my-app/lakon/tasks.lakon` to change the screen. Press Ctrl+C to stop the server. Next time, run `npm run web` in `my-app`. You only need to seed the data and add the user once.

### Build with a coding assistant

Open this repository in a coding assistant with terminal access. Copy this prompt to have it set up the example for you.

```text
Set up the Tasks example from the Try it section of README.md on this computer.
Check that Node is at least 22.18. Build Lakon from this checkout and install
the local package in a new sibling project. If my-app already exists, choose
a fresh folder. Use the actual paths to the checkout and the new project.
Copy the two Lakon files from showcase/tasks, load the sample data, create
the demo account and run the checks. Start the web app and tell me the URL,
the demo email and where to find the sign-in code. Keep everything local.

Then show me where to edit the screen. For my next change, read the project's
AGENTS.md and run npx lakon spec --feature in the app folder. Edit the Lakon
source and run npm run check. Leave generated TypeScript alone.
```

For a whole app, give the assistant `npx lakon spec`. For a website, use `npx lakon spec --site`.

## Websites

A `site` is public pages that the server draws as HTML. It can stand alone or beside an app.

```bash
# From the repository root after step 1
repo="$PWD"
node lakon/bin/lakon.js new ../my-site --site
cd ../my-site
node "$repo/lakon/bin/lakon.js" dev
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

The [evaluation notes](docs/EVIDENCE.md) explain the token counts and why the results on two small features do not predict full app correctness.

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
| `showcase/` | Tasks, Tally, the seven-model comparison and a website beside its Next.js twin |
| `editors/vscode/` | syntax highlighting and errors |
| `tools/` | Token counter used by the examples and comparisons |

Other projects share the name Lakon. This project is independent.

[Contributing](CONTRIBUTING.md) · [Release notes](CHANGELOG.md) · [Apache 2.0](LICENSE) · [Third-party notices](THIRD-PARTY.md)
