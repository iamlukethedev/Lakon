// What a person types reaches the server from a form's field, or from a `search`.
import type { Expr, Screen, Step, View } from './ast.ts';
import type { Checker, ScreenTypes } from './checker.ts';
import { bare, typeName, type Type } from './types.ts';
import { namesRead, startsFromData } from './walk.ts';
import { apiFor } from './check-calls.ts';

type Request = Step & { kind: 'request' };
type Entry = NonNullable<Request['body']>[number];

const FIELDS = ['Text', 'Number', 'Money', 'Bool', 'Date', 'DateTime', 'Email', 'Url', 'choice'];

const everyView = (views: View[]): View[] => views.flatMap((view) => [view, ...everyView(view.children)]);

/** A state sent in the body of a request that nothing edits. */
export function checkTyped(checker: Checker, screen: Screen, types: ScreenTypes): void {
  const states = new Map(screen.states.map((state) => [state.name.name, state]));
  if (!states.size) return;
  const views = everyView(screen.views);
  const searched = new Set<string>();
  // A revision copied on open is deliberately different from the latest server value.
  const edited = new Set(screen.states.filter(state => startsFromData(screen, state)).map(state => state.name.name));
  for (const view of views) {
    if (view.kind === 'search') searched.add(view.state.name);
    else if (view.kind === 'select' || view.kind === 'toggle' || view.kind === 'date' || view.kind === 'pick' || view.kind === 'tick') edited.add(view.state.name);
  }
  for (const view of views) for (const step of view.action ?? []) if (step.kind === 'set') edited.add(step.target.name);
  const stateOf = (value: Expr) => (value.kind === 'name' && states.has(value.name) && !searched.has(value.name) && !edited.has(value.name) ? value.name : undefined);
  for (const view of views) {
    for (const step of view.action ?? []) {
      if (step.kind !== 'request' || !['POST', 'PUT', 'PATCH'].includes(step.method)) continue;
      // What is typed in a `search` is sent as a field's text is: trimmed, and as nothing where the input may be.
      for (const { name, value } of step.body ?? []) {
        if (value.kind !== 'name' || !searched.has(value.name)) continue;
        const input = apiFor(checker.server, step)?.inputs.get(name.name);
        if (!input?.exact) value.typed = input?.type.kind === 'optional' ? 'optional' : 'text';
      }
      const typed = (step.body ?? []).filter((entry) => stateOf(entry.value));
      if (!typed.length) continue;
      const names = typed.map((entry) => stateOf(entry.value)!);
      const type = (name: string): Type => types.states.get(name) ?? { kind: 'error' };
      if (names.some((name) => type(name).kind === 'error')) continue;
      const gone = names.map((name) => `\`state ${name}\``).join(', ');
      const why = `Nothing on this screen changes \`${names[0]}\`, so it is always its first value. To send what is typed, write a form`;
      // A request that is already wrong there is said once.
      const line = typed[0]!.value.span.line;
      if (checker.diagnostics.list.some((found) => found.line === line && found.file === typed[0]!.value.span.file)) continue;
      // An `Id` or a list is chosen, not typed.
      const odd = typed.find((entry) => !FIELDS.includes(bare(type(stateOf(entry.value)!)).kind));
      if (odd) {
        const name = stateOf(odd.value)!;
        // One written with no start has been given `none`, which is not on the line.
        const written = states.get(name)!;
        const start = written.value?.span === written.name.span ? undefined : written.value;
        checker.report('api-mismatch', odd.value.span, `Nothing on this screen changes \`${name}\`. Write the value in the body, \`{${odd.name.name}: ${start ? checker.written(start.span) : 'none'}}\`, and take out \`state ${name}\`.`);
        continue;
      }
      const fields = typed.map((entry) => {
        const name = stateOf(entry.value)!;
        const label = `"${entry.name.name.charAt(0).toUpperCase()}${entry.name.name.slice(1)}"`;
        // The field is what the api takes, such as an `Email` where the state was a `Text`.
        const input = apiFor(checker.server, { method: step.method, path: step.path })?.inputs.get(entry.name.name)?.type;
        const wanted = input && FIELDS.includes(bare(input).kind) ? input : type(name);
        return `  \`field ${entry.name.name}: ${typeName(bare(wanted))}${wanted.kind === 'optional' ? '?' : ''} ${label}${wanted.kind === 'optional' ? '' : ' required'}\``;
      });
      checker.report('api-mismatch', typed[0]!.value.span, `${why}, and take out ${gone}:\n\`${formLine(checker, view, step, typed)}\`\n${fields.join('\n')}`);
    }
  }
}

/** Style words of a button, wherever they stand after its action: none of them goes on a `form`. */
const STYLES = /\s+(?:(?:danger|quiet|small|bold|muted|success|warning|wide|round|icon \w+)(?:\s+if\s+.+?\s+else\s+\w+)?)(?=\s+(?:when|->|disabled|danger|quiet|small|bold|muted|success|warning|wide|round|icon)\b|$)/g;

/** The line of the button as a form's: what was typed is a field, so it leaves the body. */
function formLine(checker: Checker, view: View, step: Request, typed: Entry[]): string {
  let line = checker.line(view.span);
  const body = step.body!;
  const open = line.lastIndexOf('{', body[0]!.name.span.column - 1);
  const close = line.indexOf('}', body.at(-1)!.value.span.column - 1 + body.at(-1)!.value.span.length);
  if (open >= 0 && close >= 0) {
    // Entries that are not typed stay, and name a field by its own name.
    const kept = body.length > typed.length
      ? `{${body.map((entry) => `${entry.name.name}: ${typed.includes(entry) ? entry.name.name : checker.written(entry.value.span)}`).join(', ')}}`
      : '';
    line = `${line.slice(0, open).trimEnd()}${kept ? ` ${kept}` : ''}${line.slice(close + 1)}`;
  }
  line = line.replace(/\s+#[^"]*$/, '');
  // Nor does the form read what is taken away with them.
  const gone = new Set(typed.map((entry) => (entry.value.kind === 'name' ? entry.value.name : '')));
  for (const name of gone) line = line.replace(new RegExp(`\\s+then set ${name} = ""`), '');
  const terms = (expr: Expr): Expr[] => (expr.kind === 'binary' && expr.op === 'and' ? [...terms(expr.left), ...terms(expr.right)] : [expr]);
  if (view.when && [...namesRead(view.when)].some((name) => gone.has(name))) {
    const kept = terms(view.when).filter((term) => ![...namesRead(term)].some((name) => gone.has(name)));
    const written = ` when ${checker.written(view.when.span)}`;
    line = line.replace(written, kept.length ? ` when ${kept.map((term) => checker.written(term.span)).join(' and ')}` : '');
  }
  if (view.kind === 'form') return line.trim();
  if (view.kind !== 'button') return `form "Send" -> ${line.slice(line.indexOf('->') + 2).trim()}`;
  // A `form` takes no style words, and is not disabled: what follows the label starts at `->` or `when`.
  const after = line.slice(view.label.span.column - 1 + view.label.span.length);
  const from = after.search(/\s(->|when\s)/);
  const rest = after.slice(from).replace(/\s+disabled( if .+?)?(?=\s+->|\s+when\s|$)/, '').replace(STYLES, '');
  return `form ${checker.written(view.label.span)}${rest}`;
}
