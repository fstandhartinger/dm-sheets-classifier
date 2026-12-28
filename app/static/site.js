(function () {
  'use strict';
  var de = document.documentElement.lang === 'de';
  function get() { try { return localStorage.getItem('dm_key') || ''; } catch (e) { return ''; } }
  document.querySelectorAll('[data-copy]').forEach(function (b) {
    b.onclick = function () {
      var t = document.getElementById(b.dataset.copy), old = b.textContent;
      navigator.clipboard.writeText(t.value || t.textContent).then(function () { b.textContent = de ? 'Kopiert' : 'Copied'; setTimeout(function () { b.textContent = old; }, 1600); });
    };
  });
  // success page: hand the key to the tab that is still open with the customer's file
  var fresh = document.getElementById('newkey');
  if (fresh) { try { localStorage.setItem('dm_key', fresh.textContent.trim()); } catch (e) { /* shown on the page anyway */ } history.replaceState(null, '', location.pathname); }

  var trial = document.getElementById('trial');
  if (trial) trial.onclick = function () {
    trial.disabled = true;
    fetch('/api/trial-key', { method: 'POST' }).then(function (r) { return r.json(); }).then(function (d) {
      document.getElementById('trialout').hidden = false;
      document.getElementById('trialkey').textContent = d.key || (de ? 'Heute wurden hier schon kostenlose Schlüssel erstellt. Bitte einen davon nutzen.' : d.message);
      trial.disabled = !!d.key;
    }).catch(function () { trial.disabled = false; });
  };

  var form = document.getElementById('keyform');
  if (!form) return;
  var input = document.getElementById('key'), out = document.getElementById('keyout'), bill = document.getElementById('billing');
  function show(k) {
    fetch('/api/key', { headers: { authorization: 'Bearer ' + k } }).then(function (r) { return r.json(); }).then(function (d) {
      bill.hidden = !d.billing;
      if (d.error) { out.textContent = de ? 'Dieser Schlüssel ist nicht bekannt. Bitte auf Tippfehler prüfen.' : d.message; return; }
      localStorage.setItem('dm_key', k);
      var f = function (n) { return n.toLocaleString(de ? 'de-DE' : 'en-US'); };
      out.textContent = !d.active ? (de ? 'Diese Lizenz ist beendet.' : 'This licence has ended.') : (de ? 'Aktiv. ' + f(d.remaining) + ' von ' + f(d.rows) + ' Zeilen übrig' : 'Active. ' + f(d.remaining) + ' of ' + f(d.rows) + ' rows left') + (d.expires ? (de ? ', gültig bis ' : ', valid until ') + d.expires : de ? ' in diesem Monat' : ' this month') + '.';
    }).catch(function () { out.textContent = de ? 'Keine Verbindung. Bitte erneut versuchen.' : 'No connection. Please try again.'; });
  }
  form.onsubmit = function (e) { e.preventDefault(); var k = input.value.trim(); if (k) show(k); };
  if (get()) { input.value = get(); show(get()); }
  bill.onclick = function () {
    fetch('/api/portal', { method: 'POST', headers: { authorization: 'Bearer ' + input.value.trim() } }).then(function (r) { return r.json(); }).then(function (d) { if (d.url) location.href = d.url; else out.textContent = de ? 'Die Abrechnungsseite ist gerade nicht erreichbar.' : d.message; });
  };
  document.getElementById('forget').onclick = function () { localStorage.removeItem('dm_key'); input.value = ''; bill.hidden = true; out.textContent = de ? 'Schlüssel aus diesem Browser entfernt.' : 'Key removed from this browser.'; };
  var mail = document.getElementById('mailform');
  mail.onsubmit = function (e) {
    e.preventDefault();
    fetch('/api/key/mail', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: document.getElementById('email').value, lang: de ? 'de' : 'en' }) }).then(function (r) { return r.json(); }).then(function (d) {
      document.getElementById('mailout').textContent = d.ok ? (de ? 'Falls zu dieser Adresse ein Kauf gehört, ist der Schlüssel unterwegs.' : 'If a purchase belongs to this address, the key is on its way.') : (de ? 'Das hat nicht geklappt. Bitte die Adresse prüfen oder an info@decisionmodels.io schreiben.' : d.message);
    });
  };
}());
