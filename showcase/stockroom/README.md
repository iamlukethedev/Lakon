# Stockroom

Seven models each wrote a workshop inventory app twice, once in Lakon and once in TypeScript with React Native. Each received the [same brief](BRIEF.md) and the full guide for its language. The app needed five screens, seven API routes, separate inventories for each account and a record of every stock movement. We kept all 14 first answers with no retries or edits.

[![Source and prompt plus full reply tokens by model](../../docs/images/stockroom-tokens.svg)](tokens.csv)

## What the models built

These are Sonnet 5.5’s first answers in Chrome at a width of 390 pixels. The dashboard contains five fictional products. Open Hex bolts to see four in stock and a minimum of five. The history shows a delivery of eight and an issue of two, bringing the count to ten.

| Lakon | TypeScript and React Native |
| --- | --- |
| ![Lakon dashboard with 103 units and two low products](pictures/lakon-dashboard.png) | ![TypeScript dashboard with the same totals](pictures/ts-dashboard.png) |
| ![Lakon product details and stock movement form](pictures/lakon-detail.png) | ![TypeScript product details and stock movement form](pictures/ts-detail.png) |
| ![Lakon history with the newest movement first](pictures/lakon-history.png) | ![TypeScript history with the newest movement first](pictures/ts-history.png) |

## The numbers

| Across seven answers per language | Lakon | TypeScript |
| --- | ---: | ---: |
| Source lines including blanks | 1,017 | 3,242 |
| Source tokens | 8,785 | 21,995 |
| Supplied prompt tokens | 44,807 | 37,716 |
| Full reply tokens including code fences | 8,820 | 22,058 |
| Prompts plus replies | 53,627 | 59,774 |

The Lakon answers used **13,210 fewer source tokens**. Each Lakon prompt used 1,013 more tokens because the reference and setup differed. Across seven pairs, the difference in visible prompts and replies was **6,147 tokens**. These are o200k_base counts. Provider billing, hidden reasoning, system instructions and caching are outside the comparison.

We counted the source inside each code block, including whitespace. We summed the files in each answer and calculated savings against TypeScript. The totals pool the counts before calculating the percentage. The shared app shell, sign-in, navigator, UI library, server runtime and generated code are excluded from source totals. The prompt count includes the supplied setup and guide. This is one practice comparison designed with knowledge of both languages.

| Model | Lakon | TypeScript |
| --- | --- | --- |
| Sonnet 5.5 | [1,298 tokens](answers/claude-sonnet-5-5/stockroom.lakon) | 3,208 tokens · [screens](answers/claude-sonnet-5-5/screens.tsx) · [server](answers/claude-sonnet-5-5/server.ts) |
| Opus 5.5 | [1,295 tokens](answers/claude-opus-5-5/stockroom.lakon) | 3,247 tokens · [screens](answers/claude-opus-5-5/screens.tsx) · [server](answers/claude-opus-5-5/server.ts) |
| Opus 5.6 | [1,262 tokens](answers/claude-opus-5-6/stockroom.lakon) | 3,005 tokens · [screens](answers/claude-opus-5-6/screens.tsx) · [server](answers/claude-opus-5-6/server.ts) |
| GPT-6.1 Terra | [1,177 tokens](answers/gpt-6.1-terra/stockroom.lakon) | 3,120 tokens · [screens](answers/gpt-6.1-terra/screens.tsx) · [server](answers/gpt-6.1-terra/server.ts) |
| GPT-6 Sol | [1,313 tokens](answers/gpt-6-sol/stockroom.lakon) | 3,233 tokens · [screens](answers/gpt-6-sol/screens.tsx) · [server](answers/gpt-6-sol/server.ts) |
| GPT-6.2 Astra | [1,181 tokens](answers/gpt-6.2-astra/stockroom.lakon) | 2,792 tokens · [screens](answers/gpt-6.2-astra/screens.tsx) · [server](answers/gpt-6.2-astra/server.ts) |
| GPT-6.3 Astra | [1,259 tokens](answers/gpt-6.3-astra/stockroom.lakon) | 3,390 tokens · [screens](answers/gpt-6.3-astra/screens.tsx) · [server](answers/gpt-6.3-astra/server.ts) |

## What passed

**All 14 first answers** passed strict client and server type checks and the [API tests](check.mjs). We checked unsigned requests, missing products, account isolation, duplicate names, field limits, list ordering, summary totals, restock calculations and movement history. When two requests tried to issue five units each from a stock of seven, only one succeeded. Each implementation left two units and recorded just one issue.

In Chrome, all 14 builds completed the following walkthrough using a fresh database per app.

1. Sign in, start with an empty dashboard and create Hex bolts under Parts with quantity 4 and minimum 5.
2. Search for a missing item, then find the product using the mixed-case substring `eX B`.
3. Open Restock, check that two units are needed to get above the minimum and open the product.
4. Receive eight units with the note “Warehouse delivery” and check that the quantity reaches 12. Issue two for “Bench repair” and check that it drops to 10.
5. Open History and check that both notes appear with the issue first.

Completing this path did not establish full correctness. [Opus 5.5’s TypeScript history](answers/claude-opus-5-5/screens.tsx) displayed the date but omitted the requested time. In [Sonnet’s Lakon history](pictures/lakon-history.png), the movement labels wrapped mid-word. We did not exhaustively test every interaction, device, invalid form or screen size.

## Reproduce the comparison

Use Node.js 22.18 or later on macOS or Linux. From the repository root, install the existing project tools and build the CLI.

```sh
npm ci --prefix app
npm ci --prefix tools
npm run build --prefix lakon
```

To run one answer, choose a directory name from [answers](answers) and either `lakon` or `ts`. Each run opens a fresh local server. Open the printed URL, enter `member@example.com` and use the code printed in the terminal. Press Ctrl+C when finished. The database lives in memory.

```sh
node showcase/stockroom/preview.mjs claude-sonnet-5-5 lakon
```

To verify the [saved prompt and reply hashes](sessions.json), recount tokens, run the type and API checks, and redraw the chart, run the following commands. They make no requests to models. The browser walkthrough above is separate.

```sh
prompts=$(mktemp -d)
node showcase/stockroom/prompts.mjs "$prompts"
node showcase/stockroom/count.mjs "$prompts"
node showcase/stockroom/check.mjs
node docs/images/token-comparison.mjs --stockroom
```

[Study plan](PLAN.md) · [Raw counts](tokens.csv) · [Check results](checks.csv) · [Earlier two-feature comparison](../token-study/README.md)

The compiler, runtime and guides came from [ce9a6cb](https://github.com/iamlukethedev/Lakon/tree/ce9a6cb). Each answer had a separate session at high effort with tools disabled and no feedback. The Claude client confirmed the model names. GPT names record the requested selections and were not independently confirmed.
