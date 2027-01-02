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
  name: t.text().max(60),
  category: t.choice('tools', 'parts', 'supplies'),
  quantity: t.number().whole().min(0),
  minimum: t.number().whole().min(0).max(10000),
});

const movements = table('movements', {
  product: t.id(),
  kind: t.choice('receive', 'issue'),
  units: t.number().whole().min(1).max(1000),
  note: t.text().max(100),
  at: t.dateTime(),
});

type ProductRow = Row<typeof products>;

export const tables: Table<any>[] = [products, movements];
export const flows: Flow<any>[] = [];

function publicProduct(product: ProductRow) {
  const { id, name, category, quantity, minimum } = product;
  return { id, name, category, quantity, minimum };
}

function ownedProduct(
  ctx: Pick<Context, 'get' | 'user'>,
  id: string,
): ProductRow {
  const product = ctx.get(products, id);

  if (!product || product.owner !== ctx.user.id) {
    throw new HttpError(404, 'Not found');
  }

  return product;
}

function ownedProducts(ctx: Pick<Context, 'list' | 'user'>): ProductRow[] {
  return ctx.list(products).filter((product) => product.owner === ctx.user.id);
}

function byName(a: ProductRow, b: ProductRow): number {
  return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
}

function needsRestocking(product: ProductRow): boolean {
  return product.quantity <= product.minimum;
}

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
      const name = ctx.inputs.name.toLowerCase();

      ctx.require(
        !ownedProducts(ctx).some(
          (product) => product.name.toLowerCase() === name,
        ),
        'Name taken',
      );

      const product = ctx.add(products, {
        owner: ctx.user.id!,
        name: ctx.inputs.name,
        category: ctx.inputs.category,
        quantity: ctx.inputs.quantity,
        minimum: ctx.inputs.minimum,
      });

      return publicProduct(product);
    },
  ),

  route('GET', '/products', { allow: 'signedIn' }, (ctx) =>
    ownedProducts(ctx).sort(byName).map(publicProduct),
  ),

  route('GET', '/summary', { allow: 'signedIn' }, (ctx) => {
    const inventory = ownedProducts(ctx);

    return {
      products: inventory.length,
      units: inventory.reduce((total, product) => total + product.quantity, 0),
      low: inventory.filter(needsRestocking).length,
    };
  }),

  route('GET', '/restock', { allow: 'signedIn' }, (ctx) =>
    ownedProducts(ctx)
      .filter(needsRestocking)
      .sort(byName)
      .map((product) => ({
        ...publicProduct(product),
        needed: product.minimum + 1 - product.quantity,
      })),
  ),

  route('GET', '/products/{id}', { allow: 'signedIn' }, (ctx) =>
    publicProduct(ownedProduct(ctx, ctx.params.id)),
  ),

  route(
    'POST',
    '/products/{id}/move',
    {
      allow: 'signedIn',
      before: (ctx) => {
        ownedProduct(ctx, ctx.params.id);
      },
      input: {
        kind: t.choice('receive', 'issue'),
        units: t.number().whole().min(1).max(1000),
        note: t.text().max(100),
      },
    },
    (ctx) => {
      const product = ownedProduct(ctx, ctx.params.id);
      const { kind, units, note } = ctx.inputs;

      if (kind === 'issue') {
        ctx.require(product.quantity >= units, 'Insufficient stock');
      }

      const quantity =
        kind === 'receive'
          ? product.quantity + units
          : product.quantity - units;

      const updated = ctx.set(products, product, { quantity });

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
    { allow: 'signedIn' },
    (ctx) => {
      const product = ownedProduct(ctx, ctx.params.id);

      return ctx
        .list(movements)
        .filter((movement) => movement.product === product.id)
        .reverse()
        .sort((a, b) => b.at.localeCompare(a.at))
        .map(({ id, kind, units, note, at }) => ({
          id,
          kind,
          units,
          note,
          at,
        }));
    },
  ),
];
