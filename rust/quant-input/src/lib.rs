//! Isolated, std-only Rust Quant module: external benchmark/peer selection.
//!
//! This is a parity port of `src/quant/benchmark-input.mts`. The TypeScript
//! implementation remains authoritative and is NOT removed. A symbol must
//! never be its own benchmark/peer: self-correlation pins correlation-based
//! risk formulas to zero. No thresholds, trading flags or execution paths are
//! part of this module.

/// Selection result, ordered deterministically for parity comparison.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Selection {
    pub benchmark_symbol: String,
    pub peer_symbols: Vec<String>,
    pub self_excluded: bool,
    pub source: &'static str,
}

fn valid_symbol(symbol: &str) -> bool {
    if symbol.len() < 6 || symbol.len() > 19 || !symbol.ends_with("USDT") {
        return false;
    }
    let prefix = &symbol[..symbol.len() - 4];
    (2..=15).contains(&prefix.len())
        && prefix
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

/// Returns `None` when no external, non-empty series exists (fail closed).
pub fn select_external_benchmark(
    symbol: &str,
    series: &[(&str, usize)],
) -> Option<Selection> {
    let symbol = symbol.to_ascii_uppercase();
    if !valid_symbol(&symbol) {
        return None;
    }
    let mut external: Vec<&str> = series
        .iter()
        .filter(|(key, bars)| {
            *key != symbol && valid_symbol(key) && *bars > 0
        })
        .map(|(key, _)| *key)
        .collect();
    external.sort_unstable();
    external.dedup();
    if external.is_empty() {
        return None;
    }
    let benchmark_symbol = if symbol == "BTCUSDT" && external.contains(&"ETHUSDT") {
        "ETHUSDT"
    } else if external.contains(&"BTCUSDT") {
        "BTCUSDT"
    } else {
        external[0]
    };
    Some(Selection {
        benchmark_symbol: benchmark_symbol.to_string(),
        peer_symbols: external.iter().map(|s| s.to_string()).collect(),
        self_excluded: series.iter().any(|(key, _)| *key == symbol),
        source: "external-benchmark-v1",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn btc_uses_eth_and_excludes_itself() {
        let selection = select_external_benchmark(
            "BTCUSDT",
            &[("BTCUSDT", 140), ("ETHUSDT", 140)],
        )
        .unwrap();
        assert_eq!(selection.benchmark_symbol, "ETHUSDT");
        assert_eq!(selection.peer_symbols, vec!["ETHUSDT"]);
        assert!(selection.self_excluded);
        assert_eq!(selection.source, "external-benchmark-v1");
    }

    #[test]
    fn non_btc_uses_btc_benchmark_and_all_external_peers() {
        let selection = select_external_benchmark(
            "SOLUSDT",
            &[("ETHUSDT", 140), ("SOLUSDT", 140), ("BTCUSDT", 140)],
        )
        .unwrap();
        assert_eq!(selection.benchmark_symbol, "BTCUSDT");
        assert_eq!(selection.peer_symbols, vec!["BTCUSDT", "ETHUSDT"]);
        assert!(selection.self_excluded);
    }

    #[test]
    fn missing_or_empty_external_series_fails_closed() {
        assert!(select_external_benchmark("BTCUSDT", &[("BTCUSDT", 140)]).is_none());
        assert!(select_external_benchmark("BTCUSDT", &[("ETHUSDT", 0)]).is_none());
        assert!(select_external_benchmark("not-a-symbol", &[("ETHUSDT", 140)]).is_none());
    }

    #[test]
    fn lowercase_input_is_normalised_like_typescript() {
        let selection = select_external_benchmark("btcusdt", &[("BTCUSDT", 1), ("ETHUSDT", 1)]).unwrap();
        assert_eq!(selection.benchmark_symbol, "ETHUSDT");
        assert!(selection.self_excluded);
    }
}
