(() => {
  "use strict";
  const SESSION_KEY_ID = "wealth_os_session_key_v1";
  const VAULT_URL = "data/vault.enc.json";
  const PALETTE = ["#5eead4","#60a5fa","#fbbf24","#c084fc","#f87171","#34d399","#fb923c","#38bdf8","#a3e635","#e879f9","#d4af37","#94a3b8","#f472b6"];
  const STATE = { vaultMeta: null, payload: null, includeVehicles: false, activeTab: "overview", passphraseInMemory: null };
  const $ = (id) => document.getElementById(id);
  const fmtUSD = (n) => (n === null || n === undefined || Number.isNaN(Number(n))) ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(n));
  const fmtUSD2 = (n) => (n === null || n === undefined || Number.isNaN(Number(n))) ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n));
  const esc = (s) => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  function b64ToBytes(b64) { const bin = atob(b64); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
  function bytesToB64(bytes) { let bin = ""; for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]); return btoa(bin); }
  async function deriveAesKey(passphrase, saltBytes, iterations) {
    const baseKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), { name: "PBKDF2" }, false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" }, baseKey, { name: "AES-GCM", length: 256 }, true, ["decrypt", "encrypt"]);
  }
  async function importRawAesKey(rawB64) {
    return crypto.subtle.importKey("raw", b64ToBytes(rawB64), { name: "AES-GCM" }, false, ["decrypt"]);
  }
  async function decryptVaultWithKey(vault, cryptoKey) {
    const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(vault.iv_b64) }, cryptoKey, b64ToBytes(vault.ciphertext_b64));
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }
  async function encryptPayload(payloadObj, passphrase, iterations = 600000) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveAesKey(passphrase, salt, iterations);
    const ctBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(payloadObj)));
    return { version: 1, alg: "AES-256-GCM", kdf: "PBKDF2-SHA256", iterations, salt_b64: bytesToB64(salt), iv_b64: bytesToB64(iv), ciphertext_b64: bytesToB64(new Uint8Array(ctBuf)), updated_at_et: new Date().toLocaleString("en-US", { timeZone: "America/New_York" }) + " ET" };
  }
  async function fetchVault() {
    const res = await fetch(VAULT_URL + "?t=" + Date.now(), { cache: "no-store" });
    if (!res.ok) throw new Error("Vault file not found (HTTP " + res.status + ").");
    return res.json();
  }
  function setStatus(msg, isError = false) {
    const el = $("lock-status");
    el.textContent = msg;
    el.className = "lock-status" + (isError ? " error" : "");
  }
  function lockVault() {
    sessionStorage.removeItem(SESSION_KEY_ID);
    STATE.payload = null;
    STATE.passphraseInMemory = null;
    $("app-shell").classList.add("hidden");
    $("lock-screen").classList.remove("hidden");
    $("passphrase-input").value = "";
    setStatus("Vault locked.");
  }
  function showApp() {
    $("lock-screen").classList.add("hidden");
    $("app-shell").classList.remove("hidden");
    renderAll();
  }
  function recomputePortfolio() {
    const p = STATE.payload.portfolio;
    const assetMap = {}, taxMap = {}, liqMap = { Liquid: 0, "Tax-Advantaged": 0, Illiquid: 0, "Semi-liquid": 0 };
    let directCrypto = 0, proxyCrypto = 0, jjDirect = 0;
    const cryptoItems = [];
    for (const acc of p.accounts) {
      let accSum = 0;
      for (const h of acc.holdings) {
        const val = Number(h.value) || 0;
        accSum += val;
        assetMap[h.asset_class] = (assetMap[h.asset_class] || 0) + val;
        if (h.crypto_proxy) {
          const isDirect = acc.tax_bucket === "Taxable" && (h.asset_class === "Bitcoin" || h.asset_class === "Other Crypto");
          if (isDirect) directCrypto += val; else proxyCrypto += val;
          cryptoItems.push({ account: acc.name, name: h.name, ticker: h.ticker, kind: isDirect ? "Direct" : "Roth Proxy / ETF", crypto_kind: h.crypto_kind || h.asset_class, value: val });
        }
        if (h.jj_exposure) jjDirect += val;
      }
      acc.current_value = Math.round(accSum * 100) / 100;
      acc.delta_vs_sep = acc.balance_sep_2026 == null ? 0 : Math.round((acc.current_value - (Number(acc.balance_sep_2026) || 0)) * 100) / 100;
      taxMap[acc.tax_bucket] = (taxMap[acc.tax_bucket] || 0) + acc.current_value;
      liqMap[acc.liquidity] = (liqMap[acc.liquidity] || 0) + acc.current_value;
    }
    const vehTotal = (p.vehicles || []).reduce((s, v) => s + (Number(v.estimated_value) || 0), 0);
    const investable = liqMap.Liquid + liqMap["Tax-Advantaged"] + liqMap["Semi-liquid"];
    const reEq = liqMap.Illiquid;
    const nwExVeh = investable + reEq;
    const nwInclVeh = nwExVeh + vehTotal;
    const monthlySpend = (p.owner_profile && p.owner_profile.monthly_expenses && p.owner_profile.monthly_expenses.total) || 12400;
    p.summary.net_worth_ex_vehicles = Math.round(nwExVeh * 100) / 100;
    p.summary.net_worth_incl_vehicles = Math.round(nwInclVeh * 100) / 100;
    p.summary.vehicles_total = Math.round(vehTotal * 100) / 100;
    p.summary.investable_assets = Math.round(investable * 100) / 100;
    p.summary.immediately_liquid = Math.round(liqMap.Liquid * 100) / 100;
    p.summary.tax_advantaged = Math.round(liqMap["Tax-Advantaged"] * 100) / 100;
    p.summary.real_estate_equity = Math.round(reEq * 100) / 100;
    p.summary.semi_liquid = Math.round(liqMap["Semi-liquid"] * 100) / 100;
    p.summary.foreign_accounts_total = Math.round(p.accounts.filter(a => a.foreign).reduce((s, a) => s + a.current_value, 0) * 100) / 100;
    p.summary.cash_runway_months = Math.round(((assetMap.Cash || 0) / monthlySpend) * 10) / 10;
    let usCash = 0;
    p.accounts.forEach(acc => acc.holdings.forEach(h => { if (h.asset_class === "Cash" && !acc.foreign) usCash += Number(h.value) || 0; }));
    p.summary.cash_total = Math.round((assetMap.Cash || 0) * 100) / 100;
    p.summary.cash_us_accessible = Math.round(usCash * 100) / 100;
    p.summary.cash_us_accessible_runway_months = Math.round((usCash / monthlySpend) * 10) / 10;
    p.asset_classes = Object.entries(assetMap).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ asset_class: k, value: Math.round(v * 100) / 100, pct_of_nw_ex_veh: nwExVeh ? Math.round((v / nwExVeh) * 1000) / 10 : 0, pct_of_investable: investable && k !== "Real Estate Equity" ? Math.round((v / investable) * 1000) / 10 : null }));
    p.tax_buckets = Object.entries(taxMap).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ tax_bucket: k, value: Math.round(v * 100) / 100, pct_of_nw_ex_veh: nwExVeh ? Math.round((v / nwExVeh) * 1000) / 10 : 0 }));
    const totalCrypto = directCrypto + proxyCrypto;
    p.concentration.crypto_lookthrough = { direct_crypto: Math.round(directCrypto * 100) / 100, equity_etf_proxies: Math.round(proxyCrypto * 100) / 100, total_lookthrough: Math.round(totalCrypto * 100) / 100, pct_of_investable: investable ? Math.round((totalCrypto / investable) * 1000) / 10 : 0, pct_of_nw_ex_veh: nwExVeh ? Math.round((totalCrypto / nwExVeh) * 1000) / 10 : 0, items: cryptoItems.sort((a, b) => b.value - a.value) };
    p.concentration.jj_exposure.direct_401k_stock = Math.round(jjDirect * 100) / 100;
    p.concentration.jj_exposure.pct_of_investable = investable ? Math.round((jjDirect / investable) * 1000) / 10 : 0;
    if (p.off_balance_sheet && p.off_balance_sheet.unvested_equity && p.off_balance_sheet.unvested_equity.gross_value !== undefined) syncEmployer();
  }
  function renderDonut(items, labelKey, valueKey, centerTop, centerBottom) {
    if (STATE.payload && STATE.payload.portfolio.kids_accounts) updateKids();
    const total = items.reduce((s, x) => s + (Number(x[valueKey]) || 0), 0) || 1;
    const r = 64, c = 2 * Math.PI * r;
    let offset = 0;
    const segs = items.map((it, idx) => {
      const val = Number(it[valueKey]) || 0;
      const dash = (val / total) * c;
      const color = PALETTE[idx % PALETTE.length];
      const seg = '<circle cx="85" cy="85" r="' + r + '" fill="none" stroke="' + color + '" stroke-width="22" stroke-dasharray="' + dash.toFixed(2) + " " + (c - dash).toFixed(2) + '" stroke-dashoffset="' + (-offset).toFixed(2) + '" transform="rotate(-90 85 85)"/>';
      offset += dash;
      return { seg, color, label: it[labelKey], val, pct: ((val / total) * 100).toFixed(1) };
    });
    const svg = '<svg class="donut-svg" viewBox="0 0 170 170" aria-hidden="true"><circle cx="85" cy="85" r="' + r + '" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="22"/>' + segs.map((s) => s.seg).join("") + '<text x="85" y="80" text-anchor="middle" fill="#9aa7c7" font-size="11" font-weight="600">' + esc(centerTop) + '</text><text x="85" y="100" text-anchor="middle" fill="#eef2ff" font-size="15" font-weight="800">' + esc(centerBottom) + "</text></svg>";
    const legend = segs.map((s) => '<div class="legend-row"><div class="legend-left"><span class="dot" style="background:' + s.color + '"></span><span class="legend-name">' + esc(s.label) + '</span></div><div class="legend-right">' + fmtUSD(s.val) + '<span class="legend-pct">' + s.pct + "%</span></div></div>").join("");
    return '<div class="chart-wrap">' + svg + '<div class="legend">' + legend + "</div></div>";
  }
  function renderHeroBase() {
    const p = STATE.payload.portfolio, s = p.summary;
    const nw = STATE.includeVehicles ? s.net_worth_incl_vehicles : s.net_worth_ex_vehicles;
    $("asof-label").textContent = "As of " + (p.generated_at_et || p.as_of);
    $("hero-nw").textContent = fmtUSD(nw);
    if (p.kids_accounts) updateKids();
    $("hero-delta-note").textContent = STATE.includeVehicles ? ("Includes " + fmtUSD(s.vehicles_total) + " in estimated vehicles · Excludes pension & unvested equity") : ("Excludes " + fmtUSD(s.vehicles_total) + " vehicles, pension & unvested equity · Debt: " + fmtUSD(s.total_debt));
    $("kpi-grid").innerHTML = '<div class="kpi"><div class="kpi-label">Investable Assets</div><div class="kpi-val">' + fmtUSD(s.investable_assets) + '</div><div class="kpi-sub">Financial portfolio' + (s.semi_liquid ? ' · incl. ' + fmtUSD(s.semi_liquid) + ' semi-liquid' : '') + '</div></div>' +
      '<div class="kpi"><div class="kpi-label">Immediately Liquid</div><div class="kpi-val">' + fmtUSD(s.immediately_liquid) + '</div><div class="kpi-sub" id="hero-runway">Total cash runway: ' + s.cash_runway_months + ' mo · US-accessible: ' + s.cash_us_accessible_runway_months + ' mo</div></div>' +
      '<div class="kpi"><div class="kpi-label">Tax-Advantaged</div><div class="kpi-val">' + fmtUSD(s.tax_advantaged) + '</div><div class="kpi-sub">Roth, HSA, 529, Ret.</div></div>' +
      '<div class="kpi"><div class="kpi-label">Real Estate Equity</div><div class="kpi-val">' + fmtUSD(s.real_estate_equity) + '</div><div class="kpi-sub">Illiquid · ' + fmtUSD(s.total_debt) + " debt</div></div>";
  }
  function renderHero() { renderHeroBase(); renderPensionHero(); }
  function renderOverview() {
    const p = STATE.payload.portfolio;
    const off = p.off_balance_sheet || {}, pen = off.pension || {}, unv = off.unvested_equity || {};
    const acHtml = renderDonut(p.asset_classes, "asset_class", "value", "Ex-Vehicles", fmtUSD(p.summary.net_worth_ex_vehicles));
    const tbHtml = renderDonut(p.tax_buckets, "tax_bucket", "value", "Tax Buckets", fmtUSD(p.summary.net_worth_ex_vehicles));
    const vehRows = (p.vehicles || []).map((v) => '<tr><td><strong>' + esc(v.name) + '</strong><div class="muted" style="font-size:11px">' + esc(v.source) + '</div></td><td class="num"><strong>' + fmtUSD(v.estimated_value) + "</strong></td></tr>").join("");
    const unvText = Number(unv.estimated_value) > 0 ? ("<strong>" + fmtUSD(unv.estimated_value) + "</strong> (" + (unv.rsu_shares || 0) + " RSUs, " + (unv.option_shares || 0) + " options @ $" + (unv.option_strike || 0) + " strike)") : esc(unv.status || "Quantity unknown — fill in Edit & Export tab");
    $("tab-overview").innerHTML = '<div class="grid-2"><div class="card"><h2>By Asset Class <span class="badge">' + p.asset_classes.length + " classes</span></h2>" + acHtml + '</div><div class="card"><h2>By Tax Bucket <span class="badge">' + p.tax_buckets.length + " buckets</span></h2>" + tbHtml + "</div></div>" +
      '<div class="grid-2"><div class="card"><h2>Off-Balance-Sheet &amp; Future <span class="badge">Excluded from NW</span></h2><div style="margin-bottom:12px"><h3>' + esc(pen.name || "Defined-Benefit Pension") + '</h3><div class="muted"><strong>' + fmtUSD(pen.monthly_benefit_at_55) + "/mo</strong> (" + fmtUSD(pen.annual_benefit_at_55) + "/yr) starting at age " + esc(pen.start_age) + " (" + esc(pen.start_year) + ").<br>" + esc(pen.additional_accrual) + '<br><span style="opacity:.85">' + esc(pen.illustrative_pv_range) + '</span></div></div><div style="padding-top:10px;border-top:1px solid var(--border)"><h3>' + esc(unv.name || "Unvested Equity Comp") + ' <span class="badge badge-med">Vests ' + esc(unv.vesting_date || "Feb 2027") + '</span></h3><div class="muted">' + unvText + "</div></div></div>" +
      '<div class="card"><h2>Depreciating Assets (Vehicles) <span class="badge">Est. ' + fmtUSD(p.summary.vehicles_total) + '</span></h2><p class="muted" style="margin-top:0">Private-party estimates (mileage unknown). Use the top toggle to view Net Worth with or without vehicles.</p><table class="table-mini"><thead><tr><th>Vehicle</th><th class="num">Est. Value</th></tr></thead><tbody>' + vehRows + "</tbody></table></div></div>";
  }
  function foreignAccountsHtml() {
    const p=STATE.payload.portfolio, n=p.foreign_accounts_note;
    const fs=p.accounts.filter(a=>a.foreign);
    if(!n||!fs.length)return '';
    const total=fs.reduce((s,a)=>s+Number(a.current_value||0),0);
    return '<div class="card foreign-accounts"><h2>'+esc(n.title)+' <span class="badge">'+fmtUSD(total)+' incl. in net worth</span></h2>'+
      '<table class="table-mini"><tbody>'+fs.map(a=>'<tr><td>'+esc(a.name)+'</td><td class="num">'+fmtUSD(a.current_value)+'</td></tr>').join('')+'</tbody></table>'+
      '<p class="muted">'+esc(n.text)+'</p><p class="muted" style="font-size:12px">Sources: '+n.sources.map(s=>'<a href="'+esc(s.url)+'" target="_blank" rel="noopener noreferrer" style="color:var(--accent)">'+esc(s.label)+'</a>').join(' · ')+'</p></div>';
  }
  function renderAccounts() {
    const p = STATE.payload.portfolio;
    const cards = p.accounts.slice().sort((a, b) => b.current_value - a.current_value).map((a) => {
      const delta = Number(a.delta_vs_sep) || 0;
      const deltaHtml = a.balance_sep_2026 == null ? '<div class="acc-delta muted">New balance</div>' : Math.abs(delta) >= 1 ? ('<div class="acc-delta ' + (delta >= 0 ? "pos" : "neg") + '">' + (delta >= 0 ? "+" : "") + fmtUSD(delta) + " vs prior</div>") : '';
      const isLive = String(a.source).toLowerCase().includes("live") || String(a.source).toLowerCase().includes("repriced");
      const hRows = a.holdings.map((h) => "<tr><td><strong>" + esc(h.name) + "</strong> " + (h.ticker ? '<span class="badge">' + esc(h.ticker) + "</span>" : "") + "</td><td>" + esc(h.asset_class) + '</td><td class="num">' + (h.live_price ? (h.currency === "INR" ? "$" + Number(h.live_price).toFixed(6) : (h.live_price < 1 ? "$" + Number(h.live_price).toFixed(5) : fmtUSD2(h.live_price))) : "—") + '</td><td class="num"><strong>' + fmtUSD(h.value) + "</strong></td></tr>").join("");
      return '<div class="acc-item" data-acc="' + esc(a.id) + '"><button class="acc-head" type="button"><div><div class="acc-name">' + esc(a.name) + '</div><div class="acc-meta"><span class="badge">' + esc(a.tax_bucket) + '</span><span class="badge">' + esc(a.liquidity) + "</span>" + (a.foreign ? '<span class="badge badge-med">Foreign account</span>' : '') + (isLive ? '<span class="badge badge-live">Live / Repriced</span>' : '<span class="badge">As of ' + esc(a.as_of) + "</span>") + '</div></div><div><div class="acc-val">' + fmtUSD(a.current_value) + "</div>" + deltaHtml + '</div></button><div class="acc-body"><p class="muted" style="margin:10px 0 6px"><strong>Source:</strong> ' + esc(a.source) + "</p>" + (a.notes ? '<p class="muted" style="margin:0 0 8px">' + esc(a.notes) + "</p>" : "") + '<table class="table-mini"><thead><tr><th>Holding</th><th>Asset Class</th><th class="num">Live Px</th><th class="num">Value</th></tr></thead><tbody>' + hRows + "</tbody></table>" + a.holdings.filter(h => h.source_url).map(h => '<p class="muted" style="font-size:12px">' + esc(h.source) + ' · <a href="' + esc(h.source_url) + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent)">' + esc(h.source_label) + '</a></p>').join('') + "</div></div>";
    }).join("");
    $("tab-accounts").innerHTML = '<div class="card"><h2>All Accounts (' + p.accounts.length + ') <span class="badge">Tap to expand holdings</span></h2>' + cards + "</div>" + foreignAccountsHtml();
    $("tab-accounts").querySelectorAll(".acc-head").forEach((btn) => btn.addEventListener("click", () => btn.closest(".acc-item").classList.toggle("open")));
  }
  function renderConcentration() {
    const p = STATE.payload.portfolio, c = p.concentration.crypto_lookthrough, jj = p.concentration.jj_exposure;
    const unv = (p.off_balance_sheet && p.off_balance_sheet.unvested_equity) || {};
    const directPct = c.total_lookthrough ? (c.direct_crypto / c.total_lookthrough) * 100 : 0;
    const proxyPct = 100 - directPct;
    const cRows = c.items.map((x) => "<tr><td><strong>" + esc(x.name) + '</strong> <span class="badge">' + esc(x.ticker) + "</span></td><td>" + esc(x.account) + "</td><td>" + esc(x.kind) + '</td><td class="num"><strong>' + fmtUSD(x.value) + "</strong></td></tr>").join("");
    const gapItems = (p.data_gaps || []).map((g) => '<li style="margin-bottom:6px">' + esc(g) + "</li>").join("");
    $("tab-concentration").innerHTML = '<div class="card"><h2>Look-Through Crypto Exposure <span class="badge badge-high">' + c.pct_of_investable + "% of Investable · " + c.pct_of_nw_ex_veh + '% of NW</span></h2><p class="muted" style="margin-top:0">Combines direct spot holdings with Roth IRA crypto ETF &amp; equity proxies.</p><div class="kpi-grid" style="margin-bottom:10px"><div class="kpi"><div class="kpi-label">Total Look-Through</div><div class="kpi-val">' + fmtUSD(c.total_lookthrough) + '</div></div><div class="kpi"><div class="kpi-label">Direct Spot</div><div class="kpi-val">' + fmtUSD(c.direct_crypto) + '</div></div><div class="kpi"><div class="kpi-label">Roth ETF / Equity Proxies</div><div class="kpi-val">' + fmtUSD(c.equity_etf_proxies) + '</div></div><div class="kpi"><div class="kpi-label">Share of Investable</div><div class="kpi-val">' + c.pct_of_investable + '%</div></div></div><div class="bar-track"><div class="bar-seg" style="width:' + directPct.toFixed(1) + '%;background:#fbbf24"></div><div class="bar-seg" style="width:' + proxyPct.toFixed(1) + '%;background:#c084fc"></div></div><div class="muted" style="font-size:11px;margin-bottom:10px">Gold = Direct Spot (' + directPct.toFixed(0) + "%) · Purple = Roth Proxies (" + proxyPct.toFixed(0) + '%)</div><table class="table-mini"><thead><tr><th>Position</th><th>Account</th><th>Type</th><th class="num">Value</th></tr></thead><tbody>' + cRows + "</tbody></table></div>" +
      '<div class="card" id="legacy-employer-card"><h2>Single-Employer Concentration <span class="badge badge-med">' + jj.pct_of_investable + '% Direct Investable + Human Capital + Pension</span></h2><div class="kpi-grid"><div class="kpi"><div class="kpi-label">401(k) Employer Stock</div><div class="kpi-val">' + fmtUSD(jj.direct_401k_stock) + '</div><div class="kpi-sub">' + jj.pct_of_investable + '% of investable</div></div><div class="kpi"><div class="kpi-label">Unvested Equity</div><div class="kpi-val">' + (Number(unv.estimated_value) > 0 ? fmtUSD(unv.estimated_value) : "TBD") + '</div><div class="kpi-sub">Vests ' + esc(unv.vesting_date || "Feb 2027") + '</div></div><div class="kpi"><div class="kpi-label">Human Capital</div><div class="kpi-val">~100%</div><div class="kpi-sub">' + esc(jj.human_capital) + '</div></div><div class="kpi"><div class="kpi-label">Future Pension</div><div class="kpi-val">Age 55</div><div class="kpi-sub">' + esc(jj.pension_dependency) + "</div></div></div></div>" +
      '' + foreignAccountsHtml() + '<div class="card"><h2>Data Provenance &amp; Known Gaps</h2><ul class="muted" style="padding-left:18px;margin:0">' + gapItems + "</ul></div>";
  }
  function renderAdvisor() {
    const sw = STATE.payload.swarm_report, syn = sw.synthesis, st = sw.run_stats;
    const recsHtml = syn.top_recommendations.map((r) => {
      const pCls = r.priority === "High" ? "badge-high" : r.priority === "Medium" ? "badge-med" : "badge-low";
      return '<div class="rec-card"><div class="rec-head"><div class="rec-title">#' + r.rank + " · " + esc(r.title) + '</div><div style="display:flex;gap:6px;flex-wrap:wrap"><span class="badge ' + pCls + '">' + esc(r.priority) + '</span><span class="badge">' + esc(r.category) + '</span></div></div><p style="margin:6px 0;font-size:13.5px;line-height:1.5"><strong>Action:</strong> ' + esc(r.action) + '</p><p class="muted" style="margin:4px 0"><strong>Why:</strong> ' + esc(r.rationale) + '</p><div class="rec-impact"><strong>Estimated Impact:</strong> ' + esc(r.estimated_dollar_impact) + '</div><div class="rec-advisors"><span><strong>For:</strong> ' + esc((r.supporting_advisors || []).join(", ")) + "</span>" + (r.dissenting_advisors && r.dissenting_advisors.length ? "<span>· <strong>Dissent:</strong> " + esc(r.dissenting_advisors.join(", ")) + "</span>" : "") + "</div></div>";
    }).join("");
    const disHtml = syn.advisor_disagreements.map((d) => '<div class="disagree-card"><h3>' + esc(d.topic) + '</h3><div class="disagree-sides"><div class="side-box"><strong>Camp A:</strong> ' + esc(d.side_a) + '</div><div class="side-box"><strong>Camp B:</strong> ' + esc(d.side_b) + '</div></div><div class="muted"><strong>Practical Tiebreaker:</strong> ' + esc(d.practical_tiebreaker) + "</div></div>").join("");
    const personasHtml = sw.personas.map((a) => {
      const aRecs = a.recommendations.map((r) => '<li style="margin-bottom:6px"><strong>[' + esc(r.priority) + "] " + esc(r.title) + ":</strong> " + esc(r.action) + ' <span class="muted">(' + esc(r.estimated_impact) + ")</span></li>").join("");
      return '<div class="acc-item"><button class="acc-head" type="button"><div><div class="acc-name">' + esc(a.name) + '</div><div class="acc-meta"><span>' + esc(a.headline_verdict) + '</span></div></div><div class="acc-val" style="color:var(--accent)">' + Number(a.score_out_of_10).toFixed(1) + '/10</div></button><div class="acc-body"><p class="muted" style="margin:10px 0 6px"><strong>Strengths:</strong> ' + esc(a.key_strengths.join(" · ")) + '</p><p class="muted" style="margin:0 0 8px"><strong>Risks:</strong> ' + esc(a.key_risks.join(" · ")) + '</p><ul style="padding-left:18px;margin:0 0 8px;font-size:12.5px;line-height:1.45">' + aRecs + '</ul><p class="muted" style="margin:0"><strong>Watchout:</strong> ' + esc(a.contrarian_or_watchout) + "</p></div></div>";
    }).join("");
    $("tab-advisor").innerHTML = '<div class="disclaimer-box">' + esc(sw.disclaimer) + '</div><div class="card"><h2>CIO Swarm Synthesis <span class="badge badge-live">Health Score: ' + Number(syn.overall_health_score).toFixed(1) + ' / 10</span></h2><p style="margin:0 0 10px;font-size:14px;line-height:1.55">' + esc(syn.executive_summary) + '</p><div class="muted" style="font-size:11px">' + st.personas_run + " specialist advisors + synthesizer · Model: " + esc(sw.model) + " · Run cost: $" + Number(st.cost_usd).toFixed(4) + " · Generated: " + esc(sw.generated_at_et) + '</div></div><div class="card"><h2>What To Do Differently (Ranked) <span class="badge">' + syn.top_recommendations.length + " actions</span></h2>" + recsHtml + '</div><div class="card"><h2>Where The Advisors Disagree</h2>' + disHtml + '</div><div class="card"><h2>Individual Advisor Panel (' + sw.personas.length + ') <span class="badge">Tap to expand</span></h2>' + personasHtml + "</div>";
    $("tab-advisor").querySelectorAll(".acc-head").forEach((btn) => btn.addEventListener("click", () => btn.closest(".acc-item").classList.toggle("open")));
  }
  function renderEditor() {
    const p = STATE.payload.portfolio;
    const unv = (p.off_balance_sheet && p.off_balance_sheet.unvested_equity) || {};
    const btcAcc = p.accounts.find((a) => a.id === "bitcoin-spot");
    const btcQty = (btcAcc && btcAcc.holdings && btcAcc.holdings[0] && btcAcc.holdings[0].quantity) || 0;
    const btcPx = (btcAcc && btcAcc.holdings && btcAcc.holdings[0] && btcAcc.holdings[0].live_price) || (p.live_quotes && p.live_quotes["BTC-USD"] && p.live_quotes["BTC-USD"].price) || 0;
    const accRows = p.accounts.filter((a) => a.id !== "bitcoin-spot").map((a) => '<div class="edit-row"><div><div style="font-weight:700;font-size:13px">' + esc(a.name) + '</div><div class="muted" style="font-size:11px">' + esc(a.tax_bucket) + " · current " + fmtUSD(a.current_value) + '</div></div><input type="number" step="100" data-edit-acc="' + esc(a.id) + '" value="' + Math.round(a.current_value) + '"></div>').join("");
    const vehRows = (p.vehicles || []).map((v) => '<div class="edit-row"><div><div style="font-weight:700;font-size:13px">' + esc(v.name) + '</div><div class="muted" style="font-size:11px">Estimated private-party value</div></div><input type="number" step="250" data-edit-veh="' + esc(v.id) + '" value="' + Math.round(v.estimated_value) + '"></div>').join("");
    $("tab-editor").innerHTML = '<div class="card"><h2>Update Balances &amp; Re-Encrypt Vault</h2><p class="muted" style="margin-top:0">Edit any balance, BTC quantity, vehicle estimate, or unvested equity grant. Apply to recalculate live, then export a freshly encrypted <code>vault.enc.json</code>.</p><h3 style="margin-top:14px">Bitcoin Quantity (Live @ ' + fmtUSD2(btcPx) + ')</h3><div class="edit-row"><div><div style="font-weight:700;font-size:13px">BTC Holdings (Exact Qty)</div><div class="muted" style="font-size:11px">Multiplied by live BTC-USD</div></div><input type="number" step="0.01" id="edit-btc-qty" value="' + btcQty + '"></div><h3 style="margin-top:16px">Account Balances ($)</h3>' + accRows + '<h3 style="margin-top:16px">Vehicles ($)</h3>' + vehRows + '<div class="edit-actions"><button type="button" id="apply-edits-btn" class="btn-primary">Apply Changes Locally</button><button type="button" id="export-vault-btn" class="btn-ghost" style="padding:13px 16px;color:var(--accent);border-color:rgba(94,234,212,0.4)">Export Encrypted vault.enc.json</button></div><div id="edit-status" class="lock-status" style="text-align:left"></div></div>';
    addKidsEditor();
    $("apply-edits-btn").addEventListener("click", () => {
      const qty = parseFloat($("edit-btc-qty").value) || 0;
      if (btcAcc && btcAcc.holdings[0] && qty !== Number(btcAcc.holdings[0].quantity)) { btcAcc.holdings[0].quantity = qty; btcAcc.holdings[0].value = Math.round(qty * btcPx * 100) / 100; btcAcc.source = "Updated in-app (" + qty + " BTC @ live " + fmtUSD2(btcPx) + ")"; }
      $("tab-editor").querySelectorAll("[data-edit-acc]").forEach((inp) => {
        const acc = p.accounts.find((a) => a.id === inp.getAttribute("data-edit-acc"));
        if (!acc) return;
        const newVal = Math.max(0, parseFloat(inp.value) || 0);
        if (newVal === Math.round(acc.current_value)) return;
        const oldTotal = acc.holdings.reduce((s, h) => s + (Number(h.value) || 0), 0);
        if (oldTotal > 0) { const ratio = newVal / oldTotal; acc.holdings.forEach((h) => { h.value = Math.round(h.value * ratio * 100) / 100; }); }
        else if (acc.holdings[0]) acc.holdings[0].value = newVal;
        acc.source = "Updated in-app (" + new Date().toLocaleDateString() + ")";
      });
      $("tab-editor").querySelectorAll("[data-edit-veh]").forEach((inp) => {
        const v = (p.vehicles || []).find((x) => x.id === inp.getAttribute("data-edit-veh"));
        if (v) v.estimated_value = Math.max(0, parseFloat(inp.value) || 0);
      });
      applyKidsEdits(); recomputePortfolio(); renderHero(); renderOverview(); renderAccounts(); renderConcentration(); appendKidsCards(); appendPensionOverview(); renderPension();
      $("edit-status").textContent = "Changes applied locally! Click Export Encrypted vault.enc.json to save.";
    });
    $("export-vault-btn").addEventListener("click", async () => {
      const statusEl = $("edit-status");
      let pass = STATE.passphraseInMemory;
      if (!pass) { pass = window.prompt("Enter your vault passphrase to encrypt the exported file:"); if (!pass) return; }
      statusEl.textContent = "Encrypting with AES-256-GCM (PBKDF2 600,000 rounds)...";
      try {
        const encVault = await encryptPayload(STATE.payload, pass, 600000);
        const blob = new Blob([JSON.stringify(encVault, null, 2)], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob); a.download = "vault.enc.json"; a.click(); URL.revokeObjectURL(a.href);
        statusEl.textContent = "Downloaded encrypted vault.enc.json with fresh random salt & IV.";
      } catch (e) { statusEl.textContent = "Encryption failed: " + e.message; }
    });
  }

  function kidsTotal() {
    const p = STATE.payload.portfolio;
    return (p.kids_accounts || []).reduce((s, a) => s + (Number(a.current_value) || 0), 0);
  }
  function kidsRefHtml(a) {
    const r = a.reference_price || {};
    return '<p class="muted" style="font-size:12px">Reference price (estimate): ' + fmtUSD2(r.price) + ' per share, ' + esc(r.as_of || '') + '. <a href="' + esc(r.url || '#') + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent)">' + esc(r.label || 'Source') + '</a>. ' + esc(r.note || '') + '</p>';
  }
  function kidsCardHtml() {
    const p = STATE.payload.portfolio, s = p.summary;
    if (!p.kids_accounts || !p.kids_accounts.length) return '';
    const k = kidsTotal();
    const rows = p.kids_accounts.map((a) => {
      const hs = a.holdings.map((h) => '<tr><td>' + esc(h.name) + '</td><td class="num">' + esc(h.quantity) + '</td><td class="num">' + fmtUSD2(h.price_per_share) + '</td><td class="num">' + fmtUSD2(h.value) + '</td></tr>').join('');
      return '<div style="margin-bottom:12px"><h3>' + esc(a.name) + ' — ' + fmtUSD2(a.current_value) + '</h3><div class="acc-meta"><span class="badge">' + esc(a.tax_bucket) + '</span><span class="badge">' + esc(a.liquidity) + '</span></div>' +
        '<table class="table-mini"><thead><tr><th>Holder</th><th class="num">Shares</th><th class="num">Per share</th><th class="num">Value</th></tr></thead><tbody>' + hs + '</tbody></table>' +
        '<p class="muted" style="font-size:12px">' + esc(a.source) + '</p>' + kidsRefHtml(a) + '<p class="muted" style="font-size:12px">' + esc(a.notes) + '</p></div>';
    }).join('');
    return '<div class="card kids-card"><h2>Kids <span class="badge">Excluded from headline</span></h2>' + rows +
      '<table class="table-mini"><thead><tr><th>Net worth</th><th class="num">Without Kids</th><th class="num">With Kids</th></tr></thead><tbody>' +
      '<tr><td>Excluding vehicles</td><td class="num">' + fmtUSD(s.net_worth_ex_vehicles) + '</td><td class="num">' + fmtUSD(s.net_worth_ex_vehicles + k) + '</td></tr>' +
      '<tr><td>Including vehicles</td><td class="num">' + fmtUSD(s.net_worth_incl_vehicles) + '</td><td class="num">' + fmtUSD(s.net_worth_incl_vehicles + k) + '</td></tr>' +
      '</tbody></table></div>';
  }
  function appendKidsCards() {
    for (const id of ['tab-overview', 'tab-accounts']) $(id).insertAdjacentHTML('beforeend', kidsCardHtml());
  }
  function updateKids() {
    const p = STATE.payload.portfolio;
    for (const a of (p.kids_accounts || [])) {
      a.current_value = Math.round(a.holdings.reduce((s, h) => { h.value = Math.round((Number(h.quantity) || 0) * (Number(h.price_per_share) || 0) * 100) / 100; return s + h.value; }, 0) * 100) / 100;
    }
    const s = p.summary, k = kidsTotal();
    s.kids_custodial_total = Math.round(k * 100) / 100;
    s.net_worth_incl_kids_ex_vehicles = Math.round((s.net_worth_ex_vehicles + k) * 100) / 100;
    s.net_worth_incl_kids_and_vehicles = Math.round((s.net_worth_incl_vehicles + k) * 100) / 100;
  }
  function addKidsEditor() {
    const p = STATE.payload.portfolio;
    const rows = (p.kids_accounts || []).map((a, ai) => '<h3 style="margin-top:16px">' + esc(a.name) + ' (Kids)</h3>' + kidsRefHtml(a) +
      a.holdings.map((h, hi) => '<div class="edit-row"><div style="font-weight:700;font-size:13px">' + esc(h.owner) + ' — shares</div><input type="number" min="0" step="any" data-kid-shares="' + ai + ':' + hi + '" value="' + esc(h.quantity) + '"></div>').join('') +
      '<div class="edit-row"><div style="font-weight:700;font-size:13px">Value per share ($)</div><input type="number" min="0" step="any" data-kid-price="' + ai + '" value="' + esc(a.holdings[0].price_per_share) + '"></div>').join('');
    const actions = $("tab-editor").querySelector('.edit-actions');
    actions.insertAdjacentHTML('beforebegin', rows);
  }
  function applyKidsEdits() {
    const p = STATE.payload.portfolio;
    $("tab-editor").querySelectorAll('[data-kid-price]').forEach((inp) => {
      const ai = Number(inp.getAttribute('data-kid-price'));
      const a = p.kids_accounts[ai];
      const price = Math.max(0, parseFloat(inp.value) || 0);
      let changed = false;
      a.holdings.forEach((h, hi) => {
        const si = $("tab-editor").querySelector('[data-kid-shares="' + ai + ':' + hi + '"]');
        const qty = Math.max(0, parseFloat(si.value) || 0);
        if (qty !== Number(h.quantity) || price !== Number(h.price_per_share)) changed = true;
        h.quantity = qty; h.price_per_share = price;
      });
      if (changed) {
        a.manual_price = true;
        a.source = 'Updated in-app (' + new Date().toLocaleDateString('en-US', {timeZone:'America/New_York'}) + '); estimated value';
      }
    });
    updateKids();
  }


  // Pension estimate. All personal values and assumptions come from the encrypted payload.
  function pensionCalc(c, discountOverride = null) {
    const day = 86400000;
    const D = (s) => { const [y,m,d] = s.split('-').map(Number); return Date.UTC(y,m-1,d); };
    const Y = (a,b) => (b-a)/day/365.25;
    const today = D(c.valuation_date), birthParts = c.birth_date.split('-').map(Number);
    const startAge = parseInt(c.start_age,10);
    const totalMonths = birthParts[0]*12 + birthParts[1]-1 + Math.round(startAge*12);
    const sy = Math.floor(totalMonths/12), sm = totalMonths%12;
    const start = Date.UTC(sy,sm,Math.min(birthParts[2],28));
    const years = Math.max(0,Y(today,start));
    const df = (t) => {
      t=Math.max(0,t);
      let r;
      if(discountOverride!==null) r=Number(discountOverride)/100;
      else if(c.discount_mode==='irs') r=Number(t<=5?c.irs_rates[0]:t<=20?c.irs_rates[1]:c.irs_rates[2])/100;
      else r=Number(c.discount_rate)/100;
      return Math.pow(1+r,-t);
    };
    let annuity=0;
    const n=Math.max(0,(Number(c.life_expectancy)-startAge)*12);
    for(let k=0;k<n-1e-9;k++){
      const frac=Math.min(1,n-k);
      annuity += Number(c.monthly_benefit)*Math.pow(1+Number(c.cola)/100,Math.floor(k/12))*frac*df(years+k/12);
    }
    const eligible=Number(c.base_salary)*(1+(c.include_bonus?Number(c.bonus_pct)/100:0));
    let credits=0,lump=0;
    const schedule=[];
    for(let y=parseInt(c.credit_start_year,10);y<=sy;y++){
      const a=Date.UTC(y,0,1),b=Math.min(Date.UTC(y+1,0,1),start);
      if(b<=a)continue;
      const fraction=Y(a,b)/Y(a,Date.UTC(y+1,0,1));
      const pay=eligible*Math.pow(1+Number(c.pay_growth)/100,Math.max(0,y-Number(c.pay_base_year)));
      const credit=pay*Number(c.credit_pct)/100*fraction;
      const value=credit*Math.pow(1+Number(c.interest_rate)/100,Math.max(0,Y(b,start)));
      credits+=credit;lump+=value;
      schedule.push({year:y,fraction,credit,value_at_retirement:value});
    }
    lump*=1-Number(c.early_reduction||0)/100;
    const creditsPv=lump*df(years);
    return {start_date:new Date(start).toISOString().slice(0,10),years_to_start:years,eligible_pay:eligible,
      annual_credit:eligible*Number(c.credit_pct)/100,annuity_pv:annuity,credits_total:credits,
      credits_lump_sum:lump,credits_pv:creditsPv,total_pv:annuity+creditsPv,
      annuity_value_at_retirement:annuity/df(years),schedule};
  }

  function pensionAccrued(c, discountOverride=null) {
    const day=86400000;
    const D=s=>{const [y,m,d]=s.split('-').map(Number);return Date.UTC(y,m-1,d);};
    const Y=(a,b)=>(b-a)/day/365.25;
    const today=D(c.valuation_date);
    const dateAt=age=>{
      const b=c.birth_date.split('-').map(Number);
      const n=b[0]*12+b[1]-1+Math.round(age*12);
      return Date.UTC(Math.floor(n/12),n%12,Math.min(b[2],28));
    };
    const accrued=(through,future=false)=>{
      const eligible=Number(c.base_salary)*(1+(c.include_bonus?Number(c.bonus_pct)/100:0));
      let total=0,payTotal=0,service=0;
      const sy=new Date(through).getUTCFullYear();
      for(let y=parseInt(c.credit_start_year,10);y<=sy;y++){
        const a=Date.UTC(y,0,1),end=Date.UTC(y+1,0,1),b=Math.min(end,through);
        if(b<=a)continue;
        const fraction=Y(a,b)/Y(a,end);
        const growth=future?Number(c.pay_growth||0)/100:0;
        let pay=eligible*Math.pow(1+growth,Math.max(0,y-Number(c.pay_base_year)))*fraction;
        if(!future&&c.bonus_timing==='paid_during_year'){
          pay=Number(c.base_salary)*fraction+(c.include_bonus?Number(c.base_salary)*Number(c.bonus_pct)/100:0);
        }
        payTotal+=pay;service+=fraction;total+=pay*Number(c.credit_pct)/100;
      }
      return {total,payTotal,service};
    };
    const evaluate=amount=>{
      const options={};
      for(const [key,age] of [['early',parseInt(c.start_age,10)],['full',parseInt(c.full_age,10)]]){
        const dt=dateAt(age),t=Math.max(0,Y(today,dt));
        let rate;
        if(discountOverride!==null)rate=Number(discountOverride)/100;
        else if(c.discount_mode==='irs')rate=Number(t<=5?c.irs_rates[0]:t<=20?c.irs_rates[1]:c.irs_rates[2])/100;
        else rate=Number(c.discount_rate)/100;
        const reduction=Math.min(100,Math.max(0,(parseInt(c.full_age,10)-age)*Number(c.reduction_per_year)));
        const payment=amount*(1-reduction/100);
        options[key]={age,date:new Date(dt).toISOString().slice(0,10),years:t,reduction_pct:reduction,payment,pv:payment*Math.pow(1+rate,-t)};
      }
      const better=options.early.pv>=options.full.pv?'early':'full';
      const choice=c.credit_option||'auto';
      return {options,better,selected:choice==='auto'?better:choice};
    };
    const base=pensionCalc(c,discountOverride);
    const ac=accrued(D(c.accrual_through)+day);
    const vested=Number(c.years_of_service)>=Number(c.vesting_years);
    const amount=vested?ac.total:0;
    const e=evaluate(amount);
    const pr=accrued(dateAt(parseInt(c.start_age,10)),true);
    const pe=evaluate(pr.total);
    return {
      start_date:base.start_date,years_to_start:base.years_to_start,
      annuity_pv:base.annuity_pv,annuity_value_at_retirement:base.annuity_value_at_retirement,
      eligible_pay:ac.payTotal,credits_total:amount,credits_lump_sum:e.options[e.selected].payment,
      credits_pv:e.options[e.selected].pv,total_pv:base.annuity_pv+e.options[e.selected].pv,
      options:e.options,better_option:e.better,selected_option:e.selected,vested,credited_years:ac.service,
      projection:{credits_total:pr.total,options:pe.options,selected_option:pe.selected,
        credits_pv:pe.options[pe.selected].pv,total_pv:base.annuity_pv+pe.options[pe.selected].pv}
    };
  }
  function syncPension() {
    const p=STATE.payload && STATE.payload.portfolio;
    if(!p || !p.pension_model)return null;
    const pm=p.pension_model,c=pm.assumptions;
    pm.result=pensionAccrued(c);
    pm.projection=pm.result.projection;
    delete pm.result.projection;
    pm.sensitivity=[4,5,6].map(r=>{const x=pensionAccrued(c,r);return {discount_rate:r,annuity_pv:x.annuity_pv,credits_pv:x.credits_pv,total_pv:x.total_pv,credits_lump_sum:x.credits_lump_sum,selected_option:x.selected_option};});
    return pm;
  }
  const penLink=(s)=>'<a href="'+esc(s.url)+'" target="_blank" rel="noopener noreferrer" style="color:var(--accent)">'+esc(s.label)+'</a>';
  function renderPensionHero() {
    const old=$('pension-hero');if(old)old.remove();
    const pm=syncPension();if(!pm)return;
    const s=STATE.payload.portfolio.summary;
    const base=STATE.includeVehicles?s.net_worth_incl_vehicles:s.net_worth_ex_vehicles;
    const el=document.createElement('div');
    el.id='pension-hero';el.className='pension-hero';
    el.innerHTML='<div><span class="kpi-label">Accrued pension present value</span><strong>'+fmtUSD(pm.result.total_pv)+'</strong></div>'+
      '<div><span class="kpi-label">Net worth including pension'+(STATE.includeVehicles?' and vehicles':'')+'</span><strong id="nw-with-pension">'+fmtUSD(base+pm.result.total_pv)+'</strong></div>'+
      '<button type="button" class="btn-chip" id="pension-hero-link">View pension</button>';
    $('kpi-grid').insertAdjacentElement('afterend',el);
    $('pension-hero-link').addEventListener('click',()=>document.querySelector('[data-tab="pension"]').click());
  }
  function renderPension() {
    const root=$('tab-pension');
    const pm=syncPension();
    if(!root)return;
    if(!pm){root.innerHTML='<div class="card">No pension estimate available.</div>';return;}
    const c=pm.assumptions;
    const fields=[
      ['monthly_benefit','Monthly annuity at start','$ / month',0,1000000,100],
      ['start_age','Age payments start','years',45,75,1],
      ['discount_rate','Flat discount rate','%',0,30,.01],
      ['life_expectancy','Life expectancy (payments end)','age',45,120,.01],
      ['cola','Annual cost-of-living increase','%',0,15,.1],
      ['base_salary','Base salary','$ / year',0,10000000,1000],
      ['bonus_pct','Annual bonus','% of base',0,500,1],
      ['credit_pct','Annual pension credit','% of eligible pay',0,100,.5],
      ['reduction_per_year','Early reduction of credits','% per year before full age',0,20,.1],
      ['full_age','Age for unreduced credits','years',45,75,1],
      ['years_of_service','Years of service','years',0,80,.1],
      ['pay_growth','Pay growth for reference projection only','%',-10,20,.1],
      ['credit_start_year','First credit year','year',2000,2070,1]
    ];
    const input=(f)=>'<div class="edit-row"><label for="pen-'+f[0]+'" style="font-size:13px">'+esc(f[1])+'<div class="muted" style="font-size:11px">'+esc(f[2])+'</div></label><input id="pen-'+f[0]+'" type="number" inputmode="decimal" data-pen="'+f[0]+'" min="'+f[3]+'" max="'+f[4]+'" step="'+f[5]+'" value="'+esc(c[f[0]])+'"></div>';
    root.innerHTML='<div id="pension-results"></div>'+
      '<div class="card"><h2>Pension assumptions <span class="badge">Editable</span></h2>'+
      '<p class="muted" style="margin-top:0">Changes recalculate immediately. To keep them, use Export Encrypted File below or in Edit &amp; Export.</p>'+
      '<div class="edit-row pen-wide"><label for="pen-discount-mode">Discount method</label><select id="pen-discount-mode" class="pen-select"><option value="flat">Flat discount rate</option><option value="irs">IRS 417(e) segment rates</option></select></div>'+
      input(fields[2])+
      '<div id="pen-irs" style="margin:4px 0 8px">'+[0,1,2].map(i=>'<div class="edit-row"><label for="pen-irs-'+i+'">IRS segment '+(i+1)+' ('+['0–5 years','5–20 years','over 20 years'][i]+'), %</label><input id="pen-irs-'+i+'" type="number" inputmode="decimal" min="0" max="30" step=".01" data-pen-irs="'+i+'" value="'+esc(c.irs_rates[i])+'"></div>').join('')+'</div>'+
      fields.filter((f,i)=>i<5&&i!==2).map(input).join('')+
      '<h3 style="margin-top:18px">Retirement Value credits</h3><div class="edit-row pen-wide"><label for="pen-credit-option">Credit payment used in total</label><select id="pen-credit-option" class="pen-select"><option value="auto">Higher present value (automatic)</option><option value="early">Reduced, at early age</option><option value="full">Unreduced, at full age</option></select></div>'+
      '<div class="edit-row pen-wide"><label for="pen-pay-basis">Eligible pay</label><select id="pen-pay-basis" class="pen-select"><option value="yes">Base salary + bonus</option><option value="no">Base salary only</option></select></div>'+
      fields.slice(5).map(input).join('')+
      '<div id="pen-error" class="lock-status error" style="text-align:left"></div>'+
      '<div class="edit-actions"><button type="button" id="pen-reset" class="btn-ghost pen-btn">Reset pension assumptions</button><button type="button" id="pen-export" class="btn-ghost pen-btn">Export encrypted file</button></div>'+
      '<div id="pen-export-status" class="lock-status" style="text-align:left"></div></div>'+
      '<div class="card"><h2>Sources and notes</h2>'+pm.notes.map(n=>'<p class="muted">'+esc(n.text)+' '+(n.sources||[]).map(penLink).join(' · ')+'</p>').join('')+'</div>';

    $('pen-discount-mode').value=c.discount_mode;
    $('pen-pay-basis').value=c.include_bonus?'yes':'no';
    $('pen-credit-option').value=c.credit_option||'auto';
    const update=()=>{
      let error='';
      const next=JSON.parse(JSON.stringify(c));
      for(const f of fields){
        const el=$('pen-'+f[0]),v=Number(el.value);
        if(el.value.trim()===''||!Number.isFinite(v)||v<f[3]||v>f[4]){error='Check "'+f[1]+'": enter a value from '+f[3]+' to '+f[4]+'.';break;}
        if((f[0]==='start_age'||f[0]==='credit_start_year'||f[0]==='full_age')&&!Number.isInteger(v)){error='Enter a whole number for "'+f[1]+'".';break;}
        next[f[0]]=v;
      }
      if(!error&&next.full_age<next.start_age)error='Full payment age must be at least the early starting age.';
      if(!error&&next.life_expectancy<next.start_age)error='Life expectancy must be at least the starting age.';
      next.discount_mode=$('pen-discount-mode').value;
      next.include_bonus=$('pen-pay-basis').value==='yes';
      next.credit_option=$('pen-credit-option').value;
      for(let i=0;i<3&&!error;i++){
        const el=$('pen-irs-'+i),v=Number(el.value);
        if(el.value.trim()===''||!Number.isFinite(v)||v<0||v>30)error='Enter a segment rate from 0 to 30.';
        else next.irs_rates[i]=v;
      }
      $('pen-error').textContent=error;
      if(error)return;
      pm.assumptions=next;
      renderPensionResults();renderHero();
    };
    root.querySelectorAll('input,select').forEach(el=>el.addEventListener('input',update));
    root.querySelectorAll('select').forEach(el=>el.addEventListener('change',update));
    $('pen-reset').addEventListener('click',()=>{pm.assumptions=JSON.parse(JSON.stringify(pm.defaults));renderPension();renderHero();});
    $('pen-export').addEventListener('click',async()=>{
      if($('pen-error').textContent){$('pen-export-status').textContent='Correct the highlighted assumption before exporting.';return;}
      let pass=STATE.passphraseInMemory;
      if(!pass){pass=window.prompt('Enter your vault passphrase to encrypt the exported file:');if(!pass)return;}
      $('pen-export-status').textContent='Encrypting...';
      try{
        syncPension();
        const v=await encryptPayload(STATE.payload,pass,600000);
        const url=URL.createObjectURL(new Blob([JSON.stringify(v,null,2)],{type:'application/json'}));
        const a=document.createElement('a');a.href=url;a.download='vault.enc.json';a.click();URL.revokeObjectURL(url);
        $('pen-export-status').textContent='Downloaded encrypted vault.enc.json.';
      }catch(e){$('pen-export-status').textContent='Encryption failed: '+e.message;}
    });
    renderPensionResults();
  }

  function renderPensionResults() {
    const pm=syncPension();if(!pm)return;
    const c=pm.assumptions,r=pm.result,s=STATE.payload.portfolio.summary;
    const label=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',year:'numeric',timeZone:'UTC'});
    const chosen=r.options[r.selected_option],better=r.options[r.better_option];
    const oldDetails=$('pension-projection');
    const wasOpen=!!(oldDetails&&oldDetails.open);
    const pr=pm.projection;
    $('pension-results').innerHTML=
      '<div class="card"><h2>'+esc(pm.title)+' <span class="badge">Estimate · pre-tax</span></h2>'+
      '<div class="hero-value" id="pension-total">'+fmtUSD(r.total_pv)+'</div>'+
      '<div class="muted">Present value today of benefits accrued through '+esc(c.accrual_through)+'. No future service or future pay is included. '+(r.vested?'Assumed fully vested with '+esc(c.years_of_service)+' years of service.':'Shown as unvested credits; adjust years of service below.')+'</div>'+
      '<div class="kpi-grid" style="margin-top:14px">'+
      '<div class="kpi"><div class="kpi-label">Legacy lifetime annuity, present value</div><div class="kpi-val" id="pension-annuity">'+fmtUSD(r.annuity_pv)+'</div><div class="kpi-sub">'+fmtUSD(c.monthly_benefit)+'/mo from '+esc(label(r.start_date))+'; no further reduction</div></div>'+
      '<div class="kpi"><div class="kpi-label">Accrued Retirement Value credits</div><div class="kpi-val" id="pension-lump">'+fmtUSD(r.credits_total)+'</div><div class="kpi-sub">'+esc(c.credit_pct)+'% of '+fmtUSD(r.eligible_pay)+' eligible pay since '+esc(c.credit_start_year)+'; no interest</div></div>'+
      '<div class="kpi"><div class="kpi-label">Accrued credits, present value</div><div class="kpi-val" id="pension-credits">'+fmtUSD(r.credits_pv)+'</div><div class="kpi-sub">Using payment at age '+esc(chosen.age)+'</div></div>'+
      '<div class="kpi"><div class="kpi-label">Discount method</div><div class="kpi-val" style="font-size:15px">'+(c.discount_mode==='irs'?'IRS segments':esc(c.discount_rate)+'% flat')+'</div><div class="kpi-sub">Annuity paid through age '+esc(c.life_expectancy)+'</div></div></div></div>'+

      '<div class="card"><h2>Retirement Value payment options</h2><table class="table-mini" id="pension-options"><thead><tr><th>Take credits at</th><th class="num">Lump sum</th><th class="num">Present value</th></tr></thead><tbody>'+
      ['early','full'].map(k=>{const o=r.options[k];return '<tr id="pension-option-'+k+'"><td>Age '+esc(o.age)+'<div class="muted" style="font-size:11px">'+esc(label(o.date))+' · '+(o.reduction_pct?esc(Number(o.reduction_pct.toFixed(2)))+'% reduction':'unreduced')+'</div>'+(k===r.better_option?'<span class="badge badge-live">Higher value</span>':'')+(k===r.selected_option?' <span class="badge">In total</span>':'')+'</td><td class="num">'+fmtUSD(o.payment)+'</td><td class="num"><strong>'+fmtUSD(o.pv)+'</strong></td></tr>';}).join('')+
      '</tbody></table><p class="muted">Taking the credits at age '+esc(better.age)+' has the higher present value under the selected discount rate. Both parts generally start at the same time. '+(pm.termination_note?esc(pm.termination_note):'')+'</p></div>'+

      '<div class="card"><h2>Sensitivity to discount rate</h2><table class="table-mini" id="pension-sensitivity"><thead><tr><th>Rate</th><th class="num">Annuity</th><th class="num">Credits</th><th class="num">Total PV</th></tr></thead><tbody>'+
      pm.sensitivity.map(x=>'<tr><td>'+x.discount_rate+'%</td><td class="num">'+fmtUSD(x.annuity_pv)+'</td><td class="num">'+fmtUSD(x.credits_pv)+'<div class="muted" style="font-size:11px">age '+esc(r.options[x.selected_option].age)+'</div></td><td class="num"><strong>'+fmtUSD(x.total_pv)+'</strong></td></tr>').join('')+
      '</tbody></table></div>'+

      '<div class="card"><h2>Net worth with and without pension</h2><table class="table-mini"><thead><tr><th></th><th class="num">Without pension</th><th class="num">With pension</th></tr></thead><tbody>'+
      '<tr><td>Excluding vehicles</td><td class="num">'+fmtUSD(s.net_worth_ex_vehicles)+'</td><td class="num">'+fmtUSD(s.net_worth_ex_vehicles+r.total_pv)+'</td></tr>'+
      '<tr><td>Including vehicles</td><td class="num">'+fmtUSD(s.net_worth_incl_vehicles)+'</td><td class="num">'+fmtUSD(s.net_worth_incl_vehicles+r.total_pv)+'</td></tr></tbody></table>'+
      '<p class="muted">The headline net worth and allocation charts continue to exclude the pension.</p></div>'+

      '<details class="card" id="pension-projection"'+(wasOpen?' open':'')+'><summary style="cursor:pointer;font-weight:700;font-size:15px">If you stay to '+esc(c.start_age)+' — reference only</summary>'+
      '<p class="muted">Projects additional '+esc(c.credit_pct)+'% credits from '+esc(c.credit_start_year)+' until age '+esc(c.start_age)+', with no interest and '+esc(c.pay_growth)+'% annual pay growth. These future credits are not earned yet and are excluded from all totals above.</p>'+
      '<table class="table-mini"><tbody><tr><td>Projected unreduced credits</td><td class="num">'+fmtUSD(pr.credits_total)+'</td></tr>'+
      '<tr><td>Projected credits, present value (age '+esc(pr.options[pr.selected_option].age)+')</td><td class="num">'+fmtUSD(pr.credits_pv)+'</td></tr>'+
      '<tr><td>Legacy annuity + projected credits, present value</td><td class="num"><strong>'+fmtUSD(pr.total_pv)+'</strong></td></tr></tbody></table></details>';
  }

  function appendPensionOverview() {
    const pm=syncPension();if(!pm)return;
    $('tab-overview').insertAdjacentHTML('beforeend','<div class="card"><h2>Pension present value <span class="badge">Excluded from headline</span></h2><div class="kpi-val">'+fmtUSD(pm.result.total_pv)+'</div><p class="muted">Annuity '+fmtUSD(pm.result.annuity_pv)+' + credits '+fmtUSD(pm.result.credits_pv)+'. Net worth including pension, excluding vehicles: <strong>'+fmtUSD(STATE.payload.portfolio.summary.net_worth_ex_vehicles+pm.result.total_pv)+'</strong>.</p><button type="button" class="btn-chip" id="pension-overview-link">Open pension details</button></div>');
    $('pension-overview-link').addEventListener('click',()=>document.querySelector('[data-tab="pension"]').click());
  }

  function renderAllBase() { renderHero(); renderOverview(); renderAccounts(); renderConcentration(); renderAdvisor(); renderEditor(); renderPension(); }
  function renderAll() { renderAllBase(); appendKidsCards(); appendPensionOverview(); renderPlan55(); }
  function bindUI() {
    $("toggle-vis").addEventListener("click", () => { const inp = $("passphrase-input"); const show = inp.type === "password"; inp.type = show ? "text" : "password"; $("toggle-vis").textContent = show ? "Hide" : "Show"; });
    $("lock-btn").addEventListener("click", lockVault);
    $("veh-excl").addEventListener("click", () => { STATE.includeVehicles = false; $("veh-excl").classList.add("active"); $("veh-incl").classList.remove("active"); renderHero(); });
    $("veh-incl").addEventListener("click", () => { STATE.includeVehicles = true; $("veh-incl").classList.add("active"); $("veh-excl").classList.remove("active"); renderHero(); });
    document.querySelectorAll(".tab").forEach((btn) => btn.addEventListener("click", () => {
      const t = btn.getAttribute("data-tab"); STATE.activeTab = t;
      document.querySelectorAll(".tab").forEach((b) => { b.classList.toggle("active", b === btn); b.setAttribute("aria-selected", b === btn ? "true" : "false"); });
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + t));
    }));
    $("unlock-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pass = $("passphrase-input").value;
      if (!pass) return;
      const btn = $("unlock-btn"); btn.disabled = true;
      setStatus("Deriving AES-256-GCM key (600,000 PBKDF2 rounds)...");
      try {
        const vault = STATE.vaultMeta || (await fetchVault());
        STATE.vaultMeta = vault;
        const key = await deriveAesKey(pass, b64ToBytes(vault.salt_b64), vault.iterations || 600000);
        const payload = await decryptVaultWithKey(vault, key);
        const rawKey = new Uint8Array(await crypto.subtle.exportKey("raw", key));
        sessionStorage.setItem(SESSION_KEY_ID, bytesToB64(rawKey));
        STATE.payload = payload; STATE.passphraseInMemory = pass; setStatus(""); showApp();
      } catch (err) {
        setStatus("Incorrect passphrase or unreadable vault — nothing was unlocked.", true);
      } finally { btn.disabled = false; }
    });
  }
  async function init() {
    bindUI();
    try {
      const vault = await fetchVault(); STATE.vaultMeta = vault;
      const cached = sessionStorage.getItem(SESSION_KEY_ID);
      if (cached) {
        setStatus("Restoring unlocked session...");
        try { const key = await importRawAesKey(cached); STATE.payload = await decryptVaultWithKey(vault, key); setStatus(""); showApp(); }
        catch (_) { sessionStorage.removeItem(SESSION_KEY_ID); setStatus(""); }
      }
    } catch (e) { setStatus("Encrypted vault not available yet.", true); }
  }
  document.addEventListener("DOMContentLoaded", init);

  const ER2=n=>Math.round((Number(n)+Number.EPSILON)*100)/100;
  function equityCalc(p) {
    const u=p.off_balance_sheet && p.off_balance_sheet.unvested_equity;
    if(!u || u.gross_value===undefined)return null;
    const gross=Number(u.gross_value),tax=Number(u.tax_rate)/100,dr=Number(u.discount_rate)/100;
    const today=Date.parse(p.as_of+'T00:00:00Z');
    const tw=u.schedule.reduce((s,x)=>s+Number(x.weight),0);
    let remaining=ER2(gross);
    const rows=u.schedule.map((x,i)=>{
      const g=i===u.schedule.length-1?ER2(remaining):ER2(gross*(tw?Number(x.weight)/tw:0));
      remaining=ER2(remaining-g);
      const net=ER2(g*(1-tax));
      const years=Math.max(0,(Date.parse(x.date+'T00:00:00Z')-today)/86400000/365.25);
      return {date:x.date,weight:tw?Number(x.weight)/tw*100:0,gross:g,tax:ER2(g-net),after_tax:net,
        pv_gross:ER2(g/Math.pow(1+dr,years)),pv_after_tax:ER2(net/Math.pow(1+dr,years))};
    });
    const estimatedTax=ER2(gross*tax);
    return {rows,gross,estimatedTax,afterTax:ER2(gross-estimatedTax),
      pvGross:ER2(rows.reduce((s,x)=>s+x.pv_gross,0)),
      pvAfterTax:ER2(rows.reduce((s,x)=>s+x.pv_after_tax,0))};
  }
  function equityMonth(d,opts) {
    return new Date(d+'T12:00:00Z').toLocaleDateString('en-US',opts||{month:'short',year:'numeric',timeZone:'UTC'});
  }
  function syncEmployer() {
    const p=STATE.payload.portfolio,e=equityCalc(p);
    if(!e)return null;
    const u=p.off_balance_sheet.unvested_equity,s=p.summary,jj=p.concentration.jj_exposure;
    u.estimated_value=e.gross;u.estimated_tax=e.estimatedTax;u.after_tax_value=e.afterTax;
    u.pv_gross=e.pvGross;u.pv_after_tax=e.pvAfterTax;
    let held=0,held401=0;
    p.accounts.forEach(a=>a.holdings.forEach(h=>{
      if(h.jj_exposure){held+=Number(h.value)||0;if(a.id==='jj-roth-401k')held401+=Number(h.value)||0;}
    }));
    const pension=p.pension_model?Number(pensionAccrued(p.pension_model.assumptions).total_pv):0;
    const comp=Number(u.annual_compensation)||0,inv=Number(s.investable_assets);
    const pct=(a,b)=>b?Math.round(a/b*1000)/10:0;
    Object.assign(jj,{
      held_employer_stock:ER2(held),direct_401k_stock:ER2(held401),
      other_held_employer_stock:ER2(held-held401),
      pct_of_investable:pct(held401,inv),
      unvested_gross:e.gross,equity_plus_unvested:ER2(held+e.gross),
      equity_plus_unvested_pct:pct(held+e.gross,inv+e.gross),
      equity_plus_unvested_denominator:ER2(inv+e.gross),
      pension_pv:ER2(pension),annual_compensation:comp,
      total_employer_exposure:ER2(held+e.gross+pension+comp),
      total_employer_denominator:ER2(inv+e.gross+pension+comp),
      total_employer_pct:pct(held+e.gross+pension+comp,inv+e.gross+pension+comp)
    });
    return e;
  }

  const originalHero=renderHero;
  renderHero=function() {
    originalHero();
    const p=STATE.payload.portfolio,e=syncEmployer();
    if(!e)return;
    const s=p.summary,base=STATE.includeVehicles?s.net_worth_incl_vehicles:s.net_worth_ex_vehicles;
    const pen=p.pension_model?p.pension_model.result.total_pv:0;
    const label=document.querySelector('.hero-top .eyebrow');
    if(label)label.textContent=STATE.includeExtended?'Net worth incl. pension + unvested (after-tax)':'Total Net Worth';
    if(STATE.includeExtended){
      $('hero-nw').textContent=fmtUSD(base+pen+e.afterTax);
      $('hero-delta-note').textContent='Includes pension present value and estimated after-tax unvested equity'+(STATE.includeVehicles?' and vehicles':'')+'. Unvested amount is not discounted.';
    }
    const old=$('extended-hero');if(old)old.remove();
    const el=document.createElement('div');
    el.id='extended-hero';el.style.marginTop='10px';
    el.innerHTML='<div class="pension-hero"><div><span class="kpi-label">Net worth incl. pension + unvested (after-tax)'+(STATE.includeVehicles?', with vehicles':'')+'</span><strong id="nw-extended">'+fmtUSD(base+pen+e.afterTax)+'</strong></div>'+
      '<button type="button" class="btn-chip" id="extended-toggle" aria-pressed="'+(STATE.includeExtended?'true':'false')+'">'+(STATE.includeExtended?'Show default net worth':'Show this view at top')+'</button></div>';
    ($('pension-hero')||$('kpi-grid')).insertAdjacentElement('afterend',el);
    $('extended-toggle').addEventListener('click',()=>{STATE.includeExtended=!STATE.includeExtended;renderHero();});
  };

  function equityCardHtml() {
    const p=STATE.payload.portfolio,e=syncEmployer();if(!e)return '';
    const u=p.off_balance_sheet.unvested_equity,s=p.summary;
    const pen=p.pension_model?p.pension_model.result.total_pv:0;
    const opened=!!document.querySelector('#equity-editor[open]');
    const field=(id,label,value,min,max,step,type)=>'<div class="edit-row"><label for="'+id+'" style="font-size:13px">'+esc(label)+'</label><input id="'+id+'" type="'+(type||'number')+'" '+(type==='date'?'':'min="'+min+'" max="'+max+'" step="'+step+'"')+' value="'+esc(value)+'"></div>';
    const row=(label,ex,inc,id)=>'<tr><td>'+label+'</td><td class="num"'+(id?' id="'+id+'"':'')+'>'+fmtUSD(ex)+'</td><td class="num">'+fmtUSD(inc)+'</td></tr>';
    const eqTh=e.rows.map(x=>'<tr><td>'+esc(equityMonth(x.date))+'<div class="muted" style="font-size:11px">'+esc(Number(x.weight.toFixed(1)))+'%</div></td><td class="num">'+fmtUSD(x.gross)+((p.off_balance_sheet.unvested_equity.components||[]).map(c=>'<div class="muted" style="font-size:11px">'+esc(c.name.split(' (')[0])+': '+fmtUSD(x.gross*Number(c.weight))+'</div>').join(''))+'</td><td class="num">'+fmtUSD(x.after_tax)+'</td><td class="num">'+fmtUSD(x.pv_after_tax)+'</td></tr>').join('');
    return '<div class="card" id="unvested-equity"><h2>'+esc(u.name)+' <span class="badge">Excluded from headline</span></h2>'+
      '<div class="kpi-grid">'+
      '<div class="kpi"><div class="kpi-label">Gross value</div><div class="kpi-val" id="unv-gross">'+fmtUSD(e.gross)+'</div></div>'+
      '<div class="kpi"><div class="kpi-label">Estimated after-tax value</div><div class="kpi-val" id="unv-net">'+fmtUSD(e.afterTax)+'</div><div class="kpi-sub">After '+esc(Number(u.tax_rate))+'% estimated tax ('+fmtUSD(e.estimatedTax)+')</div></div>'+
      '<div class="kpi"><div class="kpi-label">Present value, gross</div><div class="kpi-val">'+fmtUSD(e.pvGross)+'</div><div class="kpi-sub">At '+esc(Number(u.discount_rate))+'%</div></div>'+
      '<div class="kpi"><div class="kpi-label">Present value, after-tax</div><div class="kpi-val" id="unv-pv">'+fmtUSD(e.pvAfterTax)+'</div><div class="kpi-sub">At '+esc(Number(u.discount_rate))+'%</div></div></div>'+
      (u.components&&u.components.length?'<h3 style="margin-top:14px">Award breakdown</h3><table class="table-mini" id="unv-components"><thead><tr><th>Award</th><th class="num">Gross</th><th class="num">Tax at vesting</th><th class="num">Tax later</th><th class="num">After-tax</th></tr></thead><tbody>'+
      u.components.map(c=>{const g=ER2(e.gross*Number(c.weight)),tx=ER2(g*Number(u.tax_rate)/100),deferred=c.id==='options';
        return '<tr><td><strong>'+esc(c.name)+'</strong><div class="muted" style="font-size:11px">'+esc(c.timing)+'</div></td><td class="num">'+fmtUSD(g)+'</td><td class="num">'+fmtUSD(deferred?0:tx)+'</td><td class="num">'+fmtUSD(deferred?tx:0)+'</td><td class="num">'+fmtUSD(g-tx)+'</td></tr>';}).join('')+
      '</tbody></table>':'')+
      '<h3 style="margin-top:14px">Vesting schedule <span class="badge badge-med">Assumed · editable</span></h3>'+
      '<table class="table-mini" id="unv-schedule"><thead><tr><th>Vesting</th><th class="num">Gross</th><th class="num">After-tax</th><th class="num">After-tax PV</th></tr></thead><tbody>'+eqTh+'</tbody></table>'+
      '<p class="muted" style="font-size:12px">'+esc(u.tax_note)+'</p><p class="muted" style="font-size:12px">'+esc(u.schedule_note)+' '+esc(u.discount_note)+'</p>'+
      '<p class="muted" style="font-size:12px"><strong>Source:</strong> '+esc(u.source)+'</p>'+
      '<details id="equity-editor"'+(opened?' open':'')+'><summary style="cursor:pointer;font-weight:700">Edit taxes, discount rate and vesting</summary>'+
      field('unv-edit-gross','Gross value ($)',u.gross_value,0,100000000,100)+
      field('unv-edit-tax','Combined tax rate (%)',u.tax_rate,0,100,.01)+
      field('unv-edit-discount','Discount rate (%)',u.discount_rate,0,30,.01)+
      u.schedule.map((x,i)=>field('unv-date-'+i,'Vesting date '+(i+1),x.date,0,0,0,'date')+
        field('unv-weight-'+i,'Vesting share '+(i+1)+' (%)',Number((Number(x.weight)/u.schedule.reduce((a,b)=>a+Number(b.weight),0)*100).toFixed(4)),0,100,.01)).join('')+
      '<div id="unv-error" class="lock-status error" style="text-align:left"></div>'+
      '<div class="edit-actions"><button type="button" class="btn-ghost pen-btn" id="unv-apply">Apply equity changes</button></div><p class="muted" style="font-size:12px">Export an encrypted file from Edit &amp; Export to keep changes.</p></details>'+
      '<h3 style="margin-top:16px">Net worth views</h3><table class="table-mini"><thead><tr><th></th><th class="num">Excl. vehicles</th><th class="num">Incl. vehicles</th></tr></thead><tbody>'+
      row('Default net worth',s.net_worth_ex_vehicles,s.net_worth_incl_vehicles)+
      row('Incl. pension',s.net_worth_ex_vehicles+pen,s.net_worth_incl_vehicles+pen)+
      row('Incl. pension + unvested (after-tax)',s.net_worth_ex_vehicles+pen+e.afterTax,s.net_worth_incl_vehicles+pen+e.afterTax)+
      row('Incl. pension + after-tax unvested PV',s.net_worth_ex_vehicles+pen+e.pvAfterTax,s.net_worth_incl_vehicles+pen+e.pvAfterTax)+
      '</tbody></table></div>';
  }

  const originalOverview=renderOverview;
  renderOverview=function() {
    originalOverview();
    const p=STATE.payload.portfolio;
    if(!equityCalc(p))return;
    const html=equityCardHtml();
    const target=$('unvested-placeholder');
    if(target)target.remove();
    Array.from($('tab-overview').querySelectorAll('h3')).forEach(h=>{
      if(h.firstChild && h.firstChild.textContent===p.off_balance_sheet.unvested_equity.name)h.parentElement.remove();
    });
    const grid=$('tab-overview').querySelector('.grid-2');
    if(grid)grid.insertAdjacentHTML('afterend',html+protectionCardsHtml());else $('tab-overview').insertAdjacentHTML('beforeend',html+protectionCardsHtml());
    const btn=$('unv-apply');
    btn.addEventListener('click',()=>{
      const u=p.off_balance_sheet.unvested_equity,err=$('unv-error');
      const num=(id,min,max)=>{
        const raw=$(id).value.trim(),v=Number(raw);
        if(raw===''||!Number.isFinite(v)||v<min||v>max)throw new Error('Enter a value from '+min+' to '+max+'.');
        return v;
      };
      try{
        const gross=num('unv-edit-gross',0,100000000),tax=num('unv-edit-tax',0,100),dr=num('unv-edit-discount',0,30);
        const schedule=u.schedule.map((x,i)=>{
          const date=$('unv-date-'+i).value;
          if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date+'T00:00:00Z')))throw new Error('Enter a valid vesting date.');
          return {date,weight:num('unv-weight-'+i,0,100)};
        });
        const sum=schedule.reduce((s,x)=>s+x.weight,0);
        if(Math.abs(sum-100)>.01)throw new Error('Vesting shares must add up to 100%.');
        Object.assign(u,{gross_value:gross,tax_rate:tax,discount_rate:dr,schedule});
        $('equity-editor').open=true;
        syncEmployer();
        renderHero();renderOverview();renderConcentration();renderEditor();
        appendKidsCards();appendPensionOverview();
      }catch(ex){err.textContent=ex.message;}
    });
  };

  function protectionCardsHtml() {
    const p=STATE.payload.portfolio,cfg=p.cash_reserve_config;
    if(!cfg)return '';
    let total=0;
    let us=0;
    p.accounts.forEach(a=>a.holdings.forEach(h=>{
      if(h.asset_class==='Cash'){const v=Number(h.value)||0;total+=v;if(!a.foreign)us+=v;}
    }));
    const monthly=(p.owner_profile&&p.owner_profile.monthly_expenses&&p.owner_profile.monthly_expenses.total)||0;
    const measured=cfg.basis==='us_accessible'?us:total;
    const status=measured<monthly*6?'Below minimum':measured<monthly*12?'Minimum met; below ideal':'Fully funded';
    const rows=cfg.targets.map(x=>{
      const pct=x.amount?Math.min(100,measured/x.amount*100):0;
      const color=measured>=x.amount?'#5eead4':'#fbbf24';
      return '<tr><td>'+esc(x.label)+' ('+fmtUSD(x.amount)+')<div style="height:6px;background:rgba(255,255,255,.1);border-radius:4px;margin-top:5px"><div style="height:6px;width:'+pct.toFixed(1)+'%;background:'+color+';border-radius:4px"></div></div></td><td class="num">'+pct.toFixed(1)+'%</td><td class="num">'+(measured>=x.amount?'Funded':fmtUSD(x.amount-measured)+' to go')+'</td></tr>';
    }).join('');
    let out='<div class="card" id="cash-reserve"><h2>'+esc(cfg.title)+' <span class="badge">'+fmtUSD(total)+'</span>'+(monthly?' <span class="badge" id="cash-reserve-status">'+status+'</span>':'')+'</h2>'+
      (monthly?'<div class="kpi-grid"><div class="kpi"><div class="kpi-label">Total cash runway</div><div class="kpi-val" id="cash-total-runway">'+(total/monthly).toFixed(1)+' mo</div><div class="kpi-sub">'+fmtUSD(total)+' total cash</div></div><div class="kpi"><div class="kpi-label">US-accessible cash runway</div><div class="kpi-val" id="cash-us-runway">'+(us/monthly).toFixed(1)+' mo</div><div class="kpi-sub">'+fmtUSD(us)+' US-accessible cash</div></div></div>':'')+
      '<p class="muted">'+(monthly?'Runway is based on '+fmtUSD(monthly)+'/month of spending. ':'')+esc(cfg.note)+'</p><table class="table-mini"><tbody>'+rows+'</tbody></table></div>';
    if(p.insurance){
      const i=p.insurance;
      out+='<div class="card" id="insurance-card"><h2>Insurance &amp; Retirement Contributions</h2><p class="muted"><strong>'+esc(i.group_life_assumption)+'</strong><br>'+esc(i.group_ltd)+'. '+esc(i.notes)+'</p><p class="muted">'+esc(i.recommendation)+'</p>'+
      (p.backdoor_roth?'<p class="muted" id="backdoor-roth"><strong>'+esc(p.backdoor_roth.year)+' Backdoor Roth: '+esc(p.backdoor_roth.status)+'</strong> — '+fmtUSD(p.backdoor_roth.per_spouse)+' for each spouse, '+fmtUSD(p.backdoor_roth.total)+' total. '+esc(p.backdoor_roth.source)+'</p>':'')+'</div>';
    }
    return out;
  }

  function employerCardHtml() {
    const p=STATE.payload.portfolio,e=syncEmployer();if(!e)return '';
    const jj=p.concentration.jj_exposure,u=p.off_balance_sheet.unvested_equity;
    const row=(a,b,id)=>'<tr><td>'+a+'</td><td class="num"'+(id?' id="'+id+'"':'')+'>'+fmtUSD(b)+'</td></tr>';
    return '<div class="card" id="employer-exposure"><h2>Single-Employer Concentration <span class="badge badge-high">'+jj.total_employer_pct+'% of expanded assets</span></h2>'+
      '<div class="kpi-grid"><div class="kpi"><div class="kpi-label">Employer stock + unvested equity</div><div class="kpi-val" id="employer-equity">'+fmtUSD(jj.equity_plus_unvested)+'</div><div class="kpi-sub" id="employer-equity-pct">'+jj.equity_plus_unvested_pct+'% of investable assets plus unvested equity</div></div>'+
      '<div class="kpi"><div class="kpi-label">Total employer exposure</div><div class="kpi-val" id="employer-total">'+fmtUSD(jj.total_employer_exposure)+'</div><div class="kpi-sub">Includes pension present value and annual compensation</div></div></div>'+
      '<table class="table-mini" style="margin-top:12px"><tbody>'+
      row('Stock held in retirement account',jj.direct_401k_stock)+
      (jj.other_held_employer_stock?row('Employer stock held elsewhere',jj.other_held_employer_stock):'')+
      row('Unvested equity, full gross value',e.gross)+
      row('Pension present value',jj.pension_pv)+
      row('Annual compensation <div class="muted" style="font-size:11px">'+esc(jj.human_capital)+'</div>',jj.annual_compensation)+
      '<tr><td><strong>Total</strong></td><td class="num"><strong>'+fmtUSD(jj.total_employer_exposure)+'</strong></td></tr></tbody></table>'+
      '<p class="muted" style="font-size:12px">Total employer exposure is '+jj.total_employer_pct+'% of '+fmtUSD(jj.total_employer_denominator)+'. '+esc(jj.definition)+' Source: '+esc(u.source)+'.</p></div>';
  }
  const originalConcentration=renderConcentration;
  renderConcentration=function() {
    originalConcentration();
    const html=employerCardHtml();if(!html)return;
    const old=$('legacy-employer-card');
    if(old)old.outerHTML=html;
  };

  const originalAccounts=renderAccounts;
  renderAccounts=function() {
    originalAccounts();
    const p=STATE.payload.portfolio;
    // Account identifiers are displayed only with their final four digits.
    p.accounts.forEach(a=>{
      const card=Array.from($('tab-accounts').querySelectorAll('[data-acc]')).find(el=>el.getAttribute('data-acc')===a.id);
      if(!card)return;
      const meta=card.querySelector('.acc-meta');
      if(meta&&a.account_last4)meta.insertAdjacentHTML('beforeend','<span class="badge">…'+esc(String(a.account_last4).slice(-4))+'</span>');
    });
  };

  const originalEditor=renderEditor;
  renderEditor=function() {
    originalEditor();
    const p=STATE.payload.portfolio;
    p.accounts.filter(a=>a.editable_allocation).forEach(a=>{
  const ALLOCATION_CLASSES=Array.from(new Set([
    ...STATE.payload.portfolio.accounts.flatMap(a=>a.holdings.map(h=>h.asset_class)),
    'US Large Cap','Small/Mid/EM','Single Stocks','Bonds','Cash','Bitcoin','Other Crypto'
  ].filter(c=>c!=='Real Estate Equity'&&c!=='Unclassified retirement assets')));
      const total=Number(a.current_value)||0;
      const values={};
      a.holdings.forEach(h=>values[h.asset_class]=(values[h.asset_class]||0)+(Number(h.value)||0));
      const el=document.createElement('div');el.className='card allocation-editor';
      el.innerHTML='<h2>'+esc(a.name)+' allocation</h2><p class="muted">Allocate the current balance of '+fmtUSD2(total)+'. Percentages must add up to 100%. Apply any balance change first.</p>'+
        ALLOCATION_CLASSES.map((c,i)=>'<div class="edit-row"><label for="alloc-'+i+'" style="font-size:13px">'+esc(c)+' (%)</label><input type="number" min="0" max="100" step="0.01" id="alloc-'+i+'" data-alloc="'+esc(c)+'" value="'+Number((total?(values[c]||0)/total*100:(i===0?100:0)).toFixed(4))+'"></div>').join('')+
        '<div class="alloc-error lock-status error" style="text-align:left"></div><div class="edit-actions"><button type="button" class="btn-ghost pen-btn" id="alloc-apply">Apply allocation</button></div><p class="muted" style="font-size:12px">Export an encrypted file below to keep changes.</p>';
      $('tab-editor').appendChild(el);
      el.querySelector('#alloc-apply').addEventListener('click',()=>{
        const entries=Array.from(el.querySelectorAll('[data-alloc]')).map(inp=>({c:inp.getAttribute('data-alloc'),raw:inp.value.trim(),v:Number(inp.value)}));
        const er=el.querySelector('.alloc-error');
        if(entries.some(x=>x.raw===''||!Number.isFinite(x.v)||x.v<0||x.v>100)){er.textContent='Enter percentages from 0 to 100.';return;}
        const sum=entries.reduce((s,x)=>s+x.v,0);
        if(Math.abs(sum-100)>.01){er.textContent='Allocation must add up to 100%. Current total: '+Number(sum.toFixed(2))+'%.';return;}
        const positive=entries.filter(x=>x.v>0),balance=Number(a.current_value)||0;
        let remaining=ER2(balance);
        a.holdings=positive.map((x,i)=>{
          const v=i===positive.length-1?ER2(remaining):ER2(balance*x.v/sum);
          remaining=ER2(remaining-v);
          const crypto=x.c==='Bitcoin'||x.c==='Other Crypto';
          return {name:x.c,ticker:'',asset_class:x.c,value:v,
            crypto_proxy:crypto,...(crypto?{crypto_kind:x.c}:{}),jj_exposure:p.accounts.flatMap(z=>z.holdings).some(h=>h.jj_exposure&&h.asset_class===x.c),
            source:'Allocation entered in app'};
        });
        a.allocation_updated=new Date().toLocaleDateString('en-CA');
        a.notes='Allocation entered in app. Cost basis remains unknown.';
        recomputePortfolio();renderAll();
      });
    });
    const u=p.off_balance_sheet&&p.off_balance_sheet.unvested_equity;
    if(u&&u.gross_value!==undefined){
      $('tab-editor').firstElementChild.insertAdjacentHTML('beforeend','<p class="muted">Edit unvested equity taxes and vesting in the Overview section.</p>');
    }
  };


  const originalPensionResults=renderPensionResults;
  renderPensionResults=function() {
    originalPensionResults();
    renderConcentration();
  };


  function locationScenariosHtml(p55) {
    const loc = p55 && p55.location_scenarios;
    if (!loc) return '';
    const scenarios = loc.scenarios || [];
    const money = n => fmtUSD(n);
    const pct = n => Number(n).toFixed(1) + '%';
    let lastGroup = null;
    const cell = (label, value) => '<td><span class="loc-mobile-label">' + label + '</span>' + value + '</td>';
    const rows = scenarios.map(s => {
      let group = '';
      if (s.group && s.group !== lastGroup) {
        group = '<tr class="loc-group"><td colspan="6"><strong>' + esc(s.group) + '</strong></td></tr>';
        lastGroup = s.group;
      }
      return group + '<tr class="loc-row" data-location="' + esc(s.id) + '">' +
        '<td class="loc-name"><strong>' + esc(s.name) + '</strong></td>' +
        cell('Success at 55 / 56 / 57', '<strong>' + pct(s.success['55']) + '</strong> / ' + pct(s.success['56']) + ' / ' + pct(s.success['57'])) +
        cell('Projected at 55', money(s.projected_at_55)) +
        cell('Required (90%)', money(s.required_at_55)) +
        cell('Annual spending', money((loc.spending[s.id] || {}).annual_total)) +
        cell('Readiness', '<span class="badge">' + esc(s.label) + '</span>') +
        '</tr>';
    }).join('');
    const table = '<div style="overflow-x:auto"><table class="table-mini loc-table" id="p55-locations"><thead><tr>' +
      '<th>Scenario</th><th>Success at 55 / 56 / 57</th><th>Projected at 55</th><th>Required at 55 (90%)</th><th>Annual spending, 55-65</th><th>Readiness</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    const list = arr => '<ul class="muted" style="padding-left:18px;margin:4px 0 0">' + (arr || []).map(x => '<li style="margin-bottom:6px;line-height:1.45">' + esc(x) + '</li>').join('') + '</ul>';
    const links = arr => (arr || []).map(s => '<a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent)">' + esc(s.label) + '</a>').join(' · ');
    const verdicts = (loc.verdicts || []).length ? '<div style="margin-top:14px"><h3>Verdicts</h3>' + list(loc.verdicts) + '</div>' : '';
    const details = scenarios.map(s => {
      const sp = loc.spending[s.id] || {};
      const ot = (loc.one_time[s.id] || []).map(x => '<tr><td>' + esc(x[0]) + '</td><td class="num">' + money(x[1]) + '</td></tr>').join('');
      const items = (sp.items || []).map(x => '<tr><td>' + esc(x[0]) + '</td><td class="num">' + money(x[1]) + '</td></tr>').join('');
      const d = (loc.details || {})[s.id] || {};
      return '<details class="card loc-detail"><summary style="cursor:pointer;font-weight:700">' + esc(s.name) + ' <span class="badge">' + esc(s.label) + '</span></summary>' +
        '<p class="muted" style="font-size:12px">Projected minus required portfolio at 55: ' + money(s.gap) + '. Median portfolio at 95: ' + money(s.median_at_95) + '.</p>' +
        '<h3 style="margin-top:12px">Annual spending, today\'s dollars</h3><table class="table-mini"><tbody>' + items + '<tr><td><strong>Total</strong></td><td class="num"><strong>' + money(sp.annual_total) + '</strong></td></tr></tbody></table>' +
        (sp.note ? '<p class="muted" style="font-size:12px">' + esc(sp.note) + '</p>' : '') +
        '<h3>One-time costs and proceeds</h3><table class="table-mini"><tbody>' + ot + '</tbody></table>' +
        (d.one_time_note ? '<p class="muted" style="font-size:12px">' + esc(d.one_time_note) + '</p>' : '') +
        '<h3>Biggest drivers</h3>' + list(d.drivers) +
        '<h3>Key risks</h3>' + list(d.risks) +
        ((d.sources || []).length ? '<p class="muted" style="font-size:12px"><strong>Sources:</strong> ' + links(d.sources) + '</p>' : '') +
        '</details>';
    }).join('');
    const flags = '<div class="card"><h2>Tax and legal flags</h2><ul class="muted" style="padding-left:18px">' + (loc.tax_flags || []).map(x => '<li style="margin-bottom:6px;line-height:1.45">' + esc(x) + '</li>').join('') + '</ul></div>';
    const assumptions = '<div class="card"><h2>Location assumptions</h2><ul class="muted" style="padding-left:18px">' + (loc.assumptions || []).map(x => '<li style="margin-bottom:6px;line-height:1.45">' + esc(x) + '</li>').join('') + '</ul><h3>Open questions</h3><ul class="muted" style="padding-left:18px">' + (loc.open_questions || []).map(x => '<li style="margin-bottom:6px">' + esc(x) + '</li>').join('') + '</ul><p class="muted" style="font-size:12px"><strong>Sources:</strong> ' + links(loc.sources) + '</p></div>';
    return '<div class="card" id="where-to-retire"><h2>' + esc(loc.title) + '</h2><p class="muted">' + esc(loc.intro) + '</p>' + table + verdicts + '</div>' + details + flags + assumptions;
  }

  function housingScenariosHtml(p55) {
    const h = p55.numbers && p55.numbers.housing_scenarios;
    if (!h) return '';
    const exact = n => '$' + Number(n).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
    const pct = n => Number(n).toFixed(1) + '%';
    const cell = (label, value) => '<td><span class="loc-mobile-label">' + label + '</span>' + value + '</td>';
    const r = h.refi.options;
    const monthly = {
      carry: [h.carry.monthly, 'through ' + h.carry.end],
      refi: [r[0].monthly, 'from ' + h.refi.date],
      downsize: [h.downsize.new_monthly_payment, 'on new loan, today\'s $'],
      combo: [h.combo.new_monthly_payment, 'on new loan after downsizing, today\'s $'],
      downsize_cash: h.downsize_cash.new_mortgage > 0 ? [h.downsize_cash.new_monthly_payment, "small funding gap; modeled new loan, today's dollars"] : [0, "no mortgage after downsizing"]
    };
    const rows = Object.keys(h.scenarios).map(k => {
      const s = h.scenarios[k], v = s.runs;
      const freed = h.downsize_by_age[k] ? h.downsize_by_age[k]['55'].freed_equity : null;
      const pay = monthly[k] || [0, ''];
      return '<tr data-housing="' + esc(k) + '"><td><strong>' + esc(k === 'downsize_cash' && h.downsize_cash.new_mortgage > 0 ? s.name.replace(', all cash', ', mostly cash') : s.name) + '</strong></td>' +
        cell('Success at 55 / 56 / 57', '<strong>' + pct(v['55'].success_rate_pct) + '</strong> / ' + pct(v['56'].success_rate_pct) + ' / ' + pct(v['57'].success_rate_pct)) +
        cell('Projected at 55', fmtUSD(v['55'].median_at_retire)) +
        cell('Required at 55', fmtUSD(s.required_at_55)) +
        cell('Monthly P&I', exact(pay[0]) + '<div class="muted" style="font-size:11px">' + esc(pay[1]) + '</div>') +
        cell('Freed at retirement', freed === null ? 'Home kept' : fmtUSD(freed)) + '</tr>';
    }).join('');
    const refs = r.map(o => '<tr><td><strong>' + esc(o.term) + '</strong> at ' + Number(o.rate_pct).toFixed(3) + '%</td>' +
      cell('Monthly P&I', exact(o.monthly)) +
      cell('Interest saved', fmtUSD(o.interest_saved)) +
      cell('Break-even', o.break_even_months == null ? 'No monthly savings' : Number(o.break_even_months).toFixed(1) + ' months') +
      cell('Ends', esc(o.end)) + '</tr>').join('');
    return '<div class="card" id="p55-housing"><h2>Housing Scenarios <span class="badge">Refi watch: act if 30-yr &lt; 4%</span></h2>' +
      '<p class="muted">The baseline carries the current mortgage with no extra principal. Success rates use 10,000 paths. Portfolio and home-sale figures are in today\'s dollars.</p>' +
      '<div style="overflow-x:auto"><table class="table-mini loc-table"><thead><tr><th>Scenario</th><th>Success at 55 / 56 / 57</th><th>Projected at 55</th><th>Required at 55 (90%)</th><th>Monthly P&amp;I</th><th>Freed at retirement</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<h3 style="margin-top:14px">Illustrative refinance: ' + esc(h.refi.date) + '</h3><p class="muted">Balance ' + fmtUSD(h.refi.balance) + '; closing costs ' + fmtUSD(h.refi.closing_costs) + ' (' + Number(h.refi.closing_pct) + '%). Interest saved is nominal, before closing costs.</p>' +
      '<div style="overflow-x:auto"><table class="table-mini loc-table"><thead><tr><th>Term</th><th>Monthly P&amp;I</th><th>Interest saved</th><th>Break-even</th><th>Ends</th></tr></thead><tbody>' + refs + '</tbody></table></div></div>';
  }

  function renderPlan55() {
    const root = $("tab-plan55");
    const p55 = STATE.payload && STATE.payload.plan_to_55;
    if (!root) return;
    if (!p55) { root.innerHTML = '<div class="card">No retirement plan loaded.</div>'; return; }
    const ed = p55.editable_defaults || {};
    const nums = p55.numbers || {}, mc = nums.monte_carlo || {}, tgt = nums.targets_at_55 || {}, m = nums.mortgage || {}, col = nums.college || {};
    const travelVal = Number(p55._travel ?? ed.extra_travel_real ?? 20000);
    const hcVal = Number(p55._hc ?? ed.retiree_medical_real ?? 12000);
    const dTravel = travelVal - Number(ed.extra_travel_real || 20000);
    const dHc = hcVal - Number(ed.retiree_medical_real || 12000);
    const adjReqPool = Math.max(0, Number(ed.base_required_pool_90 || 0) + dTravel * 15.5 + dHc * 8.5);
    const projPool = Number(ed.projected_pool_55 || 0);
    const surplus = projPool - adjReqPool;
    const adjSuccess = Math.max(5, Math.min(99.5, Number(ed.base_success_55 || 0) - (dTravel / 10000) * 2.4 - (dHc / 10000) * 1.4));
    const mcRows = [
      ["Retire at 55 (Carry mortgage, baseline)", mc.retire_55_carry],
      ["Retire at 56 (Carry mortgage, baseline)", mc.retire_56_carry],
      ["Retire at 57 (Carry mortgage, baseline)", mc.retire_57_carry],
      ["Retire at 50 (Base)", mc.retire_50_base],
      ["Retire at 50 (Stretch)", mc.retire_50_stretch],
      ["-30% Crash at 54 (Protected)", mc.crash_30_protected],
      ["-30% Crash at 54 (Unprotected)", mc.crash_30_unprotected],
      ["Inflation 2.5% (Age 55 Baseline)", mc.inflation_2_5],
      ["Inflation 3.0% (Age 55 Baseline)", mc.inflation_3_0],
    ].filter(x => x[1]).map(([label, r]) =>
      '<tr><td>' + esc(label) + '</td><td class="num"><strong>' + Number(r.success_rate_pct).toFixed(1) + '%</strong></td><td class="num">' + fmtUSD(r.median_at_retire) + '</td><td class="num">' + fmtUSD(r.median_at_95) + '</td></tr>'
    ).join("");
    const btcRows = (nums.btc_scenarios || []).map(b =>
      '<tr><td>' + esc(b.scenario) + '</td><td class="num">' + fmtUSD(b.p10_at_55) + '</td><td class="num"><strong>' + fmtUSD(b.median_at_55) + '</strong></td><td class="num">' + fmtUSD(b.p90_at_55) + '</td></tr>'
    ).join("");
    const colRows = (col.kids || []).map(k =>
      '<tr><td><strong>' + esc(k.name) + '</strong><div class="muted" style="font-size:11px">Starts ' + esc(k.start_year) + ' · Now ' + fmtUSD(k.current_529) + '</div></td><td class="num">' + fmtUSD(k.gap_no_bright_futures) + '<div class="muted" style="font-size:11px">' + fmtUSD(k.monthly_no_bright_futures) + '/mo</div></td><td class="num">' + fmtUSD(k.gap_with_fas_100) + '<div class="muted" style="font-size:11px">' + fmtUSD(k.monthly_with_fas_100) + '/mo</div></td></tr>'
    ).join("");
    const bulletsHtml = (p55.summary_10_bullets || []).map(b => '<li style="margin-bottom:8px;line-height:1.5">' + esc(b) + '</li>').join("");
    const secHtml = (p55.sections || []).map((sec, idx) =>
      '<details class="card"' + (idx < 3 ? ' open' : '') + '><summary style="cursor:pointer;font-weight:700;font-size:15px">' + esc(sec.title) + ' <span class="badge">' + esc(sec.badge || '') + '</span></summary><ul class="muted" style="padding-left:18px;margin:10px 0 0">' + (sec.bullets || []).map(x => '<li style="margin-bottom:7px;line-height:1.5">' + esc(x) + '</li>').join("") + '</ul></details>'
    ).join("");
    const roadHtml = (p55.roadmap || []).map(ph =>
      '<div style="margin-bottom:14px"><h3>' + esc(ph.phase) + '</h3><ul class="muted" style="padding-left:18px;margin:4px 0 0">' + (ph.items || []).map(i => '<li style="margin-bottom:6px;line-height:1.45">' + esc(i) + '</li>').join("") + '</ul></div>'
    ).join("");
    const riskHtml = (p55.risks_and_triggers || []).map(rk =>
      '<tr><td><strong>' + esc(rk.risk) + '</strong><div class="muted" style="font-size:11px">Trigger: ' + esc(rk.trigger) + '</div></td><td>' + esc(rk.action) + '</td></tr>'
    ).join("");
    const crit = p55.critique || {};
    const critHtml = (crit.key_incorporations || []).map(x => '<li style="margin-bottom:6px">' + esc(x) + '</li>').join("");
    const qHtml = (p55.open_questions || []).map(x => '<li style="margin-bottom:6px">' + esc(x) + '</li>').join("");
    const srcHtml = (p55.sources || []).map(s => '<a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent)">' + esc(s.label) + '</a>').join(" · ");
    root.innerHTML =
      '<div class="disclaimer-box">' + esc(p55.disclaimer || '') + '</div>' +
      '<div class="card"><h2>' + esc(p55.title || 'Plan to 55') + ' <span class="badge badge-live">' + adjSuccess.toFixed(1) + '% Success @ 55</span></h2>' +
      '<div class="kpi-grid">' +
      '<div class="kpi"><div class="kpi-label">Required Portfolio @ 55 (90%)</div><div class="kpi-val" id="p55-req">' + fmtUSD(adjReqPool) + '</div><div class="kpi-sub">Ex-core crypto &amp; 529s (today\x27s $)</div></div>' +
      '<div class="kpi"><div class="kpi-label">Projected Median @ 55</div><div class="kpi-val" id="p55-proj">' + fmtUSD(projPool) + '</div><div class="kpi-sub" id="p55-surplus">' + (surplus >= 0 ? '+' : '') + fmtUSD(surplus) + ' vs 90% target</div></div>' +
      '<div class="kpi"><div class="kpi-label">Total NW @ 55 (Ex-Crypto)</div><div class="kpi-val">' + fmtUSD(projPool + Number(ed.home_equity_55 || 0)) + '</div><div class="kpi-sub">Incl. home equity after mortgage</div></div>' +
      '<div class="kpi"><div class="kpi-label">10,000-Path Success @ 55</div><div class="kpi-val" id="p55-prob">' + adjSuccess.toFixed(1) + '%</div><div class="kpi-sub">Planning horizon: age 95</div></div></div>' +
      '<div style="margin-top:14px;padding-top:10px;border-top:1px solid var(--border)"><h3>Interactive Assumptions (Today\x27s $)</h3>' +
      '<div class="edit-row"><label for="p55-travel" style="font-size:13px">Extra travel budget, ages 55–75 ($/yr)</label><input id="p55-travel" type="number" min="0" max="150000" step="1000" value="' + travelVal + '"></div>' +
      '<div class="edit-row"><label for="p55-hc" style="font-size:13px">Retiree medical premium, ages 55–65 ($/yr)</label><input id="p55-hc" type="number" min="0" max="60000" step="500" value="' + hcVal + '"></div></div></div>' +
      housingScenariosHtml(p55) +
      '<div class="card"><h2>The Plan in 10 Bullets</h2><ol style="padding-left:20px;margin:0;font-size:13.5px">' + bulletsHtml + '</ol></div>' +
      '<div class="card"><h2>Monte Carlo Simulation (10,000 Paths, Real $)</h2><table class="table-mini" id="p55-mc"><thead><tr><th>Scenario</th><th class="num">Success</th><th class="num">Med @ Ret</th><th class="num">Med @ 95</th></tr></thead><tbody>' + mcRows + '</tbody></table>' +
      '<h3 style="margin-top:16px">Core Crypto Upside Scenarios (Untouchable in Base Plan)</h3><table class="table-mini"><thead><tr><th>Scenario (65% Vol)</th><th class="num">10th %ile</th><th class="num">Median @ 55</th><th class="num">90th %ile</th></tr></thead><tbody>' + btcRows + '</tbody></table></div>' +
      '<div class="card"><h2>College Funding Summary</h2><table class="table-mini" id="p55-college"><thead><tr><th>Child</th><th class="num">Gap (No Merit)</th><th class="num">Gap (100% Tuition)</th></tr></thead><tbody>' + colRows + '</tbody></table></div>' +
      secHtml +
      '<div class="card"><h2>Action Roadmap</h2>' + roadHtml + '</div>' +
      '<div class="card"><h2>Key Risks &amp; Review Triggers</h2><table class="table-mini"><thead><tr><th>Risk &amp; Trigger</th><th>Action</th></tr></thead><tbody>' + riskHtml + '</tbody></table></div>' +
      '<div class="card"><h2>Advisor Critique Incorporations <span class="badge">Swarm cost $' + Number(crit.cost_usd || 0).toFixed(4) + '</span></h2><ul class="muted" style="padding-left:18px;margin:0">' + critHtml + '</ul><h3 style="margin-top:14px">Open Questions to Confirm</h3><ul class="muted" style="padding-left:18px;margin:4px 0 0">' + qHtml + '</ul><p class="muted" style="font-size:12px;margin-top:12px"><strong>Sources:</strong> ' + srcHtml + '</p></div>';
    root.insertAdjacentHTML('beforeend', locationScenariosHtml(p55));
    const onEdit = () => {
      const tv = Number($("p55-travel").value), hv = Number($("p55-hc").value);
      if (!Number.isFinite(tv) || tv < 0 || !Number.isFinite(hv) || hv < 0) return;
      p55._travel = tv; p55._hc = hv;
      renderPlan55();
    };
    $("p55-travel").addEventListener("change", onEdit);
    $("p55-hc").addEventListener("change", onEdit);
  }
  function nwHistoryHtml() {
    const rows = ((STATE.payload && STATE.payload.nw_history) || []).slice().sort((a,b) => String(a.date).localeCompare(String(b.date)));
    if (!rows.length) return "";
    const series = [
      {key:"net_worth_ex_vehicles", label:"Excluding vehicles", color:"#5eead4"},
      {key:"net_worth_incl_vehicles", label:"Including vehicles", color:"#60a5fa"},
      {key:"net_worth_incl_pension", label:"Including pension PV (excl. vehicles)", color:"#fbbf24"}
    ];
    const valid = v => v !== null && v !== undefined && Number.isFinite(Number(v));
    const dateLabel = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", {month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
    const shortDate = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", {month:"short",day:"numeric",timeZone:"UTC"});
    const vals = [];
    rows.forEach(r => series.forEach(s => { if (valid(r[s.key])) vals.push(Number(r[s.key])); }));
    let lo = Math.min(...vals), hi = Math.max(...vals);
    const pad = Math.max((hi-lo)*0.12, Math.abs(hi)*0.01, 1);
    lo -= pad; hi += pad;
    const W=720,H=260,L=94,R=24,T=16,B=38;
    const t0=Date.parse(rows[0].date), t1=Date.parse(rows[rows.length-1].date);
    const X = r => rows.length===1 || t1===t0 ? (L+W-R)/2 : L+(Date.parse(r.date)-t0)/(t1-t0)*(W-L-R);
    const Y = v => T+(hi-Number(v))/(hi-lo)*(H-T-B);
    const compact = v => "$"+(v/1e6).toFixed(2)+"M";
    let svg="";
    if (vals.length) {
      for(let i=0;i<=4;i++){
        const v=lo+(hi-lo)*i/4, y=Y(v).toFixed(1);
        svg += '<line x1="'+L+'" x2="'+(W-R)+'" y1="'+y+'" y2="'+y+'" stroke="rgba(255,255,255,.12)"/><text x="'+(L-10)+'" y="'+y+'" dy="4" text-anchor="end">'+compact(v)+'</text>';
      }
      const labelIdx = new Set();
      const count=Math.min(rows.length,6);
      for(let i=0;i<count;i++) labelIdx.add(count===1?0:Math.round(i*(rows.length-1)/(count-1)));
      labelIdx.forEach(i=>{
        const x=X(rows[i]);
        const anchor=rows.length>1 && i===0 ? "start" : rows.length>1 && i===rows.length-1 ? "end" : "middle";
        svg += '<text x="'+x.toFixed(1)+'" y="'+(H-12)+'" text-anchor="'+anchor+'">'+esc(shortDate(rows[i].date))+'</text>';
      });
      series.forEach(s=>{
        let segments=[], current=[];
        rows.forEach(r=>{
          if(valid(r[s.key])) current.push(X(r).toFixed(1)+","+Y(r[s.key]).toFixed(1));
          else if(current.length){segments.push(current);current=[];}
        });
        if(current.length)segments.push(current);
        segments.forEach(seg=>{svg+='<polyline points="'+seg.join(" ")+'" fill="none" stroke="'+s.color+'" stroke-width="2.5" stroke-linejoin="round"/>';});
        rows.forEach(r=>{
          if(valid(r[s.key])) svg+='<circle cx="'+X(r).toFixed(1)+'" cy="'+Y(r[s.key]).toFixed(1)+'" r="4" fill="'+s.color+'"><title>'+esc(dateLabel(r.date)+" · "+s.label+": "+fmtUSD(r[s.key]))+'</title></circle>';
        });
      });
    }
    const first=rows[0], last=rows[rows.length-1];
    const delta=Number(last.net_worth_ex_vehicles)-Number(first.net_worth_ex_vehicles);
    const change=rows.length>1 ? '<p class="muted nw-history-change">'+(delta>=0?"+":"−")+fmtUSD(Math.abs(delta))+' excluding vehicles since '+esc(dateLabel(first.date))+'.</p>' : "";
    const cols=[
      ["Net worth excl. vehicles","net_worth_ex_vehicles"],
      ["Net worth incl. vehicles","net_worth_incl_vehicles"],
      ["Net worth incl. pension PV","net_worth_incl_pension"],
      ["Total cash","cash_total"],
      ["US-accessible cash","cash_us_accessible"],
      ["BTC price","btc_price"],
      ["BTC value","btc_value"],
      ["Crypto look-through","crypto_lookthrough_pct"],
      ["529 total","college_529_total"],
      ["Mortgage","mortgage_balance"]
    ];
    const cell=(r,k)=>{
      const v=r[k];
      if(!valid(v))return "—";
      if(k==="crypto_lookthrough_pct")return Number(v).toFixed(1)+"%";
      if(k==="btc_price")return fmtUSD2(v);
      return fmtUSD(v);
    };
    const recent=rows.slice().reverse();
    const metrics=[...cols];
    const table='<div class="nw-history-scroll" tabindex="0" role="region" aria-label="Net worth history table"><table class="table-mini nw-history-table"><thead><tr><th scope="col">Metric</th>'+
      recent.map(r=>'<th scope="col" class="num">'+esc(dateLabel(r.date))+'</th>').join("")+'</tr></thead><tbody>'+
      metrics.map(c=>'<tr><th scope="row">'+esc(c[0])+'</th>'+recent.map(r=>'<td class="num">'+cell(r,c[1])+'</td>').join("")+'</tr>').join("")+
      '<tr><th scope="row">Note</th>'+recent.map(r=>'<td class="nw-history-note">'+esc(r.note||"")+'</td>').join("")+'</tr>'+
      '</tbody></table></div>';
    return '<div class="card" id="nw-history"><h2>Net worth over time <span class="badge">'+rows.length+(rows.length===1?" snapshot":" snapshots")+'</span></h2>'+
      change+'<div class="nw-history-legend">'+series.map(s=>'<span><i style="background:'+s.color+'"></i>'+esc(s.label)+'</span>').join("")+'</div>'+
      '<svg class="nw-history-chart" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Line chart of recorded net worth over time">'+svg+'</svg>'+table+
      '<p class="muted nw-history-foot">One recorded snapshot per day; the latest refresh replaces an earlier one from the same day. Pension value is added to net worth excluding vehicles. Crypto look-through is a percentage of investable assets. History begins with the first retained recording.</p></div>';
  }
  const overviewBeforeNwHistory=renderOverview;
  renderOverview=function(){
    overviewBeforeNwHistory();
    const root=$("tab-overview");
    const grid=root.querySelector(".grid-2");
    if(grid)grid.insertAdjacentHTML("afterend",nwHistoryHtml());
    else root.insertAdjacentHTML("beforeend",nwHistoryHtml());
  };
})();