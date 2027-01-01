import { View } from 'react-native';
import { List, QueryScreen, Text, useQuery } from './ui';

type ReadingItem = { id: string; title: string; left: number };

export function Reading() {
  const query = useQuery<ReadingItem[]>('/reading');
  return (
    <QueryScreen query={query}>
      {(items) => (
        <List
          data={items}
          scrollable
          keyExtractor={(item) => item.id}
          emptyMessage="All caught up"
          renderItem={(item) => (
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 12 }}>
              <Text variant="body" bold>
                {item.title}
              </Text>
              <Text variant="body" tone="muted">
                {`Remaining: ${item.left}`}
              </Text>
            </View>
          )}
        />
      )}
    </QueryScreen>
  );
}
