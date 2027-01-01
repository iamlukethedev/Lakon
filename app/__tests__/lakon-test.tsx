// The screens generated from lakon/examples, rendered against a fake fetch.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Alert, type AlertButton } from 'react-native';

import CompleteDelivery from '../src/lakon/generated/CompleteDelivery';
import EditCustomer from '../src/lakon/generated/EditCustomer';
import Issues from '../src/lakon/generated/Issues';
import NewOrder from '../src/lakon/generated/NewOrder';
import OrderDetail from '../src/lakon/generated/OrderDetail';
import Orders from '../src/lakon/generated/Orders';
import { toISODate } from '../src/ui';
import { InNavigator, mockFetch, navigationRef } from '../test-utils';
import { dismissToast } from '../src/ui';

afterEach(() => act(async () => dismissToast()));

const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
/** What a toast says to a screen reader, which is every toast. */
const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
beforeEach(() => said.mockClear());
beforeEach(() => alert.mockClear());

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const radio = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const navigation = () => ({ navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(), isFocused: () => true });
const props = (nav: object, params?: object) => ({ navigation: nav as never, route: { params } as never });
/** Presses a button of the dialog that is showing. */
const answer = (text: string) =>
  act(async () => (alert.mock.calls.at(-1)![2] as AlertButton[]).find((button) => button.text === text)!.onPress!());

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

test('Orders filters by status and search, sorts newest first and navigates', async () => {
  const requests = mockFetch();
  const nav = navigation();
  await render(<Orders {...props(nav)} />, { wrapper: InNavigator });
  const order = (id: string, customer: string, status: string, age: number) => ({
    id,
    customer,
    status,
    total: 10,
    createdAt: ago(age),
    items: [],
  });
  await act(async () =>
    requests[0].respond([
      order('1', 'Older Ltd', 'open', 200),
      order('2', 'Newer Ltd', 'open', 5),
      order('3', 'Shipped Co', 'shipped', 1),
    ]),
  );

  const rows = () => screen.queryAllByRole('button', { name: /Ltd|Co/ });
  expect(rows()).toHaveLength(2);
  expect(rows()[0]).toHaveTextContent(/Newer Ltd.*£10\.00.*5 minutes ago/);

  await type('Search customers', 'OLDER');
  expect(rows()).toHaveLength(1);
  await type('Search customers', 'nobody');
  expect(screen.getByText('No matching orders')).toBeOnTheScreen();
  expect(screen.getByLabelText('Search customers')).toHaveDisplayValue('nobody');
  await type('Search customers', '');
  await radio('Shipped');
  expect(rows()).toHaveLength(1);

  await press(/Shipped Co/);
  expect(nav.navigate).toHaveBeenLastCalledWith('OrderDetail', { id: '3' });
  await press('New order');
  expect(nav.navigate).toHaveBeenLastCalledWith('NewOrder');
});

test('NewOrder validates, sends every field and goes back', async () => {
  const requests = mockFetch();
  const nav = navigation();
  await render(<NewOrder {...props(nav)} />);

  await press('Create order');
  expect(screen.getAllByText('Required')).toHaveLength(3);
  expect(requests).toHaveLength(0);

  await type('Customer', '  Acme  ');
  await type('Email', 'not-an-email');
  expect(screen.getByText('Enter a valid email address')).toBeOnTheScreen();
  await type('Email', 'a@b.co');
  await press('Delivery date, Select date');
  await press('Done');
  await type('Notes', 'x'.repeat(501));
  await press('Create order');
  expect(screen.getByText('Use 500 characters or fewer')).toBeOnTheScreen();
  expect(requests).toHaveLength(0);
  await type('Notes', '');
  await radio('Express');
  await press('Create order');

  expect(requests[0]).toMatchObject({ method: 'POST', path: '/orders' });
  expect(requests[0].body).toEqual({
    customer: 'Acme',
    email: 'a@b.co',
    deliveryDate: toISODate(new Date()),
    priority: 'express',
    notes: null,
  });
  expect(screen.getByRole('button', { name: 'Create order' })).toBeDisabled();
  expect(nav.goBack).not.toHaveBeenCalled();

  await act(async () => requests[0].respond({}));
  expect(said).toHaveBeenCalledWith('Order created');
  expect(nav.goBack).toHaveBeenCalled();
});

test('CompleteDelivery neither checks nor sends a hidden field', async () => {
  const requests = mockFetch();
  const nav = navigation();
  await render(<CompleteDelivery {...props(nav, { id: 'dl 1' })} />, { wrapper: InNavigator });
  expect(requests[0].path).toBe('/deliveries/dl%201');
  await act(async () => requests[0].respond({ id: 'dl 1', customer: 'Cobalt Foods', dueAt: '2026-12-28T10:00:00Z' }));
  expect(screen.getByText('Cobalt Foods')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Reason')).not.toBeOnTheScreen();

  await press('Confirm');
  expect(screen.getByText('Required')).toBeOnTheScreen();
  await type('Recipient name', 'Sam');
  await radio('Failed');
  expect(screen.queryByLabelText('Recipient name')).not.toBeOnTheScreen();
  await press('Confirm');
  expect(screen.getByText('Required')).toBeOnTheScreen();
  expect(requests).toHaveLength(1);

  await type('Reason', ' Nobody home ');
  await press('Confirm');
  expect(requests[1]).toMatchObject({ method: 'POST', path: '/deliveries/dl%201/complete' });
  expect(requests[1].body).toEqual({ outcome: 'failed', reason: 'Nobody home' });
  await act(async () => requests[1].respond({}));
  expect(nav.navigate).toHaveBeenCalledWith('Dashboard');
});

test('Issues filters, resolves then refreshes, and alerts when resolving fails', async () => {
  const requests = mockFetch();
  await render(<Issues {...props(navigation())} />, { wrapper: InNavigator });
  const issue = (id: string, severity: string, age: number, resolved = false) => ({
    id,
    title: `Issue ${id}`,
    body: 'Body',
    severity,
    resolved,
    createdAt: ago(age),
  });
  const all = [issue('a', 'low', 30), issue('b', 'high', 90), issue('c', 'high', 10), issue('d', 'high', 1, true)];
  await act(async () => requests[0].respond(all));

  const titles = () => screen.queryAllByText(/^Issue /).map((node) => node.props.children);
  expect(titles()).toEqual(['Issue c', 'Issue a', 'Issue b']);
  expect(screen.getByLabelText('Unresolved high severity: 2')).toBeOnTheScreen();
  await radio('Low');
  expect(titles()).toEqual(['Issue a']);
  await radio('Medium');
  expect(screen.getByText('All clear')).toBeOnTheScreen();
  await radio('High');

  const resolve = () => screen.getAllByRole('button', { name: 'Resolve' });
  await fireEvent.press(resolve()[0]);
  expect(resolve()[0]).toBeDisabled();
  expect(resolve()[1]).not.toBeDisabled();
  await fireEvent.press(resolve()[0]);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ method: 'POST', path: '/issues/c/resolve' });
  await act(async () => requests[1].respond({}));
  expect(requests[2]).toMatchObject({ method: 'GET', path: '/issues' });
  expect(resolve()[0]).toBeDisabled();
  await act(async () => requests[2].respond([issue('b', 'high', 90)]));
  expect(titles()).toEqual(['Issue b']);
  expect(screen.getByRole('radio', { name: 'High' })).toBeChecked();

  await fireEvent.press(resolve()[0]);
  await act(async () => requests[3].respond({}, 500));
  expect(alert).toHaveBeenCalledWith('Something went wrong', 'Request failed (500)');
  expect(requests).toHaveLength(4);
  expect(resolve()[0]).not.toBeDisabled();
});

test('OrderDetail sets its title and only cancels after confirmation', async () => {
  const requests = mockFetch();
  const nav = navigation();
  await render(<OrderDetail {...props(nav, { id: '7' })} />, { wrapper: InNavigator });
  await act(async () =>
    requests[0].respond({
      id: '7',
      customer: 'Acme',
      status: 'open',
      total: 5,
      createdAt: ago(1),
      items: [{ name: 'Box', quantity: 2, price: 2.5 }],
    }),
  );
  expect(nav.setOptions).toHaveBeenCalledWith({ title: 'Order 7' });
  expect(screen.getByText('2 x Box')).toBeOnTheScreen();
  expect(screen.getByText('Open')).toBeOnTheScreen();

  await press('Cancel order');
  expect((alert.mock.calls.at(-1)![2] as AlertButton[])[1]).toMatchObject({ text: 'Cancel order', style: 'destructive' });
  await answer('Go back');
  expect(requests).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Cancel order' })).not.toBeDisabled();

  await press('Cancel order');
  await answer('Cancel order');
  expect(requests[1]).toMatchObject({ method: 'POST', path: '/orders/7/cancel' });
  await act(async () => requests[1].respond({}));
  expect(nav.goBack).toHaveBeenCalled();
});

test('a form keeps unsaved edits and takes other changes when its data reloads', async () => {
  const requests = mockFetch();
  await render(
    <InNavigator>
      <EditCustomer {...props(navigation(), { id: 'c1' })} />
    </InNavigator>,
  );
  const customer = { id: 'c1', name: 'Acme', email: 'a@b.co', tier: 'plus', marketing: false };
  await act(async () => requests[0].respond(customer));
  await type('Name', 'Typed by hand');

  await act(async () => navigationRef.navigate('Other'));
  await act(async () => navigationRef.goBack());
  await act(async () => requests[1].respond({ ...customer, name: 'Server name', email: 'new@b.co' }));

  expect(screen.getByLabelText('Name')).toHaveDisplayValue('Typed by hand');
  expect(screen.getByLabelText('Email')).toHaveDisplayValue('new@b.co');
  await press('Save');
  expect(requests[2].body).toEqual({ name: 'Typed by hand', email: 'new@b.co', phone: null, tier: 'plus', marketing: false });
});
