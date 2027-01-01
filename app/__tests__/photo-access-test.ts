import { photoHeaders, setAuth } from '../src/shared/api';

test('a phone only attaches credentials to signed local photo requests', () => {
  const path = '/files/_p/' + 'a'.repeat(32);
  const link = path + '?e=123&s=' + 'x'.repeat(43);
  setAuth({ token: () => 'local-session', renewed() {}, refused() {} });
  try {
    expect(photoHeaders(link)).toEqual({ Authorization: 'Bearer local-session' });
    for (const other of [path, 'https://example.org' + link, 'https://example.org', '/files/logo.png', link + '/../../elsewhere'])
      expect(photoHeaders(other)).toBeUndefined();
  } finally { setAuth(undefined); }
  expect(photoHeaders(link)).toBeUndefined();
});
