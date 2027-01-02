# Tasks

[Run the example](../../README.md#optional-sign-in) or compare [the Lakon feature](tasks.lakon) with [the TypeScript screen](Tasks.tsx) and [its server](server.ts).

<img src="tasks.png" width="320" alt="Two open tasks above two completed tasks and an Add form">

The list is shared by everyone signed in to this app. It supports listing and adding tasks. The [sample data](seed.json) supplies the completed rows. This example has no button to change a task's status.

## What we counted

| Finished feature | Source tokens |
| --- | ---: |
| Lakon screen, table and two routes | 145 |
| TypeScript screen | 281 |
| TypeScript table and two routes | 141 |
| TypeScript total | 422 |

The Lakon source used 277 fewer tokens, a 65.6% saving. The counter uses o200k_base on each file separately, including whitespace. It checks that the code in the main README matches the Lakon file. From the repository root, run the following commands.

```sh
npm ci --prefix tools
node showcase/tasks/measure.mjs
```

Both versions use the same [app setup](app.lakon), navigation, sign-in, UI components, sorting helper and server runtime. Those shared parts, the sample rows, generated files, prompts and revisions are outside the count. The TypeScript version was written with the Lakon output available. This is a comparison of two implementations of one feature. It does not measure model usage during development.

## What we checked

We built the web app and captured the Lakon screen in Chrome at 390 × 560. For the TypeScript check, we mounted `src/Tasks.tsx` in the same navigation slot and registered the routes and task table from `server/server.ts` with the same account table. Both versions passed type checks and produced identical screenshots after signing in. Adding “Arrange flowers” refreshed the list and placed it above “Pick up the prints” in both versions.
