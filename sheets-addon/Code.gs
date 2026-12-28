/**
 * DM Classifier for Google Sheets, by Decision Models
 * https://sheets.decisionmodels.io
 *
 * =DM_CLASSIFY(A2:A100, "Bug, Billing, Praise")          label for each row
 * =DM_CLASSIFY(A2:A100, "Bug, Billing, Praise", TRUE)    label + confidence (two columns)
 * =DM_YESPROB(A2:A100, "Is the customer angry?")         probability of "yes", 0 to 1
 * =DM_SCORE(A2:A100, "How urgent is this?")              score from 0 (very low) to 4 (very high)
 *
 * Only the cells you pass to a function or select in the menu are sent, over HTTPS, to sheets.decisionmodels.io.
 * The next line limits the script to this one spreadsheet; it cannot open your other files.
 * @OnlyCurrentDoc
 */
var DM_URL = 'https://sheets.decisionmodels.io/api/classify';
var DM_BATCH = 100;
var DM_CACHE_SECONDS = 21600;

function onInstall(e) { onOpen(e); }

function onOpen() {
  SpreadsheetApp.getUi().createMenu('DM Classifier')
    .addItem('Classify selected column…', 'dmClassifySelection')
    .addItem('Build review tab for unsure rows', 'dmBuildReview')
    .addItem('Write reviewed labels back', 'dmApplyReview')
    .addSeparator()
    .addItem('Set licence key…', 'dmSetKey')
    .addItem('Show remaining rows', 'dmShowUsage')
    .addToUi();
}

/**
 * Puts each text into exactly one of your categories.
 * @param {A2:A100} texts Cell or column with the texts.
 * @param {"Bug, Billing, Praise"} categories Comma-separated list, or a range with one category per cell.
 * @param {TRUE} with_confidence Optional. TRUE adds a second column with the confidence from 0 to 1.
 * @return The category for each row.
 * @customfunction
 */
function DM_CLASSIFY(texts, categories, with_confidence) {
  var labels = dmList_(categories);
  if (labels.length < 2) throw new Error('Give at least two categories, for example "Bug, Billing, Praise".');
  var res = dmAsk_(dmColumn_(texts), { kind: 'choice', labels: labels });
  return res.map(function (r) {
    if (!r) return with_confidence ? ['', ''] : [''];
    if (r.error) return with_confidence ? [dmError_(r), ''] : [dmError_(r)];
    return with_confidence ? [r.label, r.confidence] : [r.label];
  });
}

/**
 * Probability that the answer to your yes/no question is "yes".
 * @param {A2:A100} texts Cell or column with the texts.
 * @param {"Is the customer angry?"} question A yes/no question about the text.
 * @return A number from 0 to 1 for each row.
 * @customfunction
 */
function DM_YESPROB(texts, question) {
  if (!question) throw new Error('Add a yes/no question as the second argument.');
  return dmAsk_(dmColumn_(texts), { kind: 'yesno', question: String(question) })
    .map(function (r) { return [!r ? '' : r.error ? dmError_(r) : r.yes_probability]; });
}

/**
 * Rates each text on a scale.
 * @param {A2:A100} texts Cell or column with the texts.
 * @param {"How urgent is this?"} question What to rate.
 * @param {"Not urgent, Soon, Today"} levels Optional. Levels from low to high. Default: Very low to Very high (0 to 4).
 * @return A score for each row. 0 is the lowest level.
 * @customfunction
 */
function DM_SCORE(texts, question, levels) {
  if (!question) throw new Error('Add what to rate as the second argument.');
  var spec = { kind: 'score', question: String(question) };
  if (levels) spec.levels = dmList_(levels);
  return dmAsk_(dmColumn_(texts), spec)
    .map(function (r) { return [!r ? '' : r.error ? dmError_(r) : r.score]; });
}

// ---- menu actions: write plain values, so nothing recalculates ----

function dmClassifySelection() {
  var ui = SpreadsheetApp.getUi(), sheet = SpreadsheetApp.getActiveSheet(), sel = sheet.getActiveRange();
  if (!sel || sel.getNumColumns() !== 1) { ui.alert('Select the cells of one text column first (without the header).'); return; }
  var last = Math.min(sel.getLastRow(), sheet.getLastRow()), n = last - sel.getRow() + 1;
  if (n < 1) { ui.alert('The selected cells are empty.'); return; }
  var saved = PropertiesService.getDocumentProperties().getProperty('dm_labels') || '';
  var ask = ui.prompt('Classify ' + n + ' rows', 'Categories, separated by commas:' + (saved ? '\n(leave empty to reuse: ' + saved + ')' : ''), ui.ButtonSet.OK_CANCEL);
  if (ask.getSelectedButton() !== ui.Button.OK) return;
  var list = ask.getResponseText().trim() || saved, labels = dmList_(list);
  if (labels.length < 2) { ui.alert('Enter at least two categories.'); return; }
  var target = sheet.getRange(sel.getRow(), sel.getColumn() + 1, n, 2);
  if (!target.isBlank() && ui.alert('The two columns to the right already contain data. Overwrite them?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  PropertiesService.getDocumentProperties().setProperty('dm_labels', list);
  target.clearNote();
  var texts = sheet.getRange(sel.getRow(), sel.getColumn(), n, 1).getValues(), start = Date.now(), done = 0;
  while (done < n && Date.now() - start < 300000) { // Apps Script stops at 6 minutes
    var part = texts.slice(done, done + DM_BATCH), res;
    try { res = dmAsk_(part.map(function (r) { return String(r[0]); }), { kind: 'choice', labels: labels }); }
    catch (e) { ui.alert(done + ' of ' + n + ' rows are done.\n\n' + e.message); return; }
    sheet.getRange(sel.getRow() + done, sel.getColumn() + 1, part.length, 2)
      .setValues(res.map(function (r) { return !r ? ['', ''] : r.error ? [dmError_(r), ''] : [r.label, r.confidence]; }));
    done += part.length;
    SpreadsheetApp.flush();
    SpreadsheetApp.getActive().toast(done + ' of ' + n + ' rows', 'DM Classifier');
  }
  sheet.getRange(sel.getRow(), sel.getColumn() + 2, n, 1).setNumberFormat('0%');
  if (done < n) ui.alert(done + ' of ' + n + ' rows are done. Select the remaining rows and run it again.');
}

/** Copies all rows below 80% confidence into a tab called "DM Review". Select the text column first. */
function dmBuildReview() {
  var ui = SpreadsheetApp.getUi(), ss = SpreadsheetApp.getActive(), sheet = ss.getActiveSheet(), sel = sheet.getActiveRange();
  if (sheet.getName() === 'DM Review' || !sel || sel.getNumColumns() !== 1) { ui.alert('Select the text column you classified. Label and confidence must be in the two columns to its right.'); return; }
  var n = Math.min(sel.getLastRow(), sheet.getLastRow()) - sel.getRow() + 1;
  if (n < 1) { ui.alert('The selected cells are empty.'); return; }
  if (!dmFixValues_(ui, sheet, sel.getColumn() + 1, sel.getRow(), sel.getRow() + n - 1)) return;
  var rows = sheet.getRange(sel.getRow(), sel.getColumn(), n, 3).getValues(), out = [];
  var notes = sheet.getRange(sel.getRow(), sel.getColumn() + 1, n, 1).getNotes();
  rows.forEach(function (r, i) { if (typeof r[2] === 'number' && r[2] < 0.8 && notes[i][0] !== 'Reviewed: ' + r[1]) out.push([sel.getRow() + i, r[0], r[1], r[2], r[1]]); });
  if (!out.length) { ui.alert('No unreviewed row is below 80% confidence.'); return; }
  out.sort(function (a, b) { return a[3] - b[3]; });
  var rev = ss.getSheetByName('DM Review');
  if (rev) { if (ui.alert('Replace the existing tab "DM Review"?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return; ss.deleteSheet(rev); }
  rev = ss.insertSheet('DM Review');
  rev.getRange(1, 1, 1, 5).setValues([['Row', 'Text', 'Suggested', 'Confidence', 'Final label']]).setFontWeight('bold');
  rev.getRange(2, 2, out.length, 1).setNumberFormat('@'); // keep texts that start with "=" as text
  rev.getRange(2, 1, out.length, 5).setValues(out);
  rev.getRange(2, 4, out.length, 1).setNumberFormat('0%');
  rev.setColumnWidth(2, 480).setFrozenRows(1);
  var labels = dmList_(PropertiesService.getDocumentProperties().getProperty('dm_labels') || '');
  if (labels.length > 1) rev.getRange(2, 5, out.length, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(labels, true).build());
  PropertiesService.getDocumentProperties().setProperty('dm_review', JSON.stringify({ sheet: sheet.getSheetId(), col: sel.getColumn() }));
  ui.alert(out.length + ' of ' + n + ' rows need a look. Correct the column "Final label", then choose "Write reviewed labels back".');
}

/** Corrections cannot be written into the output of a formula. Turns the outputs that touch the selected rows into plain values, after asking. */
function dmFixValues_(ui, sheet, col, first, last) {
  var end = sheet.getLastRow(), all = sheet.getRange(1, col, end, 2), f = all.getFormulas(), v = all.getValues(), blocks = [];
  for (var i = 0; i < end; i++) {
    if (!/DM_CLASSIFY/i.test(f[i][0])) continue;
    // the output is as long as the range in the formula, or runs to the next formula if the range has no fixed end
    var ref = /DM_CLASSIFY\s*\(\s*(?:(?:'[^']*'|[^\s'"(),;!]+)!)?\$?[A-Z]+\$?(\d+)(?::\$?[A-Z]+\$?(\d+))?\s*[,;]/i.exec(f[i][0]);
    var stop = ref ? Math.min(end, i + 1 + (ref[2] ? Math.abs(ref[2] - ref[1]) : 0)) : end, j = i + 1;
    while (j < stop && !f[j][0]) j++;
    if (i < last && j >= first) { // rows i+1 to j
      var prev = blocks[blocks.length - 1];
      if (prev && prev[1] === i) prev[1] = j; else blocks.push([i, j]);
    }
    i = j - 1;
  }
  if (!blocks.length) return true;
  var bad = blocks.filter(function (b) { return /^(#(NAME|REF|ERROR|VALUE|N\/A|DIV)|Loading\.\.\.)/.test(String(v[b[0]][0])); })[0];
  if (bad) { ui.alert('The formula in row ' + (bad[0] + 1) + ' has no result yet or shows an error. Wait for it or correct it, then build the review tab again.'); return false; }
  if (ui.alert('The labels come from a formula. Turn them into fixed values, so that your corrections can be saved?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return false;
  blocks.forEach(function (b) {
    sheet.getRange(b[0] + 1, col, b[1] - b[0], 2).setValues(v.slice(b[0], b[1]).map(function (r, k) {
      var other = f[b[0] + k][1]; // keep a formula of your own in the second column
      return [r[0], other && !/DM_CLASSIFY/i.test(other) ? other : r[1]];
    }));
  });
  return true;
}

function dmApplyReview() {
  var ui = SpreadsheetApp.getUi(), ss = SpreadsheetApp.getActive(), rev = ss.getSheetByName('DM Review');
  var ref = JSON.parse(PropertiesService.getDocumentProperties().getProperty('dm_review') || 'null');
  var sheet = ref && ss.getSheets().filter(function (s) { return s.getSheetId() === ref.sheet; })[0];
  if (!rev || !sheet || rev.getLastRow() < 2) { ui.alert('Build the review tab first.'); return; }
  var written = 0, moved = 0;
  rev.getRange(2, 1, rev.getLastRow() - 1, 5).getValues().forEach(function (r) {
    if (!r[4]) return;
    if (String(sheet.getRange(r[0], ref.col).getValue()) !== String(r[1])) { moved++; return; } // never write into a row that changed
    sheet.getRange(r[0], ref.col + 1).setValue(r[4]).setNote('Reviewed: ' + r[4]);
    written++;
  });
  ui.alert(written + ' labels written.' + (moved ? ' ' + moved + ' rows were skipped because their text moved or changed.' : ''));
}

function dmSetKey() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Licence key', 'Paste your key. A free test key: sheets.decisionmodels.io/classify-text-google-sheets\n\nEveryone who can edit this spreadsheet can use the key.\n\nPrivacy: the texts you classify are sent to sheets.decisionmodels.io, processed in the EU and not stored. Details: sheets.decisionmodels.io/privacy', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  PropertiesService.getDocumentProperties().setProperty('dm_key', r.getResponseText().trim());
  dmShowUsage();
}

function dmShowUsage() {
  var r = UrlFetchApp.fetch(DM_URL.replace('classify', 'key'), { headers: { Authorization: 'Bearer ' + dmKey_() }, muteHttpExceptions: true });
  var d = JSON.parse(r.getContentText());
  SpreadsheetApp.getUi().alert(r.getResponseCode() === 200 ? d.remaining + ' of ' + d.rows + ' rows left.' : d.message);
}

// ---- helpers ----

function dmKey_() {
  var k = PropertiesService.getDocumentProperties().getProperty('dm_key');
  if (!k) throw new Error('Set your key first: menu DM Classifier > Set licence key.');
  return k;
}

function dmList_(v) {
  var a = Array.isArray(v) ? [].concat.apply([], v) : String(v == null ? '' : v).split(','), seen = new Set();
  return a.map(function (s) { return String(s).trim(); }).filter(function (s) { return s && !seen.has(s) && seen.add(s); });
}

function dmColumn_(v) {
  return Array.isArray(v) ? v.map(function (r) { return String(r[0] == null ? '' : r[0]); }) : [String(v == null ? '' : v)];
}

function dmError_(r) { return r.error === 'too_long' ? 'Text too long' : 'No answer, try again'; }

/** Returns one result per text (null for empty cells). Same text + same question = answered from your own cache. */
function dmAsk_(texts, spec) {
  var cache = CacheService.getDocumentCache(), key = dmKey_(), out = [], todo = [], base = JSON.stringify(spec);
  var ids = texts.map(function (t) {
    return t.trim() ? 'dm' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, base + '\n' + t, Utilities.Charset.UTF_8)) : null;
  });
  var hits = {};
  for (var c = 0; c < ids.length; c += 500) {
    var got = cache.getAll(ids.slice(c, c + 500).filter(function (x) { return x; }));
    for (var g in got) hits[g] = JSON.parse(got[g]);
  }
  var queued = {};
  ids.forEach(function (id, i) { if (id && !hits[id] && !queued[id]) { queued[id] = 1; todo.push(i); } });
  for (var s = 0; s < todo.length; s += DM_BATCH) {
    var part = todo.slice(s, s + DM_BATCH), body = JSON.parse(base);
    body.rows = part.map(function (i) { return texts[i]; });
    var r = UrlFetchApp.fetch(DM_URL, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
    var d;
    try { d = JSON.parse(r.getContentText()); } catch (e) { throw new Error('No connection to the classifier. Please try again.'); }
    if (r.getResponseCode() !== 200) throw new Error(d.message || 'Please try again.');
    var store = {};
    d.results.forEach(function (x, j) { var id = ids[part[j]]; hits[id] = x; if (!x.error) store[id] = JSON.stringify({ label: x.label, confidence: x.confidence, yes_probability: x.yes_probability, score: x.score }); });
    cache.putAll(store, DM_CACHE_SECONDS);
  }
  return ids.map(function (id) { return id ? hits[id] : null; });
}
