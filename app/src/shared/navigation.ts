import type { NativeStackScreenProps } from '@react-navigation/native-stack';

export type RootStackParamList = {
  Menu: undefined;
  Orders: undefined;
  OrderDetail: { orderId: string };
  NewOrder: undefined;
  Dashboard: undefined;
  Drivers: undefined;
  DriverProfile: { id: string };
  EditCustomer: { id: string };
  CompleteDelivery: { id: string };
  Issues: undefined;
};

export type ScreenProps<T extends keyof RootStackParamList> = NativeStackScreenProps<RootStackParamList, T>;
