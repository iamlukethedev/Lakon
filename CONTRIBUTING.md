# Contributing to Lakon

For a bug report, include a minimal example with invented data, the expected result, the actual result and your Node version. Report security issues [privately](SECURITY.md).

Use Node 22.18 or later. From the repository root, install the pinned packages and build the command.

```sh
npm ci --prefix app
npm ci --prefix tools
npm ci --prefix editors/vscode
npm run build --prefix lakon
```

The language is defined by [SPEC.md](lakon/SPEC.md) together with [APP.md](lakon/APP.md) or [SITE.md](lakon/SITE.md). Keep the combined app reference within 5,600 o200k_base tokens. Start a fix with a failing test. Change generators at the source and use `npm run lakon --prefix app` to regenerate the test apps.

Run the checks in order. The smoke test needs the network. The optional migration test for the private 0.6.0 package runs only when that archive is present.

```sh
(cd lakon && npm test && npm run typecheck && node ../app/node_modules/typescript/bin/tsc -p server)
(cd lakon/server && node --test "test/*.test.ts")
(cd app && npm test && npm run typecheck && npm run lint)
(cd editors/vscode && npm test)
(cd lakon && npm run smoke)
```

For changes to sign-in, authorization, data storage, photos or public sites, request an independent security review. Keep passwords, session tokens, local databases and personal details out of commits and issue reports.
