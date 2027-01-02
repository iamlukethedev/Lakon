// src/screens.tsx
import { useState } from 'react';
import { View } from 'react-native';
import { api } from './shared/api';
import {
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
  formatDate,
  formatTime,
  useForm,
  useQuery,
  combineQueries,
} from './ui';

type Category = 'tools' | 'parts' | 'supplies';
type MovementKind = 'receive' | 'issue';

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
  kind: MovementKind;
  units: number;
  note: string;
  at: string;
};

type Navigation = {
  navigate(name: string, params?: { id: string }): void;
  goBack(): void;
};

type DetailRoute = { params: { id: string } };

const categoryOptions: { value: Category; label: string }[] = [
  { value: 'tools', label: 'Tools' },
  { value: 'parts', label: 'Parts' },
  { value: 'supplies', label: 'Supplies' },
];

const kindOptions: { value: MovementKind; label: string }[] = [
  { value: 'receive', label: 'Receive' },
  { value: 'issue', label: 'Issue' },
];

function requiredText(maximum: number) {
  return (value: string): string | undefined => {
    const text = value.trim();
    if (!text) return 'Required';
    if (text.length > maximum) return `Use ${maximum} characters or fewer`;
    return undefined;
  };
}

function wholeNumber(minimum: number, maximum: number) {
  return (value: string): string | undefined => {
    const text = value.trim();
    const number = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(number)) {
      return 'Enter a whole number';
    }
    if (number < minimum || number > maximum) {
      return `Enter a number from ${minimum} to ${maximum}`;
    }
    return undefined;
  };
}

function isLow(product: Product): boolean {
  return product.quantity <= product.minimum;
}

export function Dashboard({ navigation }: { navigation: Navigation }) {
  const [search, setSearch] = useState('');
  const summaryQuery = useQuery<Summary>('/summary');
  const productsQuery = useQuery<Product[]>('/products');
  const query = combineQueries(summaryQuery, productsQuery);

  return (
    <QueryScreen query={query} scroll>
      {([summary, products]) => {
        const term = search.trim().toLowerCase();
        const visible = products.filter((product) =>
          product.name.toLowerCase().includes(term),
        );

        return (
          <>
            <Grid columns={3}>
              <StatTile label="Products" value={summary.products} />
              <StatTile label="Units" value={summary.units} />
              <StatTile label="Need restocking" value={summary.low} tone="warning" />
            </Grid>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Button
                title="New product"
                onPress={() => navigation.navigate('NewProduct')}
              />
              <Button
                title="Restock"
                variant="secondary"
                onPress={() => navigation.navigate('Restock')}
              />
            </View>
            <Section title="Products">
              <SearchInput
                value={search}
                onChangeText={setSearch}
                placeholder="Search products"
              />
              <List
                data={visible}
                keyExtractor={(product) => product.id}
                scrollable={false}
                emptyMessage="No products"
                renderItem={(product) => (
                  <ListRow
                    title={product.name}
                    subtitle={product.category}
                    value={String(product.quantity)}
                    valueTone={isLow(product) ? 'warning' : 'neutral'}
                    caption={isLow(product) ? 'Low stock' : undefined}
                    onPress={() =>
                      navigation.navigate('Detail', { id: product.id })
                    }
                  />
                )}
              />
            </Section>
          </>
        );
      }}
    </QueryScreen>
  );
}

type NewProductValues = {
  name: string;
  category: Category;
  quantity: string;
  minimum: string;
};

export function NewProduct({ navigation }: { navigation: Navigation }) {
  const form = useForm<NewProductValues>({
    initialValues: {
      name: '',
      category: 'tools',
      quantity: '',
      minimum: '',
    },
    rules: {
      name: [requiredText(60)],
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
      form.reset();
      navigation.navigate('Dashboard');
    },
  });

  return (
    <Screen scroll>
      <TextField label="Name" maxLength={60} {...form.field('name')} />
      <SegmentedControl
        label="Category"
        options={categoryOptions}
        {...form.field('category')}
      />
      <TextField
        label="Quantity"
        keyboardType="number-pad"
        {...form.field('quantity')}
      />
      <TextField
        label="Minimum"
        keyboardType="number-pad"
        {...form.field('minimum')}
      />
      <Button title="Save" loading={form.submitting} onPress={form.submit} />
    </Screen>
  );
}

type MoveValues = {
  kind: MovementKind;
  units: string;
  note: string;
};

export function Detail({
  navigation,
  route,
}: {
  navigation: Navigation;
  route: DetailRoute;
}) {
  const id = route.params.id;
  const query = useQuery<Product>(`/products/${encodeURIComponent(id)}`);
  const form = useForm<MoveValues>({
    initialValues: { kind: 'receive', units: '', note: '' },
    reinitializeOn: [id],
    rules: {
      units: [wholeNumber(1, 1000)],
      note: [requiredText(100)],
    },
    onSubmit: async (values) => {
      const updated = await api<Product>(
        `/products/${encodeURIComponent(id)}/move`,
        {
          method: 'POST',
          body: {
            kind: values.kind,
            units: Number(values.units),
            note: values.note,
          },
        },
      );
      query.setData(updated);
      await query.refresh();
      form.reset();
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
          {isLow(product) && <Text tone="warning">Low stock</Text>}
          <Button
            title="History"
            variant="secondary"
            onPress={() => navigation.navigate('History', { id })}
          />
          <Section title="Record movement">
            <SegmentedControl
              label="Kind"
              options={kindOptions}
              {...form.field('kind')}
            />
            <TextField
              label="Units"
              keyboardType="number-pad"
              {...form.field('units')}
            />
            <TextField
              label="Note"
              maxLength={100}
              {...form.field('note')}
            />
            <Button
              title="Record"
              loading={form.submitting}
              onPress={form.submit}
            />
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
      {(products) => (
        <List
          data={products}
          keyExtractor={(product) => product.id}
          emptyMessage="All stocked"
          renderItem={(product) => (
            <ListRow
              title={product.name}
              subtitle={`Quantity: ${product.quantity} · Minimum: ${product.minimum}`}
              value={`Need ${product.needed}`}
              valueTone="warning"
              onPress={() =>
                navigation.navigate('Detail', { id: product.id })
              }
            />
          )}
        />
      )}
    </QueryScreen>
  );
}

export function History({ route }: { route: DetailRoute }) {
  const id = route.params.id;
  const query = useQuery<Movement[]>(
    `/products/${encodeURIComponent(id)}/history`,
  );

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
              subtitle={`${formatDate(movement.at)} ${formatTime(movement.at)}`}
              value={String(movement.units)}
              caption={movement.note}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}
