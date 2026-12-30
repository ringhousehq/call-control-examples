// The kitchen behind the food-orders app gives the same answers in both languages.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { App, LANGUAGES, TOOLS_SECRET } from "./app.ts";

const KOFI = "+233200000001";
const AMA = "+233200000009";
/** Short, so a test can wait until the kitchen has started. */
const KITCHEN_STARTS_AFTER_SECONDS = 1.5;
const MENU =
  "The menu: Jollof with chicken 55 cedis, Waakye special 45 cedis, Banku with tilapia 80 cedis, Fried rice with chicken 55 cedis, Kelewele 20 cedis, Sobolo 12 cedis, Water 5 cedis. Delivery in Accra costs 15 cedis, and picking up is free. We are open every day from 10 in the morning to 9 at night.";
const STILL_OPEN =
  "It can be changed or cancelled for a short while, until the kitchen starts cooking.";

for (const language of LANGUAGES) {
  describe(`${language} food-orders kitchen`, () => {
    let app: App;

    before(async () => {
      const env = { KITCHEN_STARTS_AFTER_SECONDS: String(KITCHEN_STARTS_AFTER_SECONDS) };
      app = await App.start(language, "food-orders", undefined, {}, { env });
    });
    after(() => app.stop());

    /** What the AI is told when it uses a tool for this caller. */
    async function ask(tool: string, phone: string, filled: object = {}): Promise<string> {
      const response = await post(tool, { ...filled, caller_number: phone }, TOOLS_SECRET);
      assert.equal(response.status, 200);
      return response.text();
    }

    function post(tool: string, body: object, secret: string): Promise<Response> {
      const headers = { "content-type": "application/json", "x-ringhouse-secret": secret };
      return fetch(`${app.toolsUrl}/${tool}`, { method: "POST", headers, body: JSON.stringify(body) });
    }

    test("only Ringhouse may ask", async () => {
      assert.equal((await post("check_order", {}, "a guess")).status, 401);
      assert.equal((await post("check_order", {}, "")).status, 401);
      assert.equal((await post("no_such_tool", {}, TOOLS_SECRET)).status, 404);
    });

    test("an order is placed, checked, changed and cancelled, until the kitchen starts", async () => {
      assert.equal(
        await ask("check_order", KOFI),
        "This phone number has no order. Ask for the order number.",
      );
      assert.equal(
        await ask("place_order", KOFI, { items: [{ dish: "Jollof with chicken", count: 2 }, { dish: "pizza", count: 1 }], delivery_address: "pickup" }),
        `We do not sell "pizza". ${MENU}`,
      );
      assert.equal(
        await ask("place_order", KOFI, { items: [{ dish: "Jollof with chicken", count: 2 }] }),
        "Ask for the delivery address, or whether they will pick it up.",
      );
      assert.equal(
        await ask("place_order", KOFI, { items: [{ dish: "water", count: 30 }], delivery_address: "pickup" }),
        "Ask how many Water they want. One order takes up to 20 of a dish.",
      );

      const order = { items: [{ dish: "Jollof with chicken", count: 2 }, { dish: "sobolo", count: 1 }], delivery_address: "12 Osu Lane", customer_name: "Kofi" };
      assert.equal(
        await ask("place_order", KOFI, order),
        `Order 1001 is placed: 2 Jollof with chicken, 1 Sobolo, delivered to 12 Osu Lane, 137 cedis in total. It will arrive in about 35 minutes. ${STILL_OPEN}`,
      );
      assert.equal(
        await ask("place_order", AMA, { items: [{ dish: "banku with tilapia", count: 1 }], delivery_address: "Pickup", customer_name: "Ama" }),
        `Order 1002 is placed: 1 Banku with tilapia, to pick up, 80 cedis in total. It will be ready to pick up in about 15 minutes. ${STILL_OPEN}`,
      );

      // With no number, each caller gets their own newest order.
      assert.equal(
        await ask("check_order", KOFI),
        "Order 1001, 2 Jollof with chicken, 1 Sobolo, delivered to 12 Osu Lane, 137 cedis in total, has been received, and the kitchen has not started yet. It can still be changed or cancelled.",
      );
      assert.match(await ask("check_order", KOFI, { order_id: "order 1002" }), /^Order 1002, 1 Banku/);
      assert.equal(
        await ask("check_order", KOFI, { order_id: "1999" }),
        "There is no order 1999. Ask them to check the number.",
      );

      assert.equal(await ask("change_order", KOFI), "Ask what they want to change.");
      assert.equal(
        await ask("change_order", KOFI, { remove: [{ dish: "Waakye special", count: 1 }] }),
        "Order 1001 has no Waakye special. It has 2 Jollof with chicken, 1 Sobolo, delivered to 12 Osu Lane, 137 cedis in total.",
      );
      assert.equal(
        await ask("change_order", KOFI, { remove: [{ dish: "jollof with chicken", count: 2 }, { dish: "sobolo", count: 1 }] }),
        "That would leave nothing in the order. Ask whether they want to cancel it instead.",
      );
      assert.equal(
        await ask("change_order", KOFI, { add: [{ dish: "kelewele", count: 1 }, { dish: "Jollof with chicken", count: 1 }], remove: [{ dish: "sobolo", count: 1 }], delivery_address: "pickup" }),
        "Order 1001 is changed. It is now 3 Jollof with chicken, 1 Kelewele, to pick up, 185 cedis in total.",
      );

      assert.equal(await ask("cancel_order", KOFI), "Order 1001 is cancelled, and nothing will be charged.");
      assert.equal(await ask("cancel_order", KOFI), "Order 1001 was already cancelled.");
      assert.equal(await ask("change_order", KOFI, { add: [{ dish: "water", count: 1 }] }), "Order 1001 was already cancelled.");
      assert.match(await ask("check_order", KOFI), /was cancelled\.$/);

      await sleep(KITCHEN_STARTS_AFTER_SECONDS * 1000 + 200);
      const late = (done: string) =>
        `It is too late: order 1002 is already past the point where it can be ${done}. Offer to pass them to the kitchen.`;
      assert.equal(await ask("change_order", AMA, { add: [{ dish: "water", count: 1 }] }), late("changed"));
      assert.equal(await ask("cancel_order", AMA), late("cancelled"));
      assert.equal(
        await ask("check_order", AMA),
        "Order 1002, 1 Banku with tilapia, to pick up, 80 cedis in total, is being cooked. It is too late to change or cancel it.",
      );
    });
  });
}
