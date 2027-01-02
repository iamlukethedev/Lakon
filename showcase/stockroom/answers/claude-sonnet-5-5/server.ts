import { route, t, table, HttpError, type Context, type Flow, type Route, type Row, type Table } from './runtime/index.ts';

export const products = table('products', {
  owner: t.text(),
  name: t.text().max(60),
  category: t.choice('tools', 'parts', 'supplies'),
  quantity: t.number().whole().min(0),
  minimum: t.number().whole().min(0),
});

export const movements = table('movements', {
  productId: t.text(),
  owner: t.text(),
  kind: t.choice('receive', 'issue'),
  units: t.number().whole().min(1),
  note: t.text().max(100),
  at: t.dateTime(),
});

type ProductRow = Row<typeof products>;

type ProductView = {
  id: string;
  name: string;
  category: 'tools' | 'parts' | 'supplies';
  quantity: number;
  minimum: number;
};

function view(p: ProductRow): ProductView {
  return { id: p.id, name: p.name, category: p.category, quantity: p.quantity, minimum: p.minimum };
}

function isLow(p: ProductRow): boolean {
  return p.quantity <= p.minimum;
}

function byName(a: ProductRow, b: ProductRow): number {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  if (x < y) return -1;
  if (x > y) return 1;
  return 0;
}

function ownProduct(ctx: Pick<Context, 'load' | 'user'>, id: string): ProductRow {
  const product = ctx.load(products, id);
  if (product.owner !== ctx.user.id) throw new HttpError(404, 'Not found');
  return product;
}

function mine(ctx: Pick<Context, 'list' | 'user'>): ProductRow[] {
  return ctx.list(products).filter((p) => p.owner === ctx.user.id);
}

export const tables: Table<any>[] = [products, movements];

export const routes: Route[] = [
  route(
    'POST',
    '/products',
    {
      allow: 'signedIn',
      input: {
        name: t.text().max(60),
        category: t.choice('tools', 'parts', 'supplies'),
        quantity: t.number().whole().min(0).max(10000),
        minimum: t.number().whole().min(0).max(10000),
      },
    },
    (ctx) => {
      const lower = ctx.inputs.name.toLowerCase();
      const taken = mine(ctx).some((p) => p.name.toLowerCase() === lower);
      if (taken) return ctx.fail('Name taken');
      const created = ctx.add(products, {
        owner: ctx.user.id!,
        name: ctx.inputs.name,
        category: ctx.inputs.category,
        quantity: ctx.inputs.quantity,
        minimum: ctx.inputs.minimum,
      });
      return view(created);
    },
  ),

  route('GET', '/products', { allow: 'signedIn' }, (ctx) => mine(ctx).sort(byName).map(view)),

  route('GET', '/summary', { allow: 'signedIn' }, (ctx) => {
    const list = mine(ctx);
    return {
      products: list.length,
      units: list.reduce((sum, p) => sum + p.quantity, 0),
      low: list.filter(isLow).length,
    };
  }),

  route('GET', '/restock', { allow: 'signedIn' }, (ctx) =>
    mine(ctx)
      .filter(isLow)
      .sort(byName)
      .map((p) => ({ ...view(p), needed: p.minimum + 1 - p.quantity })),
  ),

  route(
    'GET',
    '/products/{id}',
    {
      allow: 'signedIn',
      before: (ctx) => {
        ownProduct(ctx, ctx.params.id);
      },
    },
    (ctx) => view(ownProduct(ctx, ctx.params.id)),
  ),

  route(
    'POST',
    '/products/{id}/move',
    {
      allow: 'signedIn',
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
      const product = ownProduct(ctx, ctx.params.id);
      const { kind, units, note } = ctx.inputs;
      if (kind === 'issue' && units > product.quantity) return ctx.fail('Insufficient stock');
      const quantity = kind === 'receive' ? product.quantity + units : product.quantity - units;
      const updated = ctx.set(products, product, { quantity });
      ctx.add(movements, {
        productId: product.id,
        owner: product.owner,
        kind,
        units,
        note,
        at: ctx.now,
      });
      return view(updated);
    },
  ),

  route(
    'GET',
    '/products/{id}/history',
    {
      allow: 'signedIn',
      before: (ctx) => {
        ownProduct(ctx, ctx.params.id);
      },
    },
    (ctx) => {
      const product = ownProduct(ctx, ctx.params.id);
      return ctx
        .list(movements)
        .filter((m) => m.productId === product.id && m.owner === product.owner)
        .reverse()
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
        .map((m) => ({ id: m.id, kind: m.kind, units: m.units, note: m.note, at: m.at }));
    },
  ),
];

export const flows: Flow<any>[] = [];
