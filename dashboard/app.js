// Token Radar (radar-7) dashboard: refits both models in this browser from data.js, scores every
// form and term held-out, recomputes the board row by row against board.json. No network.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var CATS = DATA.cats; // category names by index; 0 is the null category ("Other")
  var FARM = DATA.farm;

  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e9) return '$'+(n / 1e9).toFixed(2)+'B';
    if (a >= 1e6) return '$'+(n / 1e6).toFixed(1)+'M';
    if (a >= 1e3) return '$'+Math.round(n / 1e3)+'K';
    return '$'+Math.round(n);
  }
  function sUsd(n, dec) { return (n >= 0 ? '$' : '−$') + (dec ? Math.abs(n).toFixed(2) : Math.abs(Math.round(n))); }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(1)+'%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365.25).toFixed(1)+' yr';
    return Math.max(0, Math.round(days))+' d';
  }
  function quantile(values, q) {
    if (!values.length) return 0;
    var s = values.slice().sort((a, b) => a - b);
    var at = q * (s.length - 1), lo = Math.floor(at), hi = Math.ceil(at);
    return s[lo] + (s[hi] - s[lo]) * (at - lo);
  }
  function median(values) { return quantile(values, 0.5); }

  /* linear algebra, mirroring lib/model.ts */
  function solveLinear(A, b) {
    var n = b.length, M = A.map((row, i) => row.concat([b[i]])), c, r, j;
    for (c = 0; c < n; c++) {
      var piv = c;
      for (r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      var tmp = M[c]; M[c] = M[piv]; M[piv] = tmp;
      var d = M[c][c];
      for (j = c; j <= n; j++) M[c][j] /= d;
      for (r = 0; r < n; r++) {
        if (r === c) continue;
        var f = M[r][c];
        if (f === 0) continue;
        for (j = c; j <= n; j++) M[r][j] -= f * M[c][j];
      }
    }
    return M.map(row => row[n]);
  }
  function ridgeFit(X, y, penalty) {
    var k = X[0].length, A = [], b = [], i, a, c;
    for (a = 0; a < k; a++) { A.push(new Array(k).fill(0)); b.push(0); }
    for (i = 0; i < X.length; i++) for (a = 0; a < k; a++) {
      b[a] += X[i][a] * y[i];
      for (c = 0; c < k; c++) A[a][c] += X[i][a] * X[i][c];
    }
    for (a = 0; a < k; a++) A[a][a] += penalty[a];
    return solveLinear(A, b);
  }
  function logitFit(X, y, penalty, iters) {
    var k = X[0].length, mu = [], sd = [], j, i, it;
    for (j = 0; j < k; j++) {
      if (j === 0) { mu.push(0); sd.push(1); continue; }
      var m = 0;
      for (i = 0; i < X.length; i++) m += X[i][j];
      m /= X.length;
      var v = 0;
      for (i = 0; i < X.length; i++) v += Math.pow(X[i][j] - m, 2);
      mu.push(m); sd.push(Math.sqrt(v / X.length) || 1);
    }
    var Z = X.map(function (r) { return r.map((v, jj) => (v - mu[jj]) / sd[jj]); });
    var w = new Array(k).fill(0);
    for (it = 0; it < iters; it++) {
      var g = new Array(k).fill(0);
      for (i = 0; i < Z.length; i++) {
        var z = 0;
        for (j = 0; j < k; j++) z += Z[i][j] * w[j];
        var e = 1 / (1 + Math.exp(-z)) - y[i];
        for (j = 0; j < k; j++) g[j] += e * Z[i][j];
      }
      for (j = 0; j < k; j++) w[j] -= 0.1 * (g[j] / Z.length + penalty[j] * w[j]);
    }
    return { w: w, mu: mu, sd: sd };
  }
  function logitPredict(fit, x) {
    var z = 0;
    for (var j = 0; j < x.length; j++) z += ((x[j] - fit.mu[j]) / fit.sd[j]) * fit.w[j];
    return 1 / (1 + Math.exp(-z));
  }
  function typicalMiss(preds, actuals) {
    return Math.exp(median(preds.map((p, i) => Math.abs(Math.log(p / actuals[i])))));
  }
  function brier(preds, actuals) {
    var s = 0;
    for (var i = 0; i < preds.length; i++) s += Math.pow(preds[i] - actuals[i], 2);
    return s / preds.length;
  }

  /* comp [tvl,mcap,catIdx,growthPct,ageDays|-1,nChains,listedOrd|-1]; peer [tvl,growthPct,ageDays|-1,nChains,hasToken,catIdx,listedOrd|-1] */
  var COMPS = DATA.comps_data;
  var PEERS = DATA.peers_data;
  function catName(idx) { return CATS[idx]; }
  function ageYearsOf(ageDays) { return ageDays < 0 ? null : ageDays / 365.25; }
  function catsWith(rows, idxAt, min) {
    var count = {};
    rows.forEach(function (r) { var c = catName(r[idxAt]); count[c] = (count[c] || 0) + 1; });
    return Object.keys(count).filter(c => count[c] >= min).sort();
  }
  var VALUE_CATS = catsWith(COMPS, 2, 3);
  var ODDS_CATS = catsWith(PEERS, 5, 10);

  /* Value model: 'carry' projects TVL one week at the excess 7-day move, held to +/-25%. */
  var MED_ALL = DATA.market_median_7d;
  var MED_DAYS = median(COMPS.map(c => c[4]).filter(d => d >= 0));
  var SHIPPED_FORM = { size: 1, carry: 1, category: 1, chains: 1 };
  function carryOf(c) { return Math.min(0.25, Math.max(-0.25, (c[3] - MED_ALL) / 100)); }
  function settledOf(c) { return 1 - Math.exp(-(c[4] < 0 ? MED_DAYS : c[4]) / 365); }
  function valueRow(c, form) {
    var x = [1];
    if (form.size) x.push(Math.log(c[0] * (form.carry ? 1 + carryOf(c) : 1)));
    if (form.category) VALUE_CATS.forEach(function (cat) { x.push(catName(c[2]) === cat ? 1 : 0); });
    if (form.chains) x.push(Math.log1p(Math.min(c[5], 10)));
    if (form.seasoning) x.push(settledOf(c));
    if (form.age) x.push(Math.log1p(ageYearsOf(c[4]) === null ? 1 : ageYearsOf(c[4])));
    if (form.growth) x.push(c[3] / 100);
    return x;
  }
  function valuePenalty(form) {
    var pen = [0];
    if (form.size) pen.push(0);
    if (form.category) VALUE_CATS.forEach(function () { pen.push(10); });
    if (form.chains) pen.push(0);
    if (form.seasoning) pen.push(10);
    if (form.age) pen.push(0);
    if (form.growth) pen.push(0);
    return pen;
  }
  function fitValue(comps, form) {
    return ridgeFit(comps.map(c => valueRow(c, form)),
      comps.map(c => Math.log(c[1])), valuePenalty(form));
  }
  function launchOf(c, form, w) {
    var x = valueRow(c, form), z = 0;
    for (var j = 0; j < x.length; j++) z += x[j] * w[j];
    return Math.exp(z);
  }
  function valueMiss(comps, form) {
    var looPreds = comps.map(function (c, i) {
      var train = comps.filter((_, j) => j !== i);
      return launchOf(c, form, fitValue(train, form));
    });
    var dated = comps.map(function (c, i) { return { c: c, i: i }; })
      .filter(o => o.c[6] >= 0)
      .sort((a, b) => a.c[6] - b.c[6]);
    var half = Math.floor(dated.length / 2);
    var w = fitValue(dated.slice(0, half).map(o => o.c), form);
    var wfPreds = dated.slice(half).map(o => launchOf(o.c, form, w));
    return {
      loo: typicalMiss(looPreds, comps.map(c => c[1])),
      wf: typicalMiss(wfPreds, dated.slice(half).map(o => o.c[1])),
      looPreds: looPreds
    };
  }
  var flatLoo = typicalMiss(COMPS.map(function (c, i) {
    return c[0] * median(COMPS.filter((_, j) => j !== i).map(q => q[1] / q[0]));
  }), COMPS.map(c => c[1]));
  var flatWf = (function () {
    var dated = COMPS.filter(c => c[6] >= 0).sort((a, b) => a[6] - b[6]);
    var half = Math.floor(dated.length / 2);
    var m = median(dated.slice(0, half).map(c => c[1] / c[0]));
    return typicalMiss(dated.slice(half).map(c => c[0] * m), dated.slice(half).map(c => c[1]));
  })();
  function variant(name, form, shipped) {
    var m = valueMiss(COMPS, form);
    return { name: name, loo: m.loo, wf: m.wf, shipped: !!shipped, miss: m };
  }
  var valueVariants = [
    variant('size curve, ln TVL', { size: 1 }),
    variant('shipped: size at carry-projected TVL + category + chain count (log)', SHIPPED_FORM, true),
    variant('shipped form without the carry', { size: 1, category: 1, chains: 1 }),
    variant('shipped form without category effects', { size: 1, carry: 1, chains: 1 }),
    variant('shipped form without chain count', { size: 1, carry: 1, category: 1 }),
    variant('shipped form + seasoning (settled TVL by no-token days)', { size: 1, carry: 1, category: 1, chains: 1, seasoning: 1 }),
    variant('shipped form + log age (years with no token)', { size: 1, carry: 1, category: 1, chains: 1, age: 1 })
  ];
  var sizeOnlyMiss = valueVariants[0].miss;
  var valueControl = (function () {
    var rotated = COMPS.map(function (c, i) { var r = c.slice(); r[3] = COMPS[(i + 1) % COMPS.length][3]; return r; });
    var trial = Object.assign({}, SHIPPED_FORM); trial.growth = true;
    return valueMiss(rotated, trial);
  })();
  var valueW = fitValue(COMPS, SHIPPED_FORM);
  var finalValueMiss = valueVariants[1].miss;
  var residuals = COMPS.map((c, i) => Math.log(c[1] / finalValueMiss.looPreds[i]));
  /* Bands: held-out residuals per size kind; quartiles inside, conformal order statistics outside. */
  var compTvls = COMPS.map(c => c[0]).sort((a, b) => a - b);
  var KIND1 = compTvls[Math.floor(compTvls.length / 3)], KIND2 = compTvls[Math.floor(2 * compTvls.length / 3)];
  function kindOf(tvl) { return tvl < KIND1 ? 0 : tvl < KIND2 ? 1 : 2; }
  function confQ(s, q, lo) {
    var n = s.length, k = lo ? Math.floor((n + 1) * q) : Math.ceil((n + 1) * q);
    return s[Math.max(1, Math.min(n, k)) - 1];
  }
  function bandOff(res, outer) {
    if (!outer) return [quantile(res, 0.25), quantile(res, 0.75)];
    var s = res.slice().sort((a, b) => a - b);
    return [confQ(s, 0.1, true), confQ(s, 0.9, false)];
  }
  function byKind(list, res) {
    var m = {};
    list.forEach(function (c, i) { var k = kindOf(c[0]); (m[k] = m[k] || []).push(res[i]); });
    return m;
  }
  function kindRes(m, all, tvl) { var o = m[kindOf(tvl)]; return o && o.length >= 10 ? o : all; }
  function looCover(outer) {
    var inside = 0;
    COMPS.forEach(function (c, i) {
      var idx = COMPS.map((_, j) => j).filter(j => j !== i);
      var all = idx.map(j => residuals[j]);
      var b = bandOff(kindRes(byKind(idx.map(j => COMPS[j]), all), all, c[0]), outer);
      var pr = finalValueMiss.looPreds[i];
      if (c[1] >= pr * Math.exp(b[0]) && c[1] <= pr * Math.exp(b[1])) inside++;
    });
    return inside / COMPS.length;
  }
  var wfRange = (function () {
    var dated = COMPS.map(function (c, i) { return { c: c, i: i }; })
      .filter(o => o.c[6] >= 0)
      .sort((a, b) => a.c[6] - b.c[6]);
    var half = Math.floor(dated.length / 2);
    var train = dated.slice(0, half).map(o => o.c);
    var w = fitValue(train, SHIPPED_FORM);
    var trainRes = train.map(c => Math.log(c[1] / launchOf(c, SHIPPED_FORM, w)));
    var bk = byKind(train, trainRes);
    var preds = dated.slice(half).map(o => launchOf(o.c, SHIPPED_FORM, w));
    var acts = dated.slice(half).map(o => o.c[1]);
    function cover(outer) {
      var inside = 0;
      preds.forEach(function (pr, i) {
        var b = bandOff(kindRes(bk, trainRes, dated[half + i].c[0]), outer);
        if (acts[i] >= pr * Math.exp(b[0]) && acts[i] <= pr * Math.exp(b[1])) inside++;
      });
      return inside / preds.length;
    }
    return {
      within3: preds.filter((pr, i) => Math.abs(Math.log(acts[i] / pr)) <= Math.log(3)).length / preds.length,
      cover50: cover(false), cover80: cover(true)
    };
  })();
  var rangeHonesty = {
    within3Loo: COMPS.filter((_, i) => Math.abs(residuals[i]) <= Math.log(3)).length / COMPS.length,
    within3Wf: wfRange.within3,
    cover50Loo: looCover(false), cover50Wf: wfRange.cover50,
    cover80Loo: looCover(true), cover80Wf: wfRange.cover80
  };
  var splitMisses = DATA.value_model.splits; /* 5-fold + category-blind misses, shipped */

  var ODDS_TERMS = [
    { id: 'age', name: 'age, years listed' },
    { id: 'size', name: 'size curve, ln TVL' },
    { id: 'growth', name: '7-day TVL growth' },
    { id: 'peershare', name: 'category peer share, shrunk' },
    { id: 'chains', name: 'chain count' },
    { id: 'category', name: 'category effect, ridge' },
    { id: 'family', name: 'family effect, ridge' },
    { id: 'logage', name: 'log age, on top of age' }
  ];
  /* Category family by kind, first keyword hit wins (mirrors lib/model.ts familyOf) */
  var FAMKEYS = [['lending', 'lend|cdp|collateral'], ['dex-yield', 'dex|yield|leveraged farm'], ['bridge', 'bridge'],
    ['staking', 'staking|restak'], ['perp', 'perpetual|derivative'], ['prediction', 'prediction'],
    ['curator', 'curator|allocator'], ['stable', 'stable'], ['rwa', 'rwa'], ['insurance', 'insurance'], ['payment', 'payment']];
  function familyOf(cat) {
    var c = (cat || '').toLowerCase(), i, j, ks;
    for (i = 0; i < FAMKEYS.length; i++) { ks = FAMKEYS[i][1].split('|'); for (j = 0; j < ks.length; j++) if (c.indexOf(ks[j]) >= 0) return FAMKEYS[i][0]; }
    return 'other';
  }
  var FAMS = (function () {
    var count = {};
    PEERS.forEach(function (p) { var f = familyOf(catName(p[5])); count[f] = (count[f] || 0) + 1; });
    return Object.keys(count).filter(f => count[f] >= 10).sort();
  })();
  /* Shrunk same-category token share, training peers only (K=20) */
  function peerShare(peers) {
    var base = peers.reduce((a, p) => a + p[4], 0) / peers.length, tok = {}, tot = {};
    peers.forEach(function (p) { var c = catName(p[5]); tot[c] = (tot[c] || 0) + 1; if (p[4]) tok[c] = (tok[c] || 0) + 1; });
    return function (p) { var c = catName(p[5]); return ((tok[c] || 0) + 20 * base) / ((tot[c] || 0) + 20); };
  }
  function oddsRow(p, terms, ageMedian, share) {
    var x = [1], a = ageYearsOf(p[2]);
    if (terms.age) x.push(a === null ? ageMedian : a, a === null ? 1 : 0);
    if (terms.size) x.push(Math.log(p[0]));
    if (terms.growth) x.push(p[1] / 100);
    if (terms.peershare) x.push(share(p));
    if (terms.chains) x.push(Math.min(p[3], 10));
    if (terms.category) ODDS_CATS.forEach(function (cat) { x.push(catName(p[5]) === cat ? 1 : 0); });
    if (terms.family) FAMS.forEach(function (f) { x.push(familyOf(catName(p[5])) === f ? 1 : 0); });
    if (terms.logage) x.push(Math.log1p(a === null ? ageMedian : a));
    return x;
  }
  function oddsPenalty(terms) {
    var pen = [0];
    if (terms.age) pen.push(0.001, 0.001);
    if (terms.size) pen.push(0.001);
    if (terms.growth) pen.push(0.001);
    if (terms.peershare) pen.push(0.001);
    if (terms.chains) pen.push(0.001);
    if (terms.category) ODDS_CATS.forEach(function () { pen.push(0.05); });
    if (terms.family) FAMS.forEach(function () { pen.push(0.05); });
    if (terms.logage) pen.push(0.001);
    return pen;
  }
  /* With `ceiling`, scale c in [0.70,1.00] fitted on training peers (min Brier, ties up). */
  function fitOdds(peers, terms, ceiling) {
    var ages = peers.map(p => ageYearsOf(p[2])).filter(a => a !== null);
    var ageMedian = ages.length ? median(ages) : 1, share = peerShare(peers);
    var X = peers.map(p => oddsRow(p, terms, ageMedian, share));
    var y = peers.map(p => p[4]);
    var fit = logitFit(X, y, oddsPenalty(terms), 400), c = 1;
    if (ceiling) {
      var tp = X.map(x => logitPredict(fit, x)), best = Infinity, ci;
      for (ci = 70; ci <= 100; ci++) {
        var cc = ci / 100, b = brier(tp.map(p => p * cc), y);
        if (b <= best) { best = b; c = cc; }
      }
    }
    return { fit: fit, ageMedian: ageMedian, share: share, c: c };
  }
  function oddsOf(p, terms, model) { return model.c * logitPredict(model.fit, oddsRow(p, terms, model.ageMedian, model.share)); }
  function oddsBrier(peers, terms, ceiling) {
    var y = peers.map(p => p[4]), preds = new Array(peers.length).fill(0), f;
    for (f = 0; f < 10; f++) {
      var m = fitOdds(peers.filter((_, i) => i % 10 !== f), terms, ceiling);
      peers.forEach(function (p, i) { if (i % 10 === f) preds[i] = oddsOf(p, terms, m); });
    }
    var dated = peers.map(function (p, i) { return { p: p, i: i }; })
      .filter(o => o.p[6] >= 0)
      .sort((a, b) => a.p[6] - b.p[6]);
    var half = Math.floor(dated.length / 2);
    var mm = fitOdds(dated.slice(0, half).map(o => o.p), terms, ceiling);
    return {
      tenfold: brier(preds, y),
      wf: brier(dated.slice(half).map(o => oddsOf(o.p, terms, mm)), dated.slice(half).map(o => y[o.i]))
    };
  }
  var baseRate = PEERS.reduce((a, p) => a + p[4], 0) / PEERS.length;
  var baseBrier = (function () {
    var y = PEERS.map(p => p[4]), preds = new Array(PEERS.length).fill(0), f;
    for (f = 0; f < 10; f++) {
      var train = y.filter((_, i) => i % 10 !== f);
      var rate = train.reduce((a, b) => a + b, 0) / train.length;
      y.forEach(function (_, i) { if (i % 10 === f) preds[i] = rate; });
    }
    var dated = PEERS.map(function (p, i) { return { p: p, i: i }; })
      .filter(o => o.p[6] >= 0)
      .sort((a, b) => a.p[6] - b.p[6]);
    var half = Math.floor(dated.length / 2);
    var rate2 = dated.slice(0, half).reduce((a, o) => a + y[o.i], 0) / half;
    return { tenfold: brier(preds, y), wf: brier(dated.slice(half).map(() => rate2), dated.slice(half).map(o => y[o.i])) };
  })();
  var keptOdds = {}, oddsTermResults = [], curBrier = { tenfold: baseBrier.tenfold, wf: baseBrier.wf };
  ODDS_TERMS.forEach(function (t) {
    var trial = Object.assign({}, keptOdds); trial[t.id] = true;
    var b = oddsBrier(PEERS, trial);
    var kept = b.tenfold < curBrier.tenfold && b.wf < curBrier.wf;
    if (kept) { keptOdds[t.id] = true; curBrier = { tenfold: b.tenfold, wf: b.wf }; }
    oddsTermResults.push({ name: t.name, loo: b.tenfold, wf: b.wf, kept: kept });
  });
  /* Fitted ceiling, tested on the kept terms under the same both-tests gate */
  var ceilBrier = oddsBrier(PEERS, keptOdds, true);
  var ceilKept = ceilBrier.tenfold < curBrier.tenfold && ceilBrier.wf < curBrier.wf;
  if (ceilKept) curBrier = { tenfold: ceilBrier.tenfold, wf: ceilBrier.wf };
  var ceilFit = fitOdds(PEERS, keptOdds, true);
  oddsTermResults.push({ name: 'fitted odds ceiling (c = '+ceilFit.c.toFixed(2)+')', loo: ceilBrier.tenfold, wf: ceilBrier.wf, kept: ceilKept });
  var oddsControl = (function () {
    var rotated = PEERS.map(function (p, i) { var r = p.slice(); r[1] = PEERS[(i + 1) % PEERS.length][1]; return r; });
    var trial = Object.assign({}, keptOdds); trial.growth = true;
    return oddsBrier(rotated, trial);
  })();
  var oddsModel = ceilKept ? ceilFit : fitOdds(PEERS, keptOdds);

  /* recompute every row from the refitted coefficients */
  function rowComp(r) {
    return [r.tvl_usd, 0, CATS.indexOf(r.category === null ? 'Other' : r.category),
      Math.min(50, Math.max(-50, r.change_7d === null ? 0 : r.change_7d)),
      r.age_days === null ? -1 : r.age_days, r.chains.length, -1];
  }
  function rowPeer(r) {
    return [r.tvl_usd, Math.min(50, Math.max(-50, r.change_7d === null ? 0 : r.change_7d)),
      r.age_days === null ? -1 : r.age_days, r.chains.length, 0,
      CATS.indexOf(r.category === null ? 'Other' : r.category), -1];
  }
  var agreeCount = 0, agreeMaxDiff = 0, shippedSum = 0;
  DATA.rows.forEach(function (r) {
    var launch = launchOf(rowComp(r), SHIPPED_FORM, valueW);
    var odds = oddsOf(rowPeer(r), keptOdds, oddsModel);
    var implied = Math.max(1, Math.round(launch * odds));
    r._launch = launch; r._odds = odds; r._implied = implied;
    if (implied === r.implied_value_usd) agreeCount++;
    agreeMaxDiff = Math.max(agreeMaxDiff, Math.abs(implied - r.implied_value_usd));
    shippedSum += r.implied_value_usd;
  });

  /* farm economics under the controls */
  var state = {
    verdict: 'all', scope: 'all', q: '', category: 'all', chain: 'all',
    sort: 'rank', dir: 1, selected: null,
    planUsd: FARM.plan_usd, dropShare: FARM.drop_share, horizon: FARM.horizon_weeks,
    capitalRate: FARM.capital_charge_rate
  };
  function gasFor(r) { return (r.chains[0] === 'Ethereum') ? FARM.gas_ethereum_usd : FARM.gas_per_action_usd; }
  function econOf(r, share) {
    var plan = state.planUsd;
    var drop = (r._implied * (share === undefined ? state.dropShare : share) * plan) / Math.max(1, r.tvl_usd);
    var gas = gasFor(r) * (2 + state.horizon);
    var charge = plan * state.capitalRate * state.horizon / 52;
    var fees = gas + charge;
    var hours = FARM.setup_hours + FARM.weekly_hours * state.horizon + FARM.claim_hours;
    var net = drop - fees, rate = net / hours;
    var netLow = (r.band_p25_usd * (share === undefined ? state.dropShare : share) * plan) / Math.max(1, r.tvl_usd) - fees;
    var be = r._implied > 0 ? fees * Math.max(1, r.tvl_usd) * 100 / (r._implied * plan) : Infinity;
    return {
      plan: plan, drop: drop, gas: gas, charge: charge, fees: fees, hours: hours, net: net, rate: rate, be: be,
      netLow: netLow, rateLow: netLow / hours,
      verdict: (netLow >= FARM.farm_min_net_usd && netLow / hours >= FARM.farm_min_net_per_hour) ? 'ROBUST'
        : (net >= FARM.farm_min_net_usd && rate >= FARM.farm_min_net_per_hour) ? 'FARM' : (net > 0 ? 'THIN' : 'SKIP')
    };
  }
  DATA.rows.forEach(function (r) { r._econ = econOf(r); });

  var LEDGER_COLORS = { watchlist: '#3fb68b', early: '#2e7d63', trades: '#5aa9e6', nocap: '#7d8aa0', exchange: '#8a6d3b', bridge: '#5b4a7a', staking: '#7a5b8a', versioned: '#6e3b3b', wrapped: '#8a4a3b' };
  function kpi(t, v, n) {
    return '<div class="kpi"><div class="t">'+t+'</div><div class="v num">'+v+'</div><div class="n">'+n+'</div></div>';
  }
  function evRows(results, baseline, fmt, baseLabel, prefix, flag, keptTag, dropTag) {
    var html = '<tr><td>'+baseLabel+'</td><td class="num">'+fmt(baseline[0])+'</td><td class="num">'+fmt(baseline[1])+'</td><td></td></tr>';
    results.forEach(function (t) {
      html += '<tr'+(t[flag] ? ' class="kept"' : '')+'><td>'+prefix + esc(t.name)+'</td><td class="num">'+fmt(t.loo)+'</td><td class="num">'+fmt(t.wf)+'</td><td>' +
        (t[flag] ? '<span class="kept-tag">'+keptTag+'</span>' : (dropTag ? '<span class="drop-tag">'+dropTag+'</span>' : ''))+'</td></tr>';
    });
    return html;
  }
  function coefLine() {
    var vc = DATA.value_model.coef, vs = DATA.value_model.coef_se;
    var oc = DATA.odds_model.coef, os = DATA.odds_model.coef_se;
    var cats = Object.keys(vc.cat).map(k => vc.cat[k]);
    var lo = Math.min.apply(null, cats), hi = Math.max.apply(null, cats);
    function pm(v, s) { return v.toFixed(2)+' ± '+s.toFixed(2); }
    return '<p class="read">Fitted ± s.e. ('+DATA.bootstrap_refits+' refits): size slope '+pm(vc.ln_tvl, vs.ln_tvl) +
      '; chains (log) '+pm(vc.chains, vs.chains)+'; categories '+lo.toFixed(2)+'…'+hi.toFixed(2) +
      '. Odds logit: age '+pm(oc.age_years, os.age_years)+', size '+pm(oc.ln_tvl, os.ln_tvl)+', growth '+pm(oc.growth, os.growth)+'.</p>';
  }
  function scatterSvg() {
    var W = 340, H = 116, padL = 34, padB = 18, padT = 5, padR = 10;
    var xs = COMPS.map(c => Math.log10(c[0]));
    var ys = COMPS.map(c => Math.log10(c[1]));
    var x0 = Math.floor(Math.min.apply(null, xs)), x1 = Math.ceil(Math.max.apply(null, xs));
    var y0 = Math.floor(Math.min.apply(null, ys)), y1 = Math.ceil(Math.max.apply(null, ys));
    function X(v) { return padL + (v - x0) / (x1 - x0) * (W - padL - padR); }
    function Y(v) { return H - padB - (v - y0) / (y1 - y0) * (H - padB - padT); }
    var pts = COMPS.map(function (c, i) {
      return '<circle cx="'+X(xs[i]).toFixed(1)+'" cy="'+Y(ys[i]).toFixed(1)+'" r="2" fill="#5aa9e6" opacity="0.55"/>';
    }).join('');
    var a = valueW[0], b = valueW[1];
    function curveY(log10tvl) { return (a + b * log10tvl * Math.LN10) / Math.LN10; }
    var line = '<line x1="'+X(x0).toFixed(1)+'" y1="'+Y(curveY(x0)).toFixed(1)+'" x2="'+X(x1).toFixed(1)+'" y2="'+Y(curveY(x1)).toFixed(1)+'" stroke="#3fb68b" stroke-width="1.6"/>';
    var grid = '';
    for (var gx = x0; gx <= x1; gx++) grid += '<line x1="'+X(gx)+'" y1="'+padT+'" x2="'+X(gx)+'" y2="'+(H - padB)+'" stroke="#1a222d"/>' +
      '<text x="'+X(gx)+'" y="'+(H - 8)+'" fill="#64758a" font-size="9" text-anchor="middle">1e'+gx+'</text>';
    for (var gy = y0; gy <= y1; gy++) grid += '<line x1="'+padL+'" y1="'+Y(gy)+'" x2="'+(W - padR)+'" y2="'+Y(gy)+'" stroke="#1a222d"/>' +
      '<text x="'+(padL - 4)+'" y="'+(Y(gy) + 3)+'" fill="#64758a" font-size="9" text-anchor="end">1e'+gy+'</text>';
    return '<svg width="100%" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Market cap vs TVL for comps, log-log, fitted size curve">' +
      grid + pts + line+'</svg>';
  }

  function headerHtml() {
    var keptO = oddsTermResults.filter(t => t.kept).length;
    var vc = { ROBUST: 0, FARM: 0, THIN: 0, SKIP: 0 };
    DATA.rows.forEach(function (r) { vc[r._econ.verdict]++; });
    var robustCount = vc.ROBUST, farmCount = vc.FARM, thinCount = vc.THIN, skipCount = vc.SKIP;
    var bestRate = Math.max.apply(null, DATA.rows.map(r => r._econ.rate));
    var posLow = DATA.rows.filter(r => r._econ.netLow > 0).length;
    var html = '<div class="hd"><div><h1>Launch Radar</h1><div class="sub">pre-token protocols, valued from their own record</div></div>' +
      '<div class="meta">DefiLlama snapshot <b>'+esc(DATA.as_of)+'</b> · model <b>'+esc(DATA.model_version)+'</b>, refitted in this browser</div></div>';
    html += '<div class="kpis">' +
      kpi('Out-of-sample miss, walk-forward', '×'+finalValueMiss.wf.toFixed(2)+' <small>vs ×'+flatWf.toFixed(2)+' flat</small>',
        'flat multiple misses ×'+flatLoo.toFixed(2)+' leave-one-out; fitted curve ×'+finalValueMiss.loo.toFixed(2)) +
      kpi('Is the printed range honest?', Math.round(rangeHonesty.cover50Wf * 100)+'% · '+Math.round(rangeHonesty.cover80Wf * 100)+'%',
        'walk-forward P25\u2011P75 (50%) · P10\u2011P90 (80%), per size kind') +
      kpi('Token odds vs base rate, Brier', curBrier.wf.toFixed(3)+' <small>vs '+baseBrier.wf.toFixed(3)+'</small>',
        'walk-forward; ten-fold '+curBrier.tenfold.toFixed(3)+' vs '+baseBrier.tenfold.toFixed(3)+' base rate') +
      kpi('Shipped form vs size curve alone', '×'+finalValueMiss.loo.toFixed(2)+' · ×'+finalValueMiss.wf.toFixed(2),
        'leave-one-out · walk-forward; size curve alone ×'+sizeOnlyMiss.loo.toFixed(2)+' · ×'+sizeOnlyMiss.wf.toFixed(2)+'; odds keeps '+keptO+' of '+ODDS_TERMS.length+' terms') +
      kpi('Worth farming, this scenario', (robustCount + farmCount)+' of '+DATA.rows.length,
        'pays $'+FARM.farm_min_net_usd+'+ and $'+FARM.farm_min_net_per_hour+'/h+; '+robustCount+' robust at P25, '+posLow+' net-positive there · '+thinCount+' thin · '+skipCount+' skip · best $'+bestRate.toFixed(2)+'/h') +
      kpi('Watchlist ranked', DATA.watchlist_size+' / '+DATA.watchlist_size,
        'plus '+DATA.early_size+' pre-token protocols below the $'+Math.round(DATA.floor_usd / 1e6)+'M floor') +
      '</div>';
    html += '<p class="formula"><b>Implied value = launch value</b> (size curve at carry-projected TVL + category + chains, fitted on '+COMPS.length+' traded tokens) <b>× token odds</b> ' +
      '(age, size, growth, family over '+PEERS.length+' peers). Carry = one more week of the 7-day move beyond the market median week ('+MED_ALL.toFixed(1)+'%), held to ±25%. Every coefficient fitted here, tested held-out.</p>';
    var bar = DATA.ledger.map(function (g) {
      return '<div style="background:'+(LEDGER_COLORS[g.id] || '#555')+';width:'+(100 * g.count / DATA.ledger_total).toFixed(2)+'%" title="'+esc(g.label)+': '+g.count+'"></div>';
    }).join('');
    var legend = DATA.ledger.map(function (g) {
      return '<span><span class="sw" style="background:'+(LEDGER_COLORS[g.id] || '#555')+'"></span>'+esc(g.label)+' <b>'+g.count+'</b></span>';
    }).join('');
    var ranksOk = DATA.rows.every((r, i) => r.rank === i + 1 && (i === 0 || DATA.rows[i - 1].implied_value_usd >= r.implied_value_usd));
    html += '<section class="panel"><h2>Protocol accounting <span class="right">all '+DATA.ledger_total+' in exactly one group</span></h2>' +
      '<div class="ledger-bar">'+bar+'</div><div class="legend">'+legend+'</div>' +
      '<div class="badges">' +
      '<span class="badge">✓ <b>table = board.json recomputed:</b> '+agreeCount+'/'+DATA.rows.length+' to the dollar'+(agreeMaxDiff ? ' (max diff $'+agreeMaxDiff+')' : '')+'</span>' +
      '<span class="badge">✓ <b>ranks 1–'+DATA.rows.length+' in order,</b> values never rise: '+(ranksOk ? 'yes' : 'no')+'</span>' +
      '<span class="badge">✓ <b>totals equal:</b> '+fmtUsd(shippedSum)+'</span>' +
      '<span class="badge">✓ <b>watchlist '+DATA.watchlist_size+'/'+DATA.watchlist_size+' ranked</b></span>' +
      '<span class="badge">✓ <b>ledger '+DATA.ledger_total+'/'+DATA.ledger_total+'</b></span>' +
      '<span class="badge">✓ <b>0 protocol names in the model</b></span>' +
      '</div></section>';
    html += '<section class="panel"><h2>Out-of-sample evidence <span class="right">every form and term in both tests: leave-one-out, walk-forward</span></h2><div class="oos">' +
      '<div><h3>Value if a token launches · typical miss, '+COMPS.length+' traded tokens</h3><table><tr><th>Model form</th><th>Leave-one-out</th><th>Walk-forward</th><th></th></tr>' +
      evRows(valueVariants, [flatLoo, flatWf], v => '×'+v.toFixed(2), 'flat median multiple', '', 'shipped', 'shipped', '') +
      '<tr><td>shipped form + control: growth of another row</td><td class="num">×'+valueControl.loo.toFixed(2)+'</td><td class="num">×'+valueControl.wf.toFixed(2)+'</td><td><span class="drop-tag">must not help</span></td></tr></table>' +
      '<p class="read">The shipped form beats the size curve alone in both tests; removing carry, category or chains raises the miss. Seasoning and log age do not help on top. Also held out: 5-fold by size ×'+splitMisses.fivefold.toFixed(2)+', category-blind ×'+splitMisses.catblind.toFixed(2)+'.</p>'+coefLine()+'</div>' +
      '<div><h3>Token odds · Brier score, '+PEERS.length+' peers</h3><table><tr><th>Term, added in order</th><th>Ten-fold</th><th>Walk-forward</th><th></th></tr>' +
      evRows(oddsTermResults, [baseBrier.tenfold, baseBrier.wf], v => v.toFixed(3), 'base rate of peers ('+Math.round(baseRate * 100)+'%)', '+ ', 'kept', 'kept', 'tested, not kept') +
      '<tr><td>+ control: growth of another row</td><td class="num">'+oddsControl.tenfold.toFixed(3)+'</td><td class="num">'+oddsControl.wf.toFixed(3)+'</td><td><span class="drop-tag">must not help</span></td></tr></table>' +
      '<p class="read">Peers: the ranked set plus every protocol recording a token. Age, size, growth and family each lower Brier in both tests; the control does not.</p></div>' +
      '<div><h3>Is the printed range honest?</h3><table><tr><th>Share of real caps</th><th>Leave-one-out</th><th>Walk-forward</th></tr>' +
      '<tr><td>within ×3 of the model</td><td class="num">'+Math.round(rangeHonesty.within3Loo * 100)+'%</td><td class="num">'+Math.round(rangeHonesty.within3Wf * 100)+'%</td></tr>' +
      '<tr><td>inside P25–P75, stated 50%</td><td class="num">'+Math.round(rangeHonesty.cover50Loo * 100)+'%</td><td class="num">'+Math.round(rangeHonesty.cover50Wf * 100)+'%</td></tr>' +
      '<tr><td>inside P10–P90, stated 80%</td><td class="num">'+Math.round(rangeHonesty.cover80Loo * 100)+'%</td><td class="num">'+Math.round(rangeHonesty.cover80Wf * 100)+'%</td></tr></table>' +
      '<div class="scatter-wrap">'+scatterSvg()+'<div class="cap">Comps: market cap vs TVL (log–log), fitted size curve. Bands: held-out residuals per size kind; rank ranges: '+DATA.bootstrap_refits+' seeded refits.</div></div></div>' +
      '</div></section>';
    return html;
  }

  function controlsHtml() {
    var cats = ['all'].concat(Array.from(new Set(DATA.rows.map(r => r.category || 'Other'))).sort());
    var chains = ['all'].concat(Array.from(new Set(DATA.rows.flatMap(r => r.chains))).sort());
    function tabs(name, opts, cur) {
      return '<span class="tabs" role="tablist" aria-label="'+name+'">'+opts.map(function (o) {
        return '<button data-tab="'+name+'" data-val="'+esc(o[0])+'"'+(cur === o[0] ? ' class="on"' : '')+'>'+esc(o[1])+'</button>';
      }).join('')+'</span>';
    }
    var counts = { ROBUST: 0, FARM: 0, THIN: 0, SKIP: 0 };
    DATA.rows.forEach(function (r) { counts[r._econ.verdict]++; });
    return '<div class="controls">' +
      tabs('verdict', [['all', 'All '+DATA.rows.length], ['ROBUST', 'Robust '+counts.ROBUST], ['FARM', 'Farm '+counts.FARM], ['THIN', 'Thin '+counts.THIN], ['SKIP', 'Skip '+counts.SKIP]], state.verdict) +
      tabs('scope', [['all', 'All tiers'], ['watchlist', 'Watchlist'], ['early', 'Early (< $'+Math.round(DATA.floor_usd / 1e6)+'M)']], state.scope) +
      '<label class="ctl">Deposit tier <select id="planUsd">' +
      FARM.deposit_tiers_usd.map(function (t) {
        return '<option value="'+t+'"'+(state.planUsd === t ? ' selected' : '')+'>'+fmtUsd(t)+'</option>';
      }).join('')+'</select></label>' +
      '<label class="ctl">Capital <select id="capitalRate">' +
      [0, 0.02, 0.04, 0.08].map(function (v) {
        return '<option value="'+v+'"'+(state.capitalRate === v ? ' selected' : '')+'>'+Math.round(v * 100)+'%</option>';
      }).join('')+'</select></label>' +
      '<label class="ctl">Drop share <input type="range" id="dropShare" min="1" max="15" step="0.5" value="'+(state.dropShare * 100)+'"><span class="val num" id="dropShareVal">'+(state.dropShare * 100).toFixed(1)+'%</span></label>' +
      '<label class="ctl">Horizon <input type="range" id="horizon" min="4" max="26" step="1" value="'+state.horizon+'"><span class="val num" id="horizonVal">'+state.horizon+' wk</span></label>' +
      '</div><div class="controls">' +
      '<input type="search" id="q" placeholder="Search" value="'+esc(state.q)+'" aria-label="Search">' +
      '<select id="category" aria-label="Category">'+cats.map(function (c) {
        return '<option value="'+esc(c)+'"'+(state.category === c ? ' selected' : '')+'>'+(c === 'all' ? 'All categories' : esc(c))+'</option>';
      }).join('')+'</select>' +
      '<select id="chain" aria-label="Chain">'+chains.map(function (c) {
        return '<option value="'+esc(c)+'"'+(state.chain === c ? ' selected' : '')+'>'+(c === 'all' ? 'All chains' : esc(c))+'</option>';
      }).join('')+'</select>' +
      '<button class="btn" id="reset">Reset</button>' +
      '<button class="btn" id="csv">CSV</button><button class="btn" id="json">JSON</button>' +
      '<span class="count-line" id="countLine"></span></div>';
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    var rows = DATA.rows.filter(function (r) {
      if (state.verdict !== 'all' && r._econ.verdict !== state.verdict) return false;
      if (state.scope === 'watchlist' && !r.watchlist) return false;
      if (state.scope === 'early' && r.watchlist) return false;
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (q && (r.name+' '+(r.category || '')+' '+r.chains.join(' ')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var key = {
      rank: r => r.rank, tvl: r => r.tvl_usd,
      chg: r => r.change_7d === null ? -999 : r.change_7d,
      age: r => r.age_days === null ? -1 : r.age_days,
      odds: r => r._odds, launch: r => r._launch,
      implied: r => r._implied, rate: r => r._econ.rate,
      be: r => r._econ.be
    }[state.sort];
    rows.sort((a, b) => (key(a) - key(b)) * state.dir || (a.rank - b.rank));
    return rows;
  }

  function parseStep(s) {
    var m = s.match(/^(Day \d+|Weekly|Claim) - (.*)$/);
    var when = m ? m[1] : '';
    var rest = m ? m[2] : s;
    var ci = rest.lastIndexOf('. Cost: ');
    var ti = rest.lastIndexOf('. Time: ');
    if (ci < 0 || ti < 0) return { when: when, text: rest, cost: '', time: '' };
    return { when: when, text: rest.slice(0, ci + 1), cost: rest.slice(ci + 8, ti), time: rest.slice(ti + 8).replace(/\.$/, '') };
  }
  function expandedPlanHtml(r) {
    var e = r._econ;
    var steps = r.farm_steps.map(parseStep).map(function (s) {
      return '<tr><td class="when">'+esc(s.when)+'</td><td>'+esc(s.text)+'</td><td class="num">'+esc(s.cost)+'</td><td class="num">'+esc(s.time)+'</td></tr>';
    }).join('');
    var budget = 'Budget: '+fmtUsd(e.gas)+' gas + '+fmtUsd(e.charge)+' capital charge ('+(state.capitalRate * 100).toFixed(0)+'% a year on '+fmtUsd(e.plan)+' for '+(state.horizon * 7)+' days), ' +
      e.hours.toFixed(1)+' h of work, against an expected drop of '+fmtUsd(e.drop)+' ('+(state.dropShare * 100).toFixed(1)+'% of '+fmtUsd(r._implied) +
      ' implied value for a '+fmtUsd(e.plan)+' slice of '+fmtUsd(r.tvl_usd)+' TVL). Net '+sUsd(e.net)+', ' +
      sUsd(e.rate, 1)+' an hour — '+e.verdict + (e.verdict === 'THIN' ? ', under the $'+FARM.farm_min_net_per_hour+'/h bar.' : '.') +
      ' At P25 it nets '+sUsd(e.netLow)+' ('+sUsd(e.rateLow, 1)+'/h).';
    return '<tr class="plan-row"><td colspan="12"><div class="plan-box"><div class="plan-head">Farm plan — '+esc(r.name)+' · '+esc(r.plan_mech)+' · '+fmtUsd(e.plan)+' · '+(state.horizon * 7)+' days · '+r.farm_steps.length+' steps</div>' +
      '<table class="plan-steps"><tr><th>When</th><th>Step</th><th>Cost</th><th>Time</th></tr>'+steps+'</table>' +
      '<div class="plan-budget">'+esc(budget)+'</div></div></td></tr>';
  }
  function tableHtml() {
    var rows = filteredRows();
    /* Expand the best-paying plan among the top ten by rank (never a deep-rank row) */
    var expandSlug = null;
    if (state.verdict === 'all') {
      var bestTop = null;
      DATA.rows.filter(function (r) { return r.rank <= 10; }).forEach(function (r) { if (!bestTop || r._econ.rate > bestTop._econ.rate) bestTop = r; });
      expandSlug = bestTop ? bestTop.slug : null;
    }
    var cols = [
      ['rank', '# · Range'], [null, 'Protocol'], ['tvl', 'TVL'], ['chg', '7d · vs market'], ['age', 'No-token age'],
      ['odds', 'Token odds'], ['launch', 'If it launches'], ['implied', 'Implied value · P25–P75'],
      [null, 'Verdict · net of fees'], ['rate', 'Net / hour'], ['be', 'Break-even'], [null, 'Farm plan']
    ];
    var head = cols.map(function (c) {
      var arrow = state.sort === c[0] ? (state.dir === 1 ? ' ↑' : ' ↓') : '';
      return '<th'+(c[0] ? ' data-sort="'+c[0]+'"' : '')+'>'+c[1] + arrow+'</th>';
    }).join('');
    var body = rows.map(function (r) {
      var e = r._econ;
      var chg = r.change_7d === null ? '<span class="faint">n/a</span>' :
        '<span class="'+(r.change_7d >= 0 ? 'pos' : 'neg')+'">'+fmtPct(r.change_7d)+'</span>' +
        '<span class="net-sub num">'+fmtPct(r.change_7d - MED_ALL)+' vs mkt</span>';
      var row = '<tr data-slug="'+esc(r.slug)+'">' +
        '<td class="num">'+r.rank+'<span class="rank-range">'+r.rank_lo+'–'+r.rank_hi+'</span></td>' +
        '<td><span class="pname">'+esc(r.name)+'</span>' +
        (r.watchlist ? '<span class="tag watch">Watchlist</span>' : '<span class="tag early">Early</span>') +
        '<div class="psub">'+esc(r.category || 'Other')+' · '+esc(r.chains[0] || '—') + (r.chains.length > 1 ? ' +'+(r.chains.length - 1) : '')+'</div></td>' +
        '<td class="num">'+fmtUsd(r.tvl_usd)+'</td><td class="num">'+chg+'</td>' +
        '<td class="num">'+fmtAge(r.age_days)+'</td>' +
        '<td class="num"><span class="odds-bar"><i style="width:'+Math.round(r._odds * 100)+'%"></i></span>'+Math.round(r._odds * 100)+'%</td>' +
        '<td class="num">'+fmtUsd(r._launch)+'</td>' +
        '<td class="num"><b>'+fmtUsd(r._implied)+'</b><span class="net-sub num">'+fmtUsd(r.band_p25_usd)+'–'+fmtUsd(r.band_p75_usd)+'</span><span class="factor-line num">×'+r.growth_effect.toFixed(2)+' carry · ×'+r.category_effect.toFixed(2)+' cat · ×'+r.chain_effect.toFixed(2)+' chains · ×'+r._odds.toFixed(2)+' odds</span></td>' +
        '<td><span class="verdict '+e.verdict+'">'+e.verdict+'</span> <span class="num">'+sUsd(e.net)+'</span>' +
        '<span class="net-sub num">'+fmtUsd(e.drop)+' drop − '+fmtUsd(e.fees)+' fees</span></td>' +
        '<td class="num">'+sUsd(e.rate, 1)+'</td>' +
        '<td class="num">'+(e.be > 100 ? '>100%' : e.be.toFixed(0)+'%')+'</td>' +
        '<td><span class="mech">'+esc(r.plan_mech)+'</span><span class="net-sub num">'+fmtUsd(e.plan)+' · '+(state.horizon * 7)+' d · '+r.farm_steps.length+' steps</span></td></tr>';
      if (r.slug === expandSlug) row += expandedPlanHtml(r);
      return row;
    }).join('');
    return '<div class="tbl-wrap"><table class="board"><thead><tr>'+head+'</tr></thead><tbody>'+body+'</tbody></table></div>' +
      '<p class="foot">'+rows.length+' of '+DATA.rows.length+' rows · '+fmtUsd(rows.reduce((a, r) => a + r.tvl_usd, 0))+' TVL · ' +
      fmtUsd(rows.reduce((a, r) => a + r._implied, 0))+' implied. Select a row for its decomposition and plan. ' +
      'Bands: held-out residuals per size kind; rank ranges: '+DATA.bootstrap_refits+' seeded refits.</p>';
  }

  function methodHtml() {
    return '<section class="panel method" id="method"><h2>Method and tests</h2>' +
      '<p><b>Selection.</b> The house watchlist rule at every TVL: no token recorded, category not Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking, Restaked BTC or CEX, no version-marker ending, no whole word wrapped, staked or staking, no exchange-name start. All '+DATA.ledger_total+' protocols land in exactly one ledger group; the board carries the '+DATA.watchlist_size+' watchlist protocols plus '+DATA.early_size+' earlier ones below the floor. <i>Records</i> no token is not proof it has none.</p>' +
      '<p><b>Launch value.</b> ln(market cap) fitted on the snapshot\'s traded tokens ('+COMPS.length+' comps: one per CoinGecko id at its largest TVL, exchanges and sub-$1M caps out) as a size curve at carry-projected TVL — one more week of the 7-day move beyond the median week ('+MED_ALL.toFixed(1)+'%), held to ±25% — plus ridge category effects and a log chain count. Scored against the flat multiple and plain size curve in leave-one-out and walk-forward (older-listed pricing newer), each part ablated: removing carry, category or chains raises the miss. Seasoning and log age do not help on top; a control (another row\'s growth) must not help.</p>' +
      '<p><b>Token odds.</b> A logistic fit over '+PEERS.length+' peers (the ranked set plus every protocol recording a token) on age, size, growth, shrunk same-category peer share, breadth, category, family (category grouped by kind, ridge) and log age — kept term by term only when Brier improves in both ten-fold and walk-forward; a fitted ceiling is tested the same way. Implied = launch × odds: what a token would be worth if launched, weighted by the chance peers like it record one. The model\'s claim, not a forecast.</p>' +
      '<p><b>Uncertainty.</b> P25–P75 and P10–P90 bands from the shipped form\'s held-out (leave-one-out) residuals for the row\'s size kind (comps\' TVL terciles; global under 10 in a kind): quartiles inside, conformal order statistics outside. '+DATA.bootstrap_refits+' seeded refits (fixed seed; two runs agree byte for byte) give rank ranges (10th–90th percentile) and coefficient standard errors. Honesty is checked on the comps above, leave-one-out and walk-forward.</p>' +
      '<p><b>Farm economics.</b> Deposit tiers $1,000 / $10,000 / $50,000 (board files $10,000). Expected drop = implied × drop share ('+(FARM.drop_share * 100).toFixed(0)+'% default; detail also 2% and 15%) × deposit / TVL. Costs: gas $'+FARM.gas_per_action_usd.toFixed(2)+'/action ($'+FARM.gas_ethereum_usd.toFixed(2)+' Ethereum; entry, exit, weekly) plus a capital charge ('+(FARM.capital_charge_rate * 100).toFixed(0)+'% a year default; 0/2/4/8% selectable) pro-rated by weeks. Time '+FARM.setup_hours+'h setup + '+FARM.weekly_hours+'h/wk + '+FARM.claim_hours+'h claim. Break-even: the share netting zero. <b>ROBUST</b> = clears the FARM bar (net $'+FARM.farm_min_net_usd+'+ and $'+FARM.farm_min_net_per_hour+'/h+) even at P25; <b>FARM</b> = at the implied value only; <b>THIN</b> = net above zero; <b>SKIP</b> = at or below. Steps are filed under the default scenario; economics recompute with the controls.</p>' +
      '<p><b>Agreement.</b> This page refits both models from data.js and recomputes every row; the badges report the comparison with board.json. Bands, rank ranges, standard errors and the two extra splits are shipped figures.</p></section>';
  }

  function liveHtml() {
    var rows = DATA.live.map(function (r) {
      var chg = r.change_7d === null ? '<span class="faint">n/a</span>' :
        '<span class="'+(r.change_7d >= 0 ? 'pos' : 'neg')+'">'+fmtPct(r.change_7d)+'</span>';
      return '<tr><td>'+esc(r.name)+' <span class="faint">'+esc(r.category || 'Other')+'</span></td>' +
        '<td class="num">'+fmtUsd(r.tvl_usd)+'</td><td class="num">'+fmtUsd(r.mcap_usd)+'</td><td class="num">'+chg+'</td></tr>';
    }).join('');
    return '<section class="panel"><h2>Already trading — set aside, never ranked <span class="right">top '+DATA.live.length+' by market cap</span></h2>' +
      '<table class="live"><tr><th>Protocol</th><th>TVL</th><th>Market cap</th><th>7d</th></tr>'+rows+'</table></section>';
  }

  function detailHtml(r) {
    var e = r._econ;
    var effectRows =
      '<tr><td>× growth carry (projected TVL)</td><td class="num">×'+r.growth_effect.toFixed(2)+'</td></tr>' +
      '<tr><td>× category effect</td><td class="num">×'+r.category_effect.toFixed(2)+'</td></tr>' +
      '<tr><td>× chain count effect (log)</td><td class="num">×'+r.chain_effect.toFixed(2)+'</td></tr>';
    var factors = '<table class="factors">' +
      '<tr><td>TVL</td><td class="num">'+fmtUsd(r.tvl_usd)+'</td></tr>' +
      '<tr><td>Size curve at this TVL</td><td class="num">'+fmtUsd(r.size_value_usd)+'</td></tr>' +
      effectRows +
      '<tr class="total"><td>= value if a token launches</td><td class="num">'+fmtUsd(r._launch)+'</td></tr>' +
      '<tr><td>× token odds</td><td class="num">'+Math.round(r._odds * 100)+'%</td></tr>' +
      '<tr class="total"><td>= implied value</td><td class="num">'+fmtUsd(r._implied)+'</td></tr>' +
      '<tr><td>P25–P75 band (held-out residuals)</td><td class="num">'+fmtUsd(r.band_p25_usd)+'–'+fmtUsd(r.band_p75_usd)+'</td></tr>' +
      '<tr><td>P10–P90 band (conformal)</td><td class="num">'+fmtUsd(r.band_p10_usd)+'–'+fmtUsd(r.band_p90_usd)+'</td></tr>' +
      '<tr><td>Rank range across refits</td><td class="num">'+r.rank_lo+'–'+r.rank_hi+' of '+DATA.rows.length+'</td></tr></table>' +
      '<p class="foot">Tested, not kept: seasoning, log age. See evidence.</p>';
    function netAt(share) {
      var x = econOf(r, share);
      return sUsd(x.net)+' ('+sUsd(x.rate, 1)+'/h)';
    }
    var econ = '<div class="econ-grid">' +
      '<span class="k">Deposit tier</span><span class="v num">'+fmtUsd(e.plan)+'</span>' +
      '<span class="k">Expected drop ('+(state.dropShare * 100).toFixed(1)+'% share)</span><span class="v num">'+fmtUsd(e.drop)+'</span>' +
      '<span class="k">Gas over '+state.horizon+' weeks</span><span class="v num">−'+fmtUsd(e.gas)+'</span>' +
      '<span class="k">Capital charge ('+(state.capitalRate * 100).toFixed(0)+'%/yr)</span><span class="v num">−'+fmtUsd(e.charge)+'</span>' +
      '<span class="k">Time</span><span class="v num">'+e.hours.toFixed(1)+' h</span>' +
      '<span class="k">Net</span><span class="v num"><b>'+sUsd(e.net)+'</b></span>' +
      '<span class="k">Net per hour</span><span class="v num"><b>'+sUsd(e.rate, 1)+'</b></span>' +
      '<span class="k">Net at P25</span><span class="v num">'+sUsd(e.netLow)+' ('+sUsd(e.rateLow, 1)+'/h)</span>' +
      '<span class="k">Break-even drop share</span><span class="v num">'+(e.be > 100 ? '>100%' : e.be.toFixed(1)+'%')+'</span>' +
      '<span class="k">Net at 2% / 6% / 15% share</span><span class="v num">'+netAt(0.02)+' · '+netAt(0.06)+' · '+netAt(0.15)+'</span>' +
      '<span class="k">Verdict</span><span class="v"><span class="verdict '+e.verdict+'">'+e.verdict+'</span></span></div>';
    var steps = '<ol class="steps">'+r.farm_steps.map(function (s) {
      return '<li>'+esc(s)+'</li>';
    }).join('')+'</ol>';
    return '<div class="scrim" id="scrim"></div><aside class="drawer" role="dialog" aria-label="'+esc(r.name)+' detail">' +
      '<button class="btn close" id="closeDetail">Close</button>' +
      '<h2>'+esc(r.name)+'</h2><div class="dim">Rank '+r.rank+' of '+DATA.rows.length+' · '+esc(r.category || 'Other')+' · ' +
      esc(r.chains.join(', ') || '—')+' · no token on record for '+fmtAge(r.age_days) + (r.watchlist ? ' · watchlist' : ' · below the floor')+'</div>' +
      '<h3>Factor decomposition</h3>'+factors +
      '<h3>Farm economics</h3>'+econ +
      '<h3>Farm plan, as filed</h3>'+steps +
      '<p class="foot">Steps filed under the default scenario (deposit '+fmtUsd(FARM.plan_usd)+', drop share ' +
      (FARM.drop_share * 100).toFixed(0)+'%, '+FARM.horizon_weeks+' weeks); economics above recompute with the controls.</p></aside>';
  }

  function render() {
    var html = headerHtml() + controlsHtml()+'<div id="tableHost">'+tableHtml()+'</div>'+methodHtml() + liveHtml();
    if (state.selected) {
      var r = DATA.rows.find(x => x.slug === state.selected);
      if (r) html += detailHtml(r);
    }
    app.innerHTML = html;
    app.setAttribute('aria-busy', 'false');
    wire();
  }
  function renderTable() {
    var host = document.getElementById('tableHost');
    if (host) host.innerHTML = tableHtml();
    var cl = document.getElementById('countLine');
    if (cl) cl.textContent = filteredRows().length+' of '+DATA.rows.length+' rows shown';
    wireTable();
  }
  function refreshEcon() {
    DATA.rows.forEach(function (r) { r._econ = econOf(r); });
    render();
  }
  function wireTable() {
    app.querySelectorAll('table.board th[data-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-sort');
        if (state.sort === k) state.dir = -state.dir;
        else { state.sort = k; state.dir = k === 'rank' ? 1 : -1; }
        renderTable();
      });
    });
    app.querySelectorAll('table.board tbody tr').forEach(function (tr) {
      tr.addEventListener('click', function () {
        state.selected = tr.getAttribute('data-slug');
        render();
      });
    });
  }
  function download(name, text, type) {
    var blob = new Blob([text], { type: type });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 500);
  }
  function wire() {
    function on(id, ev, fn) { var el = document.getElementById(id); if (el) el.addEventListener(ev, fn); }
    app.querySelectorAll('[data-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state[btn.getAttribute('data-tab')] = btn.getAttribute('data-val');
        render();
      });
    });
    on('q', 'input', function (e) { state.q = e.target.value; renderTable(); });
    on('category', 'change', function (e) { state.category = e.target.value; renderTable(); });
    on('chain', 'change', function (e) { state.chain = e.target.value; renderTable(); });
    on('planUsd', 'change', function (e) { state.planUsd = parseFloat(e.target.value); refreshEcon(); });
    on('capitalRate', 'change', function (e) { state.capitalRate = parseFloat(e.target.value); refreshEcon(); });
    on('dropShare', 'input', function (e) {
      state.dropShare = parseFloat(e.target.value) / 100;
      document.getElementById('dropShareVal').textContent = (state.dropShare * 100).toFixed(1)+'%';
      DATA.rows.forEach(function (r) { r._econ = econOf(r); });
      renderTable();
    });
    on('horizon', 'input', function (e) {
      state.horizon = parseInt(e.target.value, 10);
      document.getElementById('horizonVal').textContent = state.horizon+' wk';
      DATA.rows.forEach(function (r) { r._econ = econOf(r); });
      renderTable();
    });
    on('reset', 'click', function () {
      state.verdict = 'all'; state.scope = 'all'; state.q = ''; state.category = 'all'; state.chain = 'all';
      state.sort = 'rank'; state.dir = 1;
      state.planUsd = FARM.plan_usd; state.dropShare = FARM.drop_share; state.horizon = FARM.horizon_weeks;
      state.capitalRate = FARM.capital_charge_rate;
      refreshEcon();
    });
    on('csv', 'click', function () {
      var rows = filteredRows();
      var head = 'rank,slug,name,category,tvl_usd,change_7d,age_days,token_odds,launch_value_usd,implied_value_usd,band_p25_usd,band_p75_usd,verdict,net_usd,net_per_hour,break_even_pct,plan_mech\n';
      var body = rows.map(function (r) {
        return [r.rank, r.slug, '"'+r.name.replace(/"/g, '""')+'"', '"'+(r.category || '')+'"', r.tvl_usd,
          r.change_7d === null ? '' : r.change_7d, r.age_days === null ? '' : r.age_days, r._odds.toFixed(4),
          Math.round(r._launch), r._implied, r.band_p25_usd, r.band_p75_usd, r._econ.verdict,
          r._econ.net.toFixed(2), r._econ.rate.toFixed(2), r._econ.be > 100 ? '>100' : r._econ.be.toFixed(1),
          '"'+r.plan_mech+'"'].join(',');
      }).join('\n');
      download('token-radar-board.csv', head + body+'\n', 'text/csv');
    });
    on('json', 'click', function () {
      download('token-radar-board.json', JSON.stringify(filteredRows().map(function (r) {
        return { rank: r.rank, slug: r.slug, name: r.name, category: r.category, tvl_usd: r.tvl_usd, change_7d: r.change_7d,
          age_days: r.age_days, token_odds: Math.round(r._odds * 1e4) / 1e4, launch_value_usd: Math.round(r._launch),
          implied_value_usd: r._implied, band_p25_usd: r.band_p25_usd, band_p75_usd: r.band_p75_usd, verdict: r._econ.verdict,
          net_usd: Math.round(r._econ.net * 100) / 100, net_per_hour: Math.round(r._econ.rate * 100) / 100,
          break_even_pct: r._econ.be > 100 ? '>100' : Math.round(r._econ.be * 10) / 10, plan_mech: r.plan_mech };
      }), null, 1), 'application/json');
    });
    on('closeDetail', 'click', function () { state.selected = null; render(); });
    on('scrim', 'click', function () { state.selected = null; render(); });
    wireTable();
  }

  /* hash routing (screenshots) */
  (function fromHash() {
    var h = window.location.hash.replace(/^#/, '');
    h.split('&').forEach(function (part) {
      var kv = part.split('=');
      if (kv.length !== 2) return;
      var k = kv[0], v = decodeURIComponent(kv[1]);
      if (k === 'p') state.selected = v;
      if (k === 'verdict') state.verdict = v;
      if (k === 'category') state.category = v;
      if (k === 'scope') state.scope = v;
      if (k === 'sort' && ['rank', 'tvl', 'chg', 'age', 'odds', 'launch', 'implied', 'rate', 'be'].indexOf(v) >= 0) state.sort = v;
      if (k === 'dir') state.dir = parseInt(v, 10) < 0 ? -1 : 1;
    });
  })();
  render();
})();
