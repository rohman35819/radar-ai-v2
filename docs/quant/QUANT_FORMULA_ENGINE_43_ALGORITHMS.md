# QuantFormulaEngine — Spesifikasi 43 Algoritma / 228 Rumus

> Sumber: **Spesifikasi 43 Algoritma Pengolah 228 Rumus Quant**, versi 1.1 (revisi audit draf chat), disusun oleh Claude untuk handoff ChatGPT dan Grok.  
> Sumber artefak: https://claude.ai/artifact/K3aWPmeisaiYUznhqS7zXW  
> Dicatat ke repository RADAR AI V2 agar spesifikasi, koreksi audit, parameter, urutan eksekusi, dan acceptance tests menjadi acuan bersama seluruh AI/developer.  
> Status dokumen: spesifikasi rekayasa; **bukan bukti bahwa semua algoritma sudah diimplementasikan atau aktif**.

## 0. Ringkasan cakupan

- Total: **228 formula**, 8 kategori, peran `SIGNAL` / `RISK_FILTER` / `SIZING`.
- Input: `OHLCV`, `RET`, `PAIR`, `DERIV`, `OB`, `OPT`, `TRADES`, `EQ`.
- 43 algoritma dalam 7 bagian: A (5), B (5), C (8), D (6), E (8), F (4), G (7).
- Arah (`D`) hanya berasal dari formula berperan `SIGNAL`. Kategori 1–7 memiliki formula SIGNAL (kategori 3 hanya HAR-RV dan Variance Risk Premium). Kategori 8 tidak memiliki SIGNAL; kontribusinya melalui `Φ` (risiko) dan sizing.
- Semua nilai default adalah titik awal. **Wajib dikalibrasi dengan walk-forward out-of-sample** sebelum dipakai.
- Jangan menyatakan cakupan 228 formula terpasang hanya karena spesifikasi ini tersimpan. Buat inventory implementasi terpisah yang menghubungkan setiap formula ke kode, input, test, dan status.

## 1. Notasi

| Simbol | Arti |
|---|---|
| `x_i` | output mentah formula i |
| `s_i` | skor ternormalisasi dalam [-1, 1] |
| `q_i` | kualitas formula dalam [0, 1] |
| `w_i` | bobot formula dalam domain |
| `d` | domain (satu dari 8 kategori) |
| `Cov_d` | cakupan data domain dalam [0, 1] |
| `S_d'` | skor domain setelah dikalikan `Cov_d` |
| `W_d` | bobot domain; jumlah = 1 pada domain aktif |
| `D_base, D', D'', D̃, D*` | rantai skor arah |
| `Φ` | faktor peredam risiko dalam [0, 1] |
| `Conf` | tingkat keyakinan dalam [0, 1] |
| `p` | probabilitas naik terkalibrasi |
| `h` | horizon prediksi (bar) |
| `ε` | 1e-9 |
| `clip(x,a,b)` | min(max(x,a), b) |

## 2. Urutan eksekusi wajib

1. **A1–A5**: validasi data menghasilkan `q_i` dan `Cov_d`. Kegagalan fatal → `NO_SIGNAL`.
2. **C1**: rezim trend/reversion menghasilkan `g_trend` dan `g_rev`.
3. **B1–B4**: normalisasi, bobot formula, skor domain `S_d'`, bobot domain `W_d`.
4. **Arah**: D1 → `D_base = Σ W_d·S_d'`. D2 → `C`. D3 → `Div` dan `κ_div`. Hitung `Conf_pre = Cov̄^0.5 · C · κ_div`. Lalu `D' = D_base·(1−0.5·Div)` bila divergensi menentang; G1 → `D''`; G2 → `D̃` (smoothing); G3 → `D*` (arah final).
5. **C2–C8**: menghasilkan `Φ`.
6. **D4–D6**: `Conf`, `p`, `take`; semuanya memakai `D*`.
7. **E1–E8**: ukuran posisi akhir.
8. **F1–F4** dan **G6–G7** berlaku di semua tahap. **G4–G5** berjalan offline harian.

## 3. Tujuh koreksi audit — wajib dipertahankan

1. **C2**: level volatilitas tidak lagi meredam `Φ`, karena E1 sudah melakukan vol-target (sebelumnya dihitung dua kali). C2 hanya meredam persentil ekstrem, shock, dan vol-of-vol.
2. **B4**: cap `W_d ≤ 0.30` mustahil dipenuhi jika domain aktif kurang dari 4. Gunakan `cap_eff = min(1, max(0.30, 1.5/K_aktif))`.
3. **C4**: faktor Ulcer Index sebelumnya selalu di bawah 1 dan tidak masuk C8. Gunakan `δ_ulcer = 1/(1+max(0, UI/UI_ref−1))` dan `δ_dd_final = min(δ_dd, δ_ulcer)`.
4. **C8**: bobot risiko `ω` dinormalisasi ulang ke komponen yang berlaku; `δ_corr` hanya berlaku untuk mode portofolio.
5. **D4/G2**: sirkularitas `Conf ↔ Stab` dipatahkan dengan `Conf_pre`.
6. **E1/E5**: mode single-asset vs portofolio dipisahkan agar vol-target dan penskalaan portofolio tidak dihitung ganda.
7. **F4**: kontribusi aditif mengacu ke `D_base`; pengali sesudahnya dicatat terpisah.

## 4. Katalog algoritma (43)

### Bagian 1 — Validasi data, kualitas input & bobot fallback

**A1. Completeness Gate**
- Cek kelengkapan setiap tipe input sebelum formula berjalan.
- `c = n_valid/n_expected`; FULL jika `c ≥ 0.98`, PARTIAL jika `0.80 ≤ c < 0.98`, MISSING jika `c < 0.80`.
- PAIR: `c=min(c_leg1,c_leg2)` dan `|Δt|` antar-leg ≤ 1 bar. OB: minimal 5 level tiap sisi dan bid < ask. OPT: minimal 5 strike per expiry dan IV > 0.
- Guardrail: `n_expected=0 → c=0` (bukan NaN); `c∈[0,1]`. Gap >3 bar berurutan memaksa PARTIAL; jangan forward-fill >2 bar; exchange maintenance → MISSING.

**A2. Sanity & Outlier Guard**
- Validasi OHLCV, RET, TRADES, OB: high ≥ max(open,close), low ≤ min(open,close), volume ≥0, timestamp monoton naik, harga >0.
- Outlier: `z_r=0.6745·(r−median)/MAD`; flag jika `|z_r|>8`. Winsorize persentil 0.5/99.5 hanya untuk menghitung volatilitas.
- Guardrail: MAD < ε → MAD=ε. Spread/PAIR boleh ≤0 sehingga gunakan selisih, bukan log-return. Flash crash asli (volume tinggi, terkonfirmasi sumber kedua) tidak dibuang.

**A3. Staleness Decay**
- Data basi diturunkan pengaruhnya: `f=exp(−Δt/τ)`.
- τ: OHLCV = 3× interval bar; OB = 5 detik; DERIV = 1 interval funding; OPT = 1 interval snapshot.
- `f∈(0,1]`; jika f<0.2 perlakukan sebagai MISSING. Timestamp masa depan → Δt=0 dan beri flag.

**A4. Sample Sufficiency**
- Kecukupan sampel: `n_eff=n·(1−ρ₁)/(1+ρ₁)`, `ρ₁∈[−0.9,0.9]`; `q_n=min(1,n_eff/n_req)`.
- Contoh n_req: SMA(200)=200; GARCH=500; Johansen=250.
- Jika n_eff<2 → q_n=0; masa warm-up menghasilkan q_n kecil sehingga bobot rendah.

**A5. Quality Score & Fallback Ladder**
- `q_i=c·f·q_n·v_i`; `v_i=1` bila output finite dan dalam rentang, selain itu 0. `w_i'=w_i·q_i` bila q_i≥0.5, selain itu 0.
- Fallback sefamili dengan penalti `w_sub=w_i·0.7^k`: Yang-Zhang → Garman-Klass → Parkinson → Close-to-Close; Realized Kernel → TSRV → Realized Variance; OFI → CVD → OBV; Johansen → Engle-Granger → Rolling Correlation.
- `Cov_d=Σw_i·q_i/Σw_i`. Jika Cov_d<0.4 domain dikeluarkan dari D (bobot sisa tidak dinormalisasi ulang), tetapi menurunkan Conf melalui Cov̄. Semua domain keluar → NO_SIGNAL, size 0.

### Bagian 2 — Agregasi berbobot & keseimbangan antar-kelompok

**B1. Normalisasi & Orientasi (hanya SIGNAL)**
- `z=(x−median_W)/(1.4826·MAD_W+ε)`, W=252 (minimal 60). `s=σ_i·tanh(z/2)`; σ_i=+1 untuk trend dan −1 untuk mean-reversion.
- Osilator terbatas (RSI, %R, Stoch, MFI): `s=(x−mid)/(half-range)`. Rasio positif (VR dan sejenisnya): log dahulu.
- Guardrail s∈[-1,1]; x non-finite → q_i=0. MAD=0 → s=0; W<60 → ekspansi window dan q turun.

**B2. Bobot Anti-Redundansi (dalam domain)**
- `ρ_ij` = Spearman rolling (W=126) pada s, dengan shrinkage Ledoit-Wolf.
- `d_i=1+Σ_{j≠i}max(0,ρ_ij)·q_j`; `w_i=q_i·r_i·g_i/d_i`, lalu normalisasi Σw=1. r_i dari G4; g_i=g_trend/g_rev/1 dari C1.
- Ukur `N_eff=(Σw)^2/(wᵀρw)`. Guardrail: ρ NaN→0; cap w_i≤0.25 (domain <4 formula: cap 1.5/n), redistribusi iteratif. Dua formula identik (ρ=1) → bobot masing-masing turun separuh.

**B3. Skor Domain**
- `S_d=Σw_i·s_i`; `S_d'=S_d·Cov_d`; dispersi `v_d=√(Σw_i·(s_i−S_d)^2)`.
- Guardrail S_d'∈[-1,1], v_d∈[0,1]. Satu formula tersisa → Cov_d kecil sehingga S_d' otomatis kecil; shrink ini disengaja.

**B4. Penyeimbang Antar-Domain**
- `W_d=P_d·rel_d/Σ_k(P_k·rel_k)`; P_d prior independen dari jumlah formula (default sama rata 1/K_aktif).
- `IC̃_d=IC_d·n/(n+30)`; `rel_d=clip(1+5·IC̃_d,0.5,1.5)`.
- Guardrail: `cap_eff=min(1,max(0.30,1.5/K_aktif))`; floor 0.02 untuk domain aktif; redistribusi iteratif. K_aktif=1 → W=1, tetapi D diskalakan oleh Conf dan Cov.

**B5. Pemisahan Peran**
- SIGNAL → D (B1–B4 dan bagian D); RISK_FILTER → Φ (bagian C); SIZING → ukuran posisi (bagian E).
- RISK_FILTER hanya boleh mengecilkan (0..1) atau memveto, tidak pernah membalik tanda D. SIZING tidak pernah menciptakan arah.
- Validasi peran saat registry load. Formula berperan ganda harus dipecah menjadi dua entri registry.

### Bagian 3 — Rezim pasar & peredam risiko

**C1. Rezim Trend vs Mean-Reversion**
- Input: Hurst, Variance Ratio, ADX, ADF/Johansen, half-life OU (RET, OHLCV, PAIR).
- `R=clip(0.4·(H−0.5)/0.15+0.3·(VR_q−1)/0.5+0.3·(ADX−20)/20,−1,1)`.
- `g_trend=max(0.15,(1+R)/2)`; `g_rev=max(0.15,(1−R)/2)`.
- Pair trading valid hanya jika ADF p<0.05 (atau Johansen trace > nilai kritis 5%) dan half-life OU∈[2,0.5·window]; jika tidak bobot reversion ×0.3.
- H di-clip [0,1] (n≥100); ADX NaN kontribusi 0. Stasioner (ADF lolos) tetapi H>0.6 → R=0 dan flag CONFLICT_REGIME.

**C2. Rezim Volatilitas (direvisi)**
- Deteksi rezim volatilitas ekstrem; level volatilitas ditangani E1, bukan di sini.
- `σ̂=0.4·σ_GARCH+0.3·σ_EWMA+0.3·σ_RV` (RV/Yang-Zhang); `p_σ` = persentil σ̂ pada 252 bar.
- `δ_pct=1−0.5·clip((p_σ−0.8)/0.2,0,1)`; `δ_shock=0.5` selama 5 bar setelah `|r_t|>4σ̂`, selain itu 1.
- `δ_vv=1/(1+0.25·max(0,z_vv−1))`; `δ_vol=clip(δ_pct·δ_shock·δ_vv,0.2,1)`. Posterior HMM 2-state P(high-vol) disimpan sebagai flag rezim.
- σ̂≥ε. GARCH tidak konvergen (α+β≥1 atau fit gagal) → buang suku itu, renormalisasi sisanya, q×0.8. Shock satu bar ditangani δ_shock sebelum HMM bereaksi.

**C3. Likuiditas**
- Input spread, depth, Amihud, Kyle's lambda, VPIN.
- `L=0.35·p_slip+0.25·p_spr+0.20·p_amihud+0.10·p_kyle+0.10·p_vpin` (persentil 252 bar, [0,1]).
- `δ_liq=1−0.8·clip((L−0.5)/0.5,0,1)`; δ_liq∈[0.2,1]. Komponen hilang → renormalisasi bobot sisa.
- OB hilang → proxy Roll/Corwin-Schultz/Amihud dengan q×0.7. Veto bila slippage target melebihi edge bersih E4.

**C4. Drawdown Governor (direvisi)**
- Input kurva ekuitas EQ. `dd=1−E_t/max(E)`.
- δ_dd=1 bila dd≤d1; turun linear ke δ_min pada dd=d2; kill (0) bila dd≥d3, cooldown N bar dan re-entry hanya bila dd≤d1.
- Default d1=5%, d2=12%, d3=20%, δ_min=0.25.
- `δ_ulcer=1/(1+max(0,UI/UI_ref−1))`, UI_ref=median UI 252 bar; `δ_dd_final=min(δ_dd,δ_ulcer)`.
- E_t≤0 → kill. EQ hilang → δ_dd_final=0.5 (konservatif).

**C5. Tail & Jump Risk**
- Input return series RET/TRADES.
- `ρ_ES=ES_99/(2.665·σ)`; `δ_tail=exp(−0.5·max(0,ρ_ES−1.2))`.
- Flag jump bila statistik BNS z>2.576: `δ_jump=1−0.4·exp(−Δbar/5)`. GPD ξ>0.25 → pengali tambahan 0.9.
- ES≥VaR≥0 dipaksakan. n<250 → Cornish-Fisher VaR dan q turun. Tanpa observasi ekor → fallback EVT atau parametrik.

**C6. Korelasi & Konsentrasi (mode portofolio)**
- `λ₁share=λ_max/Σλ` dari matriks korelasi yang di-denoise (Marchenko-Pastur).
- `δ_corr=1−0.5·clip((λ₁share−0.35)/0.35,0,1)`; berlaku untuk eksposur kotor portofolio.
- Matriks dipaksa PSD (clip eigenvalue≥1e-8). Korelasi krisis menaikkan λ₁share sehingga δ_corr turun. Single-asset: komponen tidak dipakai.

**C7. Risiko Derivatif**
- Input funding, open interest, klaster likuidasi, GEX (DERIV, OPT, OB).
- `δ_deriv=Π_j δ_j`; tiap δ_j∈[0.5,1], untuk |z_funding|>3, spike OI delta, klaster likuidasi dekat, GEX negatif (δ=0.8).
- Guardrail δ_deriv≥0.3. DERIV hilang untuk perpetual → δ_deriv=0.8 (bukan 1).

**C8. Combiner Risiko (direvisi)**
- `Φ=exp(Σω_k·ln(max(δ_k,1e-6)))`; Σω=1 pada komponen berlaku.
- Default ω: vol 0.25, liq 0.20, dd 0.20, tail 0.15, corr 0.10, deriv 0.10. Single-asset tanpa corr: normalisasi ulang ω ke lima komponen lain.
- Veto keras Φ=0: dd≥d3, input wajib MISSING, veto likuiditas, exchange halt.
- Asimetris: `Φ_t=min(Φ_raw,Φ_{t−1}+0.1)` (turun cepat, pulih pelan). Φ∈[0,1]. Log memakai floor 1e-6 untuk mencegah error.

### Bagian 4 — Konsensus, konfluensi & kalibrasi sinyal

**D1. Skor Arah**
- `D_base=ΣW_d·S_d'` (W dinormalisasi pada domain aktif dengan SIGNAL).
- Penyelarasan horizon: `s_eff=s·exp(−age/h_i)`, h_i = half-life horizon formula.
- D_base∈[-1,1]. Domain kategori 8 tidak ikut D (tidak punya SIGNAL).

**D2. Konfluensi**
- `C=|ΣW_d·S_d|/(ΣW_d·|S_d|+ε)∈[0,1]`.
- Konfluensi kuat bila C≥0.7 dan n_agree/n_aktif≥0.6 (hanya domain |S_d|>0.1). Penyebut<ε → C=0; semua domain ≈0 → C=0, bukan NaN.

**D3. Divergensi**
- Harga vs indikator (RSI, OBV, CVD, MFI) dan dispersi domain.
- Slope z-score linreg harga dan indikator selama L bar; Div=min(|z_p|,|z_ind|) bila tanda berlawanan, selain itu 0.
- `D'=D_base·(1−0.5·Div)` bila divergensi menentang arah D_base.
- `σ_S=√(ΣW_d·(S_d−D_base)^2)`; `κ_div=exp(−2σ_S)`. Div∈[0,1], κ_div∈(0,1]. Harga sideways → Div=0.

**D4. Confidence**
- `Conf_pre=Cov̄^0.5·C·κ_div`, `Cov̄=ΣW_d·Cov_d`.
- `Conf=Conf_pre·Stab·Cal`; Stab dari G2. `Cal=clip(1−ECE/0.2,0.3,1)`.
- Conf∈[0,1]; NaN→0. Model kalibrasi belum ada → Cal=0.7.

**D5. Kalibrasi Probabilistik**
- `p=1/(1+exp(−(a+b·D*)))`; fit logistik L2 pada sampel purged walk-forward (n≥300); label `y=1[r_{t→t+h}>0]`.
- Isotonic bila n≥1000. Metrik Brier dan ECE (10 bin).
- Edge bersih: `μ̂=(2p−1)·E|r_h|`. Guardrail p∈[0.02,0.98]. n<300 atau b≤0 → a=0,b=1.0. p≈0.5 → μ̂≈0 dan sizing≈0.

**D6. Meta-Label Gate**
- Fitur: R, Conf, persentil vol, L, jam. `take=1` bila p_meta≥0.55, |D*|≥θ_in, dan Conf≥0.4. Model logistik atau GBM.
- p_meta∈[0,1]. Kelas tidak seimbang → class weight. Model belum ada → aturan |D*| dan Conf saja.

### Bagian 5 — Ukuran posisi, Kelly/portofolio, slippage & batas aman

**E1. Vol-Target (mode single-asset)**
- `f_vol=σ_tgt/σ̂_ann`, f_vol≤L_max.
- Single-asset: E1 menyetel skala volatilitas. Mode portofolio: skala dilakukan di E5 pada level portofolio dan E1 tidak dipakai untuk skala.
- σ̂≥ε. σ̂ sangat kecil → batasi L_max.

**E2. Kelly Terkoreksi**
- Kontinu `f*=μ̂/σ̂²` (μ̂ dan σ̂² pada horizon h sama).
- Diskrit `f*=p−(1−p)/b`, b=average win/average loss.
- Batas bawah `μ̂_s=max(0,|μ̂|−SE)`, `SE=σ̂/√n_eff`; `f_K=λ_K·μ̂_s/σ̂²`, λ_K=0.25 (maks 0.5), f_K≤f_cap.
- b≤0 atau p NaN→0. μ̂_s≤0→0. Short memakai |μ̂|; tanda arah dari D*.

**E3. Ukuran Gabungan**
- `w_raw=sign(D*)·min(f_vol,f_K)·g(|D*|)·Conf·Φ·take`.
- `g(x)=clip((|x|−θ_in)/(1−θ_in),0,1)`. Hysteresis masuk θ_in=0.25, keluar θ_out=0.10.
- Mode portofolio: f_vol diganti bobot dasar base_i dari E5. Lapisan Conf, Φ, dan g sengaja konservatif; jangan dihapus tanpa backtest.
- |w_raw|≤w_max. take=0 atau NO_SIGNAL → w=0.

**E4. Slippage & Market Impact**
- `c(Q)=½·spread+fee+Yσ√(Q/V)` (+ funding·h untuk perpetual).
- `g_net=|μ̂_h|−c₀`, `c₀=½·spread+fee+funding`.
- Optimasi menghasilkan `Q*=V·(g_net/(1.5·Yσ))²`.
- Slippage nyata dihitung dengan walk-the-book. `Q_final=min(Q_w,Q*,Q_depth(slip≤s_max),0.1·V_interval)`.
- μ̂, σ, g_net harus pada horizon sama. V=0→Q=0; Y dikalibrasi (awal 0.5–1); g_net≤0→no trade. OB hilang → kurva Amihud/Roll ×1.5.

**E5. Portofolio**
- `Σ̂` = Ledoit-Wolf yang di-denoise; base_i dari ERC atau HRP.
- Skala `w←w·min(1,σ_p,tgt/√(wᵀΣ̂w))`.
- Batas: |w_i|≤w_max, cluster≤c_max, gross≤G, net≤N, kontribusi risiko `RC_i=w_i·(Σ̂w)_i/(wᵀΣ̂w)≤ρ_max`.
- Proyeksi iteratif maks 50 iterasi. Σ̂ PSD dan condition number<1e8 (jika tidak, naikkan shrinkage). Tidak konvergen → skala semua posisi ×0.5.

**E6. Limit Derivatif & Opsi**
- `lev≤1/(m_maint+k·σ_h+buffer)`; jarak likuidasi/σ_h≥3; stop=3·ATR (Chandelier).
- Risiko per trade: `Q·stop≤r·E`, r awal 0.5–1% ekuitas.
- Opsi: |Δ_net|·S≤Δ_lim; |Γ_net|·(0.01·S)²≤Γ_lim; |vega_net|≤V_lim; theta bleed≤θ_lim.
- Semua limit finite dan >0. IV solver gagal konvergen → leg opsi dikecualikan (posisi 0).

**E7. Circuit Breaker (urutan tetap)**
1. Nilai non-finite → 0.
2. Input wajib MISSING → 0.
3. Kill drawdown.
4. Daily loss limit → 0 sampai reset.
5. Leverage maksimum.
6. Pembulatan lot dan min notional (di bawah minimum → 0).
7. Mode reduce-only bila exchange membatasi.
- Akhir: `w_final=clip(w,−w_max,w_max)`; hasil finite dan |w_final|≤w_max. Jika beberapa breaker aktif, yang paling ketat menang.

**E8. Kontrol Turnover**
- `w_new=w_cur+κ·(w_tgt−w_cur)`, κ=0.3.
- Trade hanya bila `|Δw|·|μ̂_h|>1.5·c(Δw)`, `c(Δw)=|Δw|·c_unit`.
- κ∈(0,1]. Band/hysteresis menahan sinyal berkedip agar tidak churn.

### Bagian 6 — Efisiensi komputasi, caching & ringkasan state

**F1. Update Inkremental O(1)**
- Welford: `n+=1; δ=x−μ; μ+=δ/n; M2+=δ·(x−μ); var=M2/(n−1)`.
- EMA: `e_t=e_{t−1}+α·(x−e_{t−1})`, α=2/(N+1).
- Rolling window memakai ring buffer + sum/sumsq; hitung ulang penuh tiap 1000 update untuk menghapus drift.
- n<2→var=0 dan q=0. Pakai float64 dan log-sum-exp. Bar direvisi → hitung ulang window terkait.

**F2. DAG Dependensi & Cache**
- Intermediate bersama (r_t, TR, EMA_N, Σ̂, ρ) dihitung sekali.
- Cache key = hash(formula_id, params, input_version, bar_close_ts). Invalidasi hanya node turunan dari data baru.
- TTL per tier. Late tick/revisi bar → naikkan input_version, jangan timpa diam-diam.

**F3. Penjadwalan Bertingkat**
- T0 per-tick: OBI, OFI, microprice.
- T1 per-bar: indikator OHLCV.
- T2 tiap N bar, async: GARCH, HMM, Johansen, ADF, PCA, SVI, Platt.
- T3 harian: reliabilitas, bobot, denoising, walk-forward.
- Fit melebihi budget waktu → batalkan dan pakai last-good dengan staleness decay A3. Gagal ≥3× berturut → q×0.5. Worker mati → last-good, status DEGRADED.

**F4. State Summary & Visual Ringan**
- Objek tunggal: `{ts,D*,Conf,p,Φ,size,regime{R,volstate},domain_scores[8],coverage[8],top5_kontributor,flags[],status}`.
- Kontribusi aditif: `c_i=W_d·Cov_d·w_i·s_i`, sehingga Σc_i=D_base.
- Pengali setelahnya (divergensi, konflik, smoothing, SNR) dicatat sebagai faktor terpisah.
- Downsample deret waktu dengan LTTB ≤500 titik; heatmap domain 8×T; kirim delta saja.
- Float32 untuk tampilan, float64 untuk perhitungan. Tampilan tidak boleh memicu hitung ulang.

### Bagian 7 — Akurasi tambahan

**G1. Konflik Sinyal Ekstrem**
- Jika ada domain d1,d2 dengan S_d1·S_d2<0 dan min(|S_d1|,|S_d2|)>0.6 → status CONFLICT; D''=D'·0.3; size cap ×0.25; wajib persistensi 3 bar.
- D''∈[-1,1]. Konflik SIGNAL vs RISK (long saat flag tail aktif) → Φ selalu menang.

**G2. Stabilitas Temporal**
- `D̃_t=D̃_{t−1}+α_D·(D''_t−D̃_{t−1})`, α_D=2/(N_s+1), N_s=5.
- α_D naik ke 0.6 bila |D''_t−D̃_{t−1}|>0.5 dan Conf_pre tinggi (breakout nyata).
- Schmitt trigger θ_in/θ_out, min-hold H_min bar, flip membutuhkan |D̃|>0.35 selama 2 bar.
- Stab = fraksi m bar terakhir dengan tanda D̃ sama. Stab∈[0,1]. Gap harga besar → jalur α cepat mencegah lag berbahaya.

**G3. Pembatas Noise**
- `SNR=|D̃|/(σ_D+ε)`, σ_D=std rolling W=50.
- `D*=D̃·clip(SNR/1.5,0,1)`.
- Hampel pada s_i: jika |s−med_k|>3·1.4826·MAD_k (k=7), ganti dengan med_k.
- Warm-up σ_D → SNR=1. Pasar tenang: D̃ kecil sehingga hasil tetap kecil.

**G4. Reliabilitas & Karantina Formula**
- Offline harian: `IC_i=Spearman(s_i,t,r_{t→t+h})` rolling (purged).
- `t_i=IC·√(n−2)/√(1−IC²)`; `r_i=clip(1+5·IC̃,0.5,1.5)`.
- Karantina (w=0) bila t_i<−2 pada dua jendela berturut; re-test berkala (probation). Maks 10% formula dikarantina per hari.
- |IC| di-clip 0.999. Jika semua formula satu domain turun serentak, curigai regime shift, jangan karantina massal; beri flag.

**G5. Anti-Overfitting Update Bobot**
- Walk-forward + purged k-fold dengan embargo≥horizon h.
- Gate: DSR>0.95 atau PBO<0.5 sebelum bobot baru dipakai.
- `w_new=(1−η)·w_old+η·w_fit`, η=0.1; |Δw|≤0.05 per update.
- Bobot baru wajib lolos gate; jika tidak, gunakan bobot lama. Bekukan bobot selama kill drawdown.

**G6. Guard Look-Ahead & Time Alignment**
- Semua fitur dari bar yang sudah close.
- Join PAIR/multi-aset dengan as-of join (toleransi 1 bar).
- Assert `max(feature_ts)<decision_ts`; replay deterministik sebagai unit test.
- Pelanggaran assert → hentikan pipeline dan flag. Sertakan aset delisted dalam backtest (hindari survivorship bias).

**G7. Output Contract & Sanity**
- Invarian: D*∈[-1,1], Conf∈[0,1], Φ∈[0,1], p∈[0.02,0.98], |w|≤w_max, semua finite.
- Gagal → pakai last-good (maksimum n bar), lalu 0. Seed Monte Carlo tetap. Audit log: versi parameter + hash input.
- Invarian rusak → w=0. Kerusakan berulang → status HALT dan alert.

## 5. Parameter default (titik awal, wajib dikalibrasi)

| Parameter | Nilai awal |
|---|---|
| Window normalisasi W | 252 (minimum 60) |
| Window korelasi | 126 |
| Ambang FULL / PARTIAL | c≥0.98 / c≥0.80 |
| q minimum formula | 0.5 |
| Cov_d minimum domain | 0.4 |
| Penalti fallback | 0.7^k |
| Cap bobot formula | 0.25 |
| Cap bobot domain | min(1, max(0.30, 1.5/K_aktif)) |
| Floor bobot domain | 0.02 |
| θ_in / θ_out / θ_flip | 0.25 / 0.10 / 0.35 |
| Conf minimum / p_meta minimum | 0.4 / 0.55 |
| Drawdown d1 / d2 / d3 / δ_min | 5% / 12% / 20% / 0.25 |
| Bobot ω risiko | vol 0.25, liq 0.20, dd 0.20, tail 0.15, corr 0.10, deriv 0.10 |
| Bobot L likuiditas | slip 0.35, spr 0.25, amihud 0.20, kyle 0.10, vpin 0.10 |
| Kelly λ_K | 0.25 (maksimum 0.5) |
| Partisipasi volume maksimum | 0.1 × V_interval |
| Smoothing κ (turnover) | 0.3 |
| Smoothing bobot η | 0.1 |
| N_s smoothing arah | 5 |
| SNR penuh | 1.5 |
| Hampel | 3·1.4826·MAD, k=7 |
| Platt min sampel / isotonic | 300 / 1000 |
| Clip p | [0.02, 0.98] |
| Gate DSR / PBO | >0.95 / <0.5 |

> Tabel sumber memiliki satu baris “Shock volatilitas” tanpa nilai yang tercantum. Jangan mengarang nilai default yang hilang.

## 6. Checklist uji wajib (10)

1. Semua input MISSING → NO_SIGNAL dan w=0.
2. Satu formula menghasilkan NaN → q=0, hasil akhir tetap finite.
3. Duplikasi 20 formula identik dalam satu domain → D* hampir tidak berubah (cek N_eff).
4. Menambah formula ke satu domain → W_d tidak berubah.
5. Replay data sama → keluaran identik (deterministik).
6. Geser data 1 bar ke depan → keluaran berubah hanya setelah bar itu (uji look-ahead).
7. Shock sintetis +5σ → δ_shock aktif dan ukuran posisi turun.
8. Drawdown sintetis 20% → kill aktif dan w=0.
9. Dua domain berlawanan kuat → status CONFLICT.
10. Semua invarian G7 terpenuhi pada seluruh skenario di atas.

## 7. Instruksi handoff untuk ChatGPT, Grok, dan kontributor lain

- Implementasikan sebagai modul **QuantFormulaEngine** mengikuti urutan eksekusi Bagian 2.
- Semua fungsi pure, float64, tanpa state tersembunyi.
- Jangan mengubah rumus, ambang, atau urutan tanpa mencatat perubahan dan alasannya.
- Buat unit tests dari checklist Bagian 6. Laporkan setiap asumsi yang tidak tercantum.
- Keluaran akhir berupa state summary F4 dan harus lolos invarian G7.
- Jika rumus ambigu/tampak salah, catat sebagai audit question dan minta penilaian auditor Claude; jangan memperbaikinya diam-diam.
- Implementasi harus memisahkan SIGNAL, RISK_FILTER, dan SIZING; risk filter tidak boleh membalik arah.
- Tidak boleh ada live trading/eksekusi order hanya karena engine selesai. Trading tetap OFF sampai kontrol risiko, test, dan approval BOS yang berlaku terpenuhi.
- Catat status setiap algoritma: `SPECIFIED`, `IMPLEMENTED`, `TESTED`, `CALIBRATED_OOS`, `ENABLED`. Jangan mencampur status tersebut.
- Walk-forward out-of-sample, purged split, embargo, Brier/ECE, dan kontrol look-ahead wajib menjadi bagian validasi sebelum kalibrasi dipakai.

## 8. Peringatan integritas dan status

Spesifikasi ini adalah sumber acuan rekayasa versi 1.1. Ia **tidak membuktikan** bahwa 43 algoritma atau 228 formula telah ditanam dalam kode, diuji, dikalibrasi, atau diaktifkan. Audit inventory implementasi harus dilakukan terhadap registry dan source code aktual. Jangan menandai formula selesai hanya karena ada di dokumen atau UI. Jangan mengklaim profitabilitas/akurasi tanpa evaluasi out-of-sample yang memadai.

---
