-- Fix check constraint to accept short-base USDT-M symbols (e.g. 0GUSDT, 4USDT).
begin;
alter table nexus.quant_universe_scan_results drop constraint if exists quant_universe_scan_results_symbol_check;
alter table nexus.quant_universe_scan_results add constraint quant_universe_scan_results_symbol_check
  check (char_length(symbol) between 3 and 40);
commit;
