import { useState } from 'react';
import { api } from '../shared/api';
import type { ScreenProps } from '../shared/navigation';
import type { Delivery } from '../shared/types';
import {
  Button,
  Card,
  formatDate,
  formatTime,
  QueryScreen,
  rules,
  SegmentedControl,
  Text,
  TextField,
  useForm,
  useQuery,
} from '../ui';

type Outcome = 'delivered' | 'failed';

const OUTCOMES: readonly { value: Outcome; label: string }[] = [
  { value: 'delivered', label: 'Delivered' },
  { value: 'failed', label: 'Failed' },
];

export default function CompleteDelivery({ route, navigation }: ScreenProps<'CompleteDelivery'>) {
  const { id } = route.params;
  const delivery = useQuery<Delivery>(`/deliveries/${id}`);
  const [outcome, setOutcome] = useState<Outcome>('delivered');

  // Only the field shown for the current outcome is validated and sent.
  const form = useForm({
    initialValues: { recipientName: '', reason: '' },
    rules: {
      recipientName: outcome === 'delivered' ? [rules.required()] : [],
      reason: outcome === 'failed' ? [rules.required()] : [],
    },
    onSubmit: async ({ recipientName, reason }) => {
      await api(`/deliveries/${id}/complete`, {
        method: 'POST',
        body: outcome === 'delivered' ? { outcome, recipientName } : { outcome, reason },
      });
      navigation.navigate('Dashboard');
    },
  });

  return (
    <QueryScreen query={delivery} scroll padded>
      {(data) => (
        <>
          <Card>
            <Text variant="title">{data.customer}</Text>
            <Text variant="caption">{`Due ${formatDate(data.dueAt)} at ${formatTime(data.dueAt)}`}</Text>
          </Card>

          <Card>
            <SegmentedControl label="Outcome" options={OUTCOMES} value={outcome} onChange={setOutcome} />

            {outcome === 'delivered' ? (
              <TextField
                key="recipientName"
                label="Recipient name"
                autoCapitalize="words"
                {...form.field('recipientName')}
              />
            ) : (
              <TextField key="reason" label="Reason" multiline {...form.field('reason')} />
            )}

            <Button title="Confirm" onPress={form.submit} loading={form.submitting} />
          </Card>
        </>
      )}
    </QueryScreen>
  );
}
