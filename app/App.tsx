import { DarkTheme, DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import type { ComponentType } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import CompleteDelivery from './src/screens/CompleteDeliveryScreen';
import Dashboard from './src/screens/DashboardScreen';
import DriverProfile from './src/screens/DriverProfileScreen';
import Drivers from './src/screens/DriversScreen';
import EditCustomer from './src/screens/EditCustomerScreen';
import Issues from './src/screens/IssuesScreen';
import Menu from './src/screens/MenuScreen';
import NewOrder from './src/screens/NewOrderScreen';
import OrderDetail from './src/screens/OrderDetailScreen';
import Orders from './src/screens/OrdersScreen';
import { screens, type LakonParamList } from './src/lakon/generated';
import { useReactScreens } from './src/shared/mode';
import type { RootStackParamList } from './src/shared/navigation';
import { useTheme } from './src/ui/theme';

const Stack = createNativeStackNavigator<RootStackParamList>();
const LakonStack = createNativeStackNavigator<LakonParamList & { Menu: undefined }>();

function LakonNavigator() {
  return (
    <LakonStack.Navigator initialRouteName="Menu">
      <LakonStack.Screen name="Menu" component={Menu as ComponentType<object>} options={{ title: 'Deliveries' }} />
      {screens.map(({ name, component, title }) => (
        <LakonStack.Screen key={name} name={name} component={component} options={{ title }} />
      ))}
    </LakonStack.Navigator>
  );
}

export default function App() {
  const { scheme, colors } = useTheme();
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: {
      ...base.colors,
      primary: colors.primary,
      background: colors.background,
      card: colors.surface,
      text: colors.text,
      border: colors.border,
    },
  };

  return (
    <SafeAreaProvider>
      <NavigationContainer theme={theme}>
        {useReactScreens ? (
          <Stack.Navigator initialRouteName="Menu">
            <Stack.Screen name="Menu" component={Menu} options={{ title: 'Deliveries' }} />
            <Stack.Screen name="Orders" component={Orders} />
            <Stack.Screen name="OrderDetail" component={OrderDetail} options={{ title: 'Order detail' }} />
            <Stack.Screen name="NewOrder" component={NewOrder} options={{ title: 'New order' }} />
            <Stack.Screen name="Dashboard" component={Dashboard} />
            <Stack.Screen name="Drivers" component={Drivers} />
            <Stack.Screen name="DriverProfile" component={DriverProfile} options={{ title: 'Driver profile' }} />
            <Stack.Screen name="EditCustomer" component={EditCustomer} options={{ title: 'Edit customer' }} />
            <Stack.Screen
              name="CompleteDelivery"
              component={CompleteDelivery}
              options={{ title: 'Complete delivery' }}
            />
            <Stack.Screen name="Issues" component={Issues} />
          </Stack.Navigator>
        ) : (
          <LakonNavigator />
        )}
        <StatusBar style="auto" />
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
