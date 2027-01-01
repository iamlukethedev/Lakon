// `limit`, `numbered`, `view` and icons, and what goes with them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { atMost } from '../../app/src/lakon/pure.ts';
import { compile } from '../src/compile.ts';
import { ICON_NAMES } from '../src/icons.ts';
import { app, reportsWell, typecheck } from './support.ts';

const build = (text: string, components: string[] = []) => {
  const sources = [{ file: 'a.lakon', text }];
  const built = compile(sources, components);
  reportsWell(sources, built.diagnostics);
  return built;
};
const clean = (text: string) => {
  const built = build(text);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  return built;
};
const messages = (text: string, components: string[] = []) => build(text, components).diagnostics.map((d) => d.message).join('\n');

const recipe = `type Recipe
  id: Id
  name: Text
  likes: Number
`;

const top = `${recipe}
screen Top
  data recipes: [Recipe] = GET /recipes
  state n: Number = 3
  list r in recipes sort r.likes desc limit 5 numbered
    text r.name bold
  list r in recipes where r.likes > 1 limit n + 1
    text r.name
  stat "Shown" count(r in recipes limit n)
  stat "Named" count([r in recipes sort r.name limit 2: r.name])
`;

test('`limit` ends a list expression, after `where` and `sort`', () => {
  const files = clean(top).files;
  const screen = files.get('Top.tsx')!;
  assert.match(screen, /atMost\(sortBy\(recipes, .*\), 5\)/);
  assert.match(screen, /atMost\(recipes\.filter\(.*\), decimalAdd\(n, 1\)\)/);
  assert.match(screen, /atMost\(recipes, n\)\.length/);
  assert.match(screen, /<List\n\s+numbered/);
  typecheck(new Map([['limit', files]]));
});

test('`limit` takes a whole number, 0 or more, and is safe whatever it is given', () => {
  const line = (limit: string) => messages(`${recipe}
screen Top
  data recipes: [Recipe] = GET /recipes
  list r in recipes limit ${limit}
    text r.name
`);
  assert.match(line('-1'), /whole number, 0 or more/);
  assert.match(line('2.5'), /whole number, 0 or more/);
  assert.match(line('"3"'), /not a Text/);
  assert.match(line('3 sort r.name'), /`limit` ends a list/);
  assert.match(line('3 where r.likes > 1'), /`limit` ends a list/);
  assert.equal(line('0'), '');
  const list = [1, 2, 3];
  assert.deepEqual(atMost(list, -1), []);
  assert.deepEqual(atMost(list, Number.NaN), []);
  assert.deepEqual(atMost(list, 1.9), [1]);
  assert.deepEqual(atMost(list, 9), list);
  assert.match(messages(`${recipe}
screen Top
  data recipes: [Recipe] = GET /recipes
  text recipes.take(3)
`), /limit n/);
});

test('a field may still be called `limit`', () => {
  clean(`type Plan
  id: Id
  limit: Number

screen Plans
  data plans: [Plan] = GET /plans
  list p in plans where p.limit > 1 sort p.limit limit 2
    text p.limit
`);
});

test('`limit` works in APIs and flows', () => {
  const built = clean(`${recipe}
table recipes: Recipe

api GET /top
  allow anyone
  return r in recipes sort r.likes desc limit 5

flow reset
  for r in recipes sort r.likes limit 2
    set r.likes = 0

api POST /reset
  allow anyone
  run reset()
  return "ok"

screen Top
  data recipes: [Recipe] = GET /top
  button "Reset" -> POST /reset
  list r in recipes
    text r.name
`);
  assert.match([...built.server!.values()].join('\n'), /atMost\(/);
});

const cards = `${recipe}
view RecipeCard(r: Recipe, note: Text?)
  card
    text r.name bold
    text note when note != none
    button "Open" -> go Detail(r.id)

screen Top
  data recipes: [Recipe] = GET /recipes
  list r in recipes limit 3 numbered
    use RecipeCard(r: r)

screen Detail(id: Id)
  data recipe: Recipe = GET /recipes/{id}
  use RecipeCard(r: recipe, note: "New")
`;

test('a `view` is one component, used with its parameters', () => {
  const files = clean(cards).files;
  const card = files.get('RecipeCard.tsx')!;
  assert.match(card, /export default function RecipeCardView\(props: RecipeCardProps\)/);
  assert.match(card, /note\?: string \| null \| undefined;/);
  assert.match(files.get('Top.tsx')!, /import RecipeCard from '\.\/RecipeCard';/);
  assert.match(files.get('Top.tsx')!, /boxed/);
  typecheck(new Map([['views', files]]));
});

test('a view acts on the screen it is on, which loads again', () => {
  const files = clean(`${recipe}
view Like(r: Recipe)
  button "Like {r.likes}" -> POST /recipes/{r.id}/like then toast "Liked {r.name}"

view Both(r: Recipe)
  use Like(r: r)

screen Top
  data recipes: [Recipe] = GET /recipes
  list r in recipes
    text r.name
    use Both(r: r)
`).files;
  assert.match(files.get('Like.tsx')!, /useScreenData\(\)/);
  assert.match(files.get('Like.tsx')!, /await screenData\?\.refresh\(\)/);
  // The buttons are inside a view, so the row is not one pressable thing around them.
  typecheck(new Map([['viewacts', files]]));
});

test('what is wrong with a `view` or a `use` of one is said', () => {
  const screen = (use: string) => messages(`${recipe}
view Card1(r: Recipe, note: Text?)
  text r.name

screen Top
  data recipes: [Recipe] = GET /recipes
  list r in recipes
    ${use}
`);
  assert.equal(screen('use Card1(r: r)'), '');
  assert.match(screen('use Card1()'), /`Card1` needs `r`/);
  assert.match(screen('use Card1(r: r, extra: 1)'), /has no parameter `extra`/);
  assert.match(screen('use Card1(r: r.name)'), /parameter `r` of `Card1`/);
  assert.match(screen('use Card1(r: r, note: 3)'), /parameter `note`/);
});

test('a view holds nothing that keeps something of its own, and does not use itself', () => {
  for (const inside of ['data x: Number = GET /x', 'state x: Number = 1', 'search q "Find"', 'title "No"']) {
    assert.match(messages(`view V\n  ${inside}\n  text "a"\n\nscreen S\n  use V\n`), /`view`/, inside);
  }
  assert.match(messages('view A\n  use A\n\nscreen S\n  use A\n'), /uses itself/);
  assert.match(messages('view A\n  use B\n\nview B\n  use A\n\nscreen S\n  use A\n'), /in a circle: A -> B -> A|in a circle: B -> A -> B/);
});

test('a view name that is taken is refused', () => {
  assert.match(messages('view S\n  text "a"\n\nscreen S\n  text "b"\n'), /screen/);
  assert.match(messages('view V\n  text "a"\n\nview V\n  text "b"\n\nscreen S\n  use V\n'), /view/);
  assert.match(messages(`${recipe}\nview Recipe\n  text "a"\n\nscreen S\n  text "b"\n`), /type/);
  assert.match(messages('view Map\n  text "a"\n\nscreen S\n  text "b"\n', ['Map']), /components/);
  assert.equal(messages('view Unused\n  text "a"\n\nscreen S\n  text "b"\n'), '');
});

const iconed = `app "Shop"
  tabs Orders icon cart, Drivers icon user

screen Orders
  section "Today" icon calendar
    icon truck muted
    badge "Late" danger icon warning
    stat "Open" 3 icon box
    button "Add" icon plus -> toast "Added"

screen Drivers
  text "Drivers"
`;

test('`icon` is a view, and a modifier on a button, badge, stat, section and tab', () => {
  const files = clean(iconed).files;
  assert.match(files.get('_app.tsx')!, /icons=\{\{ Orders: 'cart', Drivers: 'user' \}\}/);
  const screen = files.get('Orders.tsx')!;
  for (const part of ['<Icon name="truck" tone="muted" />', 'icon="warning"', 'icon="box"', 'icon="plus"', 'icon="calendar"']) assert.ok(screen.includes(part), part);
  typecheck(new Map([['icons', files]]));
  assert.doesNotMatch(clean('app "Shop"\n  tabs A, B\n\nscreen A\n  text "a"\n\nscreen B\n  text "b"\n').files.get('_app.tsx')!, /icons/);
});

test('an icon there is none of is refused, with the nearest one', () => {
  const one = (line: string) => build(`screen S\n  ${line}\n`).diagnostics;
  assert.match(one('icon magnifier')[0]!.message, /Write `search`/);
  assert.match(one('icon serch')[0]!.message, /Did you mean `search`\?/);
  assert.match(one('text "a" icon star')[0]!.message, /`icon` goes on/);
  assert.match(one('button icon trash -> toast "x"')[0]!.message, /needs a label/);
  assert.match(one('button "" icon trash -> toast "x"')[0]!.message, /needs a label/);
  assert.match(messages('app "A"\n  tabs S icon rocket, T\n\nscreen S\n  text "a"\n\nscreen T\n  text "b"\n'), /no icon `rocket`/);
});

test('every name has a drawing, and the site draft\'s are all there', () => {
  const data = readFileSync(join(app, 'src/ui/icon-data.ts'), 'utf8');
  assert.deepEqual([...data.matchAll(/^ {2}(\w+): \[/gm)].map((m) => m[1]), [...ICON_NAMES]);
  assert.match(data, /ISC License/);
  assert.doesNotMatch(data, /^import/m);
  for (const name of 'search heart star book code clock calendar user tag link play arrow check fire chat tool'.split(' ')) assert.ok((ICON_NAMES as readonly string[]).includes(name), name);
});

test('the first button of a block is filled, and those after it are quiet', () => {
  const screen = clean(`screen S
  state busy: Bool = false
  button "Save" -> toast "a"
  button "Also" -> toast "b"
  button "Delete" danger -> toast "c"
  column
    button "Here" -> toast "d"
    button "There" when busy -> toast "e"
`).files.get('S.tsx')!;
  const quiet = (label: string) => new RegExp(`label="${label}"[^/]*quiet`).test(screen.replace(/=>/g, ''));
  // `Delete` is not the main one while another button could be: it is drawn outlined.
  assert.deepEqual(['Save', 'Also', 'Delete', 'Here', 'There'].map(quiet), [false, true, true, false, true]);
});

test('a screen with a grid loads in the wide column', () => {
  const screen = clean(`screen S
  data n: Number = GET /n
  grid 2
    stat "A" n
    stat "B" n
`).files.get('S.tsx')!;
  assert.match(screen, /<QueryScreen query=\{screenData\} scroll roomy>/);
});

test('the `view` block in the spec compiles', () => {
  const spec = readFileSync(join(app, '../lakon/SPEC.md'), 'utf8');
  const block = [...spec.matchAll(/```\n([^]*?)```/g)].map((m) => m[1]!).find((b) => b.startsWith('view '))!;
  clean(`type Task\n  id: Id\n  name: Text\n\n${block}\nscreen S\n  data tasks: [Task] = GET /tasks\n  list t in tasks\n    use TaskCard(t: t)\n`);
});

test('`limit` waits for what it reads in a form, and leaves ticks alone when the list hides the ticked', () => {
  const files = clean(`type T
  id: Id
  n: Number

screen S
  data ts: [T] = GET /ts
  state picked: [Id] = []
  state size: Number = 2
  list t in ts where t.id not in picked limit size
    tick picked t.id "Pick"
  form "Go" -> POST /go
    field k: Number? "How many"
    stat "First" count([t in ts limit k ?? 1: t.n])
`).files;
  assert.doesNotMatch(files.get('S.tsx')!.split('<Ticked')[1]!.split('onChange')[0]!, /atMost/);
  typecheck(new Map([['ticked', files]]));
});

test('a view reads a `let` after a request, as a screen does', () => {
  const files = clean(`type T
  id: Id
  n: Number

view V(t: T)
  let double = t.n * 2
  button "Go {double}" -> POST /go/{t.id} then toast "Was {double}"

screen S
  data ts: [T] = GET /ts
  list t in ts
    use V(t: t)
`).files;
  typecheck(new Map([['viewlet', files]]));
});

test('shopping baskets and paintbrushes have distinct drawings', () => {
  const screen = clean(`screen S
  section "Supplies" icon basket
    button "Paint" icon brush -> toast "Ready"
`).files.get('S.tsx')!;
  assert.match(screen, /basket/);
  assert.match(screen, /brush/);
});

test('a sail has its own drawing alongside the anchor', () => {
  const screen = clean(`screen S
  section "Harbour" icon anchor
    button "Launch" icon sail -> toast "Ready"
`).files.get('S.tsx')!;
  assert.match(screen, /sail/);
  assert.match(screen, /anchor/);
});
