import { useState } from 'react';
import { View } from 'react-native';
import { api } from './shared/api';
import {
  Badge,
  Button,
  Card,
  Grid,
  List,
  ListRow,
  QueryScreen,
  Screen,
  SearchInput,
  SegmentedControl,
  StatTile,
  Text,
  TextField,
  combineQueries,
  formatDate,
  formatTime,
  rules,
  useForm,
  useQuery,
} from './ui';

type Product = {
  id: string;
  name: string;
  category: string;
  quantity: number;
  minimum: number;
};

type Summary = { products: number; units: number; low: number };

type RestockRow = Product & { needed: number };

type Movement = { id: string; kind: string; units: number; note: string; at: string };

type Nav = { navigate(name: string, params?: object): void; goBack(): void };

type ScreenProps = { navigation: Nav; route?: { params?: object } };

const categoryOptions = [
  { value: 'tools', label: 'Tools' },
  { value: 'parts', label: 'Parts' },
  { value: 'supplies', label: 'Supplies' },
];

const kindOptions = [
  { value: 'receive', label: 'Receive' },
  { value: 'issue', label: 'Issue' },
];

function wholeRule(label: string, min: number, max: number) {
  return (value: string): string | undefined => {
    const text = String(value).trim();
    if (text === '') return `${label} is required`;
    if (!/^\d+$/.test(text)) return `${label} must be a whole number`;
    const n = Number(text);
    if (n < min || n > max) return `${label} must be between ${min} and ${max}`;
    return undefined;
  };
}

function paramId(route: { params?: object } | undefined): string {
  const params = (route?.params ?? {}) as { id?: string };
  return params.id ?? '';
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function Dashboard({ navigation }: ScreenProps) {
  const summary = useQuery<Summary>('/summary');
  const list = useQuery<Product[]>('/products');
  const both = combineQueries(summary, list);
  const [search, setSearch] = useState('');

  return (
    <QueryScreen query={both} scroll padded>
      {([totals, items]) => {
        const needle = search.trim().toLowerCase();
        const shown = items.filter((p) => p.name.toLowerCase().includes(needle));
        return (
          <>
            <Grid columns={3}>
              <StatTile label="Products" value={totals.products} />
              <StatTile label="Units" value={totals.units} />
              <StatTile label="Low stock" value={totals.low} tone={totals.low > 0 ? 'warning' : 'neutral'} />
            </Grid>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Button title="New product" onPress={() => navigation.navigate('NewProduct')} />
              <Button title="Restock" variant="secondary" onPress={() => navigation.navigate('Restock')} />
            </View>
            <SearchInput value={search} onChangeText={setSearch} placeholder="Search products" />
            <List
              data={shown}
              keyExtractor={(p) => p.id}
              emptyMessage="No products"
              scrollable={false}
              renderItem={(p) => {
                const low = p.quantity <= p.minimum;
                return (
                  <ListRow
                    title={p.name}
                    subtitle={capitalize(p.category)}
                    value={String(p.quantity)}
                    valueTone={low ? 'warning' : 'neutral'}
                    caption={low ? 'Low stock' : undefined}
                    onPress={() => navigation.navigate('Detail', { id: p.id })}
                  />
                );
              }}
            />
          </>
        );
      }}
    </QueryScreen>
  );
}

export function NewProduct({ navigation }: ScreenProps) {
  const form = useForm<{ name: string; category: string; quantity: string; minimum: string }>({
    initialValues: { name: '', category: 'tools', quantity: '0', minimum: '0' },
    rules: {
      name: [rules.required('Name is required'), rules.maxLength(60)],
      quantity: [wholeRule('Quantity', 0, 10000)],
      minimum: [wholeRule('Minimum', 0, 10000)],
    },
    onSubmit: async (values) => {
      await api('/products', {
        method: 'POST',
        body: {
          name: values.name,
          category: values.category,
          quantity: Number(values.quantity),
          minimum: Number(values.minimum),
        },
      });
      form.reset();
      navigation.navigate('Dashboard');
    },
  });

  return (
    <Screen scroll>
      <TextField label="Name" maxLength={60} {...form.field('name')} />
      <SegmentedControl label="Category" options={categoryOptions} {...form.field('category')} />
      <TextField label="Quantity" keyboardType="numeric" {...form.field('quantity')} />
      <TextField label="Minimum" keyboardType="numeric" {...form.field('minimum')} />
      <Button title="Save" loading={form.submitting} onPress={form.submit} />
    </Screen>
  );
}

export function Detail({ navigation, route }: ScreenProps) {
  const id = paramId(route);
  const query = useQuery<Product>(`/products/${id}`);
  const form = useForm<{ kind: string; units: string; note: string }>({
    initialValues: { kind: 'receive', units: '1', note: '' },
    rules: {
      units: [wholeRule('Units', 1, 1000)],
      note: [rules.required('Note is required'), rules.maxLength(100)],
    },
    onSubmit: async (values) => {
      const updated = await api<Product>(`/products/${id}/move`, {
        method: 'POST',
        body: { kind: values.kind, units: Number(values.units), note: values.note },
      });
      query.setData(updated);
      await query.refresh();
      form.reset();
    },
  });

  return (
    <QueryScreen query={query} scroll padded>
      {(product) => {
        const low = product.quantity <= product.minimum;
        return (
          <>
            <Card title={product.name}>
              <Text>Category: {capitalize(product.category)}</Text>
              <Text>Quantity: {product.quantity}</Text>
              <Text>Minimum: {product.minimum}</Text>
              {low ? <Badge label="Low stock" tone="warning" /> : null}
            </Card>
            <Button
              title="History"
              variant="secondary"
              onPress={() => navigation.navigate('History', { id: product.id })}
            />
            <Card title="Record movement">
              <SegmentedControl label="Kind" options={kindOptions} {...form.field('kind')} />
              <TextField label="Units" keyboardType="numeric" {...form.field('units')} />
              <TextField label="Note" maxLength={100} {...form.field('note')} />
              <Button title="Record" loading={form.submitting} onPress={form.submit} />
            </Card>
          </>
        );
      }}
    </QueryScreen>
  );
}

export function Restock({ navigation }: ScreenProps) {
  const query = useQuery<RestockRow[]>('/restock');
  return (
    <QueryScreen query={query}>
      {(rows) => (
        <List
          data={rows}
          keyExtractor={(p) => p.id}
          emptyMessage="All stocked"
          renderItem={(p) => (
            <ListRow
              title={p.name}
              subtitle={`Quantity ${p.quantity} · Minimum ${p.minimum}`}
              value={`Need ${p.needed}`}
              valueTone="warning"
              onPress={() => navigation.navigate('Detail', { id: p.id })}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}

export function History({ route }: ScreenProps) {
  const id = paramId(route);
  const query = useQuery<Movement[]>(`/products/${id}/history`);
  return (
    <QueryScreen query={query}>
      {(rows) => (
        <List
          data={rows}
          keyExtractor={(m) => m.id}
          emptyMessage="No movements"
          renderItem={(m) => (
            <ListRow
              title={`${capitalize(m.kind)} ${m.units}`}
              subtitle={m.note}
              value={`${m.kind === 'receive' ? '+' : '-'}${m.units}`}
              valueTone={m.kind === 'receive' ? 'success' : 'danger'}
              caption={`${formatDate(m.at)} ${formatTime(m.at)}`}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}
