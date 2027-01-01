import { View } from 'react-native';
import { api } from './shared/api';
import { Button, List, QueryScreen, Text, useMutation, useQuery } from './ui';

type AvailableLocker = {
  id: string;
  label: string;
};

export function Lockers() {
  const query = useQuery<AvailableLocker[]>('/lockers');

  const claim = useMutation<string>(async (id) => {
    await api<{ id: string }>(`/lockers/${encodeURIComponent(id)}/claim`, {
      method: 'POST',
    });
    await query.refresh();
  });

  return (
    <QueryScreen query={query}>
      {(lockers) => (
        <List
          data={lockers}
          keyExtractor={(locker) => locker.id}
          emptyMessage="None available"
          scrollable
          renderItem={(locker) => (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <Text>{locker.label}</Text>
              <Button
                title="Claim"
                accessibilityLabel={`Claim ${locker.label}`}
                disabled={claim.pending}
                onPress={() => claim.run(locker.id)}
              />
            </View>
          )}
        />
      )}
    </QueryScreen>
  );
}
