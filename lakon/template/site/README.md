# {{name}}

A website written in [Lakon](SPEC.md) (see also [SITE.md](SITE.md)). `lakon/` holds the source: the pages, the Markdown and the pictures. `server/` is built from it.

```sh
npx @iamlukethedev/lakon@next dev
```

Open <http://localhost:3000>. Save a file and the page reloads. It needs Node 22.13 or later and npm. The website runs without a local install.

## Production

```sh
npx @iamlukethedev/lakon@next build
```

`server/` then holds everything the site needs. Copy it to any machine with Node, and there run `node main.ts` (before Node 22.18, `node --experimental-strip-types main.ts`) with:

- `LAKON_SITE_URL`: the address people use, such as `https://example.com`. The sitemap, the feed and the links shared to others are made from it. `url "https://example.com"` in the `site` block says the same; the variable wins over it.
- `LAKON_SECRET` (optional): a long random string, at least 32 characters. When the site needs one (it keeps a like or a vote per visitor) and this is not set, one is made and kept beside the database, in `app.db.secret`. Keep that file private and keep it with the database.
- `HOST`: the address to listen on, such as `0.0.0.0`. Without it only this machine can reach the site.
- `LAKON_TRUST_PROXY=1`: behind a reverse proxy of yours, and only then.
- `PORT` (3000 by default) and `DB` (the database file, which holds what visitors send).

Put it behind HTTPS.
