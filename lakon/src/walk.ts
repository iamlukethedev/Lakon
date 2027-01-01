// What an expression reads.
import type { Expr, Screen, Step, View } from './ast.ts';

export const children = (expr: Expr): Expr[] => {
  switch (expr.kind) {
    case 'string':
      return expr.parts.filter((part) => typeof part !== 'string');
    case 'member':
      return [expr.object];
    case 'not':
    case 'negate':
    case 'as':
      return [expr.operand];
    case 'binary':
      return [expr.left, expr.right];
    case 'cond':
      return [expr.condition, expr.then, expr.otherwise];
    case 'else':
      return [expr.value, expr.otherwise];
    case 'list':
      return expr.items;
    case 'object':
      return expr.entries.map((entry) => entry.value);
    case 'count':
    case 'first':
      return [expr.source];
    case 'func':
      return expr.args;
    case 'duration':
      return expr.times ? [expr.times] : [];
    default:
      return [];
  }
};

/** Free names in an expression. Before checking, unresolved names may still be choices. */
export function namesRead(expr: Expr, bound: ReadonlySet<string> = new Set(), found = new Set<string>(), beforeCheck = false): Set<string> {
  if (expr.kind === 'name') {
    if ((expr.ref === 'var' || (beforeCheck && !expr.ref)) && !bound.has(expr.name)) found.add(expr.name);
  } else if (expr.kind === 'sum' || expr.kind === 'query') {
    const query = expr.kind === 'sum' ? expr.source : expr;
    if (query.membership) found.add(query.item.name);
    namesRead(query.source, bound, found, beforeCheck);
    if (query.limit) namesRead(query.limit, bound, found, beforeCheck);
    const inner = new Set([...bound, query.item.name]);
    for (const part of [query.where, query.map, ...query.sort.map((key) => key.value), expr.kind === 'sum' ? expr.body : undefined]) if (part) namesRead(part, inner, found, beforeCheck);
  } else for (const child of children(expr)) namesRead(child, bound, found, beforeCheck);
  return found;
}

/** A state that remembers the first reply, even if the screen later refreshes. */
export function startsFromData(screen: Screen, state: Screen['states'][number], beforeCheck = false): boolean {
  if (!state.value || !screen.data.length) return false;
  const reads = namesRead(state.value, new Set(), new Set(), beforeCheck);
  return screen.data.some(data => reads.has(data.name.name));
}

/** `namesRead`, without a field that a `??` stands in for while it is not shown. */
export function needsShown(expr: Expr, hideable: ReadonlySet<string>): string[] {
  if (expr.kind === 'else' && expr.value.kind === 'name' && hideable.has(expr.value.name)) return needsShown(expr.otherwise, hideable);
  // A list written out is always there; a hidden field is `none` in it.
  if (expr.kind === 'list') return [];
  if (expr.kind === 'query') {
    const names = new Set([expr.where, expr.map, ...expr.sort.map((key) => key.value)].flatMap((part) => (part ? [...namesRead(part)] : [])));
    names.delete(expr.item.name);
    return [...needsShown(expr.source, hideable), ...(expr.limit ? needsShown(expr.limit, hideable) : []), ...names];
  }
  if (expr.kind === 'name' || expr.kind === 'sum') return [...namesRead(expr)];
  return children(expr).flatMap((child) => needsShown(child, hideable));
}

/** Every name written anywhere in `node`, for use before the checker has said what each one refers to. */
export function mentioned(node: unknown, found = new Set<string>()): Set<string> {
  if (typeof node !== 'object' || node === null) return found;
  const { kind, name, membership, item } = node as { kind?: unknown; name?: unknown; membership?: unknown; item?: { name: string } };
  if (kind === 'name' && typeof name === 'string') found.add(name);
  if (membership && item) found.add(item.name);
  for (const child of Object.values(node)) mentioned(child, found);
  return found;
}

/** Whether a form view is a field or has one inside. */
export const holdsFields = (view: View): boolean => view.kind === 'field' || view.children.some(holdsFields);

const COMPARISONS = ['==', '!=', '<', '<=', '>', '>=', 'in', 'contains', 'startsWith', 'endsWith'];

/**
 * Reads of values that could be `none` but were taken as present. With `lenient`, those a form lets
 * pass while the field is empty, up to any inner comparison (which tests its own). Otherwise those
 * checked before the expression runs, leaving out what it only reads under its own condition.
 */
export function narrowedReads(expr: Expr, lenient: boolean, top = true): Expr[] {
  if (!top && lenient && expr.kind === 'binary' && COMPARISONS.includes(expr.op)) return [];
  if (expr.narrowed && (expr.kind === 'name' || expr.kind === 'member') && !!expr.lenient === lenient) return [expr];
  // Only fields are read leniently, and those are in scope outside an aggregate too.
  if (lenient && (expr.kind === 'sum' || expr.kind === 'query')) {
    const query = expr.kind === 'sum' ? expr.source : expr;
    const parts = [query.source, ...(query.limit ? [query.limit] : []), ...(query.where ? [query.where] : []), ...(query.map ? [query.map] : []), ...(expr.kind === 'sum' ? [expr.body] : [])];
    return parts.flatMap((part) => narrowedReads(part, lenient, true));
  }
  let next = children(expr);
  if (!lenient && expr.kind === 'cond') next = [expr.condition];
  if (!lenient && expr.kind === 'binary' && (expr.op === 'and' || expr.op === 'or')) next = [expr.left];
  if (lenient && expr.kind === 'binary' && (expr.op === 'and' || expr.op === 'or')) return [];
  return next.flatMap((child) => narrowedReads(child, lenient, false));
}

/** What a view itself reads, its children apart. */
export function viewExprs(view: View): Expr[] {
  const found: (Expr | undefined)[] = [view.when, view.tap];
  for (let style of view.styles) {
    while (style.kind === 'cond') {
      found.push(style.condition);
      style = style.otherwise;
    }
  }
  if (view.kind === 'text' || view.kind === 'badge') found.push(view.value);
  if (view.kind === 'stat' || view.kind === 'image') found.push(view.label, view.value);
  if (view.kind === 'bars') found.push(view.source, view.label, view.value, view.empty, view.emptyWhen);
  if (view.kind === 'progress') found.push(view.value, view.goal);
  if (view.kind === 'date') found.push(view.min, view.max);
  if (view.kind === 'button') found.push(view.disabled);
  if (view.kind === 'button' || view.kind === 'search' || view.kind === 'select' || view.kind === 'toggle' || view.kind === 'date' || view.kind === 'form') found.push(view.label);
  if (view.kind === 'pick') found.push(view.label, view.from);
  if (view.kind === 'tick') found.push(view.value, view.label);
  if (view.kind === 'section') found.push(view.title, view.line);
  if (view.kind === 'hero') found.push(view.title, view.line);
  if (view.kind === 'aside') found.push(view.title);
  if (view.kind === 'markdown' || view.kind === 'contents' || view.kind === 'code') found.push(view.value);
  if (view.kind === 'quote') found.push(view.value, view.who);
  if (view.kind === 'link') found.push(view.label);
  if (view.kind === 'select') found.push(view.from);
  if (view.kind === 'list') found.push(view.source, view.empty, view.emptyWhen);
  if (view.kind === 'use') found.push(...view.props.map((prop) => prop.value));
  if (view.kind === 'field') {
    const { label, fallback, min, max, when, from } = view.field;
    found.push(label, fallback, min?.value, max?.value, when, from);
    // What rows for each item start from.
    if (from) for (const part of view.field.rows ?? []) found.push(part.fallback);
    // And what an item is picked from in each row.
    for (const part of view.field.rows ?? []) found.push(part.from);
  }
  for (const step of view.action ?? []) found.push(...stepExprs(step));
  return found.filter((expr) => expr !== undefined);
}

export function stepExprs(step: Step): Expr[] {
  switch (step.kind) {
    case 'request':
      return [...step.path.filter((part) => typeof part !== 'string'), ...(step.body ?? []).map((entry) => entry.value)];
    case 'go':
      return step.args;
    case 'set':
      return [step.value];
    case 'confirm':
      return [step.message, ...(step.yes ? [step.yes, step.no!] : [])];
    case 'toast':
      return [step.message];
    case 'open':
      return [step.url];
    default:
      return [];
  }
}

/**
 * The states of a screen whose `date` box can show what cannot be sent: typed, or typed outside the days it takes.
 * Each with what its box is called in the code.
 */
export function guardedStates(screen: Screen): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (views: View[]): void => {
    for (const view of views) {
      if (view.kind === 'date' && (view.typed || view.min || view.max)) found.set(view.state.name, `${view.state.name}Box`);
      walk(view.children);
    }
  };
  walk(screen.views);
  return found;
}

/** What a `field` starts from: a press in its form sends that on. */
export const seedsOf = (view: View): Expr[] =>
  view.kind === 'field' ? [view.field.from, view.field.fallback, ...(view.field.rows ?? []).flatMap((part) => [part.from, part.fallback])].flatMap((expr) => (expr ? [expr] : [])) : [];

/**
 * The guarded states whose box needs no name in the code: typed with no days of its own, which shows what
 * is wrong by itself, and read by no action and no `field`.
 */
export function idleBoxes(screen: Screen): Set<string> {
  const read = new Set<string>();
  const bounded = new Set<string>();
  const add = (name: string): void => {
    if (read.has(name)) return;
    read.add(name);
    const value = screen.lets.find((entry) => entry.name.name === name)?.value;
    if (value) for (const other of namesRead(value)) add(other);
  };
  const walk = (views: View[]): void => {
    for (const view of views) {
      if (view.kind === 'date' && (view.min || view.max)) bounded.add(view.state.name);
      for (const expr of [...seedsOf(view), ...(view.action ?? []).flatMap(stepExprs)]) for (const name of namesRead(expr)) add(name);
      walk(view.children);
    }
  };
  walk(screen.views);
  return new Set([...guardedStates(screen).keys()].filter((state) => !bounded.has(state) && !read.has(state)));
}

export type Pick = View & { kind: 'pick' };

function selectsRow(test: Expr, row: string, screen: Screen): boolean {
  if (test.kind !== 'binary') return false;
  if (test.op === 'and') return selectsRow(test.left, row, screen) || selectsRow(test.right, row, screen);
  if (test.op !== '==') return false;
  return [[test.left, test.right], [test.right, test.left]].some(([id, state]) =>
    id?.kind === 'member' && id.member.name === 'id' && id.object.kind === 'name' && id.object.name === row &&
    state?.kind === 'name' && screen.states.some(s => s.name.name === state.name && s.type?.kind === 'named' && s.type.name === 'Id'));
}

/** A single row editor can use a screen pick if its choices are independent of the row. */
function screenPicks(screen: Screen, views: View[], row?: string, editing = false): Pick[] {
  return views.flatMap(view => {
    if (view.kind === 'form' || view.kind === 'broken') return [];
    if (view.kind === 'list') return row ? [] : screenPicks(screen, view.children, view.source.item.name);
    const selected = editing || !!(row && view.when && selectsRow(view.when, row, screen));
    if (view.kind === 'pick') {
      if (!row) return [view];
      if (!selected || namesRead(view.from, new Set(), new Set(), true).has(row)) return [];
      // The default is computed outside all row guards.
      const source = view.from.source;
      const root = source.kind === 'member' ? source.object : source;
      if (root.kind !== 'name' || !screen.data.some(d => d.name.name === root.name && !d.nullable)) return [];
      if (source.kind === 'member' && source.narrowed) return [];
      if (view.from.where || view.from.limit || view.from.sort.some(key => namesRead(key.value, new Set([view.from.item.name]), new Set(), true).size)) return [];
      return [view];
    }
    return screenPicks(screen, view.children, row, selected);
  });
}

/**
 * A `state name: Id` without a starting value takes the first item of its `pick`, so it has none
 * until that list has loaded. `needs` says which of a screen's names have to have one before `name`
 * can be worked out: itself when it is such a state.
 */
export function waits(screen: Screen) {
  const picks = new Map<string, Pick>();
  const open = new Set(screen.states.filter((state) => !state.value).map((state) => state.name.name));
  for (const view of screenPicks(screen, screen.views)) if (open.has(view.state.name) && !picks.has(view.state.name)) picks.set(view.state.name, view);
  const reads = (name: string): string[] => {
    const exprs: (Expr | undefined)[] = [picks.get(name)?.from, screen.lets.find((entry) => entry.name.name === name)?.value];
    const data = screen.data.find((entry) => entry.name.name === name);
    exprs.push(data?.when, ...(data?.path ?? []).filter((part) => typeof part !== 'string'));
    return exprs.flatMap((expr) => (expr ? [...namesRead(expr)] : []));
  };
  /** The names `name` is made from, at any depth. */
  const sources = (name: string, found = new Set<string>()): Set<string> => {
    for (const next of reads(name)) {
      if (found.has(next)) continue;
      found.add(next);
      sources(next, found);
    }
    return found;
  };
  const waiting = (name: string) => picks.has(name) || [...sources(name)].some((source) => picks.has(source));
  // A filter can start before the whole screen loads if its own source is
  // unconditional, independent of editable state, and ahead of every consumer.
  const openingSource = (state: Screen['states'][number]): string | undefined => {
    const name = state.name.name;
    let root = state.value;
    while (root?.kind === 'member') root = root.object;
    if (root?.kind !== 'name' || root.ref !== 'var') return;
    const at = screen.data.findIndex(data => data.name.name === root.name);
    const data = screen.data[at];
    if (!data || data.when || data.nullable) return;
    const dependencies = sources(root.name);
    if ([...screen.states, ...screen.data].some(entry => dependencies.has(entry.name.name))) return;
    if ([...picks.keys()].some(pick => sources(pick).has(name))) return;
    let used = false;
    for (const [index, request] of screen.data.entries()) {
      const inputs = reads(request.name.name);
      // A let used by a path is evaluated before the request itself.
      if (inputs.some(input => screen.lets.some(local => local.name.name === input) && sources(input).has(name))) return;
      if (!inputs.includes(name)) continue;
      if (index <= at) return;
      used = true;
    }
    return used ? root.name : undefined;
  };
  return { picks, reads, sources, waiting, openingSource };
}
