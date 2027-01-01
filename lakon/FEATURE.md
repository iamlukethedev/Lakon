# Lakon features in an existing signed-in app

One statement per line. Indent with two spaces. Types, tables, APIs and screens span files. No imports or custom functions. Use the supplied app and account declarations. Example of adding private notes:

```lakon
type Note
  id: Id
  author: Id
  body: Text max 200
  created: DateTime

table notes: Note

api GET /notes
  allow signedIn
  return n in notes where n.author == user.id sort n.created desc: {id: n.id, body: n.body}

api POST /notes
  allow signedIn
  input body: Text max 200
  add n: Note = {author: user.id, body: body, created: now}
  return {id: n.id}

api DELETE /notes/{id}
  allow signedIn
  load n: Note = id
  require n.author == user.id else 403
  remove n
  return {id: id}

screen Notes
  title "Notes"
  data items = GET /notes
  list item in items
    card
      text item.body
      button "Delete" -> confirm "Delete?" then DELETE /notes/{item.id}
    empty "No notes"
  form "Add" -> POST /notes
    field body: Text "Note" required max 200
```

## Data and expressions

- Types include Id, Text, Number, Money, Bool, Date, DateTime, Email, Url, choices like open | closed, lists [Text] and optional Id? etc. Missing is none. Choices are bare words. Use true and false for Bool.
- Type fields accept fixed limits like `quantity: Number whole min 1 max 50`. Never use a field name as a type bound. Check relationships on writes with require. Text limits count characters.
- Use + - * /, == != < <= > >=, not, and, or, `a if condition else b`, `value ?? fallback`. Check optional values with != none before ordering or using them as required values. Interpolate with `"Due {task.due as date}"`. Use today, now, today + 7d, price as money.
- `let total = sum(i in items: i.price)` names an expression. Lists support count(items), any(items), first(items) (none if empty), min, max and avg. Use `x in xs where condition sort x.category, x.score desc limit 10: {name: x.name, score: x.score}`. Each clause is optional. Sort before projecting, using expressions on the original row. Ascending by default, text ignores case. `x.name contains query` ignores case.

## Server

- One table per stored type with id: Id. Each API needs allow signedIn or specific roles like allow admin. Check ownership and roles on the server. Use user.id and user.role. Return only intended fields.
- Path variables bind automatically. Use input for query values on GET/DELETE or body fields on POST/PUT/PATCH. No input for an empty body. GET only reads. Requests run serially and atomically. Check current data before writing.
- load returns 404 if absent. `require condition else "Message"` returns 409 on failure. Can specify status as in `require condition else 400 "Invalid"`. add generates id. To update a loaded record use `set n.body = body`. End with return and an expression. Return a projected list directly for an array.

## Screens

- data loads automatically with loading, errors, retry, refresh and live updates. Screens scroll. A list repeats its indented views with empty at the same indent as those views. Group views under row, column or card. Use `text expr bold` or `text expr when condition`.
- Buttons use -> and one action or steps joined by then. Use `POST /path/{item.id}` or `POST /path {name: value}`. Failure displays the error and stops. Success reloads data. Other actions include refresh, back, toast "Saved", go Detail(item.id) for screen Detail(id: Id).
- Forms send visible fields by name. For local filters use `state query: Text = ""` then `search query "Search"`. Change state with `set query = ""`.
