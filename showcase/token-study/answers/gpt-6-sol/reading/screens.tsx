// src/screens.tsx
import { List, ListRow, QueryScreen, useQuery } from './ui';

type ReadingBook = {
  id: string;
  title: string;
  left: number;
};

export function Reading() {
  const query = useQuery<ReadingBook[]>('/reading');

  return (
    <QueryScreen query={query}>
      {(books) => (
        <List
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
