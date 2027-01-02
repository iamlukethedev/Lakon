# Lakon releases

## 0.8.0-preview.2 · experimental

New apps open directly on a shared task list. Anyone who can reach the server can read, add and finish tasks. Use sample data. [Enable sign-in](lakon/template/README.md#choosing-sign-in) to restrict access to accounts. Existing apps keep their access rules.

## 0.8.0-preview.1 · npm developer preview

Run `npx @iamlukethedev/lakon@next new my-app` to create an app. The new project includes the matching CLI version in its development dependencies. Run `npm install` once in the app. See the [quick start](README.md#try-it).

## 0.8.0 experimental developer preview

This is the first public source preview. Build the command locally using the [installation guide](README.md#try-it). This earlier release was source-only.

- Write an app, its server and background jobs together, or build a public website.
- Run the Tasks example locally, explore the Tally budget tracker, or compare their source with TypeScript.
- Private photo links require a current sign-in for the account that received them. Existing projects with photos need a matching client and server update.
- New apps use patched dependencies. For existing projects, see the [upgrade instructions](lakon/README.md#upgrading-a-project).

Use sample data. The language and generated project structure may change. Testing so far includes browsers, a simulator and an emulator. Physical device testing remains open. Review the [known limits](README.md#limits) and [security guidance](SECURITY.md).
