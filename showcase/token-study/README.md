# Two features in two languages

Seven models each wrote the same [reading list](reading.md) and [locker claim](lockers.md) features in both languages. Each answer included a screen and its API. All 28 first answers are included, with no retries or repairs. This small practice study covers two features in an existing app.

![Source and prompt plus reply tokens for seven models](../../docs/images/token-comparison.svg)

## What the numbers mean

| Across all seven models | Lakon | TypeScript |
| --- | ---: | ---: |
| Supplied prompts | 82,782 | 68,649 |
| Source in first answers | 2,333 | 6,850 |
| Entire replies including source | 2,565 | 6,976 |
| Prompts plus entire replies | 85,347 | 75,625 |

**Lakon saved 4,517 source tokens.** Sending the instructions in every session added 14,133 prompt tokens compared with TypeScript. After including all visible reply text, Lakon used 9,722 more tokens overall. A longer conversation that reuses the guide might give different results. We did not test that here.

Each row sums both features. Savings equal 100 × (TypeScript − Lakon) / TypeScript. Extra usage reverses the subtraction. The bottom row uses pooled counts. The same o200k_base tokenizer measured both languages, including whitespace. Source counts include only the submitted code files. Entire replies also include code fences and the extra explanation Opus 5.5 gave on the Lakon locker task. Prompt counts include the common instructions, brief, starter and supplied reference. System prompts, hidden reasoning, caching and provider billing are outside these counts.

## Checks and limitations

- **13 of 14 Lakon answers and 14 of 14 TypeScript answers** passed the client and server type checks and the tested API cases. We exercised private data filtering, ordering, empty results, unsigned requests, missing lockers, conflict messages, concurrent claims and stored ownership. Screens were type-checked. Their interactive behavior was not graded. These are feature checks, not full app pass rates.
- [Terra's reading list](answers/gpt-6.1-terra/reading/feature.lakon) used a field name as a maximum where Lakon requires a fixed number. Compilation stopped. Its 159 source tokens remain in the totals. On the 13 pairs that passed both ways, source counts were 2,174 against 6,450, a 66.3% reduction.
- Both sides used the same repository UI library, Node runtime and existing sign-in. The Lakon prompt included the app rulebook. The TypeScript prompt included the [existing reference](../../lakon/trials/v07/harness/parts/ts-reference.md) and the member-only starter. The reference also describes other possible roles. Neither task requires a role decision. A missing shared date helper in the initial test setup was restored before checking the unchanged TypeScript answers.
- The sessions ran at high effort with no tools or feedback, one fresh session per answer. Claude reported the requested model IDs. The GPT client recorded separate threads and completed turns but did not independently return the model identities. The selected GPT names are shown. Different clients have different system instructions.
- The two briefs and [plan](PLAN.md) were fixed before generation. The checks were specified in the plan and implemented afterwards. The author knew both languages. These are small examples and do not establish a general saving or a cost per app.

## Shorter prompts

![Seven models using the short Lakon guide compared with their original TypeScript answers](../../docs/images/feature-tokens.svg)

We sent exactly 14 new requests after writing the short guide, one per model and task. Each had a fresh session, high effort, no tools, no feedback and no retries. We kept the original 14 TypeScript answers and the same checks. Both sides passed **14 of 14** client and server type checks and API tests. Terra's new reading list compiled. Screen interactions remain untested.

| Across all seven models | Lakon, short guide | Lakon, full guide | Original TypeScript |
| --- | ---: | ---: | ---: |
| Supplied prompts | 17,024 | 82,782 | 68,649 |
| Source in first answers | 2,282 | 2,333 | 6,850 |
| Entire replies including source | 2,352 | 2,565 | 6,976 |
| Prompts plus entire replies | 19,376 | 85,347 | 75,625 |

The short Lakon run used **77.3% fewer visible tokens than the full Lakon run**. The prompts account for 65,758 of the 65,971 tokens saved. Compared with the original TypeScript answers, Lakon used 66.7% fewer source tokens and 74.4% fewer tokens including prompts and replies. Only the Lakon guide was shortened. We knew both tasks when writing it, so these results cannot predict savings on unfamiliar work or against a shortened TypeScript reference.

[14 new answers](feature/answers) · [Counts](feature/tokens.csv) · [Checks](feature/checks.csv) · [Prompt and reply hashes](feature/sessions.json)

After seeing the results, we wrote a [short guide](../../lakon/FEATURE.md) for adding screens and APIs to an app that already handles sign-in. It includes a working notes example and leaves out setup, account registration, background jobs and advanced controls. For a whole app, use `lakon spec`.

| Supplied text | Full guide | `lakon spec --feature` |
| --- | ---: | ---: |
| Guide alone | 5,600 | 903 |
| Reading prompt including guide | 5,905 | 1,208 |
| Lockers prompt including guide | 5,921 | 1,224 |
| Both prompts per model | 11,826 | 2,432 |

The shorter guide saves **4,697 input tokens per request**. The briefs, starters and TypeScript prompts are unchanged.

To verify the follow-up locally, use the app and tools installs and run these commands from the root. They make no model requests.

```sh
(cd lakon && npm run build)
packets=$(mktemp -d)
node --test showcase/token-study/guides.test.mjs
node showcase/token-study/prompts.mjs "$packets" --feature
node showcase/token-study/count.mjs "$packets" --feature
node showcase/token-study/check.mjs --feature
node docs/images/token-comparison.mjs --feature
```

## Recheck the saved answers

[First answers](answers) · [Counts per request](tokens.csv) · [Check results](checks.csv) · [Prompt and reply hashes](sessions.json)

Use the existing app and tools installs with Node 22.18 or later. Run from the repository root with the preview compiler and libraries. The original sessions predate the photo access fix. The following commands need no model access. Review saved server code before running it. The checks execute it against temporary local databases.

```sh
(cd lakon && npm run build)
packets=$(mktemp -d)
node showcase/token-study/prompts.mjs "$packets"
node showcase/token-study/count.mjs "$packets"
node showcase/token-study/check.mjs
node docs/images/token-comparison.mjs
```

The counter checks each prompt and reconstructed full reply against the recorded SHA-256 hash before writing counts. The local session logs stay outside the repository.
