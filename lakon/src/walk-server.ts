// What the statements of an `api` or a `flow` read.
import type { Expr, Statement } from './ast.ts';
import { namesRead } from './walk.ts';

/** The expressions of a statement itself, without those of the statements under it. */
export function expressions(statement: Statement): Expr[] {
  const own = ((): (Expr | undefined)[] => {
    switch (statement.kind) {
      case 'load':
        return [statement.id];
      case 'require':
        return [statement.condition, statement.message];
      case 'add':
        return statement.fields.map((field) => field.value);
      case 'append':
      case 'set':
        return [statement.value];
      case 'run':
        return statement.args;
      case 'let':
        return [statement.value];
      case 'return':
        return statement.fields ? statement.fields.map((field) => field.value) : [statement.value];
      case 'send':
        return [statement.to, statement.subject, statement.body];
      case 'post':
        return statement.body.map((field) => field.value);
      case 'ask':
        return [statement.question];
      case 'for':
        return [statement.query];
      default:
        return [];
    }
  })();
  return [...own, statement.when].filter((expr) => expr !== undefined);
}

/** Every name the statements read or change. Call after checking, which says what each name is. */
/** A `require ... else 404` under a 409 one that could stand above it: rules run in the order written. */
export function late404(statements: Statement[]): Statement[] {
  const found: Statement[] = [];
  /** What has been named or changed since the first 409 rule. */
  let since: Set<string> | undefined;
  for (const statement of statements) {
    if (statement.kind === 'require') {
      const status = statement.status?.value ?? 409;
      if (status === 409) since ??= new Set();
      else if (status === 404 && since && ![...namesUsed([statement])].some((name) => since!.has(name))) found.push(statement);
    } else if (since && (statement.kind === 'collect' || statement.kind === 'load' || statement.kind === 'add' || statement.kind === 'let')) since.add(statement.name.name);
    // After a change, a rule may be about what it changed.
    else if (statement.kind === 'append' || statement.kind === 'set' || statement.kind === 'remove' || statement.kind === 'for' || statement.kind === 'run') break;
  }
  return found;
}

export function namesUsed(statements: Statement[], found = new Set<string>()): Set<string> {
  for (const statement of statements) {
    for (const expr of expressions(statement)) namesRead(expr, new Set(), found);
    if (statement.kind === 'set' || statement.kind === 'append' || statement.kind === 'remove') found.add(statement.target.name);
    if (statement.kind === 'for') {
      // Only the body binds the item. The source and earlier statements can still use the outer name.
      for (const name of namesUsed(statement.body)) {
        if (name !== statement.query.item.name) found.add(name);
      }
    }
    if (statement.onFail) namesUsed(statement.onFail.steps, found);
  }
  return found;
}

/** The statements without the `let`s nothing reads, so generated code declares nothing unused. */
export function live(statements: Statement[]): Statement[] {
  const kept: Statement[] = [];
  const used = new Set<string>();
  for (const statement of [...statements].reverse()) {
    if (statement.kind === 'let' && !used.has(statement.name.name)) continue;
    kept.unshift(statement);
    // A `for` reads only what its own live statements do.
    namesUsed([statement.kind === 'for' ? { ...statement, body: live(statement.body) } : statement], used);
  }
  return kept;
}
