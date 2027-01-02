import { route, t, table, HttpError, type Context, type Flow, type Route, type Row, type Table } from './runtime/index.ts';

export const products = table('products', {
  owner: t.id(),
  name: t.text(),
  category: t.choice('tools', 'parts', 'supplies'),
  quantity: t.number().whole(),
  minimum: t.number().whole(),
});

export const movements = table('movements', {
  owner: t.id(),
  product: t.id(),
  kind: t.choice('receive', 'issue'),
  units: t.number().whole(),
  note: t.text(),
  at: t.dateTime(),
});

type Product = Row<typeof products>;
type Movement = Row<typeof movements>;

function me(ctx: Pick<Context, 'user'>): string {
  const id = ctx.user?.id;
  if (!id) throw new HttpError(401, 'Sign in required');
  return id;
}

function view(p: Product) {
  return { id: p.id, name: p.name, category: p.category, quantity: p.quantity, minimum: p.minimum };
}

function movementView(m: Movement) {
  return { id: m.id, kind: m.kind, units: m.units, note: m.note, at: m.at };
}

function isLow(p: Product): boolean {
  return p.quantity <= p.minimum;
}

function byName(a: Product, b: Product): number {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  if (x < y) return -1;
  if (x > y) return 1;
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function ownProducts(ctx: Pick<Context, 'list' | 'user'>): Product[] {
  const owner = me(ctx);
  return ctx.list(products).filter((p) => p.owner === owner);
}

function ownProduct(ctx: Pick<Context, 'load' | 'user'>, id: string): Product {
  const owner = me(ctx);
  const p = ctx.load(products, id);
  if (p.owner !== owner) throw new HttpError(404, 'Not found');
  return p;
}

const count = () => t.number().whole().min(0).max(10000);

export const tables: Table<any>[] = [products, movements];

export const routes: Route[] = [
  route(
    'POST',
    '/products',
    {
      allow: ['member'],
      input: {
        name: t.text().max(60),
        category: t.choice('tools', 'parts', 'supplies'),
        quantity: count(),
        minimum: count(),
      },
    },
    (ctx) => {
      const owner = me(ctx);
      const { name, category, quantity, minimum } = ctx.inputs;
      const lower = name.toLowerCase();
      if (ownProducts(ctx).some((p) => p.name.toLowerCase() === lower)) {
        return ctx.fail('Name taken');
      }
      const created = ctx.add(products, { owner, name, category, quantity, minimum });
      return view(created);
    },
  ),

  route('GET', '/products', { allow: ['member'] }, (ctx) =>
    ownProducts(ctx).sort(byName).map(view),
  ),

  route('GET', '/summary', { allow: ['member'] }, (ctx) => {
    const mine = ownProducts(ctx);
    return {
      products: mine.length,
      units: mine.reduce((sum, p) => sum + p.quantity, 0),
      low: mine.filter(isLow).length,
    };
  }),

  route('GET', '/restock', { allow: ['member'] }, (ctx) =>
    ownProducts(ctx)
      .filter(isLow)
      .sort(byName)
      .map((p) => ({ ...view(p), needed: p.minimum + 1 - p.quantity })),
  ),

  route('GET', '/products/{id}', { allow: ['member'] }, (ctx) => view(ownProduct(ctx, ctx.params.id))),

  route(
    'POST',
    '/products/{id}/move',
    {
      allow: ['member'],
      input: {
        kind: t.choice('receive', 'issue'),
        units: t.number().whole().min(1).max(1000),
        note: t.text().max(100),
      },
      before: (ctx) => {
        ownProduct(ctx, ctx.params.id);
      },
    },
    (ctx) => {
      const owner = me(ctx);
      const p = ownProduct(ctx, ctx.params.id);
      const { kind, units, note } = ctx.inputs;
      if (kind === 'issue' && units > p.quantity) {
        return ctx.fail('Insufficient stock');
      }
      const quantity = kind === 'receive' ? p.quantity + units : p.quantity - units;
      const updated = ctx.set(products, p, { quantity });
      ctx.add(movements, { owner, product: p.id, kind, units, note, at: ctx.now });
      return view(updated);
    },
  ),

  route('GET', '/products/{id}/history', { allow: ['member'] }, (ctx) => {
    const owner = me(ctx);
    const p = ownProduct(ctx, ctx.params.id);
    return ctx
      .list(movements)
      .filter((m) => m.product === p.id && m.owner === owner)
      .map((m, i) => ({ m, i }))
      .sort((a, b) => (a.m.at < b.m.at ? 1 : a.m.at > b.m.at ? -1 : b.i - a.i))
      .map(({ m }) => movementView(m));
  }),
];

export const flows: Flow<any>[] = [];
