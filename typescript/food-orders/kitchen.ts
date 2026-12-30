// The kitchen's rules: what is on the menu, and what can still be done to an order.
import type { Nullable } from "../ringhouse/types.ts";
import { createOrder, type Dish, findLastOrder, findOrder, type Item, type Order, saveOrder } from "./db.ts";

export const MENU: Dish[] = [
  { name: "Jollof with chicken", price: 55 },
  { name: "Waakye special", price: 45 },
  { name: "Banku with tilapia", price: 80 },
  { name: "Fried rice with chicken", price: 55 },
  { name: "Kelewele", price: 20 },
  { name: "Sobolo", price: 12 },
  { name: "Water", price: 5 },
];
export const DELIVERY_FEE = 15;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Until then an order can be changed or cancelled. */
const KITCHEN_STARTS_AFTER_MS = Number(process.env.KITCHEN_STARTS_AFTER_SECONDS ?? 120) * SECOND;
const COOKING_TAKES_MS = 15 * MINUTE;
const RIDE_TAKES_MS = 20 * MINUTE;

type Stage = "received" | "cooking" | "on_the_way" | "ready" | "delivered" | "cancelled";

/** What the AI fills in, and who is calling. */
export type Asked = Record<string, unknown>;

/** What the AI knows before it looks anything up. */
export function describeMenu(): string {
  const dishes = MENU.map((dish) => `${dish.name} ${dish.price} cedis`).join(", ");
  return `The menu: ${dishes}. Delivery in Accra costs ${DELIVERY_FEE} cedis, and picking up is free. We are open every day from 10 in the morning to 9 at night.`;
}

export function placeOrder(asked: Asked): string {
  const read = readItems(asked.items);
  if (typeof read === "string") return read;
  if (!read.length) return "Ask what they would like to order.";
  const address = text(asked.delivery_address);
  if (!address) return "Ask for the delivery address, or whether they will pick it up.";

  const order = createOrder(text(asked.caller_number), read, readAddress(address));
  console.log("New order", order.orderId, describe(order));

  const wait = order.address ? "It will arrive in about 35 minutes" : "It will be ready to pick up in about 15 minutes";
  return `Order ${order.orderId} is placed: ${describe(order)}. ${wait}. It can be changed or cancelled for a short while, until the kitchen starts cooking.`;
}

export function checkOrder(asked: Asked): string {
  const order = findAskedOrder(asked);
  if (typeof order === "string") return order;
  const where = {
    received: "has been received, and the kitchen has not started yet. It can still be changed or cancelled.",
    cooking: "is being cooked. It is too late to change or cancel it.",
    on_the_way: `is with the rider, on its way to ${order.address}.`,
    ready: "is ready to be picked up.",
    delivered: "was delivered.",
    cancelled: "was cancelled.",
  }[stageOf(order)];
  return `Order ${order.orderId}, ${describe(order)}, ${where}`;
}

/** Where the newest order from this phone is, or null if it has none. */
export function checkLastOrder(phone: string): string | null {
  return findLastOrder(phone) ? checkOrder({ caller_number: phone }) : null;
}

export function changeOrder(asked: Asked): string {
  const order = findAskedOrder(asked);
  if (typeof order === "string") return order;
  const late = tooLate(order, "changed");
  if (late) return late;

  const add = readItems(asked.add);
  if (typeof add === "string") return add;
  const remove = readItems(asked.remove);
  if (typeof remove === "string") return remove;
  const address = text(asked.delivery_address);
  if (!add.length && !remove.length && !address) return "Ask what they want to change.";

  const items = order.items.map((item) => ({ ...item }));
  for (const { dish, count } of remove) {
    const item = items.find((item) => item.dish === dish);
    if (!item) return `Order ${order.orderId} has no ${dish.name}. It has ${describe(order)}.`;
    item.count -= count;
  }
  for (const { dish, count } of add) {
    const item = items.find((item) => item.dish === dish);
    if (item) item.count += count;
    else items.push({ dish, count });
  }
  const left = items.filter((item) => item.count > 0);
  if (!left.length) return "That would leave nothing in the order. Ask whether they want to cancel it instead.";

  order.items = left;
  if (address) order.address = readAddress(address);
  saveOrder(order);
  console.log("Changed order", order.orderId, describe(order));
  return `Order ${order.orderId} is changed. It is now ${describe(order)}.`;
}

export function cancelOrder(asked: Asked): string {
  const order = findAskedOrder(asked);
  if (typeof order === "string") return order;
  const late = tooLate(order, "cancelled");
  if (late) return late;
  saveOrder({ ...order, isCancelled: true });
  console.log("Cancelled order", order.orderId);
  return `Order ${order.orderId} is cancelled, and nothing will be charged.`;
}

/** The order they mean: the one with this number, or the newest from their phone. Or why there is none. */
function findAskedOrder(asked: Asked): Order | string {
  const orderId = Number(text(asked.order_id).replace(/\D/g, ""));
  if (orderId) return findOrder(orderId) ?? `There is no order ${orderId}. Ask them to check the number.`;
  return findLastOrder(text(asked.caller_number)) ?? "This phone number has no order. Ask for the order number.";
}

function stageOf(order: Order): Stage {
  if (order.isCancelled) return "cancelled";
  const age = Date.now() - order.placedAt;
  if (age < KITCHEN_STARTS_AFTER_MS) return "received";
  if (age < KITCHEN_STARTS_AFTER_MS + COOKING_TAKES_MS) return "cooking";
  if (!order.address) return "ready";
  return age < KITCHEN_STARTS_AFTER_MS + COOKING_TAKES_MS + RIDE_TAKES_MS ? "on_the_way" : "delivered";
}

/** Why this order can no longer be changed or cancelled, or null if it still can. */
function tooLate(order: Order, done: "changed" | "cancelled"): Nullable<string> {
  const stage = stageOf(order);
  if (stage === "received") return null;
  if (stage === "cancelled") return `Order ${order.orderId} was already cancelled.`;
  return `It is too late: order ${order.orderId} is already past the point where it can be ${done}. Offer to pass them to the kitchen.`;
}

/** What the AI filled in as text, or "" if it left it out. */
function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** The entries of a list from the AI, as dishes on the menu. Or what to tell them, if we do not sell one. */
function readItems(entries: unknown): Item[] | string {
  const items: Item[] = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const name = text(entry?.dish).trim();
    const dish = MENU.find((dish) => dish.name.toLowerCase() === name.toLowerCase());
    if (!dish) return `We do not sell "${name}". ${describeMenu()}`;
    const count = Number(entry?.count);
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      return `Ask how many ${dish.name} they want. One order takes up to 20 of a dish.`;
    }
    items.push({ dish, count });
  }
  return items;
}

function readAddress(address: string): Nullable<string> {
  return /^\s*pick/i.test(address) ? null : address.trim();
}

function describe(order: Order): string {
  const dishes = order.items.map((item) => `${item.count} ${item.dish.name}`).join(", ");
  const food = order.items.reduce((sum, item) => sum + item.count * item.dish.price, 0);
  const how = order.address ? `delivered to ${order.address}` : "to pick up";
  return `${dishes}, ${how}, ${food + (order.address ? DELIVERY_FEE : 0)} cedis in total`;
}
