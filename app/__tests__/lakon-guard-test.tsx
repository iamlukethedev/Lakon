// A screen that cannot be drawn leaves the app standing.
import { render, screen } from '@testing-library/react-native';

import { LakonApp } from '../src/lakon/shell';
import { rangeOf } from '../src/lakon/pure';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const Broken = () => <>{rangeOf(1, 10_001).length}</>;

test('a `range` over its cap shows on the screen instead of closing the app', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  await render(<LakonApp name="A" home="Main" screens={[{ name: 'Main', component: Broken, title: 'Main' }]} />);
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByText('range(1, 10001) is longer than 10000')).toBeTruthy();
  error.mockRestore();
});
