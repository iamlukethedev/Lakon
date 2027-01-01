import { View } from 'react-native';
import { api } from './shared/api';
import { Button, List, QueryScreen, Text, useMutation, useQuery } from './ui';

type AvailableLocker = { id: string; label: string };

export function Lockers() {
  const query = useQuery<AvailableLocker[]>('/lockers');
  const claim = useMutation<string>(
    (id) => api<{ id: string }>(`/lockers/${encodeURIComponent(id)}/claim`, { method: 'POST' }),
    {
      onSuccess: () => {
        void query.refresh();
      },
    },
  );

  return (
    <QueryScreen query={query}>
      {(available) => (
        <List
          data={available}
          keyExtractor={(locker) => locker.id}
          emptyMessage="None available"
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
