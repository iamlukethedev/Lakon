import { List, ListRow, QueryScreen, useQuery } from './ui';

type ReadingItem = {
  id: string;
  title: string;
  left: number;
};

export function Reading() {
  const query = useQuery<ReadingItem[]>('/reading');

  return (
    <QueryScreen query={query}>
      {(books) => (
        <List
          scrollable
          data={books}
          keyExtractor={(book) => book.id}
          emptyMessage="All caught up"
          renderItem={(book) => (
            <ListRow
              title={book.title}
              subtitle={`Remaining: ${book.left}`}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}
