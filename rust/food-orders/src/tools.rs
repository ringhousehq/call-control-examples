//! A small server for the AI's tools: it asks here while it talks to the caller.

use crate::kitchen::{Asked, cancel_order, change_order, check_order, place_order};
use anyhow::Result;
use axum::Router;
use axum::body::Bytes;
use axum::extract::Path;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use ringhouse::setting;
use serde_json::{Value, json};
use std::env;
use subtle::ConstantTimeEq;
use tokio::net::TcpListener;

struct Tool {
    name: &'static str,
    description: &'static str,
    /// Each with its name, what the AI fills in, what kind of value it is, and whether it must.
    parameters: &'static [(&'static str, &'static str, Kind, bool)],
    run: fn(&Asked) -> String,
}

#[derive(Clone, Copy)]
enum Kind {
    Text,
    /// A list of dishes, each with how many.
    Dishes,
}

const ORDER_NUMBER: (&str, &str, Kind, bool) = (
    "order_id",
    "The order's number, if they said it. Leave out to use the newest order from their phone.",
    Kind::Text,
    false,
);

const TOOLS: [Tool; 4] = [
    Tool {
        name: "place_order",
        description: "Place a new order, once they have confirmed everything in it.",
        parameters: &[
            ("items", "Every dish they want.", Kind::Dishes, true),
            (
                "delivery_address",
                "Where to deliver it, or \"pickup\" if they will collect it.",
                Kind::Text,
                true,
            ),
            ("customer_name", "Their name.", Kind::Text, true),
        ],
        run: place_order,
    },
    Tool {
        name: "check_order",
        description: "Find out where an order is: received, cooking, on its way, or delivered.",
        parameters: &[ORDER_NUMBER],
        run: check_order,
    },
    Tool {
        name: "change_order",
        description: "Add or remove dishes, or change the address, of an order the kitchen has not started.",
        parameters: &[
            ORDER_NUMBER,
            ("add", "Dishes to add.", Kind::Dishes, false),
            (
                "remove",
                "Dishes to take out, and how many of each.",
                Kind::Dishes,
                false,
            ),
            (
                "delivery_address",
                "A new address, or \"pickup\".",
                Kind::Text,
                false,
            ),
        ],
        run: change_order,
    },
    Tool {
        name: "cancel_order",
        description: "Cancel an order the kitchen has not started.",
        parameters: &[ORDER_NUMBER],
        run: cancel_order,
    },
];

/// The tools as the AI is told about them.
pub fn describe_tools() -> Result<Vec<Value>> {
    let address = setting("TOOLS_URL")?;
    let describe = |tool: &Tool| {
        let parameters: Vec<Value> = tool.parameters.iter().map(describe_parameter).collect();
        json!({
            "type": "webhook",
            "name": tool.name,
            "description": tool.description,
            "parameters": parameters,
            "url": format!("{address}/{}", tool.name),
        })
    };
    Ok(TOOLS.iter().map(describe).collect())
}

fn describe_parameter((name, description, kind, is_required): &(&str, &str, Kind, bool)) -> Value {
    let mut parameter = json!({ "name": name, "description": description });
    if matches!(kind, Kind::Dishes) {
        parameter["kind"] = json!("list");
        parameter["fields"] = json!([
            { "name": "dish", "description": "The dish, by its name on the menu.", "required": true },
            { "name": "count", "kind": "number", "description": "How many of it.", "required": true },
        ]);
    }
    if *is_required {
        parameter["required"] = json!(true);
    }
    parameter
}

/// Answer the AI's questions, until the program stops.
pub async fn serve_tools() -> Result<()> {
    let secret = setting("RINGHOUSE_TOOLS_SECRET")?;
    let answer = async move |Path(name): Path<String>, headers: HeaderMap, body: Bytes| {
        let given = headers
            .get("x-ringhouse-secret")
            .map_or(&b""[..], |it| it.as_bytes());
        // Anyone can find this address, so only Ringhouse may ask.
        if !bool::from(given.ct_eq(secret.as_bytes())) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let tool = TOOLS.iter().find(|tool| tool.name == name);
        let tool = tool.ok_or(StatusCode::NOT_FOUND)?;
        let asked: Asked = serde_json::from_slice(&body).unwrap_or_default();
        Ok((tool.run)(&asked))
    };
    let port = env::var("TOOLS_PORT").unwrap_or("3001".into());
    let listener = TcpListener::bind(format!("0.0.0.0:{port}")).await?;
    tokio::spawn(async move {
        axum::serve(listener, Router::new().route("/{name}", post(answer))).await
    });
    Ok(())
}
