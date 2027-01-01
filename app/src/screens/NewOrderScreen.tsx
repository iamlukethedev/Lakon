import { api } from '../shared/api';
import type { ScreenProps } from '../shared/navigation';
import type { NewOrder, Priority } from '../shared/types';
import { Button, DateField, rules, Screen, SegmentedControl, TextField, toISODate, useForm } from '../ui';

const PRIORITIES = [
  { value: 'standard', label: 'Standard' },
  { value: 'express', label: 'Express' },
] as const;

interface Values {
  customer: string;
  email: string;
  deliveryDate: Date | undefined;
  priority: Priority;
  notes: string;
}

export default function NewOrderScreen({ navigation }: ScreenProps<'NewOrder'>) {
  const form = useForm<Values>({
    initialValues: { customer: '', email: '', deliveryDate: undefined, priority: 'standard', notes: '' },
    rules: {
      customer: [rules.required()],
      email: [rules.required(), rules.email()],
      deliveryDate: [rules.required(), rules.notInPast()],
      notes: [rules.maxLength(500)],
    },
    successMessage: 'Order created',
    onSubmit: async ({ deliveryDate, notes, ...values }) => {
      const order: NewOrder = {
        ...values,
        deliveryDate: toISODate(deliveryDate!),
        notes: notes || undefined,
      };
      await api('/orders', { method: 'POST', body: order });
      navigation.goBack();
    },
  });

  return (
    <Screen scroll>
      <TextField label="Customer" {...form.field('customer')} />
      <TextField label="Email" keyboardType="email-address" autoCapitalize="none" {...form.field('email')} />
      <DateField label="Delivery date" minimumDate={new Date()} {...form.field('deliveryDate')} />
      <SegmentedControl label="Priority" options={PRIORITIES} {...form.field('priority')} />
      <TextField label="Notes (optional)" multiline {...form.field('notes')} />
      <Button title="Create order" onPress={form.submit} loading={form.submitting} />
    </Screen>
  );
}
