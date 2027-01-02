// src/screens.tsx
import { useState } from 'react';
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

type Movement = {
  id: string;
  kind: Kind;
  units: number;
  note: string;
  at: string;
};

type Navigation = {
  navigate(name: string, params?: object): void;
  goBack(): void;
};

type ScreenProps = { navigation: Navigation };
type ProductScreenProps = { navigation: Navigation; route: { params: { id: string } } };

const categoryLabels: Record<Category, string> = {
  tools: 'Tools',
  parts: 'Parts',
  supplies: 'Supplies',
};

const categoryOptions: { value: string; label: string }[] = [
  { value: 'tools', label: categoryLabels.tools },
  { value: 'parts', label: categoryLabels.parts },
  { value: 'supplies', label: categoryLabels.supplies },
];

const kindOptions: { value: string; label: string }[] = [
  { value: 'receive', label: 'Receive' },
  { value: 'issue', label: 'Issue' },
];

function isLow(product: Product): boolean {
  return product.quantity <= product.minimum;
}

function wholeNumber(min: number, max: number) {
  return (value: string): string | undefined => {
    const valid = /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max;
    return valid ? undefined : `Enter a whole number from ${min} to ${max}`;
  };
}

export function Dashboard({ navigation }: ScreenProps) {
  const summaryQuery = useQuery<Summary>('/summary');
  const productsQuery = useQuery<Product[]>('/products');
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();

  return (
    <QueryScreen query={combineQueries(summaryQuery, productsQuery)} scroll>
      {([summary, products]) => (
        <>
          <Grid columns={3}>
            <StatTile label="Products" value={summary.products} />
            <StatTile label="Total units" value={summary.units} />
            <StatTile label="To restock" value={summary.low} tone={summary.low > 0 ? 'warning' : 'neutral'} />
          </Grid>
          <Button title="New product" onPress={() => navigation.navigate('NewProduct')} />
          <Button title="Restock" variant="secondary" onPress={() => navigation.navigate('Restock')} />
          <SearchInput value={search} onChangeText={setSearch} placeholder="Search products" />
          <List
            data={products.filter((product) => product.name.toLowerCase().includes(term))}
            keyExtractor={(product) => product.id}
            emptyMessage="No products"
            scrollable={false}
            renderItem={(product) => (
              <ListRow
                title={product.name}
                subtitle={categoryLabels[product.category]}
                value={String(product.quantity)}
                valueTone={isLow(product) ? 'warning' : 'neutral'}
                caption={isLow(product) ? 'Low stock' : undefined}
                onPress={() => navigation.navigate('Detail', { id: product.id })}
              />
            )}
          />
        </>
      )}
    </QueryScreen>
  );
}

export function NewProduct({ navigation }: ScreenProps) {
  const form = useForm({
    initialValues: { name: '', category: '', quantity: '', minimum: '' },
    rules: {
      name: [rules.required(), rules.maxLength(60)],
      category: [rules.required('Choose a category')],
      quantity: [wholeNumber(0, 10000)],
      minimum: [wholeNumber(0, 10000)],
    },
    onSubmit: async (values) => {
      await api<Product>('/products', {
        method: 'POST',
        body: {
          name: values.name,
          category: values.category,
          quantity: Number(values.quantity),
          minimum: Number(values.minimum),
        },
      });
      navigation.goBack();
    },
  });

  return (
    <Screen scroll>
      <TextField label="Name" {...form.field('name')} />
      <SegmentedControl label="Category" options={categoryOptions} {...form.field('category')} />
      <TextField label="Quantity" keyboardType="number-pad" {...form.field('quantity')} />
      <TextField label="Minimum" keyboardType="number-pad" {...form.field('minimum')} />
      <Button title="Save" loading={form.submitting} onPress={form.submit} />
    </Screen>
  );
}

export function Detail({ navigation, route }: ProductScreenProps) {
  const { id } = route.params;
  const query = useQuery<Product>(`/products/${id}`);
  const form = useForm({
    initialValues: { kind: 'receive', units: '', note: '' },
    rules: {
      kind: [rules.required()],
      units: [wholeNumber(1, 1000)],
      note: [rules.required(), rules.maxLength(100)],
    },
    onSubmit: async (values) => {
      await api<Product>(`/products/${id}/move`, {
        method: 'POST',
        body: { kind: values.kind, units: Number(values.units), note: values.note },
      });
      form.reset();
      await query.refresh();
    },
  });

  return (
    <QueryScreen query={query} scroll>
      {(product) => (
        <>
          <Card>
            <Text variant="title">{product.name}</Text>
            {isLow(product) ? <Badge label="Low stock" tone="warning" /> : null}
            <ListRow title="Category" value={categoryLabels[product.category]} />
            <ListRow
              title="Quantity"
              value={String(product.quantity)}
              valueTone={isLow(product) ? 'warning' : 'neutral'}
            />
            <ListRow title="Minimum" value={String(product.minimum)} />
          </Card>
          <Button title="History" variant="secondary" onPress={() => navigation.navigate('History', { id })} />
          <Section title="Record movement">
            <SegmentedControl label="Kind" options={kindOptions} {...form.field('kind')} />
            <TextField label="Units" keyboardType="number-pad" {...form.field('units')} />
            <TextField label="Note" {...form.field('note')} />
            <Button title="Record" loading={form.submitting} onPress={form.submit} />
          </Section>
        </>
      )}
    </QueryScreen>
  );
}

export function Restock({ navigation }: ScreenProps) {
  const query = useQuery<RestockProduct[]>('/restock');

  return (
    <QueryScreen query={query}>
      {(products) => (
        <List
          data={products}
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

export function History({ route }: ProductScreenProps) {
  const query = useQuery<Movement[]>(`/products/${route.params.id}/history`);

  return (
    <QueryScreen query={query}>
      {(movements) => (
        <List
          data={movements}
          keyExtractor={(movement) => movement.id}
          emptyMessage="No movements"
          renderItem={(movement) => (
            <ListRow
              title={movement.kind === 'receive' ? 'Received' : 'Issued'}
              subtitle={movement.note}
              value={`${movement.units} ${movement.units === 1 ? 'unit' : 'units'}`}
              valueTone={movement.kind === 'receive' ? 'success' : 'info'}
              caption={`${formatDate(movement.at)} ${formatTime(movement.at)}`}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}
