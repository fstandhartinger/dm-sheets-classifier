(function () {
  'use strict';
  var root = document.getElementById('tool');
  if (!root) return;
  var C = JSON.parse(document.getElementById('cfg').textContent), T = C.t, LS = window.localStorage;
  var $ = function (id) { return document.getElementById(id); };
  var fmt = function (n) { return Number(n).toLocaleString(C.lang === 'de' ? 'de-DE' : 'en-US'); };
  var say = function (s, v) { return s.replace(/\{(\w+)\}/g, function (_, k) { return v[k]; }).replace(/\b1 (row|text)s\b/, '1 $1').replace(/\b1 (Zeile|Text)e?n\b/, '1 $1'); };
  var S = { name: '', table: [], header: true, col: 0, sep: ',', rows: [], labels: [], view: 'all', page: 1, busy: false, stop: false, sample: null, limited: false, left: null };
  var PAGE = 100;

  function key() { try { return LS.getItem('dm_key') || ''; } catch (e) { return ''; } }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function track(e) { try { navigator.sendBeacon('/api/event', JSON.stringify({ e: e, p: location.pathname })); } catch (x) { /* optional */ } }
  function message(text, kind) { var m = $('msg'); m.textContent = text || ''; m.className = 'msg' + (kind ? ' ' + kind : ''); m.hidden = !text; }

  // ---- reading files -------------------------------------------------
  function parseCSV(s) {
    s = s.replace(/^\uFEFF/, '');
    var head = s.slice(0, 5000), best = ',', max = -1;
    [',', ';', '\t', '|'].forEach(function (d) {
      var n = 0, q = false;
      for (var i = 0; i < head.length; i++) { var c = head[i]; if (c === '"') q = !q; else if (!q && c === d) n++; else if (!q && c === '\n') break; }
      if (n > max) { max = n; best = d; }
    });
    var out = [], row = [], cell = '', quoted = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (quoted) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; }
      else if (ch === '"' && cell === '') quoted = true;
      else if (ch === best) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); cell = ''; out.push(row); row = []; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); out.push(row); }
    S.sep = best;
    return out;
  }
  function decode(buf) {
    var b = new Uint8Array(buf);
    if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1252').decode(buf); }
  }
  var lib;
  function sheetLib() {
    lib = lib || new Promise(function (ok, no) { var s = el('script'); s.src = root.dataset.xlsx; s.onload = function () { ok(window.XLSX); }; s.onerror = function () { lib = null; no(new Error(T.err_lib)); }; document.head.appendChild(s); });
    return lib;
  }
  function openFile(file) {
    if (!file) return;
    message('');
    var book = null;
    if (file.size > 25e6) return message(T.err_size, 'bad');
    file.arrayBuffer().then(function (buf) {
      if (/\.(xlsx|xlsm|xls|ods)$/i.test(file.name)) return sheetLib().then(function (X) {
        var wb = X.read(buf, { cellNF: true, cellStyles: true }), ws = wb.Sheets[wb.SheetNames[0]], ref = X.utils.decode_range(ws['!ref'] || 'A1');
        S.sep = ','; ref.s = { r: 0, c: 0 }; // count from A1, so that row 5 of the file stays row 5
        book = wb;
        return X.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', blankrows: true, range: ref });
      });
      if (!/\.(csv|tsv|txt)$/i.test(file.name)) throw new Error(T.err_type);
      return parseCSV(decode(buf));
    }).then(function (t) { load(t, file.name, true, null, book); }).catch(function (e) { message(e && e.message === T.err_type || e && e.message === T.err_lib ? e.message : T.err_read, 'bad'); });
  }

  function blank(r) { return !r.some(function (c) { return String(c == null ? '' : c).trim() !== ''; }); }
  function load(table, name, header, sample, book) {
    var end = table.length, top = 0, width = 0, best = 0, score = -1;
    while (end && blank(table[end - 1])) end--;
    table = table.slice(0, end); // empty rows inside the table stay where they are
    if (!end) return message(T.err_empty, 'bad');
    while (blank(table[top])) top++;
    if (end - top < 2) header = false; // a single row is a text, not a header
    S.table = table; S.top = top; S.name = name; S.header = header; S.sample = sample || null; S.book = book || null;
    table.forEach(function (r) { if (r.length > width) width = r.length; });
    S.width = width;
    var body = table.slice(top + (header ? 1 : 0), top + 60);
    for (var c = 0; c < Math.min(width, 500); c++) {
      var sum = 0;
      body.forEach(function (r) { var v = String(r[c] == null ? '' : r[c]); if (/[a-zäöüß]{2,}/i.test(v)) sum += Math.min(v.length, 400); });
      if (sum > score) { score = sum; best = c; }
    }
    S.col = best;
    $('hdr').checked = header; $('hdr').disabled = end - top < 2;
    $('source').hidden = !!sample; $('fname').textContent = name;
    columns(); reset();
  }
  function columns() {
    var sel = $('col'), head = S.table[S.top]; sel.textContent = '';
    for (var k = 0; k < S.width; k++) { var o = el('option', '', (S.header && head[k]) || say(T.column, { n: k + 1 })); o.value = k; sel.appendChild(o); }
    sel.value = S.col;
  }
  function first() { return S.top + (S.header ? 1 : 0); }
  function reset() {
    S.rows = S.table.slice(first()).map(function (r, i) { return { i: i, src: r, text: String(r[S.col] == null ? '' : r[S.col]) }; });
    S.limited = false; S.page = 1; S.view = 'all';
    $('after').hidden = true;
    draw();
  }

  // ---- categories ----------------------------------------------------
  function readLabels() {
    var seen = new Set();
    return $('labels').value.split('\n').map(function (l) {
      var m = l.match(/^\s*([^:]+?)\s*(?::\s*(.*?)\s*)?$/); return m && { name: m[1], description: m[2] || '' };
    }).filter(function (l) { return l && l.name && !seen.has(l.name) && seen.add(l.name); });
  }

  // ---- drawing -------------------------------------------------------
  function limit() { return Number($('thr').value) / 100; }
  function unsure(r) { return !!r.label && !r.ok && r.conf < limit(); }
  function openRows() { return S.rows.filter(function (r) { return r.text.trim() && !r.label; }); }
  function draw() {
    var done = S.rows.filter(function (r) { return r.label; }), check = done.filter(unsure);
    $('t-all').textContent = say(T.tab_all, { n: fmt(S.rows.length) });
    $('t-check').textContent = say(T.tab_check, { n: fmt(check.length) });
    $('t-all').setAttribute('aria-pressed', S.view === 'all'); $('t-check').setAttribute('aria-pressed', S.view === 'check');
    $('t-check').disabled = !check.length && S.view !== 'check';
    $('csv').disabled = $('xlsx').disabled = !done.length || S.busy;
    var list = S.view === 'check' ? check.slice().sort(function (a, b) { return a.conf - b.conf; }) : S.rows;
    var body = $('rows'); body.textContent = '';
    list.slice(0, S.page * PAGE).forEach(function (r) { body.appendChild(line(r)); });
    if (!list.length) { var tr = el('tr'), td = el('td', 'none', T.all_checked); td.colSpan = 4; tr.appendChild(td); body.appendChild(tr); }
    $('more').hidden = list.length <= S.page * PAGE;
    button();
  }
  function line(r) {
    var tr = el('tr', unsure(r) ? 'unsure' : r.ok ? 'ok' : ''), a = el('td', 'num', fmt(r.i + 1)), b = el('td', 'txt', r.text), c = el('td', 'lab'), d = el('td', 'conf');
    if (r.label) {
      var s = el('select'); s.setAttribute('aria-label', say(T.cat_for, { n: r.i + 1 }));
      S.labels.forEach(function (l) { var o = el('option', '', l.name); s.appendChild(o); });
      s.value = r.label;
      s.onchange = function () { r.label = s.value; approve(r); };
      c.appendChild(s);
      var bar = el('span', 'bar'), fill = el('i'); fill.style.width = Math.round(r.conf * 100) + '%'; bar.appendChild(fill);
      d.appendChild(bar); d.appendChild(el('b', '', r.ok ? T.checked : Math.floor(r.conf * 100) + ' %'));
      if (unsure(r)) { var y = el('button', 'yes', T.right); y.type = 'button'; y.onclick = function () { approve(r); }; d.appendChild(y); }
    } else { c.textContent = r.err ? T['row_' + r.err] || T.row_unavailable : r.busy ? '…' : '–'; if (r.err) c.className += ' bad'; }
    [a, b, c, d].forEach(function (x) { tr.appendChild(x); });
    return tr;
  }
  function approve(r) { if (!S.reviewed) { S.reviewed = true; track('review'); } r.ok = true; draw(); summary(); }
  function button() {
    var n = openRows().length, go = $('go');
    if (S.busy) { go.textContent = T.stop; go.classList.add('ghost'); return; }
    var cap = !key() && !S.sample ? Math.min(n, C.free) : n;
    go.classList.remove('ghost'); go.disabled = false;
    if (n && buyNext()) { go.textContent = n > 25000 ? T.go_buy_big : T.go_buy; return; }
    go.textContent = n ? say(S.rows.some(function (r) { return r.label; }) ? T.go_rest : T.go, { n: fmt(cap) }) : T.again;
  }
  function buyNext() { return S.limited && !key() && !S.sample; } // the free rows are used up: the main button leads on
  function summary() {
    var done = S.rows.filter(function (r) { return r.label; });
    $('sum').parentNode.hidden = !done.length;
    if (!done.length && !S.limited) { $('after').hidden = true; return; }
    var check = done.filter(unsure).length, failed = S.rows.filter(function (r) { return r.err && r.err !== 'empty'; }).length;
    $('after').hidden = false;
    $('sum').textContent = check ? say(T.sum, { n: fmt(done.length), c: fmt(check) }) : say(T.sum_none, { n: fmt(done.length) });
    $('sumcheck').hidden = !check; $('sumcheck').textContent = say(T.check_now, { c: fmt(check) });
    var dist = $('dist'); dist.textContent = '';
    var counts = S.labels.map(function (l) { return [l.name, done.filter(function (r) { return r.label === l.name; }).length]; }).sort(function (a, b) { return b[1] - a[1]; }), top = counts.length && counts[0][1] || 1;
    counts.slice(0, 8).forEach(function (c) {
      var li = el('li'), bar = el('span', 'dbar'), f = el('i'); f.style.width = (c[1] / top * 100) + '%'; bar.appendChild(f);
      li.appendChild(el('span', 'dn', c[0])); li.appendChild(bar); li.appendChild(el('b', '', fmt(c[1]))); dist.appendChild(li);
    });
    var rest = openRows().length;
    $('upsell').textContent = S.limited && rest ? say(rest > 25000 ? T.up_rest_big : T.up_rest, { n: fmt(rest) }) : failed ? say(T.up_failed, { n: fmt(failed) }) : T.up;
    $('ownh').textContent = S.sample ? T.own_h : T.more_h; $('buy').hidden = !!key() && !S.limited;
  }

  // ---- classifying ---------------------------------------------------
  async function run() {
    if (S.busy) { S.stop = true; return; }
    if (openRows().length && buyNext()) { document.querySelector('#buy form[action*="/' + (openRows().length > 25000 ? 'solo' : 'pack') + '"]').requestSubmit(); return; }
    var labels = readLabels();
    message('');
    if (labels.length < 2) return message(T.err_labels, 'bad');
    if (labels.length > 50) return message(T.err_many, 'bad');
    if (labels.reduce(function (n, l) { return n + l.name.length + l.description.length; }, 0) > 3000) return message(T.err_label_text, 'bad');
    if (!S.rows.length) return message(T.err_empty, 'bad');
    var same = JSON.stringify(labels) === JSON.stringify(S.labels);
    if (!same || !openRows().length) S.rows.forEach(function (r) { delete r.label; delete r.conf; delete r.ok; });
    S.rows.forEach(function (r) { delete r.err; });
    S.labels = labels; S.limited = false; S.view = 'all';
    // identical texts are sent and counted once
    var groups = new Map(), order = [];
    openRows().forEach(function (r) { var t = r.text.trim(); if (!groups.has(t)) { groups.set(t, []); order.push(t); } groups.get(t).push(r); });
    var size = order.length > 1000 ? 100 : 10, left = null, fail = null, finished = 0, total = order.length, t0 = Date.now();
    var prog = $('prog'), h = { 'content-type': 'application/json' };
    if (key()) h.authorization = 'Bearer ' + key();
    S.busy = true; S.stop = false; track('run');
    prog.hidden = false; prog.firstElementChild.style.width = '2%';
    draw();
    if (window.innerWidth < 981) document.querySelector('#tool .main').scrollIntoView({ block: 'start', behavior: 'smooth' });

    async function step() {
      if (left === 0) { fail = { code: 'free_limit' }; return; }
      var part = order.splice(0, left === null ? size : Math.min(size, left)), r, d;
      if (left !== null) left -= part.length;
      try {
        r = await fetch('/api/classify', { method: 'POST', headers: h, body: JSON.stringify({ rows: part, labels: S.labels }) });
        d = await r.json();
      } catch (e) { fail = fail || { code: 'network' }; return; }
      if (r.status !== 200) {
        if (r.status === 402 && d.remaining > 0 && part.length > 1) { // take fewer rows and go on
          order = part.concat(order); size = Math.max(1, Math.floor(part.length / 2)); left = d.remaining; return;
        }
        fail = fail || { code: d.error, text: d.message }; return;
      }
      if (left === null && !S.sample) left = d.remaining;
      part.forEach(function (t, i) { groups.get(t).forEach(function (r) { var x = d.results[i]; if (x.error) r.err = x.error; else { r.label = x.label; r.conf = x.confidence; } }); });
      finished += part.length;
      prog.firstElementChild.style.width = Math.max(2, finished / total * 100) + '%';
      var eta = (Date.now() - t0) / finished * (total - finished) / 60000;
      $('live').textContent = say(T.progress, { a: fmt(finished), n: fmt(total) }) + (eta > 1 ? ' ' + say(T.eta, { m: Math.ceil(eta) }) : '');
      draw();
    }
    async function lane() { while (order.length && !S.stop && !fail) await step(); }
    if (order.length) await step(); // the first request tells how many rows are left
    await Promise.all([lane(), lane(), lane()]);

    S.busy = false; prog.hidden = true; $('live').textContent = '';
    if (fail) {
      var c = fail.code, known = { invalid_key: T.err_key, key_ended: T.err_ended, unavailable: T.err_busy, busy: T.err_busy, network: T.err_net };
      if (c === 'free_limit' || c === 'allowance_used') { S.limited = true; left = 0; var m = key() ? T.err_allow : T.err_free; message(S.rows.some(function (r) { return r.label; }) ? m : m.split('. ')[0] + '.', 'warn'); }
      else message(known[c] || (C.lang === 'en' && fail.text) || T.err_generic, 'bad');
    }
    if (finished) track('done');
    draw(); summary();
    if (!key()) refreshNote(left);
  }
  function refreshNote(left) { if (left !== null && !S.sample) $('keynote').textContent = say(T.free_left, { n: fmt(left) }); }

  // ---- export --------------------------------------------------------
  // Three new columns next to the untouched original rows; row n of the file stays row n.
  function added() {
    var out = S.table.slice(0, first()).map(function (_, i) { return S.header && i === S.top ? T.x_head : ['', '', '']; });
    S.rows.forEach(function (r) { out.push(r.label ? [r.label, r.conf, r.ok ? T.x_ok : unsure(r) ? T.x_unsure : T.x_auto] : ['', '', r.text.trim() ? T.x_open : '']); });
    return out;
  }
  function table() {
    var add = added();
    return S.table.map(function (r, i) { var src = r.slice(); while (src.length < S.width) src.push(''); return src.concat(add[i]); });
  }
  // CSV has no cell types: a text that a spreadsheet would run as a formula gets a leading apostrophe. Plain numbers stay as they are.
  function safe(s) { return /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/.test(s) && !/^[+-]?[\d\s.,]*\d%?$/.test(s) ? "'" + s : s; }
  function save(blob, ext) {
    var a = el('a'); a.href = URL.createObjectURL(blob); a.download = (S.name || 'rows').replace(/\.[^.]+$/, '') + '-' + T.x_file + '.' + ext;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000); track('export');
  }
  function csv() {
    var sep = S.sep === '\t' ? '\t' : S.sep, bad = new RegExp('["\\n\\r' + (sep === '|' ? '\\|' : sep) + ']');
    var s = table().map(function (r) { return r.map(function (c) { c = typeof c === 'number' && sep === ';' ? String(c).replace('.', ',') : safe(String(c == null ? '' : c)); return bad.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(sep); }).join('\r\n');
    save(new Blob(['\uFEFF' + s], { type: 'text/csv;charset=utf-8' }), 'csv');
  }
  function xlsx() {
    sheetLib().then(function (X) {
      var wb = S.book;
      if (wb) X.utils.sheet_add_aoa(wb.Sheets[wb.SheetNames[0]], added(), { origin: { r: 0, c: S.width } }); // numbers and dates of the file stay numbers and dates
      else { wb = X.utils.book_new(); X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(table()), 'Classified'); }
      save(new Blob([X.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'xlsx');
    }).catch(function (e) { message(/32767/.test(e && e.message) ? T.err_long : T.err_lib, 'bad'); });
  }

  // ---- wiring --------------------------------------------------------
  function sample(id) {
    var s = C.samples.filter(function (x) { return x.id === id; })[0];
    document.querySelectorAll('[data-sample]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.sample === id); });
    $('labels').value = s.labels.join('\n'); $('paste').hidden = true; message('');
    load([[s.column]].concat(s.rows.map(function (r) { return [r]; })), s.id + '.csv', true, id);
  }
  function own() { document.querySelectorAll('[data-sample]').forEach(function (b) { b.setAttribute('aria-pressed', false); }); }
  function guard(f) { return function () { if (!S.busy) f.apply(null, arguments); }; }
  document.querySelectorAll('[data-sample]').forEach(function (b) { b.onclick = guard(function () { sample(b.dataset.sample); }); });
  $('file').onchange = guard(function () { own(); $('paste').hidden = true; openFile($('file').files[0]); $('file').value = ''; });
  $('pastebtn').onclick = guard(function () { var p = $('paste'); p.hidden = !p.hidden; if (!p.hidden) $('pastetxt').focus(); });
  $('pasteok').onclick = guard(function () {
    var v = $('pastetxt').value; if (!v.trim()) return message(T.err_empty, 'bad');
    own(); $('paste').hidden = true; message('');
    load(v.indexOf('\t') > -1 ? parseCSV(v) : v.split(/\r?\n/).map(function (l) { return [l]; }), T.pasted, false); S.sep = ',';
  });
  $('col').onchange = guard(function () { S.col = Number($('col').value); reset(); });
  $('hdr').onchange = guard(function () { S.header = $('hdr').checked; columns(); reset(); });
  $('thr').onchange = function () { draw(); summary(); };
  $('t-all').onclick = function () { S.view = 'all'; S.page = 1; draw(); };
  $('t-check').onclick = $('sumcheck').onclick = function () { S.view = 'check'; S.page = 1; draw(); $('results').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  $('more').onclick = function () { S.page++; draw(); };
  $('go').onclick = run; $('csv').onclick = csv; $('xlsx').onclick = xlsx;
  ['dragover', 'dragleave', 'drop'].forEach(function (n) {
    root.addEventListener(n, function (e) { e.preventDefault(); root.classList.toggle('drag', n === 'dragover'); if (n === 'drop' && !S.busy) { own(); openFile(e.dataTransfer.files[0]); } });
  });
  function keyState() {
    var k = key(), n = $('keynote'); n.textContent = T.free_note; $('buy').hidden = !!k; button();
    if (k) fetch('/api/key', { headers: { authorization: 'Bearer ' + k } }).then(function (r) { return r.json(); }).then(function (d) {
      n.textContent = d.active ? say(T.key_note, { n: fmt(d.remaining) }) : T.err_ended;
    }).catch(function () { /* note stays */ });
  }
  window.addEventListener('storage', function (e) {
    if (e.key === 'dm_key' && e.newValue) { keyState(); message(T.key_on, 'good'); summary(); }
  });
  sample(root.dataset.sampleId || C.samples[0].id); keyState();
}());
