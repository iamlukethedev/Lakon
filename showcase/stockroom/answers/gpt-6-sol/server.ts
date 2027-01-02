// server/server.ts
import {
  route,
  t,
  table,
  HttpError,
  type Context,
  type Flow,
  type Route,
  type Row,
  type Table,
} from './runtime/index.ts';

const products = table('products', {
  owner: t.id(),
  name: t.text().min(1).max(60),
  category: t.choice('tools', 'parts', 'supplies'),
  quantity: t.number().whole().min(0),
  minimum: t.number().whole().min(0).max(10000),
});

const movements = table('movements', {
  product: t.id(),
  kind: t.choice('receive', 'issue'),
  units: t.number().whole().min(1).max(1000),
  note: t.text().min(1).max(100),
  at: t.dateTime(),
});

type ProductRow = Row<typeof products>;

function publicProduct(product: ProductRow) {
  return {
    id: product.id,
    name: product.name,
    category: product.category,
    quantity: product.quantity,
    minimum: product.minimum,
  };
}

function ownedProduct(ctx: Pick<Context, 'load' | 'user'>, id: string) {
  const product = ctx.load(products, id);
  if (product.owner !== ctx.user.id) {
    throw new HttpError(404, 'Not found');
  }
  return product;
}

function byName(a: ProductRow, b: ProductRow): number {
  return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
}

export const tables: Table<any>[] = [products, movements];

export const routes: Route[] = [
  route(
    'POST',
    '/products',
    {
      allow: ['member'],
      input: {
        name: t.text().min(1).max(60),
        category: t.choice('tools', 'parts', 'supplies'),
        quantity: t.number().whole().min(0).max(10000),
        minimum: t.number().whole().min(0).max(10000),
      },
    },
    (ctx) => {
      const name = ctx.inputs.name.toLowerCase();
      ctx.require(
        !ctx.list(products).some(
          (product) =>
            product.owner === ctx.user.id &&
            product.name.toLowerCase() === name,
        ),
        'Name taken',
      );

      return publicProduct(
        ctx.add(products, {
          owner: ctx.user.id!,
          ...ctx.inputs,
        }),
      );
    },
  ),

  route('GET', '/products', { allow: ['member'] }, (ctx) =>
    ctx.list(products)
      .filter((product) => product.owner === ctx.user.id)
      .sort(byName)
      .map(publicProduct),
  ),

  route('GET', '/summary', { allow: ['member'] }, (ctx) => {
    const mine = ctx.list(products).filter(
      (product) => product.owner === ctx.user.id,
    );
    return {
      products: mine.length,
      units: mine.reduce((total, product) => total + product.quantity, 0),
      low: mine.filter((product) => product.quantity <= product.minimum).length,
    };
  }),

  route('GET', '/restock', { allow: ['member'] }, (ctx) =>
    ctx.list(products)
      .filter(
        (product) =>
          product.owner === ctx.user.id &&
          product.quantity <= product.minimum,
      )
      .sort(byName)
      .map((product) => ({
        ...publicProduct(product),
        needed: product.minimum + 1 - product.quantity,
      })),
  ),

  route('GET', '/products/{id}', { allow: ['member'] }, (ctx) =>
    publicProduct(ownedProduct(ctx, ctx.params.id)),
  ),

  route(
    'POST',
    '/products/{id}/move',
    {
      allow: ['member'],
      input: {
        kind: t.choice('receive', 'issue'),
        units: t.number().whole().min(1).max(1000),
        note: t.text().min(1).max(100),
      },
      before: (ctx) => {
        ownedProduct(ctx, ctx.params.id);
      },
    },
    (ctx) => {
      const product = ownedProduct(ctx, ctx.params.id);
      const { kind, units, note } = ctx.inputs;

      if (kind === 'issue') {
        ctx.require(product.quantity >= units, 'Insufficient stock');
      }

      const updated = ctx.set(products, product, {
        quantity:
          product.quantity + (kind === 'receive' ? units : -units),
      });
      ctx.add(movements, {
        product: product.id,
        kind,
        units,
        note,
        at: ctx.now,
      });

      return publicProduct(updated);
    },
  ),

  route(
    'GET',
    '/products/{id}/history',
    { allow: ['member'] },
    (ctx) => {
      const product = ownedProduct(ctx, ctx.params.id);
      return ctx.list(movements)
        .filter((movement) => movement.product === product.id)
        .reverse()
        .sort((a, b) => b.at.localeCompare(a.at))
        .map((movement) => ({
          id: movement.id,
          kind: movement.kind,
          units: movement.units,
          note: movement.note,
          at: movement.at,
        }));
    },
  ),
];

export const flows: Flow<any>[] = [];
