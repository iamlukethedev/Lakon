# Tally

A personal spending tracker in Australian dollars. The [Lakon app](Tally.lakon) includes its server, storage rules and scheduled email in one file. The [website](Site.lakon) has a home page and a guide. The other version pairs [React Native screens](react/_app.tsx) with a [TypeScript server](react/main.ts) and a [server-rendered TypeScript website](react/site.ts).

## Screenshots

The same fictional purchases and monthly budget in both builds, shown in Chrome at phone width.

| Lakon | React Native and TypeScript |
| --- | --- |
| ![Lakon overview](pictures/lakon-overview.png) | ![React overview](pictures/react-overview.png) |
| ![Lakon trends](pictures/lakon-trends.png) | ![React trends](pictures/react-trends.png) |

[Website in Lakon](pictures/lakon-desktop.png) · [Website in TypeScript](pictures/react-desktop.png)

## Use the preview

Both versions serve the website at `/`, instructions at `/guide` and the signed-in app at `/app/`. Use fictional data. Register a test email such as `demo@example.com`, then enter it in the upper field and choose **Send code**. The local preview prints the code in its terminal. Each version has a separate database. A new build starts fresh.

Set a monthly limit in Account. Add a plan due today, mark it paid and add a purchase in Expenses. Check Overview and Trends. Future commitments are separate from spending. Each payment records today's date and advances one period from the original renewal day. A late plan stays due until you record the payment or stop tracking it. This app neither pays bills nor cancels services.

Reminders run at 08:00 server time for opted-in plans due three calendar days later. A plan added after that run misses that reminder. Keep the device and server in the same time zone and refresh after midnight. The preview keeps all email local.

**Receipt privacy** — A personal summary exposes only the owner's receipt links. Opening a receipt requires a valid link and a current sign-in for the owner. A copied link fails for another account or a signed-out visitor. Links expire within eight hours and stop working when the receipt is deleted. Keep sensitive receipts out of the preview.

## Reproduce

Use Node 22.18 or later with the repository's existing app and tools installs. From the repository root run

```sh
(cd lakon && npm run build)
node showcase/tally/build.mjs
```

The first line gives the temporary build directory. Use it as BUILD below. The starter contributes only project scaffolding and runtime libraries. The build moves the starter features aside for both apps.

```sh
BUILD=/path/printed/on/the/first/line
node showcase/tally/measure.mjs "$BUILD"
node showcase/tally/verify.mjs "$BUILD"
node showcase/tally/preview.mjs "$BUILD"
```

Verification checks both builds, including receipt access by browser cookie and phone token. To export the native bundles, run the following from the repository root after setting BUILD.

```sh
for version in lakon react; do
  (cd "$BUILD/$version" && node node_modules/expo/bin/cli export --platform ios --platform android --output-dir native)
done
```

## What was measured

| Final source | Lakon tokens | TypeScript tokens | Lakon nonblank lines | TypeScript nonblank lines |
| --- | ---: | ---: | ---: | ---: |
| App and server | 1,942 | 3,982 | 188 | 284 |
| Website | 420 | 582 | 37 | 39 |
| Combined | 2,362 | 4,564 | 225 | 323 |

The tokenizer is o200k_base. Counts include the complete handwritten product files, including imports and display copy. Both versions use the same existing components, sign-in, photo handling, navigation shell, website renderer and Node/SQLite runtime. The comparison excludes these libraries, generated code, the build and test harness, prompts and intermediate edits. The exported web app JavaScript was 1,063,460 bytes for Lakon and 1,059,549 for React Native, before compression.

This is one worked example, developed in the same session with shared design and visible implementations. It measures final source size. It cannot establish first-try reliability, development speed, cost or a general advantage over TypeScript. See [the evidence](../../docs/EVIDENCE.md).

## Checks and corrections

Both versions passed all seven shared test groups. Public navigation, registration and verification, private budgets, competing payments, receipt storage and deletion, trends, reminders and month-end renewal dates were covered. Both versions refused to show another account a copied receipt link. The sample JPEG is a synthetic receipt.

The first narrow layouts wrapped amounts and registration cleared without feedback. Both were revised. An intermediate React edit showed the registration message after saving a plan. Restoring navigation fixed it. Browser checks used Chrome at 360 and 1280 pixels. The native exports were built but have not been run on physical phones.

## Public site export

Run `node showcase/tally/export-sites.mjs "$BUILD"` after building. The command prints a fresh directory for a single static Vercel project. Its home page links to `/lakon` and `/react`. Each version has its own guide and screenshot tour. Only the public pages, their static assets, fictional screenshots and hosting configuration belong in the upload. Keep databases, test email, source files and the private apps local.
