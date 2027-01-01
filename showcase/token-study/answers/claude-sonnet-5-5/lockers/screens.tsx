import { View } from 'react-native';
import { api } from './shared/api';
import { Button, List, QueryScreen, Text, useMutation, useQuery } from './ui';

interface AvailableLocker {
  id: string;
  label: string;
}

export function Lockers() {
  const query = useQuery<AvailableLocker[]>('/lockers');

  const claim = useMutation<string>(
    async (id) => {
      await api<{ id: string }>(`/lockers/${id}/claim`, { method: 'POST' });
    },
    {
      onSuccess: () => {
        void query.refresh();
      },
    },
  );

  return (
    <QueryScreen query={query} scroll padded>
      {(lockers) => (
        <List
          data={lockers}
          keyExtractor={(locker) => locker.id}
          emptyMessage="None available"
          scrollable={false}
          renderItem={(locker) => (
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingVertical: 8,
              }}
            >
              <Text variant="heading">{locker.label}</Text>
              <Button
                title="Claim"
                accessibilityLabel={`Claim locker ${locker.label}`}
                disabled={claim.pending}
                onPress={() => {
                  void claim.run(locker.id);
                }}
              />
            </View>
          )}
        />
      )}
    </QueryScreen>
  );
}
