mod bell;
pub mod benchmark;
mod catalog;
pub mod choice;
pub mod clients;
pub(crate) mod code;
#[cfg(all(test, feature = "duckdb"))]
mod code_tests;
mod code_worker;
pub mod config;
pub mod dashboard;
mod dashboard_builder;
mod discovery;
mod drilldown;
pub mod health;
pub mod inbox;
pub mod insight;
mod listener;
pub mod nosql;
mod objects;
pub(crate) use objects::{schema_map, schema_map_supported, SchemaMap};
pub mod open;
mod overview;
#[cfg(test)]
mod perf_tests;
mod persist;
mod pump;
pub mod redact;
pub(crate) mod sandbox;
mod script;
pub(crate) mod secret_cache;
pub mod server;
mod transfer;
#[cfg(test)]
mod transfer_tests;
mod watch;
pub mod workflow;

#[cfg(all(test, feature = "duckdb"))]
mod token_benchmark;

pub fn serve() {
    server::serve();
}

pub fn sandbox() -> i32 {
    code_worker::serve()
}

#[cfg(test)]
pub(crate) static TEST_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
