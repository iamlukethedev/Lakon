// src/screens.tsx
import { List, ListRow, QueryScreen, useQuery } from './ui';

interface ReadingItem {
  id: string;
  title: string;
  left: number;
}

export function Reading() {
  const query = useQuery<ReadingItem[]>('/reading');

  return (
    <QueryScreen query={query}>
      {(items) => (
        <List
          data={items}
          keyExtractor={(item) => item.id}
          emptyMessage="All caught up"
          renderItem={(item) => <ListRow title={item.title} subtitle={`Remaining: ${item.left}`} />}
        />
      )}
    </QueryScreen>
  );
}
