import { useState } from 'react';
import { StyleSheet, Text as RNText, View } from 'react-native';

import { api } from '../shared/api';
import type { ScreenProps } from '../shared/navigation';
import type { Issue } from '../shared/types';
import { Badge, Button, Card, List, QueryScreen, SegmentedControl, Text, timeAgo, useMutation, useQuery } from '../ui';
import type { Tone } from '../ui';

type SeverityFilter = 'all' | Issue['severity'];

const FILTERS: readonly { value: SeverityFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

const SEVERITY_TONES: Record<Issue['severity'], Tone> = {
  low: 'neutral',
  medium: 'warning',
  high: 'danger',
};

function IssueCard({ issue, onResolved }: { issue: Issue; onResolved: () => Promise<void> }) {
  // The refresh is part of the mutation so the button stays disabled until the list is up to date.
  const resolve = useMutation(async () => {
    await api(`/issues/${issue.id}/resolve`, { method: 'POST' });
    await onResolved();
  });

  return (
    <View style={styles.item}>
      <Card>
        <View style={styles.content}>
          <View style={styles.header}>
            <View style={styles.title}>
              <Text variant="heading">{issue.title}</Text>
            </View>
            <Badge label={issue.severity} tone={SEVERITY_TONES[issue.severity]} />
          </View>
          <RNText style={styles.body}>{issue.body}</RNText>
          <Text variant="caption">{timeAgo(issue.createdAt)}</Text>
          <Button title="Resolve" onPress={() => void resolve.run()} loading={resolve.pending} />
        </View>
      </Card>
    </View>
  );
}

export default function IssuesScreen(_props: ScreenProps<'Issues'>) {
  const query = useQuery<Issue[]>('/issues');
  const [filter, setFilter] = useState<SeverityFilter>('all');

  return (
    <QueryScreen query={query}>
      {(issues) => {
        const unresolved = issues.filter((issue) => !issue.resolved);
        const highCount = unresolved.filter((issue) => issue.severity === 'high').length;
        const visible = unresolved
          .filter((issue) => filter === 'all' || issue.severity === filter)
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

        return (
          <View style={styles.container}>
            <SegmentedControl options={FILTERS} value={filter} onChange={setFilter} />
            {highCount > 0 && (
              <RNText style={styles.highCount}>
                {highCount} high-severity {highCount === 1 ? 'issue' : 'issues'} unresolved
              </RNText>
            )}
            <View style={styles.list}>
              <List
                data={visible}
                keyExtractor={(issue) => issue.id}
                renderItem={(issue) => <IssueCard issue={issue} onResolved={query.refresh} />}
                emptyMessage="All clear"
              />
            </View>
          </View>
        );
      }}
    </QueryScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 12 },
  list: { flex: 1 },
  highCount: { color: '#dc2626', fontSize: 16, fontWeight: '600' },
  item: { marginBottom: 12 },
  content: { gap: 8 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  title: { flex: 1 },
  body: { color: '#6b7280', fontSize: 15, lineHeight: 21 },
});
