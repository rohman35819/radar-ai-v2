//! Tiny std-only CLI so the Node parity test can compare Rust output with the
//! TypeScript selector. This is a research/parity binary, not a trading path.

use radar_quant_input::select_external_benchmark;
use std::io::{self, Read};

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).expect("stdin read failed");
    let mut lines = input.lines().map(str::trim).filter(|line| !line.is_empty());
    let symbol = lines.next().unwrap_or("");
    let series: Vec<(&str, usize)> = lines
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let key = parts.next()?;
            let bars = parts.next()?.parse::<usize>().ok()?;
            Some((key, bars))
        })
        .collect();
    match select_external_benchmark(symbol, &series) {
        None => println!("null"),
        Some(selection) => println!(
            "{}|{}|{}|{}",
            selection.benchmark_symbol,
            selection.peer_symbols.join(","),
            if selection.self_excluded { "true" } else { "false" },
            selection.source
        ),
    }
}
