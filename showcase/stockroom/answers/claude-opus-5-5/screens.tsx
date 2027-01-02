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
  SearchInput,
  SegmentedControl,
  StatTile,
  Text,
  TextField,
  combineQueries,
  formatDate,
  rules,
  useForm,
  useQuery,
} from './ui';

type Category = 'tools' | 'parts' | 'supplies';

type Product = {
  id: string;
  name: string;
  category: Category;
  quantity: number;
  minimum: number;
};

type Summary = { products: number; units: number; low: number };

type RestockRow = Product & { needed: number };

type Movement = {
  id: string;
  kind: 'receive' | 'issue';
  units: number;
  note: string;
  at: string;
};

type Nav = {
  navigate(name: string, params?: object): void;
  goBack(): void;
};

type IdRoute = { params: { id: string } };

const categoryOptions = [
  { value: 'tools', label: 'Tools' },
  { value: 'parts', label: 'Parts' },
  { value: 'supplies', label: 'Supplies' },
];

const kindOptions = [
  { value: 'receive', label: 'Receive' },
  { value: 'issue', label: 'Issue' },
];

function categoryLabel(c: string): string {
  const found = categoryOptions.find((o) => o.value === c);
  return found ? found.label : c;
}

function isLow(p: { quantity: number; minimum: number }): boolean {
  return p.quantity <= p.minimum;
}

function wholeBetween(min: number, max: number) {
  return (value: unknown): string | undefined => {
    const text = String(value ?? '').trim();
    if (text === '') return undefined;
    if (!/^\d+$/.test(text)) return 'Enter a whole number';
    const n = Number(text);
    if (n < min || n > max) return `Enter a number from ${min} to ${max}`;
    return undefined;
  };
}

export function Dashboard({ navigation }: { navigation: Nav }) {
  const summary = useQuery<Summary>('/summary');
  const productList = useQuery<Product[]>('/products');
  const query = combineQueries(summary, productList);
  const [search, setSearch] = useState('');

  return (
    <QueryScreen query={query} scroll>
      {([s, items]) => {
        const term = search.trim().toLowerCase();
        const shown = items.filter((p) => p.name.toLowerCase().includes(term));
        return (
          <>
            <Grid columns={3}>
              <StatTile label="Products" value={s.products} />
              <StatTile label="Units" value={s.units} />
              <StatTile label="Low stock" value={s.low} tone={s.low > 0 ? 'warning' : 'neutral'} />
            </Grid>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Button title="New product" onPress={() => navigation.navigate('NewProduct')} />
              <Button title="Restock" variant="secondary" onPress={() => navigation.navigate('Restock')} />
            </View>
            <SearchInput value={search} onChangeText={setSearch} placeholder="Search products" />
            <List
              data={shown}
              scrollable={false}
              keyExtractor={(p) => p.id}
              emptyMessage="No products"
              renderItem={(p) => (
                <ListRow
                  title={p.name}
                  subtitle={categoryLabel(p.category)}
                  value={String(p.quantity)}
                  valueTone={isLow(p) ? 'warning' : 'neutral'}
                  caption={isLow(p) ? 'Low stock' : undefined}
                  highlighted={isLow(p)}
                  onPress={() => navigation.navigate('Detail', { id: p.id })}
                />
              )}
            />
          </>
        );
      }}
    </QueryScreen>
  );
}

export function NewProduct({ navigation }: { navigation: Nav }) {
  const form = useForm({
    initialValues: { name: '', category: '', quantity: '', minimum: '' },
    rules: {
      name: [rules.required('Name is required'), rules.maxLength(60)],
      category: [rules.required('Choose a category')],
      quantity: [rules.required('Quantity is required'), wholeBetween(0, 10000)],
      minimum: [rules.required('Minimum is required'), wholeBetween(0, 10000)],
    },
    onSubmit: async (values): Promise<void> => {
      await api<Product>('/products', {
        method: 'POST',
        body: {
          name: values.name,
          category: values.category,
          quantity: Number(values.quantity),
          minimum: Number(values.minimum),
        },
      });
      navigation.navigate('Dashboard');
    },
  });

  return (
    <QueryScreen query={useQuery<Summary>('/summary')} scroll padded>
      {() => (
        <>
          <TextField label="Name" maxLength={60} {...form.field('name')} />
          <SegmentedControl label="Category" options={categoryOptions} {...form.field('category')} />
          <TextField label="Quantity" keyboardType="number-pad" {...form.field('quantity')} />
          <TextField label="Minimum" keyboardType="number-pad" {...form.field('minimum')} />
          <Button title="Save" loading={form.submitting} onPress={form.submit} />
        </>
      )}
    </QueryScreen>
  );
}

export function Detail({ navigation, route }: { navigation: Nav; route: IdRoute }) {
  const id = route.params.id;
  const query = useQuery<Product>(`/products/${id}`);
  const form = useForm({
    initialValues: { kind: 'receive', units: '', note: '' },
    rules: {
      kind: [rules.required('Choose receive or issue')],
      units: [rules.required('Units are required'), wholeBetween(1, 1000)],
      note: [rules.required('Note is required'), rules.maxLength(100)],
    },
    onSubmit: async (values): Promise<void> => {
      const updated = await api<Product>(`/products/${id}/move`, {
        method: 'POST',
        body: { kind: values.kind, units: Number(values.units), note: values.note },
      });
      query.setData(updated);
      form.reset();
    },
  });

  return (
    <QueryScreen query={query} scroll padded>
      {(p) => (
        <>
          <Card title={p.name}>
            <Text>{`Category: ${categoryLabel(p.category)}`}</Text>
            <Text bold>{`Quantity: ${p.quantity}`}</Text>
            <Text>{`Minimum: ${p.minimum}`}</Text>
            {isLow(p) ? <Badge label="Low stock – restock needed" tone="warning" /> : null}
          </Card>
          <Button
            title="History"
            variant="secondary"
            onPress={() => navigation.navigate('History', { id: p.id })}
          />
          <Card title="Record movement">
            <SegmentedControl label="Kind" options={kindOptions} {...form.field('kind')} />
            <TextField label="Units" keyboardType="number-pad" {...form.field('units')} />
            <TextField label="Note" maxLength={100} {...form.field('note')} />
            <Button title="Record" loading={form.submitting} onPress={form.submit} />
          </Card>
        </>
      )}
    </QueryScreen>
  );
}

export function Restock({ navigation }: { navigation: Nav }) {
  const query = useQuery<RestockRow[]>('/restock');
  return (
    <QueryScreen query={query}>
      {(rows) => (
        <List
          data={rows}
          keyExtractor={(r) => r.id}
          emptyMessage="All stocked"
          renderItem={(r) => (
            <ListRow
              title={r.name}
              subtitle={`Quantity ${r.quantity} · Minimum ${r.minimum}`}
              value={`Need ${r.needed}`}
              valueTone="warning"
              onPress={() => navigation.navigate('Detail', { id: r.id })}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}

export function History({ route }: { route: IdRoute }) {
  const id = route.params.id;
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
              title={m.kind === 'receive' ? 'Receive' : 'Issue'}
              subtitle={m.note}
              value={`${m.kind === 'receive' ? '+' : '-'}${m.units} units`}
              valueTone={m.kind === 'receive' ? 'success' : 'danger'}
              caption={formatDate(m.at)}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}
