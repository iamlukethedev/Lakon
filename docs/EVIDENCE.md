# Understanding the comparisons

These numbers describe specific examples. They are not a forecast of performance, billing or correctness for a new project.

## Finished source

The [Tasks example](../showcase/tasks/README.md) and [Tally budget tracker](../showcase/tally/README.md) count the final source that describes the product. The two versions share a runtime and UI components. The totals exclude shared infrastructure, generated code, prompts and discarded attempts. The examples were built with both implementations in view.

## First answers

The [Stockroom practice study](../showcase/stockroom/README.md) asked seven models to implement five screens and seven API routes in each language. The 14 first answers used 8,785 source tokens in Lakon and 21,995 in TypeScript. Including each full prompt and visible reply reduced the saving from 60.1% to 10.3%. Both versions used an existing app shell. All 14 passed type and API checks and completed the same inventory workflow in Chrome. The walkthrough revealed display issues and covered only part of the brief. It does not measure how often a model gets an entire app right.

The [two-feature study](../showcase/token-study/README.md) compares a reading list and locker claims in an app with sign-in already supplied. The original full guides produced 13 passing Lakon answers and 14 passing TypeScript answers out of 14 each. With a shorter Lakon guide, all 14 new Lakon answers passed the same type and API checks. We reused the original TypeScript answers. We did not shorten the TypeScript guide or test screen interactions.

Including prompts and full replies, the first Lakon run used 12.9% more tokens than TypeScript. The follow-up used 74.4% fewer. We designed the shorter guide after seeing both tasks. All counts use o200k_base and exclude hidden reasoning and system instructions.

## Larger apps

Previous full-app tests were much less successful. Across five earlier trials, Sonnet met the whole brief on 22 of 32 first tries in Lakon and 30 of 32 in TypeScript. After up to two repairs, Lakon reached 29 of 32. Those trials used older versions.

In three later Lakon-only practice rounds, 108 of 210 first answers compiled and three met the full brief. The language changed during practice. The historical research materials are outside this preview. No fresh blind full-app comparison has established parity for this version.

Run the examples, inspect generated TypeScript and check the behavior you need, including access to private data.
