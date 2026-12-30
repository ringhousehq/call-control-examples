//! Where orders are kept. Here it is the app's memory, so they are gone when it restarts:
//! keep these four functions and put your own database behind them.

use std::sync::Mutex;
use std::time::Instant;

pub struct Dish {
    pub name: &'static str,
    pub price: u32,
}

#[derive(Clone)]
pub struct Item {
    pub dish: &'static Dish,
    pub count: i64,
}

#[derive(Clone)]
pub struct Order {
    pub order_id: usize,
    pub phone: String,
    pub items: Vec<Item>,
    /// `None` when they pick it up themselves.
    pub address: Option<String>,
    pub placed_at: Instant,
    pub is_cancelled: bool,
}

static ORDERS: Mutex<Vec<Order>> = Mutex::new(Vec::new());

pub fn create_order(phone: &str, items: Vec<Item>, address: Option<String>) -> Order {
    let mut orders = ORDERS.lock().unwrap();
    let order = Order {
        order_id: 1001 + orders.len(),
        phone: phone.into(),
        items,
        address,
        placed_at: Instant::now(),
        is_cancelled: false,
    };
    orders.push(order.clone());
    order
}

pub fn find_order(order_id: usize) -> Option<Order> {
    let orders = ORDERS.lock().unwrap();
    orders
        .iter()
        .find(|order| order.order_id == order_id)
        .cloned()
}

/// The newest order placed from this phone.
pub fn find_last_order(phone: &str) -> Option<Order> {
    let orders = ORDERS.lock().unwrap();
    orders
        .iter()
        .rev()
        .find(|order| order.phone == phone)
        .cloned()
}

/// Keeps a changed order in place of the one with its id.
pub fn save_order(changed: Order) {
    let mut orders = ORDERS.lock().unwrap();
    if let Some(order) = orders
        .iter_mut()
        .find(|order| order.order_id == changed.order_id)
    {
        *order = changed;
    }
}
