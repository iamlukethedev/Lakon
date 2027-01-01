import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { LakonParamList } from '../lakon/generated';
import { useReactScreens } from '../shared/mode';
import type { ScreenProps } from '../shared/navigation';
import { ListRow, Screen, Section } from '../ui';

export default function MenuScreen({ navigation }: ScreenProps<'Menu'>) {
  // The two sets of screens name this parameter differently.
  const openOrder = (orderId: string) =>
    useReactScreens
      ? navigation.navigate('OrderDetail', { orderId })
      : (navigation as unknown as NativeStackNavigationProp<LakonParamList>).navigate('OrderDetail', { id: orderId });

  return (
    <Screen scroll>
      <Section title="Orders">
        <ListRow title="Orders" onPress={() => navigation.navigate('Orders')} />
        <ListRow title="Order detail" subtitle="Order 1001" onPress={() => openOrder('1001')} />
        <ListRow title="New order" onPress={() => navigation.navigate('NewOrder')} />
        <ListRow title="Dashboard" onPress={() => navigation.navigate('Dashboard')} />
      </Section>
      <Section title="Drivers and customers">
        <ListRow title="Drivers" onPress={() => navigation.navigate('Drivers')} />
        <ListRow title="Driver profile" subtitle="Driver d1" onPress={() => navigation.navigate('DriverProfile', { id: 'd1' })} />
        <ListRow title="Edit customer" subtitle="Customer c1" onPress={() => navigation.navigate('EditCustomer', { id: 'c1' })} />
      </Section>
      <Section title="Operations">
        <ListRow title="Complete delivery" subtitle="Delivery dl1" onPress={() => navigation.navigate('CompleteDelivery', { id: 'dl1' })} />
        <ListRow title="Issues" onPress={() => navigation.navigate('Issues')} />
      </Section>
    </Screen>
  );
}
