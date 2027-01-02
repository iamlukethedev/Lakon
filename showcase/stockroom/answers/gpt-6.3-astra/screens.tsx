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
type MovementKind = 'receive' | 'issue';

type Product = {
  id: string;
  name: string;
  category: Category;
  quantity: number;
  minimum: number;
};

type RestockProduct = Product & {
  needed: number;
};

type Summary = {
  products: number;
  units: number;
  low: number;
};

type Movement = {
  id: string;
  kind: MovementKind;
  units: number;
  note: string;
  at: string;
};

type Navigation = {
  navigate(name: string, params?: object): void;
};

type ProductRoute = {
  params: { id: string };
};

const categoryOptions = [
  { value: 'tools', label: 'Tools' },
  { value: 'parts', label: 'Parts' },
  { value: 'supplies', label: 'Supplies' },
];

const movementOptions = [
  { value: 'receive', label: 'Receive' },
  { value: 'issue', label: 'Issue' },
];

const categoryLabels: Record<Category, string> = {
  tools: 'Tools',
  parts: 'Parts',
  supplies: 'Supplies',
};

function wholeNumber(minimum: number, maximum: number) {
  return (value: unknown): string | undefined => {
    if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
      return 'Enter a whole number';
    }

    const number = Number(value);

    if (!Number.isInteger(number) || number < minimum || number > maximum) {
      return `Enter a whole number from ${minimum} to ${maximum}`;
    }

    return undefined;
  };
}

function isLow(product: Product): boolean {
  return product.quantity <= product.minimum;
}

function productPath(id: string): string {
  return `/products/${encodeURIComponent(id)}`;
}

export function Dashboard({ navigation }: { navigation: Navigation }) {
  const productsQuery = useQuery<Product[]>('/products');
  const summaryQuery = useQuery<Summary>('/summary');
  const query = combineQueries(productsQuery, summaryQuery);
  const [search, setSearch] = useState('');

  const searchTerm = search.trim().toLowerCase();

  return (
    <QueryScreen query={query}>
      {([products, summary]) => (
        <>
          <Grid columns={3}>
            <StatTile label="Products" value={summary.products} />
            <StatTile label="Units" value={summary.units} />
            <StatTile
              label="Low stock"
              value={summary.low}
              tone={summary.low > 0 ? 'warning' : 'neutral'}
            />
          </Grid>

          <Grid columns={2}>
            <Button
              title="New product"
              onPress={() => navigation.navigate('NewProduct')}
            />
            <Button
              title="Restock"
              variant="secondary"
              onPress={() => navigation.navigate('Restock')}
            />
          </Grid>

          <SearchInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search products"
          />

          <List
            data={products.filter((product) =>
              product.name.toLowerCase().includes(searchTerm),
            )}
            keyExtractor={(product) => product.id}
            emptyMessage="No products"
            renderItem={(product) => (
              <ListRow
                title={product.name}
                subtitle={categoryLabels[product.category]}
                value={String(product.quantity)}
                valueTone={isLow(product) ? 'warning' : 'neutral'}
                caption={isLow(product) ? 'Low stock' : undefined}
                onPress={() =>
                  navigation.navigate('Detail', { id: product.id })
                }
              />
            )}
          />
        </>
      )}
    </QueryScreen>
  );
}

export function NewProduct({
  navigation,
}: {
  navigation: { goBack(): void };
}) {
  const form = useForm({
    initialValues: {
      name: '',
      category: 'tools',
      quantity: '',
      minimum: '',
    },
    rules: {
      name: [rules.required(), rules.maxLength(60)],
      category: [rules.required()],
      quantity: [rules.required(), wholeNumber(0, 10000)],
      minimum: [rules.required(), wholeNumber(0, 10000)],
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
      <Section title="Product details">
        <TextField
          label="Name"
          maxLength={60}
          {...form.field('name')}
        />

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

        <Text variant="caption" tone="muted">
          A product needs restocking when its quantity reaches or falls below
          the minimum.
        </Text>
      </Section>

      <Button
        title="Save"
        loading={form.submitting}
        disabled={form.submitting}
        onPress={form.submit}
      />
    </Screen>
  );
}

export function Detail({
  navigation,
  route,
}: {
  navigation: Navigation;
  route: ProductRoute;
}) {
  const { id } = route.params;
  const path = productPath(id);
  const query = useQuery<Product>(path);

  const form = useForm({
    initialValues: {
      kind: 'receive',
      units: '',
      note: '',
    },
    reinitializeOn: [id],
    rules: {
      kind: [rules.required()],
      units: [rules.required(), wholeNumber(1, 1000)],
      note: [rules.required(), rules.maxLength(100)],
    },
    onSubmit: async (values): Promise<void> => {
      const updated = await api<Product>(`${path}/move`, {
        method: 'POST',
        body: {
          kind: values.kind,
          units: Number(values.units),
          note: values.note,
        },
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
          <Card>
            <Text variant="title">{product.name}</Text>
            <Text tone="muted">{categoryLabels[product.category]}</Text>

            <Grid columns={2}>
              <StatTile
                label="Quantity"
                value={product.quantity}
                tone={isLow(product) ? 'warning' : 'neutral'}
              />
              <StatTile label="Minimum" value={product.minimum} />
            </Grid>

            {isLow(product) && (
              <Badge label="Low stock" tone="warning" />
            )}

            <Button
              title="History"
              variant="secondary"
              onPress={() => navigation.navigate('History', { id })}
            />
          </Card>

          <Section title="Record movement">
            <SegmentedControl
              label="Kind"
              options={movementOptions}
              {...form.field('kind')}
            />

            <TextField
              label="Units"
              keyboardType="number-pad"
              {...form.field('units')}
            />

            <TextField
              label="Note"
              multiline
              lines={3}
              maxLength={100}
              {...form.field('note')}
            />

            <Button
              title="Record"
              loading={form.submitting}
              disabled={form.submitting}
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
              subtitle={`Quantity ${product.quantity} · Minimum ${product.minimum}`}
              value={`${product.needed} needed`}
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

export function History({ route }: { route: ProductRoute }) {
  const query = useQuery<Movement[]>(
    `${productPath(route.params.id)}/history`,
  );

  return (
    <QueryScreen query={query}>
      {(movements) => (
        <List
          data={movements}
          keyExtractor={(movement) => movement.id}
          emptyMessage="No movements"
          renderItem={(movement) => (
            <Card>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <Badge
                  label={movement.kind === 'receive' ? 'Receive' : 'Issue'}
                  tone={movement.kind === 'receive' ? 'success' : 'warning'}
                />
                <Text bold>
                  {movement.units} {movement.units === 1 ? 'unit' : 'units'}
                </Text>
              </View>

              <Text>{movement.note}</Text>

              <Text variant="caption" tone="muted">
                {formatDate(movement.at)} · {formatTime(movement.at)}
              </Text>
            </Card>
          )}
        />
      )}
    </QueryScreen>
  );
}
