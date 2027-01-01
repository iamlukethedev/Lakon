// What small and medium models wrote for the practice briefs and the third, fourth and fifth trials', unedited: what compiles stays compiling,
// and what is refused is refused for the same reason.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { compile } from '../src/compile.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck, UNSAFE } from './support.ts';

const corpus = new URL('./fixtures/corpus/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, corpus), 'utf8');

// The `data` line that could not be read, and as it should be.
const noRole = (line: number, who: string, screen: string, api: string, allowed: string, condition: string, data: string) =>
  `${line} no-role Someone who is ${who} can open \`${screen}\`, but may not read \`${api}\` (${allowed} only). Write \`data ${data} when ${condition}\`, and show what reads \`${data.split(/[ :]/)[0]}\` under the same \`when\`.`;
const EITHER = 'user.role == admin or user.role == manager';
const members = (line: number, data: string) => noRole(line, 'staff', 'Members', 'GET /memberships', 'admin, manager', EITHER, data);

const REFUSED: Record<string, string[]> = {
  'v5a-J4': [
    '115 bad-action `column` cannot take an action. Put a `button "Open" -> ...` inside it, or make each item of a list tappable: `list x in items -> go Screen(x.id)`.',
  ],
  'v5s-J5': [
    '124 no-role Someone who is member can open `Account`, but may not read `GET /members/{id}` (treasurer only). Write `data one: AccountView = GET /members/{id} when id != none and user.role == treasurer`, and show what reads `one` under the same `when`.',
  ],
  'v5h-J1': [
    '56 maybe-none `l.amount` can be `none`. Check it with `l.amount != none` before using it here.',
  ],
  'v5hr1-J2': [
    '121 type-mismatch `as word` cannot format a Text.',
  ],
  'w2-P8': [members(61, 'members: MembersPage = GET /memberships?state={filter}')],
  'w2-P12': [
    '77 no-role Someone who is manager or staff can open `Starters`, but may not read `GET /starters` (admin, manager only) and `GET /steps` (admin only). Write `data starters: [StarterRow] = GET /starters when user.role == admin or user.role == manager` and `data steps: [Step] = GET /steps when user.role == admin`, and show what reads `starters` and `steps` under the same `when`.',
  ],
  'w3-P8': [members(60, 'report: MembershipReport = GET /memberships?state={filter}')],
  'w3-P12': [noRole(80, 'staff', 'Starters', 'GET /starters', 'admin, manager', EITHER, 'rows: [StarterRow] = GET /starters')],
  // The third trial's: each a mistake that has two readings, or none.
  'h3-G5': ['39 bad-choice `hospital` is not one of high, medium, low. It is what `treatmentKept` is tested for; before `if` goes what this value is then, as in `high if treatmentKept == hospital`.'],
  'h3-G6': [117, 118].map((line) => `${line} unknown-name \`teams\` is a table, which a screen reads through an api. Add \`data teams: [Team] = GET /teams\` under \`screen Results\`.`),
  // The fourth trial's.
  'h4-H3': [
    '78 unknown-name There is nothing called `id` here.',
    '79 missing-action A button needs an action: `button "Label" -> action`. One that does nothing is `button "Full" disabled`, with `when` for when to show it.',
  ],
  'h4-H4': ['52 maybe-none `c.email` can be `none`. Check it with `c.email != none` before using it here.'],
  'h4-H5': ['93 unknown-name `people` is a table, which a screen reads through an api. Write an `api GET /people` that returns it, and load it with a `data` line.'],
  'h4-H6': [
    '52 duplicate-name `products` is also the name of `table products`. Rename the table, say to `productsRows`, and keep this input: its name is what the request sends, so renaming it breaks the callers.',
    "107 unknown-name There is no state `product`.",
    "108 unknown-name There is nothing called `product` here.",
    "111 missing-input `api POST /rounds` (feature.lakon:48) needs `input products: [NewProduct]`, which this does not send.",
    "114 unknown-input `api POST /rounds` (feature.lakon:48) takes no `name`. It takes `input title: Text`, `input closesOn: Date`, `input products: [NewProduct]`.",
    "115 unknown-input `api POST /rounds` (feature.lakon:48) takes no `price`. It takes `input title: Text`, `input closesOn: Date`, `input products: [NewProduct]`.",
    "116 unknown-input `api POST /rounds` (feature.lakon:48) takes no `minimum`. It takes `input title: Text`, `input closesOn: Date`, `input products: [NewProduct]`.",
  ],
  // The fifth trial's practice. It had no way to write a row for each option: the message now shows one.
  't5h-Q2': ['131 api-mismatch `api POST /polls/{id}/answers` (feature.lakon:76) takes `input picks: [Pick]`, but `picks` here is [{value: yes | maybe | no}]. For one row per item, write `rows picks from o in list: "{o.name}"` with `field optionId: Id = o.id` under it.'],
};

const answers = readdirSync(corpus).filter((name) => name.endsWith('.lakon')).map((name) => name.replace('.lakon', ''));
const folder = mkdtempSync(join(tmpdir(), 'lakon-corpus-'));
after(() => rmSync(folder, { recursive: true, force: true }));

test('the practice and trial answers compile, or are refused as expected, and what they generate type-checks', () => {
  assert.equal(answers.length, 119);
  const shared = sharedRuntime(folder);
  const clients = new Map<string, Map<string, string>>();
  for (const name of answers) {
    const brief = name.split('-')[1]!;
    const result = compile([
      { file: 'app.lakon', text: read(`apps/${brief}.lakon`) },
      { file: 'feature.lakon', text: read(`${name}.lakon`) },
    ]);
    assert.deepEqual(result.diagnostics.map((d) => `${d.line} ${d.code} ${d.message}`), REFUSED[name] ?? [], name);
    if (REFUSED[name]) continue;
    for (const content of [...result.files.values(), ...result.server.values()]) assert.doesNotMatch(content, UNSAFE);
    clients.set(name.replace('-', '_'), result.files);
    writeServer(join(folder, name), shared, result.server);
  }
  typecheckServers(folder, answers.filter((name) => !REFUSED[name]));
  typecheck(clients);
});
