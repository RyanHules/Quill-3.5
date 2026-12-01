// sheet-search.js — the universal lookup's SHEET mode (report rmx3rg49v-ixoo,
// 2026-12-01), exposed as global `SheetSearch`.
//
// Ryan's ruling: Sheet mode finds any FIELD on the sheet, the text inside
// inputs, textareas and selects on every tab whether that tab is showing or
// not (what the browser's Ctrl+F can't see: it reads neither field values nor
// hidden tabs), plus the labels around them and the section headings. Picking
// a result jumps to it: its tab and sub-tab open, any <details> around it
// opens, it scrolls into view and flashes.
//
//   SheetSearch.search(query, limit) -> { total, results: [result] }
//     result = { el, kind: 'field' | 'heading', tab, path: [..], label,
//                value, match: 'value' | 'label' | 'heading', score }
//   SheetSearch.jump(result | element) -> the element it showed, or null
//
// Nothing is indexed ahead of time: the sheet changes with every keystroke,
// and walking every field on every tab takes a few milliseconds.

const SheetSearch = (function () {
  'use strict';

  const SKIP_TYPES = new Set(['hidden', 'button', 'submit', 'reset', 'checkbox',
    'radio', 'file', 'image', 'color', 'range']);
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  function tabButtonOf(tc) {
    return tc ? document.querySelector(`.tab[data-tab="${tc.id}"]`) : null;
  }
  // The button that shows an inner panel: spells and companion sub-tabs are
  // numbered, the rest name their panel in data-inner.
  function innerTabButton(panel) {
    if (!panel || !panel.id) return null;
    let m = panel.id.match(/^caster-(\d+)$/);
    if (m) return document.querySelector(`.inner-tab[data-caster-idx="${m[1]}"]`);
    m = panel.id.match(/^companion-(\d+)$/);
    if (m) return document.querySelector(`.inner-tab[data-comp-idx="${m[1]}"]`);
    return document.querySelector(`.inner-tab[data-inner="${panel.id}"]`);
  }
  function innerPanelsOf(el) {
    const out = [];
    let p = el.closest('.inner-tab-content');
    while (p) {
      out.unshift(p);
      p = p.parentElement && p.parentElement.closest('.inner-tab-content');
    }
    return out;
  }

  // Hidden by the sheet itself (a collapsed notes row, a canonical textarea
  // behind a structured name box), as opposed to an inactive tab or sub-tab,
  // which a jump opens. Computed styles are real even inside a display:none
  // tab, so this works on tabs that aren't showing.
  function hiddenByPage(el, stopAt) {
    for (let n = el; n && n !== stopAt; n = n.parentElement) {
      if (n.classList && (n.classList.contains('inner-tab-content') || n.classList.contains('tab-content'))) continue;
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') return n;
    }
    return null;
  }
  // What a jump shows for a field: the field, or for one the page hides on
  // purpose, the nearest row around it that is shown.
  function targetOf(el) {
    const tc = el.closest('.tab-content');
    if (!hiddenByPage(el, tc)) return el;
    let n = el.parentElement;
    while (n && n !== tc && hiddenByPage(n, tc)) n = n.parentElement;
    return n && n !== tc ? n : el;
  }

  // labelFor: id -> label text, built once per search.
  function labelOf(el, labelFor) {
    if (el.id && labelFor && labelFor.has(el.id)) return labelFor.get(el.id);
    const field = el.closest('.field');
    if (field) {
      const l = field.querySelector(':scope > label');
      if (l) return clean(l.textContent);
    }
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria);
    // A table row: its first cell names it (the skills table).
    const tr = el.closest('tr');
    if (tr) {
      const first = tr.querySelector('th, td');
      if (first && !first.contains(el)) {
        const t = clean(first.textContent);
        if (t) return t.slice(0, 60);
      }
    }
    // Not the placeholder: it is hint text, gone once the field has a value,
    // and as a label it made every feat row match "details".
    if (el.title) return clean(el.title).slice(0, 60);
    return '';
  }
  function headingOf(el) {
    for (let s = el.closest('section, .section'); s; s = s.parentElement && s.parentElement.closest('section, .section')) {
      const h = s.querySelector(':scope > h2, :scope > h3, :scope > summary');
      if (h) return clean(h.textContent);
    }
    return '';
  }
  function pathOf(el) {
    const tc = el.closest('.tab-content');
    const tabBtn = tabButtonOf(tc);
    const path = [tabBtn ? clean(tabBtn.textContent) : (tc ? tc.id : '')];
    for (const p of innerPanelsOf(el)) {
      const b = innerTabButton(p);
      if (b) path.push(clean(b.firstChild ? b.firstChild.textContent || b.textContent : b.textContent));
    }
    const h = headingOf(el);
    if (h && h !== path[path.length - 1]) path.push(h);
    return path.filter(Boolean);
  }

  function valueOf(el) {
    if (el.tagName === 'SELECT') {
      const o = el.options[el.selectedIndex];
      return o && o.value !== '' ? clean(o.textContent) : '';
    }
    return String(el.value == null ? '' : el.value);
  }

  // 100 the whole value, 80 its start, 60 a word's start, 40 anywhere, 30
  // every word of the query somewhere in it.
  function scoreText(text, q, words) {
    const t = text.toLowerCase();
    if (!t) return 0;
    if (t === q) return 100;
    if (t.startsWith(q)) return 80;
    const i = t.indexOf(q);
    if (i > 0 && /[^a-z0-9]/.test(t[i - 1])) return 60;
    if (i >= 0) return 40;
    if (words.length > 1 && words.every(w => t.includes(w))) return 30;
    return 0;
  }

  function search(query, limit) {
    const q = clean(query).toLowerCase();
    if (!q) return { total: 0, results: [] };
    const words = q.split(' ').filter(Boolean);
    const labelFor = new Map();
    for (const l of document.querySelectorAll('label[for]')) {
      if (!labelFor.has(l.htmlFor)) labelFor.set(l.htmlFor, clean(l.textContent));
    }
    const out = [];
    let order = 0;
    for (const tc of document.querySelectorAll('.tab-content')) {
      for (const el of tc.querySelectorAll('input, textarea, select, h2, h3')) {
        order++;
        if (el.tagName === 'H2' || el.tagName === 'H3') {
          const s = scoreText(clean(el.textContent), q, words);
          if (s) out.push({ el, kind: 'heading', tab: tc.id, path: pathOf(el).slice(0, -1),
            label: clean(el.textContent), value: '', match: 'heading', score: s * 0.55, order });
          continue;
        }
        if (el.tagName === 'INPUT' && SKIP_TYPES.has((el.type || '').toLowerCase())) continue;
        const value = valueOf(el);
        const label = labelOf(el, labelFor);
        // A field counts when its VALUE or its own LABEL matches; matching
        // only the section around it would list every field in "Skills".
        const sv = scoreText(clean(value), q, words);
        const sl = scoreText(label, q, words) * 0.5;
        if (!sv && !sl) continue;
        out.push({ el, kind: 'field', tab: tc.id, path: pathOf(el), label, value,
          match: sv >= sl ? 'value' : 'label', score: Math.max(sv, sl), order });
      }
    }
    out.sort((a, b) => b.score - a.score || a.order - b.order);
    return { total: out.length, results: typeof limit === 'number' ? out.slice(0, limit) : out };
  }

  // A window of the value around the match, for the result row.
  function snippet(value, query, width) {
    const v = clean(value);
    width = width || 90;
    if (v.length <= width) return v;
    const i = v.toLowerCase().indexOf(clean(query).toLowerCase());
    if (i < 0) return v.slice(0, width - 1) + '…';
    const start = Math.max(0, i - Math.floor(width / 3));
    return (start > 0 ? '…' : '') + v.slice(start, start + width) + (start + width < v.length ? '…' : '');
  }

  function flash(el) {
    el.classList.remove('sheet-jump-flash');
    void el.offsetWidth;          // restart the animation
    el.classList.add('sheet-jump-flash');
    setTimeout(() => el.classList.remove('sheet-jump-flash'), 1800);
  }

  function jump(r) {
    const el = r && r.el ? r.el : r;
    if (!el || !el.isConnected) return null;
    const tc = el.closest('.tab-content');
    const tabBtn = tabButtonOf(tc);
    if (tc && !tc.classList.contains('active') && tabBtn) tabBtn.click();
    for (const p of innerPanelsOf(el)) {
      if (!p.classList.contains('active')) {
        const b = innerTabButton(p);
        if (b) b.click();
      }
    }
    for (let d = el.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) {
      d.open = true;
    }
    const target = targetOf(el);
    const show = () => target.scrollIntoView({ block: 'center' });
    show();
    // Tab switches re-size textareas a moment later (app.js autoExpandAll),
    // which moves the page under a scroll made now.
    setTimeout(show, 40);
    flash(target);
    if (target === el && typeof el.focus === 'function') {
      try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    }
    return target;
  }

  return { search, jump, snippet };
})();
window.SheetSearch = SheetSearch;
