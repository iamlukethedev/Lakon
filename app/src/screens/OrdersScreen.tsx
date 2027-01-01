import { useState } from 'react';
import type { ScreenProps } from '../shared/navigation';
import type { Order, OrderStatus } from '../shared/types';
import {
  Button,
  formatMoney,
  List,
  ListRow,
  QueryScreen,
  SearchInput,
  SegmentedControl,
  timeAgo,
  useQuery,
} from '../ui';

const STATUSES = [
  { value: 'open', label: 'Open' },
  { value: 'shipped', label: 'Shipped' },
  { value: 'cancelled', label: 'Cancelled' },
] as const;

export default function OrdersScreen({ navigation }: ScreenProps<'Orders'>) {
  const ordersQuery = useQuery<Order[]>('/orders');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<OrderStatus>('open');

  return (
    <QueryScreen query={ordersQuery}>
      {(orders) => {
        const query = search.trim().toLowerCase();
        const matching = orders
          .filter((order) => order.status === status && order.customer.toLowerCase().includes(query))
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

        return (
          <>
            <SearchInput value={search} onChangeText={setSearch} placeholder="Search by customer" />
            <SegmentedControl options={STATUSES} value={status} onChange={setStatus} />
            <Button title="New order" onPress={() => navigation.navigate('NewOrder')} />
            <List
              data={matching}
              keyExtractor={(order) => order.id}
              emptyMessage="No matching orders"
              renderItem={(order) => (
                <ListRow
                  title={order.customer}
                  subtitle={`#${order.id}`}
                  value={formatMoney(order.total)}
                  caption={timeAgo(order.createdAt)}
                  onPress={() => navigation.navigate('OrderDetail', { orderId: order.id })}
                />
              )}
            />
          </>
        );
      }}
    </QueryScreen>
  );
}
