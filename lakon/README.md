# Lakon

**Experimental developer preview** · [Source and examples](https://github.com/iamlukethedev/Lakon) · [Security](https://github.com/iamlukethedev/Lakon/blob/main/SECURITY.md)

A small language AI models write to describe apps and websites. It compiles to an Expo client, server-drawn web pages and a Node server, in TypeScript.

## Try it

Use Node.js 22.18 or newer with npm. Start in a folder where you can create a new project.

```sh
npx @iamlukethedev/lakon@next new my-app
cd my-app
npm install
npm run web
```

Open the address Lakon prints. You can add and finish tasks immediately. Edit `lakon/tasks.lakon` to change the screen.

**This is a shared demo.** Anyone who can reach the server can read, add and finish tasks, even after deployment. Use sample data. For private tasks, [enable sign-in](#choosing-sign-in) before sharing the server.

For a standalone website, run `npx @iamlukethedev/lakon@next new my-site --site`, then `cd my-site` and `npx @iamlukethedev/lakon@next dev`.

## Commands

Inside an installed app use `npx lakon` in place of `lakon` below.

```bash
lakon new my-app            # an app that runs
lakon new my-site --site    # a website that runs
lakon dev                   # check, build, watch and serve
lakon upgrade               # after installing a newer lakon: renew what it copied into the project
lakon check --json          # errors as data, for a model
lakon spec                  # the language of an app, for a prompt
lakon spec --feature        # screens and APIs when the app and sign-in already exist
lakon spec --site           # the language of a website
```

Needs Node 22.13 or later. Experimental: read `SPEC.md` first, then `APP.md` for an app or `SITE.md` for a website.

## Upgrading a project

For apps with private photos, update the client and server together. Private photo requests now need the account that received the link. Existing links stop working after the update. Reload the screen to get fresh ones. Native clients send their session token only to local signed photo paths. Web clients use the same-origin session cookie.

Install the newer package, then run `npx lakon upgrade` in the project. `lakon build` and `lakon dev` say when there is something to renew. It rewrites the runtime (`src/ui`, `src/lakon`, `src/shared`), the rules (`SPEC.md`, `APP.md`, `SITE.md`), `AGENTS.md`, `App.tsx`, `index.ts` and the `tsconfig` files where you have not edited them, and adds new ones. Files you edited or removed, and links, are left and listed. It names packages your `package.json` lacks and installs nothing. `.lakon-files.json` records what was written: commit it.

### Existing apps made before the dependency fixes

New apps include two npm overrides for the packages Expo and React Native SVG use. For an existing app, `npx lakon upgrade` prints any missing or outdated settings and leaves your package file alone. Review any existing overrides first. For an app with the original dependencies, run these commands in the app folder.

```sh
npm pkg set "overrides.@expo/fingerprint.minimatch=11.0.33"
npm pkg set "overrides.react-native-svg.css-select=7.0.0"
npm install
npm audit
npm run typecheck
```

Commit both `package.json` and `package-lock.json`. A standalone website uses neither of these packages.

## Websites

A `site` is public pages that the server draws as HTML. After `lakon new my-site --site`, run `lakon dev` in the folder and edit `lakon/`. `lakon add site` puts one beside an app.

What works: pages with a menu and footer, Markdown folders as articles and docs, a sidebar and a table of contents, search and filters kept in the address, forms and likes, light and dark, phone and wide screens, and a sitemap, feed and social cards once the site is told its address (`url` in the `site` block, or `LAKON_SITE_URL`).

What it can't do: pages that need a sign-in, components or scripts of your own on a page, uploads, payments, live updates, maps, 3D or several languages. One server with SQLite. Sites have been tried in Chrome only.

## Choosing sign-in

The starter omits `users` and uses `allow anyone`. To require an account, follow the [private Tasks example](https://github.com/iamlukethedev/Lakon/tree/main/showcase/tasks). Add its user configuration and change every protected API to `allow signedIn`. Signed-in users still share the list. For personal lists, also check ownership on every read and change.

Email codes remain the default with `users`. Keep `email: Email` for recovery by email. Adding `password: Password` keeps first-time verification. You can put a message on the users line, for example `users people: Person else "Wrong details."`. Email users still see first-time code instructions because the server gives the same response for an unverified account and a failed password.

For immediate sign-in by password, use the following account type. Use `username: Email` instead of `username: Text` for a field labelled Email. It checks the format only. It never verifies mailbox ownership.

```lakon
type Person
  username: Text
  password: Password
  role: owner
```

For a username app that needs a wait after five consecutive failures in a day, the following line sets the normal error and a ten-minute lock. The lock duration can be 5 to 60 whole minutes. Leave off the lock to keep the default limits. Read the [account and network limits](../SECURITY.md#passwords) before enabling it. An account-wide lock also blocks the owner on another device.

```lakon
  users people: Person else "Wrong details." lock 10m "Wait ten minutes."
```

Names are unique without regard to case and fixed at creation. A single role works. Omitting the role on a username account gives it the one fixed role `member`. Use `role: owner | member` for two. Public screens can use `button "Staff" -> signIn` to return to the built-in sign-in form. Keep private screens behind sign-in.

For a list on an account, repeat the field for each item, as in `--field days=2 --field days=4`. Use `--empty-list days` for an empty list.

For a username account, pipe one password line from a trusted source into `lakon add-user <username> <role>`. Keep passwords out of command arguments and seed files. Omit username accounts from seed data. A registration form can instead send a Password field to an API that adds the account. Assign the role on the server.

For invitation registration, put the invitation and username checks first in the API. Use `let`, `load` and `require` before any branch or write. The form reports blank required fields first. These server checks then take priority over password length and confirmation errors. A failed password check leaves the invitation usable. Confirmation stays on the device.

To open a private screen after successful sign-in, write `form "Create account" -> POST /join then go Profile`. Choose a screen the new role can open. Omit the destination for the usual starting screen or use `then signIn` for manual sign-in.

Username accounts have no email confirmation or password reset. Anyone who sets the initial password knows it. Prefer self-registration or provision accounts only through someone trusted with that access. Removing a row revokes the account. Recreating it gives it a new ID. Switching an existing database between modes is refused. Back up data before planning a migration.
