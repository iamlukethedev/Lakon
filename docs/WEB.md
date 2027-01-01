# Websites in Lakon: why they are shaped this way

The rules are [lakon/SITE.md](../lakon/SITE.md). This page explains the design.

## One idea: a page is a screen the server draws

- `data`, `let`, `state`, `list`, `form`, `when`, styles, types and APIs mean what they mean on a screen. Nothing is learned twice.
- The server draws the page as HTML and CSS. It reads without JavaScript.
- `state` on a page is kept in the address. A filter is a link and a search is a GET form, so both work without scripts. A small script of ours makes them update in place.
- A form or a button that changes something calls the same `api` as an app does, with the same checks.
- Only what `anyone` may read can be on a page.

## Rules that differ from a screen

- **Addresses.** APIs answer under a reserved prefix on the wire (`/_api`), so a page and an API may both be called `/flows`. Source never shows the prefix, and no page address starts with `/_`.
- **Time.** The server draws the page, so `today` and `now` are the server's. Dates and `as ago` are sent with their exact time, and the page script rewrites them for the reader's clock. A page that reads `today` or `now` is kept in memory for a minute at most, and not past midnight.
- **Kept pages hold nothing personal.** They are the same for everyone. A page never shows whether this visitor liked something; the API only refuses to count it twice.
- **Open writes.** Likes and sign-up forms are `allow anyone`. The server limits them by address and size; see [SECURITY.md](../SECURITY.md).
- **No components of your own.** A page has only the views listed in the rules, each drawn as HTML, and any other view is a compile error that names one to use instead. A `view` written in Lakon can be reused.
- **One theme.** Colours, sizes and spacing of pages come from the same theme source as the app.

## Movement

Sections ease in as they come into view, lists follow one another, pages cross-fade, and buttons and cards answer the pointer. All of it comes from the theme, in CSS where possible, and stops for people who ask for less movement. There is one word to turn it off, `still`, and none to tune it.

## Safe and fast

- Every value is escaped where it is written. Markdown is cleaned and its links checked. There is no way to write raw HTML.
- A strict content security policy with no inline scripts.
- One script of about 6 KB, and the page complete in the first reply.
- Pages whose data did not change are answered from memory.
- A page draws at most 5,000 list rows, 1,000 in a list inside a row, and 500 choices; more is left out, with a line in the log. See [SECURITY.md](../SECURITY.md).

## What three models wrote before anything was built

Sonnet, Haiku and Opus each wrote one site (a cooking community, 178 to 230 lines) from the first draft of the rules, with no compiler. One attempt each: a pilot to choose words, not evidence. The pages came out alike, and the rules changed because of it:

| They needed | Before | Now |
|---|---|---|
| The newest 3, the top 5 (all three) | Impossible; one invented `limit 3`, one counted by hand | `limit` |
| Numbered lists (all three) | Impossible; one invented `numbered` | `numbered` |
| The same card in several places | Written out three times | `view` |
| A page for something that does not exist | Only said for content | One rule for data and content |
| To know if `title` is drawn | Not said; they added a heading | Not drawn, said |
| A thank-you that stays | A toast that fades | Stays beside the form |

## Keeping the rulebook small

The language is only cheap if its rules fit in a prompt. The shared rules are in `SPEC.md`; `APP.md` and `SITE.md` are each given only when that kind of project is written.

## How we show the saving

1. Build the same site twice from one brief and the same pictures, with content of our own: in Lakon, and in Next.js with Tailwind and a ready component kit that is not counted. Whoever writes the Next.js one never sees the Lakon. Compare screenshots.
2. Count the tokens of the source a model has to write, in both. Content, images and generated files count for neither. Publish the files.
3. Say what the rulebook costs too: Lakon needs it in the prompt each time, although cached input is cheap. Next.js needs none.
4. The number we lead with is what models write in a new sealed trial, repairs counted. A build we wrote ourselves shows only what is possible. In the last trial repairs cut the saving from 1.8 times to 11%.

If the saving is small, we say so.

## Not in this version

Payments, uploads, comments in real time, maps, several languages, drawing outside the server (edge) and pages that need a sign-in, which stay with the web app. Also left out on purpose, and so out of any comparison on both sides: one box that searches everything, saved bookmarks (they need storage in the browser), a captcha, 3D, copying an article as Markdown and reading progress.
