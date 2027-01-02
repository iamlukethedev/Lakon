# {{name}}

An app written in [Lakon](SPEC.md) (see also [APP.md](APP.md)): `lakon/` holds the source, `src/` the app for phones and the web, `server/` the backend.

```sh
npm install
npm run web
```

Open the address Lakon prints. You can add and finish tasks immediately. Edit `lakon/tasks.lakon` to change the screen.

**This is a shared demo.** Anyone who can reach the server can read, add and finish tasks, even after deployment. Use sample data. For private tasks, [enable sign-in](#choosing-sign-in) before sharing the server.

For a phone or simulator, stop the web server, run `npm run dev` and run `npm start` in a second terminal.

After installing a newer Lakon, run `npx lakon upgrade` to refresh files you have not edited.

## Choosing sign-in

For a list shared only by signed-in users, append the following to `lakon/app.lakon` immediately after the tabs line.

```
  users people: Person

type Person
  id: Id
  email: Email
  role: admin | member

table people: Person
```

In `lakon/tasks.lakon`, replace all three `allow anyone` lines with `allow signedIn`. Stop the server, run `npm run check`, then `npm run add-user -- demo@example.com admin` and `npm run web`. Enter that address and use the code printed in the terminal. All accounts still share one list. For individual lists, enforce ownership on every read and change.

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
- For email sign-in only, `LAKON_EMAIL_WEBHOOK_URL` and `LAKON_EMAIL_WEBHOOK_KEY`: what sends the email. The URL must be `https://`.
- `HOST`: the address to listen on, such as `0.0.0.0`. Without it only this machine can reach the server.
- `LAKON_TRUST_PROXY=1`: behind a reverse proxy of yours, and only then.
- `PORT` (3000 by default) and `DB` (the database file).

Put it behind HTTPS. For email sign-in, add the first person on the server, with the same variables:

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

For the stores you also need: an Apple Developer account and a Google Play developer account, your own upload key for Android (the generated project signs with a debug key), icons and screenshots, a privacy policy, and reviewer access if sign-in is enabled.
