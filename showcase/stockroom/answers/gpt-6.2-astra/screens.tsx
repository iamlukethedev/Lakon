import { useState } from 'react';
import { api } from './shared/api';
import {
  Badge,
  Button,
  Grid,
  List,
  ListRow,
  QueryScreen,
  Screen,
  SearchInput,
  Section,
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

type Category = 'tools' | 'parts' | 'supplies';
type Kind = 'receive' | 'issue';

type Product = {
  id: string;
  name: string;
  category: Category;
  quantity: number;
  minimum: number;
};

type RestockProduct = Product & { needed: number };
type Summary = { products: number; units: number; low: number };
type Movement = { id: string; kind: Kind; units: number; note: string; at: string };

type ProductRoute = { params: { id: string } };
type Navigation = {
  navigate(screen: 'Dashboard' | 'NewProduct' | 'Restock'): void;
  navigate(screen: 'Detail' | 'History', params: { id: string }): void;
};

const categoryOptions = [
  { value: 'tools', label: 'Tools' },
  { value: 'parts', label: 'Parts' },
  { value: 'supplies', label: 'Supplies' },
];

const kindOptions = [
  { value: 'receive', label: 'Receive' },
  { value: 'issue', label: 'Issue' },
];

function wholeCount(min: number, max: number) {
  return (value: string) => {
    const number = Number(value);
    if (!/^\d+$/.test(value.trim()) || number < min || number > max) {
      return `Enter a whole number from ${min} to ${max}`;
    }
    return undefined;
  };
}

function productPath(id: string) {
  return `/products/${encodeURIComponent(id)}`;
}

export function Dashboard({ navigation }: { navigation: Navigation }) {
  const products = useQuery<Product[]>('/products');
  const summary = useQuery<Summary>('/summary');
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();

  return (
    <QueryScreen query={combineQueries(summary, products)}>
      {([totals, rows]) => (
        <>
          <Grid columns={3}>
            <StatTile label="Products" value={totals.products} />
            <StatTile label="Units" value={totals.units} />
            <StatTile label="Low stock" value={totals.low} />
          </Grid>
          <Button title="New product" onPress={() => navigation.navigate('NewProduct')} />
          <Button title="Restock" variant="secondary" onPress={() => navigation.navigate('Restock')} />
          <SearchInput value={search} onChangeText={setSearch} placeholder="Search product names" />
          <List
            data={rows.filter((product) => product.name.toLowerCase().includes(term))}
            keyExtractor={(product) => product.id}
            emptyMessage="No products"
            renderItem={(product) => (
              <ListRow
                title={product.name}
                subtitle={product.category}
                value={`Quantity ${product.quantity}`}
                caption={product.quantity <= product.minimum ? 'Low stock' : undefined}
                valueTone={product.quantity <= product.minimum ? 'warning' : 'neutral'}
                onPress={() => navigation.navigate('Detail', { id: product.id })}
              />
            )}
          />
        </>
      )}
    </QueryScreen>
  );
}

export function NewProduct({ navigation }: { navigation: { goBack(): void } }) {
  const form = useForm({
    initialValues: { name: '', category: 'tools', quantity: '', minimum: '' },
    rules: {
      name: [rules.required(), rules.maxLength(60)],
      category: [rules.required()],
      quantity: [wholeCount(0, 10000)],
      minimum: [wholeCount(0, 10000)],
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
      form.reset();
      navigation.goBack();
    },
  });

  return (
    <Screen scroll>
      <TextField label="Name" maxLength={60} {...form.field('name')} />
      <SegmentedControl label="Category" options={categoryOptions} {...form.field('category')} />
      <TextField label="Quantity" keyboardType="number-pad" {...form.field('quantity')} />
      <TextField label="Minimum" keyboardType="number-pad" {...form.field('minimum')} />
      <Button title="Save" loading={form.submitting} disabled={form.submitting} onPress={form.submit} />
    </Screen>
  );
}

export function Detail({ navigation, route }: { navigation: Navigation; route: ProductRoute }) {
  const { id } = route.params;
  const path = productPath(id);
  const query = useQuery<Product>(path);
  const form = useForm({
    initialValues: { kind: 'receive', units: '', note: '' },
    reinitializeOn: [id],
    rules: {
      kind: [rules.required()],
      units: [wholeCount(1, 1000)],
      note: [rules.required(), rules.maxLength(100)],
    },
    onSubmit: async (values): Promise<void> => {
      const updated = await api<Product>(`${path}/move`, {
        method: 'POST',
        body: { kind: values.kind, units: Number(values.units), note: values.note },
      });
      query.setData(updated);
      form.reset();
      await query.refresh();
    },
  });

  return (
    <QueryScreen query={query} scroll>
      {(product) => (
        <>
          <Text variant="title">{product.name}</Text>
          <Text>Category: {product.category}</Text>
          <Text>Quantity: {product.quantity}</Text>
          <Text>Minimum: {product.minimum}</Text>
          {product.quantity <= product.minimum && <Badge label="Low stock" tone="warning" />}
          <Button title="History" variant="secondary" onPress={() => navigation.navigate('History', { id })} />
          <Section title="Record a movement">
            <SegmentedControl label="Kind" options={kindOptions} {...form.field('kind')} />
            <TextField label="Units" keyboardType="number-pad" {...form.field('units')} />
            <TextField label="Note" multiline maxLength={100} {...form.field('note')} />
            <Button title="Record" loading={form.submitting} disabled={form.submitting} onPress={form.submit} />
          </Section>
        </>
      )}
    </QueryScreen>
  );
}

export function Restock({ navigation }: { navigation: Navigation }) {
  const query = useQuery<RestockProduct[]>('/restock');

  return (
    <QueryScreen query={query}>
      {(rows) => (
        <List
          data={rows}
          keyExtractor={(product) => product.id}
          emptyMessage="All stocked"
          renderItem={(product) => (
            <ListRow
              title={product.name}
              subtitle={`Quantity ${product.quantity} · Minimum ${product.minimum}`}
              value={`${product.needed} needed`}
              valueTone="warning"
              onPress={() => navigation.navigate('Detail', { id: product.id })}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}

export function History({ route }: { route: ProductRoute }) {
  const query = useQuery<Movement[]>(`${productPath(route.params.id)}/history`);

  return (
    <QueryScreen query={query}>
      {(rows) => (
        <List
          data={rows}
          keyExtractor={(movement) => movement.id}
          emptyMessage="No movements"
          renderItem={(movement) => (
            <ListRow
              title={movement.kind === 'receive' ? 'Receive' : 'Issue'}
              value={`Units ${movement.units}`}
              subtitle={movement.note}
              caption={`${formatDate(movement.at)} · ${formatTime(movement.at)}`}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}
