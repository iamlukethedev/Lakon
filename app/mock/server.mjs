// Dependency-free mock API. State lives in memory and is seeded relative to now.
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 4010);
const HOST = process.env.HOST ?? '127.0.0.1';
const DELAY = 400;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ago = (ms) => new Date(Date.now() - ms).toISOString();
const localDay = (date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
const isToday = (iso) => localDay(new Date(iso)) === localDay(new Date());
const totalOf = (items) => Math.round(items.reduce((sum, i) => sum + i.quantity * i.price, 0) * 100) / 100;

function seed() {
  const order = (id, customer, status, age, items, notes) => ({
    id,
    customer,
    status,
    total: totalOf(items),
    createdAt: ago(age),
    notes,
    items,
  });
  const item = (name, quantity, price) => ({ name, quantity, price });
  const delivery = (id, orderId, customer, driver, dueIn, status) => ({
    id,
    orderId,
    customer,
    driver,
    dueAt: ago(-dueIn),
    status,
  });
  const issue = (id, title, severity, age, body, resolved = false) => ({
    id,
    title,
    body,
    severity,
    resolved,
    createdAt: ago(age),
  });

  return {
    orders: [
      order('1001', 'Acme Ltd', 'open', 25 * MINUTE, [item('Pallet wrap', 4, 12.5), item('Boxes', 40, 0.85)], 'Deliver to the rear entrance.'),
      order('1002', 'Birch & Co', 'open', 3 * HOUR, [item('Printer paper', 10, 4.2)]),
      order('1003', 'Cobalt Foods', 'shipped', 1 * DAY, [item('Crates', 12, 6)]),
      order('1004', 'Delta Studios', 'cancelled', 3 * DAY, [item('Easel', 1, 45)]),
      order('1005', 'Elm Pharmacy', 'open', 2 * DAY, [item('Insulated bags', 6, 9.99)]),
    ],
    deliveries: [
      delivery('dl1', '1003', 'Cobalt Foods', 'Priya Shah', 2 * HOUR, 'onRoute'),
      delivery('dl2', '1001', 'Acme Ltd', 'Priya Shah', -90 * MINUTE, 'pending'),
      delivery('dl3', '1002', 'Birch & Co', 'Tom Reid', -30 * MINUTE, 'onRoute'),
      delivery('dl4', '1005', 'Elm Pharmacy', 'Tom Reid', 4 * HOUR, 'pending'),
      delivery('dl5', '1003', 'Cobalt Foods', 'Priya Shah', 0, 'delivered'),
    ],
    drivers: [
      { id: 'd1', name: 'Priya Shah', phone: '07700 900001', available: true, vehicle: 'van', rating: 4.8 },
      { id: 'd2', name: 'Tom Reid', phone: '07700 900002', available: true, vehicle: 'bike' },
      { id: 'd3', name: 'Ana Costa', phone: '07700 900003', available: false, vehicle: 'truck', rating: 4.5 },
    ],
    customers: [
      { id: 'c1', name: 'Acme Ltd', email: 'orders@acme.example', phone: '020 7946 0001', tier: 'plus', marketing: true },
      { id: 'c2', name: 'Birch & Co', email: 'hello@birch.example', tier: 'basic', marketing: false },
    ],
    issues: [
      issue('i1', 'Van 3 will not start', 'high', 40 * MINUTE, 'Battery flat at the depot. Two deliveries waiting.'),
      issue('i2', 'Damaged parcel', 'medium', 5 * HOUR, 'Cobalt Foods reported a crushed crate.'),
      issue('i3', 'Wrong address on label', 'low', 1 * DAY, 'Flat number missing for Elm Pharmacy.'),
      issue('i4', 'Scanner offline', 'high', 2 * DAY, 'Fixed by restarting.', true),
    ],
  };
}

let db = seed();
let failures = new Map();

function stats() {
  const delivered = db.deliveries.filter((d) => d.status === 'delivered');
  const history = [14, 18, 11, 21, 16, 7];
  const week = Array.from({ length: 7 }, (_, index) => {
    const day = new Date();
    day.setDate(day.getDate() - (6 - index));
    const today = index === 6;
    return { day: localDay(day), delivered: today ? delivered.filter((d) => isToday(d.dueAt)).length : history[index] };
  });
  return {
    openOrders: db.orders.filter((o) => o.status === 'open').length,
    deliveredToday: week[6].delivered,
    revenueToday: totalOf(
      db.orders.filter((o) => o.status !== 'cancelled' && isToday(o.createdAt)).map((o) => ({ quantity: 1, price: o.total })),
    ),
    onTimeRate: 0.92,
    week,
  };
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const find = (list, id) => {
  const found = list.find((entry) => entry.id === id);
  if (!found) throw new HttpError(404, 'Not found');
  return found;
};

const need = (ok, message) => {
  if (!ok) throw new HttpError(400, message);
};

function setStatus(id, status) {
  const order = find(db.orders, id);
  if (order.status !== 'open') throw new HttpError(409, 'Order is not open');
  order.status = status;
  return order;
}

// [method, path pattern, handler(params, body, url)]
const routes = [
  ['GET', '/orders', () => db.orders],
  [
    'POST',
    '/orders',
    (_p, body) => {
      need(body.customer && body.email && body.deliveryDate && body.priority, 'Missing order fields');
      const id = String(Math.max(...db.orders.map((o) => Number(o.id))) + 1);
      const order = { id, customer: body.customer, status: 'open', total: 0, createdAt: ago(0), notes: body.notes, items: [] };
      db.orders.push(order);
      return order;
    },
  ],
  ['GET', '/orders/:id', ({ id }) => find(db.orders, id)],
  ['POST', '/orders/:id/ship', ({ id }) => setStatus(id, 'shipped')],
  ['POST', '/orders/:id/cancel', ({ id }) => setStatus(id, 'cancelled')],
  ['GET', '/stats', () => stats()],
  [
    'GET',
    '/deliveries',
    (_p, _b, url) =>
      url.searchParams.get('day') === 'today'
        ? // Seeded offsets can cross midnight; keep anything within half a day.
          db.deliveries.filter((d) => isToday(d.dueAt) || Math.abs(Date.parse(d.dueAt) - Date.now()) < 12 * HOUR)
        : db.deliveries,
  ],
  ['GET', '/deliveries/:id', ({ id }) => find(db.deliveries, id)],
  [
    'POST',
    '/deliveries/:id/complete',
    ({ id }, body) => {
      const delivery = find(db.deliveries, id);
      need(body.outcome === 'delivered' ? (body.recipientName ?? body.recipient) : body.outcome === 'failed' && body.reason, 'Missing completion fields');
      delivery.status = body.outcome;
      return delivery;
    },
  ],
  ['GET', '/drivers', () => db.drivers],
  ['GET', '/drivers/:id', ({ id }) => find(db.drivers, id)],
  [
    'PATCH',
    '/drivers/:id',
    ({ id }, body) => {
      const driver = find(db.drivers, id);
      need(typeof body.available === 'boolean', 'available must be a boolean');
      driver.available = body.available;
      return driver;
    },
  ],
  [
    'GET',
    '/drivers/:id/deliveries',
    ({ id }) => {
      const { name } = find(db.drivers, id);
      return db.deliveries.filter((d) => d.driver === name);
    },
  ],
  ['GET', '/customers/:id', ({ id }) => find(db.customers, id)],
  [
    'PUT',
    '/customers/:id',
    ({ id }, body) => {
      const customer = find(db.customers, id);
      need(body.name && body.email, 'name and email are required');
      const { name, email, phone, tier, marketing } = body;
      return Object.assign(customer, { name, email, phone: phone || undefined, tier, marketing });
    },
  ],
  [
    'DELETE',
    '/customers/:id',
    ({ id }) => {
      db.customers.splice(db.customers.indexOf(find(db.customers, id)), 1);
    },
  ],
  ['GET', '/issues', () => db.issues],
  [
    'POST',
    '/issues/:id/resolve',
    ({ id }) => Object.assign(find(db.issues, id), { resolved: true }),
  ],
];

function match(method, pathname) {
  const parts = pathname.split('/');
  for (const [verb, pattern, handler] of routes) {
    const expected = pattern.split('/');
    if (verb !== method || expected.length !== parts.length) continue;
    const params = {};
    if (expected.every((part, i) => (part.startsWith(':') ? (params[part.slice(1)] = parts[i]) : part === parts[i]))) {
      return { handler, params };
    }
  }
}

async function readBody(request) {
  let text = '';
  for await (const chunk of request) text += chunk;
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

function send(response, status, body) {
  if (body === undefined) return response.writeHead(204).end();
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://mock');
    // The client puts every api under `/_api`, as a Lakon server has them.
    url.pathname = url.pathname.replace(/^\/_api(?=\/)/, '');
    const { method } = request;

    if (method === 'POST' && url.pathname === '/__reset') {
      db = seed();
      failures = new Map();
      return send(response, 204);
    }
    if (method === 'POST' && url.pathname === '/__fail') {
      const path = url.searchParams.get('path');
      need(path, 'path is required');
      failures.set(path, Number(url.searchParams.get('times') ?? 1));
      return send(response, 204);
    }

    const body = await readBody(request);
    await new Promise((resolve) => setTimeout(resolve, DELAY));
    console.log(method, request.url);

    // A failure registered with a query string matches that exact URL, otherwise the path alone.
    for (const key of [request.url, url.pathname]) {
      const left = failures.get(key);
      if (left > 0) {
        failures.set(key, left - 1);
        throw new HttpError(500, 'Forced failure');
      }
    }

    const route = match(method, url.pathname);
    if (!route) throw new HttpError(404, 'Not found');
    send(response, 200, route.handler(route.params, body, url));
  } catch (error) {
    send(response, error.status ?? 500, { message: error.message });
  }
}).listen(PORT, HOST, () => console.log(`Mock API on http://localhost:${PORT}`));
