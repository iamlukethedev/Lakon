import { StyleSheet, Switch, View } from 'react-native';

import { api } from '../shared/api';
import type { ScreenProps } from '../shared/navigation';
import type { Customer } from '../shared/types';
import {
  Button,
  Card,
  QueryScreen,
  rules,
  SegmentedControl,
  Text,
  TextField,
  useForm,
  useMutation,
  useQuery,
} from '../ui';

type FormValues = {
  name: string;
  email: string;
  phone: string;
  tier: Customer['tier'];
  marketing: boolean;
};

const TIERS: readonly { value: Customer['tier']; label: string }[] = [
  { value: 'basic', label: 'Basic' },
  { value: 'plus', label: 'Plus' },
  { value: 'enterprise', label: 'Enterprise' },
];

function CustomerForm({ customer, onDone }: { customer: Customer; onDone: () => void }) {
  const path = `/customers/${customer.id}`;

  const form = useForm<FormValues>({
    initialValues: {
      name: customer.name,
      email: customer.email,
      phone: customer.phone ?? '',
      tier: customer.tier,
      marketing: customer.marketing,
    },
    rules: {
      name: [rules.required()],
      email: [rules.required(), rules.email()],
    },
    onSubmit: async (values) => {
      await api(path, { method: 'PUT', body: values });
      onDone();
    },
    successMessage: 'Saved',
  });

  const remove = useMutation(() => api(path, { method: 'DELETE' }), { onSuccess: onDone });

  const marketing = form.field('marketing');

  return (
    <View style={styles.container}>
      <Card>
        <View style={styles.fields}>
          <TextField label="Name" {...form.field('name')} autoCapitalize="words" />
          <TextField
            label="Email"
            {...form.field('email')}
            keyboardType="email-address"
            autoCapitalize="none"
          />
          <TextField label="Phone" {...form.field('phone')} keyboardType="phone-pad" />
          <SegmentedControl label="Tier" options={TIERS} {...form.field('tier')} />
          <View style={styles.switchRow}>
            <Text>Marketing opt-in</Text>
            <Switch
              accessibilityLabel="Marketing opt-in"
              value={marketing.value}
              onValueChange={marketing.onChange}
            />
          </View>
        </View>
      </Card>

      <Button title="Save" onPress={form.submit} loading={form.submitting} disabled={remove.pending} />

      <View style={styles.dangerZone}>
        <Button
          title="Delete customer"
          variant="danger"
          loading={remove.pending}
          disabled={form.submitting}
          onPress={() => remove.run()}
          confirm={{
            title: 'Delete customer',
            message: `Delete ${customer.name}? This cannot be undone.`,
            confirmLabel: 'Delete',
          }}
        />
      </View>
    </View>
  );
}

export default function EditCustomer({ route, navigation }: ScreenProps<'EditCustomer'>) {
  const query = useQuery<Customer>(`/customers/${route.params.id}`);

  return (
    <QueryScreen query={query} scroll padded>
      {(customer) => (
        <CustomerForm key={customer.id} customer={customer} onDone={() => navigation.goBack()} />
      )}
    </QueryScreen>
  );
}

const styles = StyleSheet.create({
  container: { gap: 16 },
  fields: { gap: 16 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  dangerZone: {
    marginTop: 16,
    paddingTop: 24,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#d1d5db',
  },
});
