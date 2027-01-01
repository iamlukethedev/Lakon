# {{name}}

An app written in [Lakon](SPEC.md) (see also [APP.md](APP.md)): `lakon/` holds the source, `src/` the app for phones and the web, `server/` the backend.

```sh
npm install
npm install -D <path to lakon-0.8.0.tgz>
npm run dev
```

In a second terminal:

```sh
npm run add-user -- you@example.com admin
npm start
```

After installing a newer lakon, run `npx lakon upgrade`: it renews what lakon copied here and you did not edit.

Sign in with that email. The code appears in the `npm run dev` terminal.

For the web app, run `npm run web` instead of `npm run dev`, and open the address it prints. Neither uses Expo's usual port, 8081.

If your users type has more required fields, give each one as `--field name=value`, such as `npm run add-user -- you@example.com admin --field name="Ann Lee"`. A command with a field missing says what to type.

- Simulator: nothing else to set.
- Phone on the same Wi-Fi: `npm run dev -- --lan`, then start the app with the command it prints.
- Android emulator: `adb reverse tcp:3000 tcp:3000`.

## One server for the web and the phones

```sh
npm run build -- --web
```

The server answers every API under `/_api`: `api GET /orders` is at `/_api/orders`, which is the address to give another service that calls it.

This exports the web app to `server/web`. The production server below then gives both the web app and the API at its own address, and needs no `EXPO_PUBLIC_API_URL` or CORS. Restart it after a new build. In a browser the sign-in is kept in a cookie that page scripts cannot read; it needs HTTPS anywhere but on `localhost`.

## Production server

Run `npm run build`, then `node --experimental-strip-types server/main.ts` with:

- `LAKON_SECRET` (optional): a long random string, at least 32 characters, that signs the sign-in tokens. Without it one is made and kept beside the database, in `app.db.secret`: keep that file private and with the database.
- `LAKON_EMAIL_WEBHOOK_URL` and `LAKON_EMAIL_WEBHOOK_KEY`: what sends the email. The URL must be `https://`.
- `HOST`: the address to listen on, such as `0.0.0.0`. Without it only this machine can reach the server.
- `LAKON_TRUST_PROXY=1`: behind a reverse proxy of yours, and only then.
- `PORT` (3000 by default) and `DB` (the database file).

Put it behind HTTPS. Add the first person on the server, with the same variables:

```sh
node --experimental-strip-types server/main.ts --add-user you@example.com admin
```

## Build the phone apps

First change the app ids in `app.json`: `ios.bundleIdentifier` and `android.package` are `{{id}}`, a placeholder. Use a domain you own, backwards. A store will not let you change it later.

A release build takes the server's address from `EXPO_PUBLIC_API_URL`, set on the command or in `.env.production`. Without it, or with plain `http://` to a public host, the app shows why instead of starting. `.env.development` is for development only.

```sh
export EXPO_PUBLIC_API_URL=https://api.your-domain.com
npx expo prebuild
(cd android && ./gradlew assembleRelease)   # an APK to install; bundleRelease makes the file for Google Play
open ios/*.xcworkspace                      # Xcode: pick your team under Signing, then Product > Archive
```

To try a release build against the server on this machine, set `EXPO_PUBLIC_API_URL=http://localhost:3000`. Android may block plain `http://` in a release build.

For the stores you also need: an Apple Developer account and a Google Play developer account, your own upload key for Android (the generated project signs with a debug key), icons and screenshots, a privacy policy, and a way for reviewers to sign in.
