import { useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import type { ScreenProps } from '../shared/navigation';
import type { Driver } from '../shared/types';
import { List, ListRow, QueryScreen, Text, useQuery } from '../ui';

export default function DriversScreen({ navigation }: ScreenProps<'Drivers'>) {
  const drivers = useQuery<Driver[]>('/drivers');
  const [availableOnly, setAvailableOnly] = useState(false);

  return (
    <QueryScreen query={drivers} scroll={false}>
      {(data) => {
        const visible = data
          .filter((driver) => !availableOnly || driver.available)
          .sort((a, b) => a.name.localeCompare(b.name));

        return (
          <View style={styles.container}>
            <View style={styles.filter}>
              <Text>Available only</Text>
              <Switch
                accessibilityLabel="Available only"
                value={availableOnly}
                onValueChange={setAvailableOnly}
              />
            </View>
            <List
              data={visible}
              keyExtractor={(driver) => driver.id}
              emptyMessage="No drivers"
              renderItem={(driver) => (
                <ListRow
                  title={driver.name}
                  subtitle={driver.vehicle}
                  value={driver.rating === undefined ? undefined : `★ ${driver.rating}`}
                  onPress={() => navigation.navigate('DriverProfile', { id: driver.id })}
                />
              )}
            />
          </View>
        );
      }}
    </QueryScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 12 },
  filter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});
