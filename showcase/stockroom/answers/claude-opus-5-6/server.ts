// server/server.ts
import { HttpError, route, t, table, type Context, type Flow, type Route, type Row, type Table } from './runtime/index.ts';

const products = table('products', {
  owner: t.id(),
  name: t.text().max(60),
  category: t.choice('tools', 'parts', 'supplies'),
  quantity: t.number().whole().min(0),
  minimum: t.number().whole().min(0),
});

const movements = table('movements', {
  product: t.id(),
  kind: t.choice('receive', 'issue'),
  units: t.number().whole().min(1),
  note: t.text().max(100),
  at: t.dateTime(),
});

type Product = Row<typeof products>;

function toReply(product: Product) {
  return {
    id: product.id,
    name: product.name,
    category: product.category,
    quantity: product.quantity,
    minimum: product.minimum,
  };
}

function isLow(product: Product): boolean {
  return product.quantity <= product.minimum;
}

/** The caller's products, sorted by name ignoring case. */
function ownProducts(ctx: Pick<Context, 'list' | 'user'>): Product[] {
  return ctx
    .list(products)
    .filter((product) => product.owner === ctx.user.id)
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** One of the caller's products; 404 when it is missing or belongs to someone else. */
function loadOwnProduct(ctx: Pick<Context, 'load' | 'user'>, id: string): Product {
  const product = ctx.load(products, id);
  if (product.owner !== ctx.user.id) {
    throw new HttpError(404, 'Not found');
  }
  return product;
}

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
        quantity: t.number().whole().min(0).max(10000),
        minimum: t.number().whole().min(0).max(10000),
      },
    },
    (ctx) => {
      const name = ctx.inputs.name.toLowerCase();
      const taken = ownProducts(ctx).some((product) => product.name.toLowerCase() === name);
      ctx.require(!taken, 'Name taken');
      return toReply(ctx.add(products, { ...ctx.inputs, owner: ctx.user.id! }));
    },
  ),

  route('GET', '/products', { allow: ['member'] }, (ctx) => ownProducts(ctx).map(toReply)),

  route('GET', '/summary', { allow: ['member'] }, (ctx) => {
    const own = ownProducts(ctx);
    return {
      products: own.length,
      units: own.reduce((total, product) => total + product.quantity, 0),
      low: own.filter(isLow).length,
    };
  }),

  route('GET', '/restock', { allow: ['member'] }, (ctx) =>
    ownProducts(ctx)
      .filter(isLow)
      .map((product) => ({
        ...toReply(product),
        needed: product.minimum + 1 - product.quantity,
      })),
  ),

  route('GET', '/products/{id}', { allow: ['member'] }, (ctx) => toReply(loadOwnProduct(ctx, ctx.params.id))),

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
      // An unknown or foreign product answers 404 even when the body is bad.
      before: (ctx) => {
        loadOwnProduct(ctx, ctx.params.id);
      },
    },
    (ctx) => {
      const product = loadOwnProduct(ctx, ctx.params.id);
      const { kind, units, note } = ctx.inputs;
      ctx.require(kind === 'receive' || units <= product.quantity, 'Insufficient stock');

      const quantity = kind === 'receive' ? product.quantity + units : product.quantity - units;
      const updated = ctx.set(products, product, { quantity });
      ctx.add(movements, { product: product.id, kind, units, note, at: ctx.now });
      return toReply(updated);
    },
  ),

  route('GET', '/products/{id}/history', { allow: ['member'] }, (ctx) => {
    const product = loadOwnProduct(ctx, ctx.params.id);
    // Reversing first keeps the latest entry on top when timestamps are equal.
    return ctx
      .list(movements)
      .filter((movement) => movement.product === product.id)
      .reverse()
      .sort((a, b) => b.at.localeCompare(a.at))
      .map(({ id, kind, units, note, at }) => ({ id, kind, units, note, at }));
  }),
];

export const flows: Flow<any>[] = [];
