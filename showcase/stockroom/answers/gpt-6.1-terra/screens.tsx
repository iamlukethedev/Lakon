import { useState } from 'react';
import { View } from 'react-native';
import { api } from './shared/api';
import {
  Button,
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

type Summary = {
  products: number;
  units: number;
  low: number;
};

type RestockProduct = Product & {
  needed: number;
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
  goBack(): void;
};

type ScreenProps = {
  navigation: Navigation;
};

type ProductScreenProps = ScreenProps & {
  route: { params: { id: string } };
};

const categoryOptions: { value: Category; label: string }[] = [
  { value: 'tools', label: 'Tools' },
  { value: 'parts', label: 'Parts' },
  { value: 'supplies', label: 'Supplies' },
];

const movementOptions: { value: MovementKind; label: string }[] = [
  { value: 'receive', label: 'Receive' },
  { value: 'issue', label: 'Issue' },
];

function wholeNumber(minimum: number, maximum: number) {
  return (value: string): string | undefined => {
    if (!/^\d+$/.test(value)) {
      return `Enter a whole number from ${minimum} to ${maximum}.`;
    }
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
      return `Enter a whole number from ${minimum} to ${maximum}.`;
    }
    return undefined;
  };
}

export function Dashboard({ navigation }: ScreenProps) {
  const productsQuery = useQuery<Product[]>('/products');
  const summaryQuery = useQuery<Summary>('/summary');
  const query = combineQueries(productsQuery, summaryQuery);
  const [search, setSearch] = useState('');

  return (
    <QueryScreen query={query}>
      {([products, summary]) => {
        const term = search.trim().toLowerCase();
        const matches = products.filter((product) =>
          product.name.toLowerCase().includes(term),
        );

        return (
          <>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <StatTile label="Products" value={summary.products} />
              <StatTile label="Units" value={summary.units} />
              <StatTile label="Low stock" value={summary.low} tone="warning" />
            </View>
            <Button
              title="New product"
              onPress={() => navigation.navigate('NewProduct')}
            />
            <Button
              title="Restock"
              variant="secondary"
              onPress={() => navigation.navigate('Restock')}
            />
            <SearchInput
              value={search}
              onChangeText={setSearch}
              placeholder="Search products"
            />
            <List
              data={matches}
              keyExtractor={(product) => product.id}
              emptyMessage="No products"
              renderItem={(product) => (
                <ListRow
                  title={product.name}
                  subtitle={product.category}
                  value={String(product.quantity)}
                  valueTone={
                    product.quantity <= product.minimum ? 'warning' : 'neutral'
                  }
                  caption={
                    product.quantity <= product.minimum ? 'Low stock' : undefined
                  }
                  onPress={() => navigation.navigate('Detail', { id: product.id })}
                />
              )}
            />
          </>
        );
      }}
    </QueryScreen>
  );
}

export function NewProduct({ navigation }: ScreenProps) {
  const form = useForm<{
    name: string;
    category: Category;
    quantity: string;
    minimum: string;
  }>({
    initialValues: {
      name: '',
      category: 'tools',
      quantity: '',
      minimum: '',
    },
    rules: {
      name: [rules.required(), rules.maxLength(60)],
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

export function Detail({ navigation, route }: ProductScreenProps) {
  const id = route.params.id;
  const query = useQuery<Product>(`/products/${encodeURIComponent(id)}`);
  const form = useForm<{
    kind: MovementKind;
    units: string;
    note: string;
  }>({
    initialValues: {
      kind: 'receive',
      units: '',
      note: '',
    },
    rules: {
      units: [wholeNumber(1, 1000)],
      note: [rules.required(), rules.maxLength(100)],
    },
    onSubmit: async (values) => {
      const product = await api<Product>(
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
      query.setData(product);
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
          {product.quantity <= product.minimum && (
            <Text tone="warning">Low stock</Text>
          )}
          <Button
            title="History"
            variant="secondary"
            onPress={() => navigation.navigate('History', { id: product.id })}
          />
          <Text variant="heading">Record movement</Text>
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
            maxLength={100}
            {...form.field('note')}
          />
          <Button
            title="Record"
            loading={form.submitting}
            onPress={form.submit}
          />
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
              subtitle={`Quantity: ${product.quantity} · Minimum: ${product.minimum}`}
              value={`Needed: ${product.needed}`}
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
  const query = useQuery<Movement[]>(
    `/products/${encodeURIComponent(route.params.id)}/history`,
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
              title={`${movement.kind === 'receive' ? 'Receive' : 'Issue'}: ${movement.units}`}
              subtitle={movement.note}
              caption={new Date(movement.at).toLocaleString()}
            />
          )}
        />
      )}
    </QueryScreen>
  );
}
