import { View } from 'react-native';
import { api } from './shared/api';
import { Button, List, QueryScreen, Text, useMutation, useQuery } from './ui';

type Locker = { id: string; label: string };

function LockerRow({ locker, onClaimed }: { locker: Locker; onClaimed: () => Promise<void> }) {
  const claim = useMutation(
    () => api<{ id: string }>(`/lockers/${locker.id}/claim`, { method: 'POST' }),
    { onSuccess: onClaimed },
  );

  return (
    <View
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 8,
      }}
    >
      <View style={{ flex: 1 }}>
        <Text>{locker.label}</Text>
      </View>
      <Button
        title="Claim"
        accessibilityLabel={`Claim ${locker.label}`}
        loading={claim.pending}
        disabled={claim.pending}
        onPress={() => claim.run()}
      />
    </View>
  );
}

export function Lockers() {
  const query = useQuery<Locker[]>('/lockers');

  return (
    <QueryScreen query={query}>
      {(lockers) => (
        <List
          data={lockers}
          keyExtractor={(locker) => locker.id}
          emptyMessage="None available"
          renderItem={(locker) => <LockerRow locker={locker} onClaimed={query.refresh} />}
        />
      )}
    </QueryScreen>
  );
}
