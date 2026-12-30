// Where orders are kept. Here it is the app's memory, so they are gone when it restarts:
// keep these four functions and put your own database behind them.
import type { Nullable } from "../ringhouse/types.ts";

export type Dish = { name: string; price: number };
export type Item = { dish: Dish; count: number };
export type Order = {
  orderId: number;
  phone: string;
  items: Item[];
  /** Null when they pick it up themselves. */
  address: Nullable<string>;
  placedAt: number;
  isCancelled: boolean;
};

const orders: Order[] = [];

export function createOrder(phone: string, items: Item[], address: Nullable<string>): Order {
  const order = { orderId: 1001 + orders.length, phone, items, address, placedAt: Date.now(), isCancelled: false };
  orders.push(order);
  return { ...order };
}

export function findOrder(orderId: number): Nullable<Order> {
  const order = orders.find((order) => order.orderId === orderId);
  return order ? { ...order } : null;
}

/** The newest order placed from this phone. */
export function findLastOrder(phone: string): Nullable<Order> {
  const order = orders.findLast((order) => order.phone === phone);
  return order ? { ...order } : null;
}

/** Keeps a changed order in place of the one with its id. */
export function saveOrder(changed: Order): void {
  const at = orders.findIndex((order) => order.orderId === changed.orderId);
  if (at >= 0) orders[at] = { ...changed };
}
