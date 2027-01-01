# Lakon apps

## Views

| View | Notes |
|---|---|
| `date name "Label"` | edits `Date` state with `min`, `max` |
| `pick name "Label" from c in courts: c.name` | `Id` first, `Id?` "All". `-> set result = none` |
| `tick picked p.id "Label"` | in `list`: toggles `state picked: [Id] = []`. Removed rows untick |
| `hero "Title" "Line"` | `badge` `stat` `button` `image` (first image behind) |

`quiet` unfilled, `small` label width.

List forms: stable `id: Id`. Leading small `image`/`icon`/`badge` sits left.

`files/` beside sources → public `/files/`: `image "/files/gull.png" "A gull"`. `png`, `jpg`, `webp` only.

## Actions

- `back`, `refresh` (keeps edits), `set name = expr`
- Same-screen `go` discards edits. May omit trailing optional arguments.
- `POST /orders {...} as saved then toast "{saved.ref}"`. One unnamed request: `reply` if free. `set last = saved.ref` keeps it.
- `confirm "Q?" "Yes" "No"`

## Forms

`form "Save" first` shows one error. `button "Clear" -> set due = none` clears optional dates. `text price as money` waits for input. `typed` after `Date` or `date` label accepts `YYYY-MM-DD` or `typed "DD/MM/YYYY"`. `"MM/YYYY"` month end, `Number` `"m:ss"` seconds, `"HH:mm"` minutes. `as "m:ss"` shows one. Format, blank and bounds: `"Time" else "Invalid" typed "HH:mm" required min 60`. `else` follows each rule. No interpolation. Buttons validate sent fields. Match input rules even without labels. `min`/`max` can reference fields, waiting if empty. `when` reading hidden fields hides its field too. In literal request lists hidden fields are `none`.

`pic: Photo?`, `input pic: Photo?`, `field pic: Photo? "Pic" max 5` (MB) capture photos. Display with `image` (also `square`). Untouched sends none: `set x.pic = pic when pic != none` (`= none` removes). `anyone` apis and `public` screens need `Photo? public`.

`rows` for `input products: [NewProduct]`

```
  rows products "Product" min 1 max 10
    field name: Text "Name"
    field price: Money "Price"
    field supplierId: Id "Supplier" from s in suppliers: s.name required else "Choose a supplier"
```

Initially `min` (1). Input rules apply. Buttons: `add "Add" remove "✕"`. Form actions/views read rows. No `when` on row fields.

Fixed rows:

```
  rows answers from o in poll.options: "{o.day as date}"
    field optionId: Id = o.id
    field value: yes | maybe | no "Answer" = o.mine
```

Title after `:`. Require IDs. Defaults/pickers read items. Edits survive reloads. `required` after title sends nothing until values differ.

## App

`screen Detail standalone` shows titles without navigation. Supply exits including login.

```
app "Deliveries"
  tabs Welcome "Today" icon home, Access when user.id == none, Orders, Drivers when user.role == admin, Account
  users people: Person
  home Welcome, driver: Orders, admin: Drivers
  public Welcome, Access signIn guest, SignUp inline guest else signIn "Sign in."
  signOut Welcome
  currency EUR
  errors above
```

```
type Person
  id: Id
  username: Text
  password: Password
  role: admin | driver

api POST /join
  allow anyone
  input username: Text
  input password: Password min 10 else "Short"
  require not any(p in people where lower(p.username) == lower(username)) else "Taken"
  add p: Person = {username: username, password: password, role: driver}
  return {id: p.id}

screen SignUp
  form "Join" -> POST /join then go Account
    field username: Text "Username" required else "Complete every field."
    field password: Password "Password" confirm "Repeat" else "Mismatch" last
```

- 2+ signed-in tabs, ≤5 visible. `Orders fresh` resets between tabs. Guest tabs require `public`. Public start needs all role homes. Optional params. Check roles and ownership.
- `users`: unique names ignoring case (1–100), default member. `username: Email` unverified. No reset. `users people: Person labels "Handle" "Enter" blank "Missing" else "Invalid" lock 10m "Locked"` (5 consecutive failures, 5–60m). Login trims and ignores case. Choose one. `spaces` keeps spaces, `exact` keeps case and spaces, `distinct` separates case variants (new DB).
- `email: Email` sends codes from first login. Order via Text then `require validEmail(email)`. Dotted domains required. a@b: username: Text
- Password (8+) write-only. One required input, no expressions or repeat inputs. Field-only `confirm`. Input/field: `else`, `noSpaces`, `ascii` (33–126), `alnum` (ASCII), `alnum "!?"`. Blanks, guards, length, characters, mismatch. `last`: blanks after guards. Blank repeat mismatches. Input `min 10 max 64 first` before guards, `here` between guards. Consume invites atomically. `clear` registration text on failure. Auto-login unless `then signIn`. Removal revokes access.
- `signIn` embeds login, `inline` one fixed-title form without data or params. Share credentials: `inline shared`, `inline switch` (Register/Back). `guest` redirects signed-in users home, `guest(Tab)` to a common tab. Both refusals: `public Join guest(Denied), Denied else Denied`, `screen Denied standalone`. Public: only `allow anyone`, public links or `-> signIn`. No `user`/`signOut`. App `signOut`: header exits to public destination. Private links resume unless `else Welcome` (shared non-tab handles unknown links) or `else signIn` (home). Optional notice. Private: only `user.id`, `.role`, `.email`/`.username`, declared `.name`. Keep `-> signOut` outside role checks. Under `allow anyone` use `user.id != none and user.role == admin`.
- `theme "#rrggbb"` optionally `soft` or `sharp`.
- `offline "Offline"` blocks offline writes.

`input code: Text exact` preserves spaces. Blank means missing.

## Test data

`lakon seed rows.json`: `{"orders":[{"id":"1","shopId":"2"}]}`, optional string id. Omit passwords and username accounts (pipe password to `lakon add-user username role [--field name=value]... [--empty-list name]`). DateTimes need zones or `now`. `today-3d`, `today+2d 07:30` (Z for UTC). `owner: Text`, never generated IDs. Lowercase: `o.owner == lower(user.username)`. `distinct`: `o.owner == user.username`. Include all.

## Example

```
screen Tasks
  data tasks = GET /tasks
  state query: Text = ""
  search query "Search"
  list t in tasks where t.name contains query sort t.due -> go Task(t.id)
    row
      text t.name
      text t.due as date
    empty "Empty"
  form "Add" -> POST /tasks when user.role == admin
    field name: Text "Name" required
    field due: Date "Due" = today

screen Task(id: Id)
  data task = GET /tasks/{id}
  text task.name title
  form "Drop" -> POST /tasks/{id}/drop then back when user.role == admin and task.state == open
    field reason: Text "Why" required
```

Put forms on requested screens. Name input forms after buttons.
Hidden fields refresh. Send `state original: Number = row.version` via `field version: Number = original`. Reject stale saves. Increment on related changes.
