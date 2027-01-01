export type OrderStatus = 'open' | 'shipped' | 'cancelled';

export interface Item {
  name: string;
  quantity: number;
  /** GBP per unit */
  price: number;
}

export interface Order {
  id: string;
  customer: string;
  status: OrderStatus;
  /** GBP */
  total: number;
  /** ISO 8601 date-time */
  createdAt: string;
  notes?: string;
  items: Item[];
}

export type DeliveryStatus = 'pending' | 'onRoute' | 'delivered' | 'failed';

export interface Delivery {
  id: string;
  orderId: string;
  customer: string;
  driver: string;
  /** ISO 8601 date-time */
  dueAt: string;
  status: DeliveryStatus;
}

export interface DayCount {
  /** ISO 8601 date */
  day: string;
  delivered: number;
}

export interface Stats {
  openOrders: number;
  deliveredToday: number;
  /** GBP */
  revenueToday: number;
  /** 0 to 1 */
  onTimeRate: number;
  week: DayCount[];
}

export type Priority = 'standard' | 'express';

export interface NewOrder {
  customer: string;
  email: string;
  /** ISO 8601 date */
  deliveryDate: string;
  priority: Priority;
  notes?: string;
}

export interface Driver {
  id: string;
  name: string;
  phone: string;
  available: boolean;
  vehicle: 'van' | 'bike' | 'truck';
  rating?: number;
}

export interface Customer {
  id: string;
  name: string;
  email: string;
  phone?: string;
  tier: 'basic' | 'plus' | 'enterprise';
  marketing: boolean;
}

export interface Issue {
  id: string;
  title: string;
  body: string;
  severity: 'low' | 'medium' | 'high';
  resolved: boolean;
  createdAt: string;
}
