//! The kitchen's rules: what is on the menu, and what can still be done to an order.

use serde_json::Value;
use std::env;
use std::sync::LazyLock;
use std::time::Duration;

use crate::db::{self, Dish, Item, Order};

const fn dish(name: &'static str, price: u32) -> Dish {
    Dish { name, price }
}

const MENU: [Dish; 7] = [
    dish("Jollof with chicken", 55),
    dish("Waakye special", 45),
    dish("Banku with tilapia", 80),
    dish("Fried rice with chicken", 55),
    dish("Kelewele", 20),
    dish("Sobolo", 12),
    dish("Water", 5),
];
const DELIVERY_FEE: u32 = 15;

const MINUTE: Duration = Duration::from_secs(60);
const COOKING_TAKES: Duration = MINUTE.saturating_mul(15);
const RIDE_TAKES: Duration = MINUTE.saturating_mul(20);
/// Until then an order can be changed or cancelled.
static KITCHEN_STARTS_AFTER: LazyLock<Duration> = LazyLock::new(|| {
    let seconds = env::var("KITCHEN_STARTS_AFTER_SECONDS").ok();
    Duration::from_secs_f64(seconds.and_then(|it| it.parse().ok()).unwrap_or(120.0))
});

#[derive(PartialEq)]
enum Stage {
    Received,
    Cooking,
    OnTheWay,
    Ready,
    Delivered,
    Cancelled,
}

/// What the AI fills in, and who is calling.
pub type Asked = serde_json::Map<String, Value>;

/// What the AI knows before it looks anything up.
pub fn describe_menu() -> String {
    let dishes: Vec<String> = MENU
        .iter()
        .map(|dish| format!("{} {} cedis", dish.name, dish.price))
        .collect();
    format!(
        "The menu: {}. Delivery in Accra costs {DELIVERY_FEE} cedis, and picking up is free. We are open every day from 10 in the morning to 9 at night.",
        dishes.join(", ")
    )
}

pub fn place_order(asked: &Asked) -> String {
    let items = match read_items(asked.get("items")) {
        Ok(items) => items,
        Err(why) => return why,
    };
    if items.is_empty() {
        return "Ask what they would like to order.".into();
    }
    let address = given(asked, "delivery_address");
    if address.is_empty() {
        return "Ask for the delivery address, or whether they will pick it up.".into();
    }

    let phone = given(asked, "caller_number");
    let order = db::create_order(&phone, items, read_address(&address));
    println!("New order {} {}", order.order_id, describe(&order));

    let wait = match order.address {
        Some(_) => "It will arrive in about 35 minutes",
        None => "It will be ready to pick up in about 15 minutes",
    };
    format!(
        "Order {} is placed: {}. {wait}. It can be changed or cancelled for a short while, until the kitchen starts cooking.",
        order.order_id,
        describe(&order)
    )
}

pub fn check_order(asked: &Asked) -> String {
    let order = match find_asked_order(asked) {
        Ok(order) => order,
        Err(why) => return why,
    };
    let place = order.address.as_deref().unwrap_or_default();
    let where_it_is = match stage_of(&order) {
        Stage::Received => "has been received, and the kitchen has not started yet. It can still be changed or cancelled.".into(),
        Stage::Cooking => "is being cooked. It is too late to change or cancel it.".into(),
        Stage::OnTheWay => format!("is with the rider, on its way to {place}."),
        Stage::Ready => "is ready to be picked up.".into(),
        Stage::Delivered => "was delivered.".into(),
        Stage::Cancelled => "was cancelled.".into(),
    };
    format!(
        "Order {}, {}, {where_it_is}",
        order.order_id,
        describe(&order)
    )
}

/// Where the newest order from this phone is, or `None` if it has none.
pub fn check_last_order(phone: &str) -> Option<String> {
    let has_order = db::find_last_order(phone).is_some();
    has_order.then(|| check_order(&Asked::from_iter([("caller_number".into(), phone.into())])))
}

pub fn change_order(asked: &Asked) -> String {
    let mut order = match find_asked_order(asked) {
        Ok(order) => order,
        Err(why) => return why,
    };
    if let Some(late) = too_late(&order, "changed") {
        return late;
    }
    let (add, remove) = match (
        read_items(asked.get("add")),
        read_items(asked.get("remove")),
    ) {
        (Err(why), _) | (_, Err(why)) => return why,
        (Ok(add), Ok(remove)) => (add, remove),
    };
    let address = given(asked, "delivery_address");
    if add.is_empty() && remove.is_empty() && address.is_empty() {
        return "Ask what they want to change.".into();
    }

    let mut items = order.items.clone();
    for taken in remove {
        let Some(item) = items.iter_mut().find(|item| is_same(item.dish, taken.dish)) else {
            return format!(
                "Order {} has no {}. It has {}.",
                order.order_id,
                taken.dish.name,
                describe(&order)
            );
        };
        item.count -= taken.count;
    }
    for added in add {
        match items.iter_mut().find(|item| is_same(item.dish, added.dish)) {
            Some(item) => item.count += added.count,
            None => items.push(added),
        }
    }
    items.retain(|item| item.count > 0);
    if items.is_empty() {
        return "That would leave nothing in the order. Ask whether they want to cancel it instead.".into();
    }

    order.items = items;
    if !address.is_empty() {
        order.address = read_address(&address);
    }
    println!("Changed order {} {}", order.order_id, describe(&order));
    let answer = format!(
        "Order {} is changed. It is now {}.",
        order.order_id,
        describe(&order)
    );
    db::save_order(order);
    answer
}

pub fn cancel_order(asked: &Asked) -> String {
    let mut order = match find_asked_order(asked) {
        Ok(order) => order,
        Err(why) => return why,
    };
    if let Some(late) = too_late(&order, "cancelled") {
        return late;
    }
    order.is_cancelled = true;
    let order_id = order.order_id;
    db::save_order(order);
    println!("Cancelled order {order_id}");
    format!("Order {order_id} is cancelled, and nothing will be charged.")
}

/// What the AI filled in as text, or "" if it left it out.
fn given(asked: &Asked, name: &str) -> String {
    asked.get(name).map_or(String::new(), text)
}

fn text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        _ => String::new(),
    }
}

fn is_same(one: &Dish, other: &Dish) -> bool {
    one.name == other.name
}

/// The order they mean: the one with this number, or the newest from their phone. Or why there is none.
fn find_asked_order(asked: &Asked) -> Result<Order, String> {
    let digits: String = given(asked, "order_id")
        .chars()
        .filter(char::is_ascii_digit)
        .collect();
    let order_id = digits.parse::<usize>().unwrap_or(0);
    if order_id > 0 {
        return db::find_order(order_id).ok_or(format!(
            "There is no order {order_id}. Ask them to check the number."
        ));
    }
    db::find_last_order(&given(asked, "caller_number"))
        .ok_or("This phone number has no order. Ask for the order number.".into())
}

fn stage_of(order: &Order) -> Stage {
    if order.is_cancelled {
        return Stage::Cancelled;
    }
    let age = order.placed_at.elapsed();
    let cooked_after = *KITCHEN_STARTS_AFTER + COOKING_TAKES;
    if age < *KITCHEN_STARTS_AFTER {
        Stage::Received
    } else if age < cooked_after {
        Stage::Cooking
    } else if order.address.is_none() {
        Stage::Ready
    } else if age < cooked_after + RIDE_TAKES {
        Stage::OnTheWay
    } else {
        Stage::Delivered
    }
}

/// Why this order can no longer be changed or cancelled, or `None` if it still can.
fn too_late(order: &Order, done: &str) -> Option<String> {
    match stage_of(order) {
        Stage::Received => None,
        Stage::Cancelled => Some(format!("Order {} was already cancelled.", order.order_id)),
        _ => Some(format!(
            "It is too late: order {} is already past the point where it can be {done}. Offer to pass them to the kitchen.",
            order.order_id
        )),
    }
}

/// The entries of a list from the AI, as dishes on the menu. Or what to tell them, if we do not sell one.
fn read_items(entries: Option<&Value>) -> Result<Vec<Item>, String> {
    let entries = entries.and_then(Value::as_array);
    let mut items = Vec::new();
    for entry in entries.into_iter().flatten() {
        let name = text(&entry["dish"]);
        let name = name.trim();
        let Some(dish) = MENU
            .iter()
            .find(|dish| dish.name.eq_ignore_ascii_case(name))
        else {
            return Err(format!("We do not sell \"{name}\". {}", describe_menu()));
        };
        let count = text(&entry["count"]).parse::<i64>().unwrap_or(0);
        if !(1..=20).contains(&count) {
            return Err(format!(
                "Ask how many {} they want. One order takes up to 20 of a dish.",
                dish.name
            ));
        }
        items.push(Item { dish, count });
    }
    Ok(items)
}

fn read_address(address: &str) -> Option<String> {
    let address = address.trim();
    let is_pickup = address.to_lowercase().starts_with("pick");
    (!is_pickup).then(|| address.to_string())
}

fn describe(order: &Order) -> String {
    let dishes: Vec<String> = order
        .items
        .iter()
        .map(|item| format!("{} {}", item.count, item.dish.name))
        .collect();
    let food: i64 = order
        .items
        .iter()
        .map(|item| item.count * i64::from(item.dish.price))
        .sum();
    let (how, fee) = match &order.address {
        Some(address) => (format!("delivered to {address}"), i64::from(DELIVERY_FEE)),
        None => ("to pick up".into(), 0),
    };
    format!(
        "{}, {how}, {} cedis in total",
        dishes.join(", "),
        food + fee
    )
}
