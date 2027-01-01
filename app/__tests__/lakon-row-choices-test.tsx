import { fireEvent, render, screen } from '@testing-library/react-native';

import { FormBlock, ItemRows, dayOf, minDay, rowRules } from '../src/lakon/runtime';
import { PickField } from '../src/ui';

type Source = { id: string; title: string; dest: string; options: string[] };

function Schedule({ lines }: { lines: Source[] }) {
  return (
    <FormBlock
      button="Save"
      data={[lines]}
      keyed={['entries']}
      initial={{ entries: lines.map((line) => ({ $key: line.id, dest: line.dest })) }}
      rules={() => ({})}
      submit={async () => {}}
    >
      {(form) => (
        <ItemRows items={lines.map((line) => ({ key: line.id, title: line.title, source: line }))} check={{}} {...form.field('entries')}>
          {(cell, item) => (
            <PickField
              label={item.source.title}
              options={item.source.options.map((value) => ({ value, label: value }))}
              clearsUnknown
              {...cell('dest')}
            />
          )}
        </ItemRows>
      )}
    </FormBlock>
  );
}

test('choices and edits follow the source key when fixed rows refresh in a new order', async () => {
  const first = { id: 'a', title: 'First', dest: 'North', options: ['North', 'South'] };
  const second = { id: 'b', title: 'Second', dest: 'West', options: ['West'] };
  const view = await render(<Schedule lines={[first, second]} />);
  await fireEvent.press(screen.getByRole('button', { name: 'First, North' }));
  expect(screen.queryByRole('radio', { name: 'West' })).toBeNull();
  await fireEvent.press(screen.getByRole('radio', { name: 'South' }));
  await view.rerender(<Schedule lines={[second, { ...first, options: ['South', 'East'] }]} />);
  expect(screen.getByRole('button', { name: 'Second, West' })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'First, South' }));
  expect(screen.queryByRole('radio', { name: 'North' })).toBeNull();
  expect(screen.queryByRole('radio', { name: 'West' })).toBeNull();
  await fireEvent.press(screen.getByRole('radio', { name: 'East' }));
  expect(screen.getByRole('button', { name: 'First, East' })).toBeOnTheScreen();
  await view.rerender(<Schedule lines={[first, second]} />);
  expect(screen.getByRole('button', { name: 'First, Select' })).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Second, West' })).toBeOnTheScreen();
});

test('each row checks its own dates, including after an edit', () => {
  type Range = { start: Date | undefined; end: Date };
  const check = rowRules((row: Range) => ({ end: row.start ? [minDay(dayOf(row.start)!)] : [] }), 1, undefined);
  const rows: Range[] = [
    { start: new Date(2027, 0, 1), end: new Date(2027, 0, 2) },
    { start: new Date(2027, 0, 4), end: new Date(2027, 0, 3) },
  ];
  expect(check(rows)).toBe('Check the rows');
  rows[1]!.start = rows[1]!.end;
  expect(check(rows)).toBeUndefined();
  rows[0]!.start = undefined;
  expect(check(rows)).toBeUndefined();
});

test('a summary keeps the first row message when there are no inline errors', () => {
  const check = rowRules<{ title: string }>({ title: [title => title ? undefined : 'Title missing'] }, 1, 5, true);
  expect(check([{ title: 'Book' }, { title: '' }])).toBe('Title missing');
});
