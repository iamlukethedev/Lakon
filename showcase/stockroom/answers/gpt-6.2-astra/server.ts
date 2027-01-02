import {
  HttpError,
  route,
  t,
  table,
  type Context,
  type Flow,
  type Route,
  type Row,
  type Table,
} from './runtime/index.ts';

const category = t.choice('tools', 'parts', 'supplies');
const kind = t.choice('receive', 'issue');
const minimum = t.number().whole().min(0).max(10000);
const movementInput = {
  kind,
  units: t.number().whole().min(1).max(1000),
  note: t.text().min(1).max(100),
};

const products = table('products', {
  owner: t.id(),
  name: t.text().min(1).max(60),
  category,
  quantity: t.number().whole().min(0),
  minimum,
});

const movements = table('movements', {
  product: t.id(),
  ...movementInput,
  at: t.dateTime(),
});

export const tables: Table<any>[] = [products, movements];
export const flows: Flow<any>[] = [];

function productReply({ id, name, category, quantity, minimum }: Row<typeof products>) {
  return { id, name, category, quantity, minimum };
}

function memberProducts(ctx: Pick<Context, 'list' | 'user'>) {
  return ctx.list(products).filter((product) => product.owner === ctx.user!.id);
}

function byName(a: Row<typeof products>, b: Row<typeof products>) {
  return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
}

function needsRestocking(product: Row<typeof products>) {
  return product.quantity <= product.minimum;
}

function ownedProduct(ctx: Pick<Context, 'load' | 'params' | 'user'>) {
  const product = ctx.load(products, ctx.params.id);
  if (product.owner !== ctx.user!.id) {
    throw new HttpError(404, 'Not found');
  }
  return product;
}

export const routes: Route[] = [
  route('POST', '/products', {
    allow: 'signedIn',
    input: {
      name: t.text().min(1).max(60),
      category,
      quantity: t.number().whole().min(0).max(10000),
      minimum,
    },
  }, (ctx) => {
    const name = ctx.inputs.name.toLowerCase();
    const taken = memberProducts(ctx).some((product) => product.name.toLowerCase() === name);
    ctx.require(!taken, 'Name taken');
    return productReply(ctx.add(products, { ...ctx.inputs, owner: ctx.user!.id! }));
  }),

  route('GET', '/products', { allow: 'signedIn' }, (ctx) =>
    memberProducts(ctx).sort(byName).map(productReply)),

  route('GET', '/summary', { allow: 'signedIn' }, (ctx) => {
    const rows = memberProducts(ctx);
    return {
      products: rows.length,
      units: rows.reduce((sum, product) => sum + product.quantity, 0),
      low: rows.filter(needsRestocking).length,
    };
  }),

  route('GET', '/restock', { allow: 'signedIn' }, (ctx) =>
    memberProducts(ctx).filter(needsRestocking).sort(byName).map((product) => ({
      ...productReply(product),
      needed: product.minimum + 1 - product.quantity,
    }))),

  route('GET', '/products/{id}', { allow: 'signedIn' }, (ctx) =>
    productReply(ownedProduct(ctx))),

  route('POST', '/products/{id}/move', {
    allow: 'signedIn',
    before: ownedProduct,
    input: movementInput,
  }, (ctx) => {
    const product = ownedProduct(ctx);
    const { kind, units, note } = ctx.inputs;
    ctx.require(kind !== 'issue' || units <= product.quantity, 'Insufficient stock');

    const quantity = product.quantity + (kind === 'receive' ? units : -units);
    const updated = ctx.set(products, product, { quantity });
    ctx.add(movements, { product: product.id, kind, units, note, at: ctx.now });
    return productReply(updated);
  }),

  route('GET', '/products/{id}/history', { allow: 'signedIn' }, (ctx) => {
    const product = ownedProduct(ctx);
    return ctx.list(movements)
      .filter((movement) => movement.product === product.id)
      .reverse()
      .sort((a, b) => b.at.localeCompare(a.at))
      .map(({ id, kind, units, note, at }) => ({ id, kind, units, note, at }));
  }),
];
