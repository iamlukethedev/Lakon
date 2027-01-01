// src/screens.tsx
import { View } from 'react-native';
import { api } from './shared/api';
import { Button, QueryScreen, Text, useMutation, useQuery } from './ui';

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
    <QueryScreen query={query} scroll padded>
      {(lockers) =>
        lockers.length === 0 ? (
          <Text>None available</Text>
        ) : (
          <View>
            {lockers.map((locker) => (
              <View
                key={locker.id}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 12,
                }}
              >
                <Text>{locker.label}</Text>
                <Button
                  title="Claim"
                  disabled={claim.pending}
                  onPress={() => claim.run(locker.id)}
                />
              </View>
            ))}
          </View>
        )
      }
    </QueryScreen>
  );
}
