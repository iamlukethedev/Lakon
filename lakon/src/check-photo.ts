// Where a `Photo` may stand, and who may be sent one. Run after everything else is typed: it reads what each
// expression turned out to be, so that no place has to be remembered one by one.
import type { Expr, Field, Query, Screen, Statement, View } from './ast.ts';
import type { Checker } from './checker.ts';
import type { ApiTypes } from './check-server.ts';
import type { Span } from './diagnostics.ts';
import { bare, type Type } from './types.ts';
import { children, viewExprs } from './walk.ts';

const PLACES =
  'A picture only goes in a `form` field, an `input`, the field of an `add` or `set`, a `return`, an `image`, or `!= none`.';

const isNone = (expr: Expr) => expr.kind === 'name' && expr.name === 'none';

/** A picture itself, or a list of them. */
const isPhoto = (type: Type | undefined): boolean => {
  if (!type) return false;
  const of = bare(type);
  return of.kind === 'Photo' || (of.kind === 'list' && isPhoto(of.of));
};

/** What a value would send: the stored field of a picture that is not public, here or inside it. */
type Shown = { bad?: string; fields?: Map<string, Shown> };
const NOTHING: Shown = {};

function merge(all: Shown[]): Shown {
  let bad: string | undefined;
  const fields = new Map<string, Shown[]>();
  for (const one of all) {
    bad ??= one.bad;
    for (const [name, inner] of one.fields ?? []) {
      const found = fields.get(name);
      if (found) found.push(inner);
      else fields.set(name, [inner]);
    }
  }
  return { ...(bad ? { bad } : {}), ...(fields.size ? { fields: new Map([...fields].map(([name, inner]) => [name, merge(inner)])) } : {}) };
}

const leak = (shown: Shown): string | undefined => shown.bad ?? [...(shown.fields?.values() ?? [])].reduce<string | undefined>((found, inner) => found ?? leak(inner), undefined);

export function checkPhotos(c: Checker): void {
  const report = (span: Span, message: string) => void c.report('bad-photo', span, message);

  /** Whether an item of this type has a picture anywhere in it. */
  const holds = (type: Type | undefined, seen = new Set<string>()): boolean => {
    if (!type) return false;
    const of = bare(type);
    if (of.kind === 'Photo') return true;
    if (of.kind === 'list') return holds(of.of, seen);
    if (of.kind !== 'record' || seen.has(of.name)) return false;
    seen.add(of.name);
    return [...(c.records.get(of.name) ?? c.hidden.get(of.name) ?? [])].some(([, field]) => holds(field, seen));
  };

  const { server } = c;
  const stored = new Set(server.tables.values());

  // Types

  for (const decl of c.program.types) {
    for (const field of decl.fields) {
      if (field.from) continue;
      const type = c.records.get(decl.name.name)?.get(field.name.name);
      if (!type) continue;
      if (bare(type).kind === 'list' && isPhoto(type)) report(field.name.span, `One picture to a field: there are no lists of pictures. Give each picture a row of its own, in a table.`);
      if (!field.public) continue;
      if (bare(type).kind !== 'Photo') report(field.public.span, '`public` is only for a `Photo`: it says that people who are not signed in may see the picture.');
      else if (!field.copied && !stored.has(decl.name.name)) report(field.public.span, `\`public\` goes on the field of the type a table stores: no table holds \`${decl.name.name}\`. What a reply sends is judged by where the picture is stored.`);
    }
  }
  for (const { name, type: ref } of c.program.tables) {
    const record = server.tables.get(name.name);
    if (!record) continue;
    for (const [field, type] of c.records.get(record)!) {
      if (bare(type).kind !== 'Photo' && holds(type)) report(ref!.span, `\`${record}.${field}\` has a picture inside it, which cannot be stored. A \`Photo\` is a field of the table's own type.`);
    }
  }
  for (const content of c.program.contents) if (holds(c.contents.get(content.name.name) && { kind: 'record', name: c.contents.get(content.name.name)!.record })) report(content.name.span, 'Content is read from files: it has no `Photo`. Put pictures in `files/` and name them in a `Text`.');

  // Expressions

  /** `ok`: a picture may be the value of this expression. */
  const visit = (expr: Expr, ok: boolean, fields: ReadonlySet<string> = new Set()): void => {
    const photo = isPhoto(expr.type);
    if (photo && (!ok || bare(expr.type!).kind === 'list')) return report(expr.span, `${PLACES} It cannot be shown as text, compared, sorted, listed or sent on.`);
    const next = (inner: Expr, allowed: boolean) => visit(inner, allowed, fields);
    switch (expr.kind) {
      case 'binary': {
        const test = expr.op === '==' || expr.op === '!=';
        next(expr.left, test && isNone(expr.right));
        return next(expr.right, test && isNone(expr.left));
      }
      case 'cond':
        next(expr.condition, false);
        next(expr.then, ok);
        return next(expr.otherwise, ok);
      case 'else':
        next(expr.value, ok);
        return next(expr.otherwise, ok);
      case 'object':
        return expr.entries.forEach((entry) => next(entry.value, true));
      case 'query':
        return query(expr, next);
      case 'sum':
        query(expr.source, next);
        return next(expr.body, false);
      default:
        return children(expr).forEach((child) => next(child, false));
    }
  };
  const query = (expr: Query, next: (inner: Expr, ok: boolean) => void): void => {
    next(expr.source, false);
    for (const part of [expr.where, expr.limit, expr.map, ...expr.sort.map((key) => key.value)]) if (part) next(part, false);
  };

  // Screens and views

  const view = (node: View, fields: ReadonlySet<string>): void => {
    let inside = fields;
    if (node.kind === 'form') {
      const own = node.fields.filter((field) => bare(c.current.fields.get(field) ?? { kind: 'error' }).kind === 'Photo');
      inside = new Set([...fields, ...own.map((field) => field.name.name)]);
    }
    const allowed = new Set<Expr>();
    if (node.kind === 'image') allowed.add(node.value);
    if (node.kind === 'use') for (const prop of node.props) allowed.add(prop.value);
    for (const step of node.action ?? []) {
      // A request body sends a picture only as its form holds it.
      if (step.kind !== 'request') continue;
      for (const { name, value } of step.body ?? []) {
        if (value.kind === 'name' && inside.has(value.name)) allowed.add(value);
        else if (!isPhoto(value.type) && holds(value.type)) report(value.span, `\`${name.name}\` has a picture inside it, which a screen cannot send back.`);
      }
    }
    if (node.kind === 'field') {
      const { field } = node;
      if (field.fallback && isPhoto(field.fallback.type)) report(field.fallback.span, 'A `Photo` field starts empty: left untouched it sends none, and the stored picture stays. Show the stored one with `image`.');
    }
    if (node.kind === 'image' && inside.size && node.value.kind === 'name' && inside.has(node.value.name)) report(node.value.span, 'The field shows the chosen picture itself: take this `image` out.');
    for (const expr of viewExprs(node)) visit(expr, allowed.has(expr), inside);
    for (const child of node.children) view(child, inside);
  };

  const surface = (screen: Screen, types: { params: Map<string, Type>; data: Map<string, Type>; states: Map<string, Type>; fields: Map<Field, Type> }): void => {
    c.current = types;
    for (const declaration of [...screen.params, ...screen.states]) {
      if (isPhoto(types.params.get(declaration.name.name) ?? types.states.get(declaration.name.name))) report(declaration.name.span, 'A parameter or `state` cannot be a `Photo`: pass the item\'s `Id`.');
    }
    for (const declaration of screen.states) if (declaration.value) visit(declaration.value, false);
    for (const declaration of screen.lets) if (declaration.value) visit(declaration.value, true);
    for (const data of screen.data) {
      for (const part of data.path ?? []) if (typeof part !== 'string') visit(part, false);
      if (data.when) visit(data.when, false);
    }
    if (screen.title) visit(screen.title, false);
    if (screen.page?.about) visit(screen.page.about, false);
    for (const node of screen.views) view(node, new Set());
  };
  for (const screen of c.program.screens) {
    const types = c.screens.get(screen.name.name);
    if (types) surface(screen, types);
  }
  for (const page of c.program.pages) {
    const types = c.pages.get(page.name.name);
    if (types) surface(page, types);
  }
  for (const decl of c.program.views) {
    const types = c.views.get(decl.name.name);
    if (types) surface({ ...decl, data: [], states: [] }, types);
  }

  // APIs and flows

  /** The stored field `record.name`, if it is a picture, and whether it is public. */
  const picture = (record: string, name: string): { public: boolean } | undefined => {
    const type = c.records.get(record)?.get(name);
    return type && bare(type).kind === 'Photo' ? { public: (bare(type) as { public?: boolean }).public === true } : undefined;
  };

  const ofType = (type: Type | undefined, seen = new Set<string>()): Shown => {
    if (!type) return NOTHING;
    const of = bare(type);
    if (of.kind === 'list') return ofType(of.of, seen);
    if (of.kind !== 'record' || seen.has(of.name)) return NOTHING;
    const known = c.records.get(of.name) ?? c.hidden.get(of.name);
    // The caller is the row of the users table.
    const label = of.name.startsWith('(') && typeof c.signIn === 'object' ? c.signIn.record : of.name;
    const fields = new Map<string, Shown>();
    for (const [name, field] of known ?? []) {
      const inner = bare(field);
      const shown = inner.kind === 'Photo' ? (inner.public ? NOTHING : { bad: `${label}.${name}` }) : ofType(field, new Set([...seen, of.name]));
      if (leak(shown)) fields.set(name, shown);
    }
    return fields.size ? { fields } : NOTHING;
  };

  /** What a value is made of, followed back to the stored fields, through `as`, lists and objects. */
  const shown = (expr: Expr, names: Map<string, Shown>): Shown => {
    const inner = (): Shown => {
      switch (expr.kind) {
        case 'name':
          if (expr.ref === 'choice' || expr.ref === 'literal') return NOTHING;
          return names.get(expr.name) ?? ofType(expr.type);
        case 'member': {
          const object = shown(expr.object, names);
          const type = expr.object.type && bare(expr.object.type);
          const found = object.fields?.get(expr.member.name);
          if (isPhoto(expr.type)) {
            // A stored item's field, or the signed-in person's, says for itself.
            const record = type?.kind === 'record' ? type.name : undefined;
            if (record && (stored.has(record) || record === '(user)' || record === '(anyone)')) {
              const own = (bare(expr.type!) as { public?: boolean }).public === true;
              return own ? NOTHING : { bad: `${record.startsWith('(') ? (typeof c.signIn === 'object' ? c.signIn.record : 'user') : record}.${expr.member.name}` };
            }
            // Of anything made here, what it was made from.
            return found ?? (leak(object) ? { bad: leak(object)! } : ofType(expr.object.type).fields?.get(expr.member.name) ?? NOTHING);
          }
          return found ?? ofType(expr.type);
        }
        case 'object':
          return { fields: new Map(expr.entries.map((entry) => [entry.name.name, shown(entry.value, names)])) };
        case 'list':
          return merge(expr.items.map((item) => shown(item, names)));
        case 'query': {
          const source = shown(expr.source, names);
          return expr.map ? shown(expr.map, new Map(names).set(expr.item.name, source)) : source;
        }
        case 'first':
          return shown(expr.source, names);
        case 'func':
          return merge(expr.args.map((arg) => shown(arg, names)));
        case 'cond':
          return merge([shown(expr.then, names), shown(expr.otherwise, names)]);
        case 'else':
          return merge([shown(expr.value, names), shown(expr.otherwise, names)]);
        case 'as':
          return shown(expr.operand, names);
        default:
          return NOTHING;
      }
    };
    return kept(expr, inner());
  };
  /** What `as Type` leaves of it. */
  const kept = (expr: Expr, whole: Shown): Shown => {
    const keys = server.casts.get(expr);
    if (!keys || !whole.fields) return whole;
    return { ...(whole.bad ? { bad: whole.bad } : {}), fields: new Map([...whole.fields].filter(([name]) => keys.includes(name))) };
  };

  /** Whether writing this would leave a picture as it was, or remove it on purpose: an untouched box must not. */
  const meant = (value: Expr): boolean => {
    if (isNone(value)) return true;
    if (value.type && value.type.kind !== 'optional' && value.type.kind !== 'none') return true;
    if (value.kind === 'cond') return meant(value.then) && meant(value.otherwise);
    if (value.kind === 'else') return meant(value.otherwise);
    const object = value.kind === 'member' ? value.object.type && bare(value.object.type) : undefined;
    return object?.kind === 'record' && !object.name.startsWith('{');
  };

  /** What `add` or `set` puts in the field `name` of an item of `record`. */
  const write = (record: string | undefined, name: string, value: Expr, names: Map<string, Shown>) => {
    const target = record === undefined ? undefined : picture(record, name);
    visit(value, target !== undefined);
    if (!target?.public) return;
    const found = leak(shown(value, names));
    if (found) report(value.span, `\`${record}.${name}\` is public, and \`${found}\` is not: this would show a private picture to anyone. Mark \`${found.split('.')[1]}\` \`public\` in \`type ${found.split('.')[0]}\`, or keep them apart.`);
  };

  /** Whether `expr` is, or holds, the picture of an input, which has no address until it is stored. */
  const unstored = (expr: Expr, inputs: ReadonlySet<string>): boolean =>
    expr.kind === 'name' ? inputs.has(expr.name) : expr.kind === 'member' ? false : children(expr).some((child) => unstored(child, inputs));

  const stored_ = (value: Expr, inputs: ReadonlySet<string>): void => {
    if (unstored(value, inputs)) report(value.span, 'An uploaded picture is not stored yet, so it has no address to reply: `add` or `set` it, and reply the item.');
  };
  /** A stored picture put in another place is a new copy, which someone has to keep. */
  const copy = (value: Expr, open: boolean): void => {
    if (open && isPhoto(value.type) && !isNone(value)) report(value.span, '`allow anyone` cannot copy a picture: nobody is signed in to keep the copy. Allow signed-in people only, or do not copy it here.');
  };
  const itemOf = (type: Type | undefined): string | undefined => {
    if (!type) return undefined;
    const of = bare(type);
    return of.kind === 'list' ? itemOf(of.of) : of.kind === 'record' && stored.has(of.name) ? of.name : undefined;
  };

  const statements = (list: Statement[], names: Map<string, Shown>, api: ApiTypes | undefined, inputs: ReadonlySet<string>): void => {
    const open = api?.allow.includes('anyone') ?? false;
    const send = (value: Expr, span: Span, cast?: Shown) => {
      const found = leak(cast ?? shown(value, names));
      if (open && found) report(span, `\`allow anyone\` would send \`${found}\`, which is not public. Write \`${found.split('.')[1]}: Photo? public\` in \`type ${found.split('.')[0]}\` if anyone may see it; else send a type without it (\`as\`), or allow signed-in people only.`);
    };
    for (const statement of list) {
      const table = server.tableOf.get(statement);
      const record = table === undefined ? undefined : server.tables.get(table);
      const item = record === undefined ? NOTHING : ofType({ kind: 'record', name: record });
      if (statement.when) visit(statement.when, false);
      switch (statement.kind) {
        case 'load':
          visit(statement.id, false);
          names.set(statement.name.name, item);
          break;
        case 'require':
          visit(statement.condition, false);
          visit(statement.message, false);
          break;
        case 'add':
          for (const { name, value } of statement.fields) {
            write(record, name.name, value, names);
            copy(value, open);
          }
          names.set(statement.name.name, item);
          break;
        case 'set':
          write(record, statement.field.name, statement.value, names);
          copy(statement.value, open);
          if (record && picture(record, statement.field.name) && !meant(statement.value)) {
            report(statement.value.span, `This would remove the stored picture whenever the box is left untouched. Add \`when <it> != none\`; \`set ${statement.target.name}.${statement.field.name} = none\` removes it on purpose.`);
          }
          break;
        case 'run':
          for (const arg of statement.args) visit(arg, false);
          break;
        case 'collect':
          if (holds(server.lets.get(statement))) report(statement.name.span, 'Collect picture identifiers instead, as in `collect chosen: [Id]`.');
          break;
        case 'append':
          visit(statement.value, false);
          break;
        case 'let':
          visit(statement.value, !!api);
          if (!api && holds(server.lets.get(statement))) {
            const item = itemOf(server.lets.get(statement));
            const instead = item ? `Read one item with \`load ${statement.name.name}: ${item} = id\`, or go through rows` : 'Read the picture where it is used: from a `load`, or go through rows';
            report(statement.name.span, `A flow keeps a \`let\` between its steps as plain data, which a picture is not: it would come back empty. ${instead} with \`for x in <table> where ...\`.`);
          }
          names.set(statement.name.name, shown(statement.value, names));
          break;
        case 'return': {
          if (statement.fields) {
            for (const { value } of statement.fields) {
              visit(value, true);
              stored_(value, inputs);
              send(value, value.span);
            }
          } else if (statement.value) {
            visit(statement.value, true);
            stored_(statement.value, inputs);
            send(statement.value, statement.value.span);
          }
          break;
        }
        case 'send':
          for (const value of [statement.to, statement.subject, statement.body]) visit(value, false);
          break;
        case 'post':
          for (const { name, value } of statement.body) {
            visit(value, false);
            if (!isPhoto(value.type) && holds(value.type)) report(value.span, `\`${name.name}\` has a picture inside it, which is never sent to another service.`);
          }
          break;
        case 'ask':
          visit(statement.question, false);
          break;
        case 'for': {
          query(statement.query, visit);
          const source = statement.query.source;
          if (!api && server.tableOf.get(statement) === undefined && holds(source.type)) {
            report(source.span, 'A flow keeps the items of this `for` between its steps as plain data, which a picture is not: it would come back empty. Go through rows of a table: `for x in <table> where ...`.');
          }
          names.set(statement.query.item.name, shown(statement.query.source, names));
          statements(statement.body, names, api, inputs);
          break;
        }
      }
      if (statement.onFail) statements(statement.onFail.steps, names, api, inputs);
    }
  };

  const start = (): Map<string, Shown> =>
    new Map([...server.tables].map(([table, record]): [string, Shown] => [table, ofType({ kind: 'record', name: record })]));

  for (const api of server.apis) {
    const { decl } = api;
    const names = start();
    if (typeof c.signIn === 'object') names.set('user', ofType({ kind: 'record', name: c.signIn.record }));
    for (const statement of decl.body) {
      if (statement.kind !== 'input') continue;
      const type = api.inputs.get(statement.name.name)?.type;
      // What is uploaded is not stored yet: it has nothing of anyone's to give away.
      names.set(statement.name.name, NOTHING);
      if (!type) continue;
      const at = statement.name.span;
      if (bare(type).kind !== 'Photo') {
        if (holds(type)) report(at, 'A picture is an input of its own, `input photo: Photo?`, not part of a list or an object.');
        continue;
      }
      if (decl.method === 'GET' || decl.method === 'DELETE') report(at, `A \`${decl.method}\` takes no picture: send it with \`POST\`, \`PUT\` or \`PATCH\`.`);
      if (api.allow.includes('anyone')) report(at, 'Only signed-in people upload: `allow signedIn` or roles, not `anyone`.');
      if (statement.fallback && !isNone(statement.fallback)) report(at, 'A picture input has no default.');
      for (const rule of [statement.min?.name, statement.max?.name, statement.whole]) {
        if (rule) report(rule.span, `A picture input has no \`${rule.name}\`. \`max\` (in MB) goes on the form's field: \`field ${statement.name.name}: Photo "Photo" max 5\`.`);
      }
    }
    const inputs = new Set(decl.body.flatMap((statement) => (statement.kind === 'input' && isPhoto(api.inputs.get(statement.name.name)?.type) ? [statement.name.name] : [])));
    statements(decl.body, names, api, inputs);
  }

  for (const flow of server.flows.values()) {
    for (const param of flow.decl.params) {
      const type = flow.params.get(param.name.name)?.type;
      if (isPhoto(type)) report(param.name.span, 'A flow takes no picture. Pass the item that holds it.');
    }
    statements(flow.decl.body, start(), undefined, new Set());
  }
}
