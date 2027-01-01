import { api } from '../shared/api';
import type { ScreenProps } from '../shared/navigation';
import type { Order, OrderStatus } from '../shared/types';
import {
  Badge,
  Button,
  Card,
  formatDate,
  formatMoney,
  List,
  ListRow,
  QueryScreen,
  Text,
  useMutation,
  useQuery,
  type Tone,
} from '../ui';

const STATUS_BADGES: Record<OrderStatus, { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'info' },
  shipped: { label: 'Shipped', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
};

export default function OrderDetailScreen({ navigation, route }: ScreenProps<'OrderDetail'>) {
  const { orderId } = route.params;
  const query = useQuery<Order>(`/orders/${orderId}`);
  const ship = useMutation(async () => {
    await api(`/orders/${orderId}/ship`, { method: 'POST' });
    await query.refresh();
  });
  const cancel = useMutation(() => api(`/orders/${orderId}/cancel`, { method: 'POST' }), {
    onSuccess: () => navigation.goBack(),
  });

  return (
    <QueryScreen query={query} scroll>
      {(order) => (
        <>
          <Card>
            <Text variant="title">{order.customer}</Text>
            <Badge {...STATUS_BADGES[order.status]} />
            <Text variant="caption">Created {formatDate(order.createdAt)}</Text>
            {!!order.notes && <Text>{order.notes}</Text>}
          </Card>

          <Card title="Items">
            <List
              scrollable={false}
              data={order.items}
              keyExtractor={(_, index) => String(index)}
              emptyMessage="No items"
              renderItem={(item) => (
                <ListRow
                  title={item.name}
                  subtitle={`Qty ${item.quantity}`}
                  value={formatMoney(item.quantity * item.price)}
                />
              )}
            />
            <ListRow title="Total" value={formatMoney(order.total)} emphasized />
          </Card>

          {order.status === 'open' && (
            <>
              <Button title="Ship" onPress={() => ship.run()} loading={ship.pending} disabled={cancel.pending} />
              <Button
                title="Cancel order"
                variant="danger"
                confirm={{
                  title: 'Cancel this order?',
                  message: 'This cannot be undone.',
                  confirmLabel: 'Cancel order',
                  cancelLabel: 'Keep order',
                }}
                onPress={() => cancel.run()}
                loading={cancel.pending}
                disabled={ship.pending}
              />
            </>
          )}
        </>
      )}
    </QueryScreen>
  );
}
