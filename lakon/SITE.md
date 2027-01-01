# Lakon sites

A site is public pages the server draws as HTML. Everything in the Lakon rules holds (types, expressions, views, forms, `api`, `table`, `view`); only this differs or is added. A project may have a `site`, an `app`, or both (the app is then under `/app`). A site alone needs no `app`, `users` or `screen`.

## Site

```
site "Field Notes"
  url "https://fieldnotes.example"
  theme "#0f766e" soft dark
  menu Guides, About
  footer "Made by people who use it"
```

Given once. `theme`: a colour, then optionally `soft` or `sharp`, and `dark` or `light` (neither follows the reader). `menu` names pages without parameters and shows their titles, which must be plain text. `still` on its own line turns movement off. `url`, the address it will have, is needed for the sitemap, feed and social cards. Those and movement are made for you.

## Pages

`page Name(params) at "/address/{param}"`, written like a `screen`: `title`, `about`, `data`, `state`, `let`, then views. One page is at `"/"`.

- Every parameter is in the address: `Text`, `Id`, `Number` or a choice.
- `title` names the tab and search result and is not drawn: write `hero` or `text ... title`. `about` is the sentence search engines show. Both may use loaded values.
- What is looked up by a parameter is never `none`: `let x = first(g in guides where g.slug == slug)`, or `data x: T = GET /things/{slug}`. If it is not there, the visitor gets "not found".
- `state` is kept in the address: `Text`, `Number`, `Bool` or a choice, starting with a written value. Only `Text?` and choice states may be `none`. `search`, `select` and `toggle` change it.
- A page's `data` path takes no `let` made from data.
- A page has no `user`, and calls only APIs that `allow anyone`. A project's pages need no `data` to read `content`.

## Content

```
type Guide
  title: Text
  summary: Text
  tags: [Text]
  date: Date

content guides: Guide from "guides/*.md"
```

Every Markdown file in that folder beside the `.lakon` file is one item. Fields come from between `---` lines at the top; `slug: Text` is the file's name and `body: Markdown` the rest, both added for you. A field may be `Text`, `Url`, `Number`, `Bool`, `Date`, a choice, a list of these or of objects. Write a list as `[a, b]` or `- item` lines. A missing or wrong field stops the build, naming the file. With `"docs/**/*.md"` folders are read too: `slug` is then the path, and ends an address, `page Doc(slug: Text) at "/docs/{slug}"`. Only pages read content. Pictures and other files go in `files/` beside the `.lakon` file, at `/files/name.svg`.

## Views for pages

`text badge stat bars progress button search select toggle row column card grid section list form image icon use`, and:

| View | Notes |
|---|---|
| `hero "Title" "Line"` | opening of a page; may hold `badge`, `image`, `search`, `stat` and `button`, and sets them out |
| `section "Title" "Line" -> go Page` | the line and the link ("See all") are optional |
| `markdown expr` | a `Markdown` text, drawn |
| `aside "Title"` | at most one, top level: `section`, `list`, `link`, `text` beside the page, folded on phones. Its link to the page shown is marked |
| `contents expr` | links to its headings, set beside the `markdown` where there is room |
| `link "Label" -> go Page` | or `-> open "https://..."` |
| `quote expr "Who"` `code expr` | |
| `text expr clamp 2` | at most that many lines |

A page takes your `view`s, not the app's `components/`. `image` shows a row's photo only if its type says `Photo? public`.

Layout: a `list` of only a `badge` lies as tags; a `row` that ends a `card` goes to its foot; a menu in `aside` may be a list of headings, each with its own list of links.

- `select name "Label" from unique(g in guides sort g.topic: g.topic)` with a `Text?` state: a chip for each value and "All", which is `none`.
- `list` and `button` link with `-> go Page(args)` or `-> open "..."`. A `list` item only links; put a `button` in it to do more.
- A button or form sends at most one request: `-> confirm "..." then POST /path then toast "Saved"`. No `set`, `back` or reply values in an address. A `toast` stays beside what was sent.
- A `form` of a page holds only `field` lines: no `when`, and no field that reads another.
- `readingTime(x.body)`: whole minutes to read, at least 1.

## Visitors

In an `api` that says `allow anyone`, `visitor` is a `Text` that stays the same for one visitor for a day or more and says nothing about who they are. For one vote each:

```
add like: Like = {walk: walk, by: visitor} when not any(l in likes where l.walk == walk and l.by == visitor)
```

An API that a page loads with `data` cannot read it.

## Example

```
site "Trail Notes"
  theme "#3f6212" soft
  menu Walks
  footer "Walks near the coast"

type Walk
  title: Text
  summary: Text
  area: Text
  km: Number
  date: Date
  picture: Text

content walks: Walk from "walks/*.md"

type Like
  id: Id
  walk: Text
  by: Text

table likes: Like

api GET /likes/{walk}
  allow anyone
  return {count: count(l in likes where l.walk == walk)}

api POST /likes/{walk}
  allow anyone
  add like: Like = {walk: walk, by: visitor} when not any(l in likes where l.walk == walk and l.by == visitor)

view WalkCard(w: Walk)
  card
    image w.picture "{w.title}" wide
    badge w.area
    text w.title heading
    text w.summary muted clamp 2

page Home at "/"
  title "Trail Notes"
  about "Short walks near the coast."
  hero "Walk out of the door" "Short walks, with how long they take."
    button "All walks" -> go Walks
  section "New walks" "Added lately" -> go Walks
    grid 3
      list w in walks sort w.date desc limit 3 -> go WalkPage(w.slug)
        use WalkCard(w: w)

page Walks at "/walks"
  title "Walks"
  state q: Text = ""
  state area: Text? = none
  let shown = w in walks where w.title contains q and (area == none or w.area == area) sort w.title
  search q "Search walks"
  select area "Area" from unique(w in walks sort w.area: w.area)
  grid 3
    list w in shown -> go WalkPage(w.slug)
      use WalkCard(w: w)
      empty "No walk matches that."

page WalkPage(slug: Text) at "/walks/{slug}"
  let walk = first(w in walks where w.slug == slug)
  title walk.title
  about walk.summary
  data liked = GET /likes/{slug}
  text walk.title title
  text "{walk.km} km, {readingTime(walk.body)} min read" muted
  contents walk.body
  markdown walk.body
  button "Like ({liked.count})" -> POST /likes/{walk.slug}
```
