This app is written in Lakon. Read `SPEC.md` (the language) and `APP.md` (what an app adds) before editing anything; use only what they list.

- Edit the `.lakon` files in `lakon/`. After every edit run `npm run check` (`npx --no-install lakon check --json` for machine-readable errors) and fix what it reports. `npx --no-install lakon check --fix` first writes the corrections that are certain.
- Do not edit `src/lakon/generated/` or `server/`: they are rebuilt from `lakon/`.
- Your own components, for `use Name(...)`, go in `src/lakon/components/Name.tsx`.
- For a website in the same project (`site`, `page`), also read what `lakon spec --site` prints.
