// container-coins.js — coins kept inside extradimensional containers
// (report rmtk8f15s-2gvr; model chosen by Ryan, 2026-11-19: "per-container
// coin rows").
//
// The four Money fields are, and stay, the coins ON YOUR PERSON: they weigh on
// your load (50 coins to the pound, PHB), and the live bus writes them as
// "coin on hand". Every extradimensional container the character carries (the
// ones containers.js recognises: bags of holding, handy haversacks, portable
// holes) gets its own cp / sp / gp / pp row here. Coins in a row weigh against
// THAT container's contents limit and not at all against your load, the same
// rule a stowed Possessions row follows.
//
// Rows follow the containers, so nothing here needs typing a name:
//   * a container appears → its row appears (empty);
//   * a container is renamed ("Bag of Holding" → "Bag of Holding (Type II)")
//     → its row follows, by the same token-wise name match the Location
//     column uses (Containers.sameContainer);
//   * a container disappears while its row still holds coins → the row STAYS,
//     flagged, and those coins count as carried. Coins are never dropped
//     because the item that held them was renamed past recognition or deleted.
//
// Rows are keyed by the container's normalised name + instance number, so two
// bags with the same name are two rows, matching how equipment.js counts them.
const ContainerCoins = (function () {
  'use strict';

  const DENOMS = ['cp', 'sp', 'gp', 'pp'];

  const host = () => document.getElementById('container-coins');
  const list = () => document.getElementById('container-coins-rows');
  const rows = () => Array.from(document.querySelectorAll('#container-coins-rows .cc-row'));
  const keyOf = (c) => `${c.groupKey}#${c.instance}`;

  function coinsIn(row) {
    const out = {};
    for (const d of DENOMS) {
      out[d] = Math.max(0, parseInt(row.querySelector(`.cc-${d}`)?.value, 10) || 0);
    }
    return out;
  }
  const countIn = (row) => DENOMS.reduce((n, d) => n + coinsIn(row)[d], 0);

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  }

  function makeRow(key, name, vals) {
    const row = document.createElement('div');
    row.className = 'cc-row';
    row.dataset.key = key;
    row.dataset.name = name;
    row.innerHTML =
      `<span class="cc-name"></span>` +
      DENOMS.map((d) =>
        `<div class="field field-sm"><label>${d.toUpperCase()}</label>` +
        `<input type="number" class="cc-${d}" min="0" value="${(vals && vals[d]) || 0}"></div>`
      ).join('');
    list().appendChild(row);
    return row;
  }

  function label(row, text, orphan) {
    const el = row.querySelector('.cc-name');
    el.textContent = text;
    row.classList.toggle('cc-orphan', !!orphan);
    el.title = orphan
      ? 'No container by this name any more, so these coins count as CARRIED. ' +
        'Move them into the Money fields above, or into another container, ' +
        'and the row goes away.'
      : 'Coins stored here weigh against this container, not against you.';
  }

  // Line the rows up with the containers the character carries. Called from
  // Equipment's weight pass (carriedWeight) before any weight is read, so a
  // rename or a deletion is reflected in the same pass. Never rebuilds a row
  // that already exists, so typing in one is never interrupted.
  function reconcile(containers) {
    if (!list()) return;
    const want = new Map((containers || []).map((c) => [keyOf(c), c]));
    const byKey = new Map(rows().map((r) => [r.dataset.key, r]));

    // A container with no row: adopt an orphan row whose saved name is the
    // same container by the Location column's rule — a rename, or a save
    // whose instance numbering changed. Only when exactly ONE orphan fits;
    // two candidates is a guess, and the coins stay where they are.
    for (const [key, c] of want) {
      if (byKey.has(key)) continue;
      const fits = rows().filter((r) => !want.has(r.dataset.key)
        && typeof Containers !== 'undefined'
        && Containers.sameContainer(r.dataset.name, c.name));
      if (fits.length === 1) {
        byKey.delete(fits[0].dataset.key);
        fits[0].dataset.key = key;
        byKey.set(key, fits[0]);
      }
    }
    for (const [key, c] of want) {
      let row = byKey.get(key);
      if (!row) { row = makeRow(key, c.name, null); byKey.set(key, row); }
      row.dataset.name = c.name;
      label(row, (c.siblings || 1) > 1 ? `${c.name} #${c.instance}` : c.name, false);
    }
    // Rows whose container is gone: kept only while they hold coins.
    for (const row of rows()) {
      if (want.has(row.dataset.key)) continue;
      if (countIn(row) === 0) row.remove();
      else label(row, `${row.dataset.name} (not found)`, true);
    }
    const h = host();
    if (h) h.style.display = rows().length ? '' : 'none';
    renderTotal();
  }

  // Pounds of coin stored in this container (0 if it has no row yet).
  function storedWeight(container) {
    const row = rows().find((r) => r.dataset.key === keyOf(container));
    return row ? countIn(row) / 50 : 0;
  }

  // Pounds of coin in rows whose container is gone — the caller counts these
  // as carried. Call after reconcile().
  function orphanWeight() {
    return rows().filter((r) => r.classList.contains('cc-orphan'))
      .reduce((n, r) => n + countIn(r), 0) / 50;
  }

  // Every coin the character owns, wherever it is.
  function renderTotal() {
    const el = document.getElementById('coins-total');
    if (!el) return;
    const total = {};
    for (const d of DENOMS) {
      total[d] = Math.max(0, parseInt(document.getElementById(`money-${d}`)?.value, 10) || 0);
    }
    for (const r of rows()) {
      const c = coinsIn(r);
      for (const d of DENOMS) total[d] += c[d];
    }
    const anyStored = rows().some((r) => countIn(r) > 0);
    el.style.display = anyStored ? '' : 'none';
    el.textContent = 'All coins, carried + stored: ' +
      DENOMS.map((d) => `${total[d].toLocaleString()} ${d}`).join(', ');
  }

  // Only rows that hold coins are saved; an empty row is re-derived from the
  // container itself. Absent key on an older save = nothing stored.
  function collectData() {
    return rows().filter((r) => countIn(r) > 0).map((r) =>
      Object.assign({ key: r.dataset.key, name: r.dataset.name }, coinsIn(r)));
  }

  function loadData(saved) {
    if (!list()) return;
    list().innerHTML = '';
    for (const s of (Array.isArray(saved) ? saved : [])) {
      if (!s || !s.key) continue;
      const row = makeRow(s.key, s.name || s.key, s);
      // Unconfirmed until the next weight pass finds its container.
      label(row, s.name || s.key, false);
    }
    const h = host();
    if (h) h.style.display = rows().length ? '' : 'none';
  }

  return { reconcile, storedWeight, orphanWeight, renderTotal, collectData, loadData };
})();

if (typeof window !== 'undefined') window.ContainerCoins = ContainerCoins;
