# Lakon for VS Code

- Highlighting for `.lakon` files (Lakon 0.8 developer preview), 2-space indentation and folding.
- Snippets: `screen`, `form`, `api`, `flow`, `table`, `app`.
- Problems from `lakon check --json` when a `.lakon` file is opened or saved, with quick fixes where the compiler offers one. A folder with its own `app` is checked as its own project, as the CLI does.

The check runs only in trusted workspaces, without a shell, and stops after `lakon.timeout`.

## Settings

| Setting | |
|---|---|
| `lakon.cliPath` | The `lakon` command. A `.ts` or `.js` file is run with `node`. Default: `node_modules/.bin/lakon`, else `lakon` on PATH. |
| `lakon.projectPath` | Folder to check, relative to the workspace folder. |
| `lakon.timeout` | Milliseconds, default 15000. |

`node` must be on the PATH the editor sees. On Windows, set `lakon.cliPath` to the compiler's `cli.ts`: the `.cmd` shim cannot be run without a shell.

## Develop

No build step. `npm install && npm test`. `EDITOR_BIN=<VS Code or Cursor binary> test/host/run.sh` runs it in a real editor.
