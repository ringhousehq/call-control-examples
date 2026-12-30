// A small server for the AI's tools: it asks here while it talks to the caller.
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { setting } from "../ringhouse/index.ts";
import type { ToolField, WebhookTool } from "../ringhouse/types.ts";
import { type Asked, cancelOrder, changeOrder, checkOrder, placeOrder } from "./kitchen.ts";

const PORT = Number(process.env.TOOLS_PORT ?? 3001);

const ORDER_NUMBER = {
  name: "order_id",
  description: "The order's number, if they said it. Leave out to use the newest order from their phone.",
};

/** One dish in a list of them. */
const DISH: ToolField[] = [
  { name: "dish", description: "The dish, by its name on the menu.", required: true },
  { name: "count", kind: "number", description: "How many of it.", required: true },
];

type Tool = Omit<WebhookTool, "type" | "url"> & { run: (asked: Asked) => string };

const TOOLS: Tool[] = [
  {
    name: "place_order",
    description: "Place a new order, once they have confirmed everything in it.",
    parameters: [
      { name: "items", kind: "list", description: "Every dish they want.", fields: DISH, required: true },
      { name: "delivery_address", description: 'Where to deliver it, or "pickup" if they will collect it.', required: true },
      { name: "customer_name", description: "Their name.", required: true },
    ],
    run: placeOrder,
  },
  {
    name: "check_order",
    description: "Find out where an order is: received, cooking, on its way, or delivered.",
    parameters: [ORDER_NUMBER],
    run: checkOrder,
  },
  {
    name: "change_order",
    description: "Add or remove dishes, or change the address, of an order the kitchen has not started.",
    parameters: [
      ORDER_NUMBER,
      { name: "add", kind: "list", description: "Dishes to add.", fields: DISH },
      { name: "remove", kind: "list", description: "Dishes to take out, and how many of each.", fields: DISH },
      { name: "delivery_address", description: 'A new address, or "pickup".' },
    ],
    run: changeOrder,
  },
  {
    name: "cancel_order",
    description: "Cancel an order the kitchen has not started.",
    parameters: [ORDER_NUMBER],
    run: cancelOrder,
  },
];

/** The tools as the AI is told about them. */
export function describeTools(): WebhookTool[] {
  const address = setting("TOOLS_URL");
  return TOOLS.map(({ run, ...tool }) => ({ type: "webhook", ...tool, url: `${address}/${tool.name}` }));
}

/** Answer the AI's questions, until the program stops. */
export async function serveTools(): Promise<void> {
  const secret = Buffer.from(setting("RINGHOUSE_TOOLS_SECRET"));
  const server = createServer(async (request, response) => {
    const given = Buffer.from(String(request.headers["x-ringhouse-secret"] ?? ""));
    // Anyone can find this address, so only Ringhouse may ask.
    if (given.length !== secret.length || !timingSafeEqual(given, secret)) {
      return response.writeHead(401).end();
    }
    const tool = TOOLS.find((tool) => request.url === `/${tool.name}`);
    if (!tool) return response.writeHead(404).end();
    const asked: Asked = JSON.parse((await text(request)) || "{}");
    response.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(tool.run(asked));
  });
  await new Promise<void>((ready) => server.listen(PORT, ready));
}
