import { StyleSheet, View } from 'react-native';

import { api } from '../shared/api';
import type { ScreenProps } from '../shared/navigation';
import type { Delivery, Driver } from '../shared/types';
import {
  Badge,
  Button,
  Card,
  combineQueries,
  formatTime,
  List,
  ListRow,
  QueryScreen,
  Section,
  Text,
  useMutation,
  useQuery,
} from '../ui';

export default function DriverProfile({ route }: ScreenProps<'DriverProfile'>) {
  const { id } = route.params;
  const query = combineQueries(
    useQuery<Driver>(`/drivers/${id}`),
    useQuery<Delivery[]>(`/drivers/${id}/deliveries`),
  );

  const availability = useMutation<boolean>(async (available) => {
    await api(`/drivers/${id}`, { method: 'PATCH', body: { available } });
    // Refresh inside the mutation so the button stays disabled until the new state is shown.
    await query.refresh();
  });

  return (
    <QueryScreen query={query} scroll padded>
      {([driver, deliveries]) => {
        const active = deliveries
          .filter((delivery) => delivery.status === 'pending' || delivery.status === 'onRoute')
          .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));

        return (
          <View style={styles.content}>
            <Card>
              <View style={styles.profile}>
                <Text variant="title">{driver.name}</Text>
                <Text variant="caption">{driver.vehicle}</Text>
                <Badge
                  label={driver.available ? 'Available' : 'Off duty'}
                  tone={driver.available ? 'success' : 'neutral'}
                />
              </View>
            </Card>

            <Button
              title={driver.available ? 'Go off duty' : 'Go on duty'}
              variant={driver.available ? 'secondary' : 'primary'}
              loading={availability.pending}
              onPress={() => void availability.run(!driver.available)}
            />

            <Section title={`Active deliveries (${active.length})`}>
              <List
                data={active}
                scrollable={false}
                keyExtractor={(delivery) => delivery.id}
                emptyMessage="No active deliveries"
                renderItem={(delivery) => (
                  <ListRow title={delivery.customer} value={formatTime(delivery.dueAt)} />
                )}
              />
            </Section>
          </View>
        );
      }}
    </QueryScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: 16,
  },
  profile: {
    alignItems: 'flex-start',
    gap: 8,
  },
});
