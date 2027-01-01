import { getStateFromPath } from '@react-navigation/native';
import { addresses, publicAddresses, forgetAddress, visitorStart } from '../src/lakon/linking';

test('private addresses can lead to a public screen without disclosing parameters', () => {
  const app = { visitorHome: 'Shelf', open: ['Shelf','Join'], screens: [{name:'Shelf'}, {name:'Join'}, {name:'Order', params:['id']}] };
  const read = (settings: typeof app, path: string) => {
    const links = publicAddresses(settings);
    return links.getStateFromPath!(path, links.config as Parameters<typeof getStateFromPath>[1]);
  };
  try {
    const result = read(app, '/order/private?account=secret');
    expect(result?.routes).toEqual([{name:'_signin'}, {name:'Shelf'}]);
    expect(read(app, '/join')?.routes.at(-1)?.name).toBe('Join');
    expect(read(app, '/')?.routes.at(-1)?.name).toBe('_signin');
    expect(read({...app, visitorHome:'Order'}, '/order/private')).toBeUndefined();
    expect(read({...app, open:['Order','Shelf'], visitorHome:'Order'}, '/unavailable')).toBeUndefined();
  } finally {
    forgetAddress();
  }
});

test('a public sign-in address always uses the existing sign-in route', () => {
  const app = { signInPage: 'Shelf', visitorHome: 'Shelf', open: ['Shelf'], screens: [{name:'Shelf'}, {name:'Desk'}], privateNotice: 'Sign in first.' };
  const links = publicAddresses(app);
  const read = (path: string) => links.getStateFromPath!(path, links.config as Parameters<typeof getStateFromPath>[1]);
  expect(read('/shelf')?.routes).toEqual([{name:'_signin'}]);
  expect(read('/desk')?.routes).toEqual([{name:'_signin', params:{restricted:true}}]);
});

test('an explicit visitor start only applies on a fresh visit to the root', () => {
  const app = {visitorStart: 'Map', open: ['Map', 'Register'], screens: [{name: 'Map'}, {name: 'Register'}, {name: 'Desk'}]};
  expect(visitorStart(app, '/')).toBe('Map');
  expect(visitorStart(app, '/register')).toBeUndefined();
  expect(visitorStart(app, '/desk')).toBeUndefined();
  expect(visitorStart({...app, visitorStart: 'Desk'}, '/')).toBeUndefined();
  expect(visitorStart({...app, signInPage: 'Map'}, '/')).toBeUndefined();
  expect(visitorStart({...app, screens: [{name: 'Map', params: ['id']}]}, '/')).toBeUndefined();
});

test('signed-in unknown addresses use a shared public fallback without forwarding the address', () => {
  const app = {
    open: ['Denied', 'Register', 'Welcome'], visitorHome: 'Denied', guest: ['Register'], signInPage: 'Welcome',
    tabs: ['Desk', 'Help'], screens: [{name:'Desk'}, {name:'Help'}, {name:'Denied'}, {name:'Register'}, {name:'Welcome'}, {name:'Ticket',params:['id']}],
  };
  const read = (path: string, visitorHome = 'Denied') => {
    const links = addresses({...app, visitorHome}, app.tabs, false);
    return links.getStateFromPath!(path, links.config as Parameters<typeof getStateFromPath>[1]);
  };
  for (const path of ['/absent/private?value=secret', '/ticket']) {
    expect(read(path)?.routes.at(-1)).toEqual({name: 'Denied'});
    expect(JSON.stringify(read(path))).not.toContain('secret');
  }
  for (const name of ['Welcome', 'Register', 'Ticket', 'Desk', 'Unlisted']) expect(read('/unknown', name)).toBeUndefined();
  expect(read('/')?.routes.at(-1)?.name).not.toBe('Denied');
  expect(read('/ticket/123')?.routes.at(-1)?.name).toBe('Ticket');
});

test('a shared standalone refusal only replaces hidden private tab links', () => {
  const app = {
    tabs: ['Desk', 'Books', 'Orders', 'News'],
    open: ['Denied', 'Join', 'News'], visitorHome: 'Denied', guest: ['Join'],
    guestRedirects: [['Join', 'Denied']] as const,
    screens: [{name:'Desk'}, {name:'Books'}, {name:'Orders'}, {name:'News'}, {name:'Join'}, {name:'Denied', standalone:true}, {name:'Ticket'}],
  };
  const read = (path: string, visible = ['Desk','Books'], config: Parameters<typeof addresses>[0] = app) => {
    const links = addresses(config, visible, false);
    return links.getStateFromPath!(path, links.config as Parameters<typeof getStateFromPath>[1]);
  };
  expect(read('/orders?value=secret')).toEqual({ routes: [{name:'Denied'}] });
  expect(read('/orders', app.tabs)?.routes.at(-1)?.state?.routes.at(-1)?.name).toBe('Orders');
  expect(read('/ticket')?.routes.at(-1)?.name).toBe('Ticket');
  expect(read('/news')?.routes.at(-1)?.name).toBe('News');
  expect(read('/orders', undefined, {...app, guestRedirects: []})?.routes.at(-1)?.name).toBe('Orders');
  expect(read('/orders', undefined, {...app, screens: app.screens.map(s => ({...s, standalone:false}))})?.routes.at(-1)?.name).toBe('Orders');
});

test('a standalone tab can supply its own role-specific return path', () => {
  const app = {
    tabs: ['Desk', 'Books', 'Orders'],
    open: ['Denied', 'Join'], visitorHome: 'Denied', guest: ['Join'],
    guestRedirects: [['Join', 'Denied']] as const,
    screens: [{name:'Desk'}, {name:'Books'}, {name:'Orders',standalone:true}, {name:'Join'}, {name:'Denied',standalone:true}],
  };
  const links = addresses(app, ['Desk','Books'], false);
  expect(links.getStateFromPath!('/orders', links.config as Parameters<typeof getStateFromPath>[1])?.routes.at(-1)?.name).toBe('Orders');
});
