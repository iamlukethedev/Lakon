This website is written in Lakon. Read `SPEC.md` (the language) and `SITE.md` (pages, content and views of a website) before editing anything; use only what they list.

- Edit `lakon/`: the `.lakon` files, the Markdown in the content folders and the pictures in `lakon/files/`. After every edit run `lakon check` (`lakon check --json` for machine-readable errors) and fix what it reports. `lakon check --fix` first writes the corrections that are certain.
- Do not edit `server/`: it is rebuilt from `lakon/`.
