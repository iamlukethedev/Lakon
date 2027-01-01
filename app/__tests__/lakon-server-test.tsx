// Screens compiled from lakon/examples calling the server compiled from the same project, over HTTP.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import NewOrder from '../src/lakon/generated/NewOrder';
import Orders from '../src/lakon/generated/Orders';
import { InNavigator } from '../test-utils';
import { startServer } from '../test-utils/server';
import { dismissToast } from '../src/ui';

afterEach(() => act(async () => dismissToast()));

let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  server = await startServer();
  globalThis.fetch = server.fetch;
});
afterAll(() => server.stop());

const navigation = () => ({ navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(), isFocused: () => true });
const props = (nav: object) => ({ navigation: nav as never, route: { params: undefined } as never });
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const stored = async () => JSON.parse(await (await server.fetch('http://localhost:4010/_api/orders')).text()) as unknown[];

test('an order made on one screen is stored by the generated server and listed by another', async () => {
  const nav = navigation();
  const form = await render(<NewOrder {...props(nav)} />);
  await type('Customer', 'Acme Ltd');
  await type('Email', 'a@acme.example');
  await press('Delivery date, Select date');
  await press('Done');
  await press('Create order');
  await waitFor(() => expect(nav.goBack).toHaveBeenCalled());
  expect(await stored()).toMatchObject([{ customer: 'Acme Ltd', email: 'a@acme.example', status: 'open' }]);
  await act(async () => form.unmount());

  await render(<Orders {...props(navigation())} />, { wrapper: InNavigator });
  expect(await screen.findByText('Acme Ltd')).toBeOnTheScreen();
});
