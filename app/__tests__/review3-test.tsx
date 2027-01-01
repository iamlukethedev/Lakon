import { fileUrl } from '../src/shared/api';

test('an address of a file does not climb out, and half a character is no address', () => {
  for (const bad of ['/files/..?x', '/files/..#x', '/files/.?x', '/files/%2e%2e?x', '/files/\ud800']) expect(fileUrl(bad)).toBeUndefined();
  expect(fileUrl('/files/a b.png?v=1#x')).toMatch(/\/files\/a%20b\.png\?v=1#x$/);
});
