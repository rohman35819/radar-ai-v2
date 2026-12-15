use binance_futures::{config_from_env, fetch, health};
use std::env;
use std::process::exit;
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let command = args.get(1).map(String::as_str).unwrap_or("");
    let config = match config_from_env() {
        Ok(value) => value,
        Err(reason) => {
            eprintln!("BINANCE_FUTURES fail reason={}", reason);
            exit(2);
        }
    };
    match command {
        "health" => {
            println!("{}", health(&config, now_ms()));
        }
        "fetch" => {
            let endpoint = args.get(2).map(String::as_str).unwrap_or("");
            let mut params: Vec<(&str, String)> = Vec::new();
            if let Some(symbol) = args.get(3) {
                params.push(("symbol", symbol.clone()));
            }
            if let Some(interval) = args.get(4) {
                params.push(("interval", interval.clone()));
            }
            match fetch(&config, endpoint, &params, now_ms()) {
                Ok(value) => {
                    println!("OK endpoint={} bytes={}", endpoint, value.compact().len());
                }
                Err(reason) => {
                    eprintln!("BINANCE_FUTURES fail reason={} endpoint={}", reason, endpoint);
                    exit(1);
                }
            }
        }
        _ => {
            eprintln!("USAGE futures-probe <health|fetch> [endpoint] [symbol] [interval]");
            exit(2);
        }
    }
}
