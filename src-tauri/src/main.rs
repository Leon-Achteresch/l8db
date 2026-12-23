#![cfg_attr(windows, windows_subsystem = "windows")]

#[global_allocator]
static GLOBAL: l8db_lib::TrimmingAllocator = l8db_lib::TrimmingAllocator;

fn main() {
    l8db_lib::run()
}
