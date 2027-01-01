import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import CompleteDelivery from '../src/screens/CompleteDeliveryScreen';
import NewOrder from '../src/screens/NewOrderScreen';
import { toISODate } from '../src/ui';
import { InNavigator, mockFetch } from '../test-utils';

const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
beforeEach(() => alert.mockClear());

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);

test('C3 New order validates, posts trimmed values and goes back', async () => {
  const requests = mockFetch();
  const navigation = { goBack: jest.fn() };
  await render(<NewOrder navigation={navigation as never} route={{} as never} />);

  await press('Create order');
  expect(screen.getAllByText('Required')).toHaveLength(3);
  expect(requests).toHaveLength(0);

  await type('Customer', '  Acme  ');
  await type('Email', 'not-an-email');
  expect(screen.getByText('Enter a valid email address')).toBeOnTheScreen();
  await type('Email', 'a@b.co');
  await press('Delivery date, Select date');
  await press('Done');
  await fireEvent.press(screen.getByRole('radio', { name: 'Express' }));
  await press('Create order');

  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ method: 'POST', path: '/orders' });
  expect(requests[0].body).toEqual({
    customer: 'Acme',
    email: 'a@b.co',
    deliveryDate: toISODate(new Date()),
    priority: 'express',
  });
  expect(screen.getByRole('button', { name: 'Create order' })).toBeDisabled();

  await act(async () => requests[0].respond({}));
  expect(navigation.goBack).toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith('Order created');
});

test('H4 Complete delivery validates only the visible field and opens the Dashboard', async () => {
  const requests = mockFetch();
  const navigation = { navigate: jest.fn() };
  await render(
    <CompleteDelivery navigation={navigation as never} route={{ params: { id: 'dl1' } } as never} />,
    { wrapper: InNavigator },
  );
  await act(async () =>
    requests[0].respond({ id: 'dl1', customer: 'Cobalt Foods', dueAt: '2026-12-28T10:00:00Z' }),
  );
  expect(screen.getByText('Cobalt Foods')).toBeOnTheScreen();

  await press('Confirm');
  expect(screen.getByText('Required')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('radio', { name: 'Failed' }));
  expect(screen.queryByText('Required')).not.toBeOnTheScreen();
  await press('Confirm');
  expect(screen.getByText('Required')).toBeOnTheScreen();

  await type('Reason', ' Nobody home ');
  await press('Confirm');
  expect(requests[1]).toMatchObject({ method: 'POST', path: '/deliveries/dl1/complete' });
  expect(requests[1].body).toEqual({ outcome: 'failed', reason: 'Nobody home' });
  await act(async () => requests[1].respond({}));
  expect(navigation.navigate).toHaveBeenCalledWith('Dashboard');
});
