import assert from 'node:assert/strict';
import { test } from 'node:test';
import { path } from '../../app/src/lakon/pure.ts';
import { clean, found, serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `api GET /plan
  allow anyone
  input stops: [Text]
  input start: Number
  return {stops: stops, start: start}
screen Plan
  state picked: [Text] = []
  data schedule = GET /plan?stops={picked}&start=5
  text count(schedule.stops)
`;

test('list filters repeat the query key and preserve ordering, duplicates and punctuation', async () => {
  const stops = ['North & East', 'A,B', 'A,B', '?start=7', '..', 'x+y'];
  const url = path`/plan?stops=${stops}&start=${5}`;
  assert.equal(url, '/plan?stops=North%20%26%20East&stops=A%2CB&stops=A%2CB&stops=%3Fstart%3D7&stops=..&stops=x%2By&start=5');
  assert.equal(path`/plan?stops=${[]}`, '/plan');
  assert.equal(path`/plan?q=${null}&stops=${[0, 1]}&flags=${[true, false]}`, '/plan?stops=0&stops=1&flags=true&flags=false');
  await serving('stops', source, async call => {
    assert.deepEqual((await call('GET', url)).body, { stops, start: 5 });
    assert.deepEqual((await call('GET', path`/plan?stops=${[]}&start=5`)).body, { stops: [], start: 5 });
  });
});

test('lists fill whole query values only, with matching scalar items', () => {
  const { files } = clean(source);
  const ids = clean(source.replaceAll('[Text]', '[Id]'));
  typecheck(new Map([['filters', files], ['ids', ids.files]]));
  for (const invalid of [
    source.replace('input stops: [Text]', 'input stops: Text'),
    source.replace('input stops: [Text]', 'input stops: [Number]'),
    source.replace('stops={picked}', 'stops=prefix{picked}'),
    source.replace('stops={picked}', 'stops={picked}suffix'),
    source.replace('/plan?stops={picked}', '/plan/{picked}?stops=a'),
    source.replace('state picked: [Text] = []', 'data picked: [Route] = GET /routes').replace('api GET', 'type Route\n  title: Text\napi GET'),
  ]) assert.match(found(invalid).join(), /api-mismatch|type-mismatch/, invalid);
});
