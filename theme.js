// theme.js — colour themes (report rmwsarr50-8hoh), exposed as global `Theme`.
//
// A theme is a `:root[data-theme="<key>"]` override block at the end of
// styles.css. This module owns the `data-theme` attribute on <html>, the
// per-browser preference in localStorage, and the 🎨 header button + menu.
//
//   Theme.list()     -> [{ key, name, desc, swatch }]  (copies)
//   Theme.get()      -> the active key (DEFAULT_KEY when none is stored)
//   Theme.set(key)   -> true if applied, false for an unknown key
//
// The choice is a BROWSER preference, not character data: it lives in
// localStorage under STORAGE_KEY and must never be added to any collectData()
// or save blob (guarded in tests/test_pickers.js). The inline script in
// index.html's <head> reads the same key before first paint, so a reload
// never flashes the default palette; this module re-validates it on load.
//
// Adding a theme: add its block to styles.css AND an entry here. The swatch
// colours are only the menu's preview chips (bg / section / accent).

const Theme = (function () {
  'use strict';

  const STORAGE_KEY = 'dnd35-theme';
  // Graphite is the default (report rmx00pwxh-e9kk, 2026-11-28): a browser with
  // no stored choice gets it. Navy is the original palette, the top of
  // styles.css with NO data-theme attribute, so the attribute's absence still
  // renders byte-for-byte what the sheet looked like before themes existed.
  // Only a non-default choice is stored, so a browser that never picked one
  // moved to Graphite with this change (the point of the report).
  const DEFAULT_KEY = 'graphite';
  const BASE_KEY = 'navy';   // the palette with no attribute
  const THEMES = [
    { key: 'graphite', name: 'Graphite', desc: 'Grays and blacks, steel-blue accent (default)',
      swatch: ['#121212', '#1e1e1e', '#5fa8d8'] },
    { key: 'navy', name: 'Navy', desc: 'Navy and crimson, the original look',
      swatch: ['#1a1a2e', '#16213e', '#e94560'] },
  ];

  let triggerBtn = null;
  let menuEl = null;

  const known = key => THEMES.some(t => t.key === key);

  function readStored() {
    try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
  }
  function writeStored(key) {
    try {
      if (key === DEFAULT_KEY) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, key);
    } catch (e) { /* private mode / blocked storage: the theme still applies */ }
  }

  // Navy is the ABSENCE of the attribute (the base palette); every other theme
  // is its own :root[data-theme] block.
  function apply(key) {
    const root = document.documentElement;
    if (key === BASE_KEY) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', key);
  }

  function list() {
    return THEMES.map(t => ({ key: t.key, name: t.name, desc: t.desc, swatch: t.swatch.slice() }));
  }

  function get() {
    const k = document.documentElement.getAttribute('data-theme');
    if (!k) return BASE_KEY;
    return known(k) ? k : DEFAULT_KEY;
  }

  function set(key) {
    if (!known(key)) return false;
    const prev = get();
    apply(key);
    writeStored(key);
    renderMenu();
    if (prev !== key) {
      document.dispatchEvent(new CustomEvent('theme-changed', { detail: { key, prev } }));
    }
    return true;
  }

  // ---- Header button + menu ----------------------------------------------

  function insertTrigger() {
    if (triggerBtn || document.getElementById('theme-trigger-btn')) return;
    const header = document.querySelector('header');
    if (!header) return;
    triggerBtn = document.createElement('button');
    triggerBtn.id = 'theme-trigger-btn';
    triggerBtn.type = 'button';
    // Same chrome as the 📚 button beside it; theme-trigger is our own hook.
    triggerBtn.className = 'book-filter-trigger theme-trigger';
    triggerBtn.title = 'Colour theme';
    triggerBtn.setAttribute('aria-label', 'Choose colour theme');
    triggerBtn.setAttribute('aria-haspopup', 'menu');
    triggerBtn.setAttribute('aria-expanded', 'false');
    triggerBtn.textContent = '🎨';
    triggerBtn.addEventListener('click', e => { e.stopPropagation(); toggleMenu(); });
    // Slot in at the left end of the header's button cluster (🎨 🏠 ⚑ 📚 🔍),
    // falling back along the chain if a neighbour isn't there.
    const anchor = ['homebrew-filter-trigger-btn', 'review-flags-trigger-btn',
      'book-filter-trigger-btn', 'lookup-trigger-btn']
      .map(id => document.getElementById(id))
      .find(el => el && el.parentNode === header);
    if (anchor) header.insertBefore(triggerBtn, anchor);
    else header.appendChild(triggerBtn);
  }

  function ensureMenu() {
    if (menuEl) return menuEl;
    menuEl = document.createElement('div');
    menuEl.id = 'theme-menu';
    menuEl.className = 'theme-menu';
    menuEl.setAttribute('role', 'menu');
    menuEl.setAttribute('aria-label', 'Colour theme');
    menuEl.hidden = true;
    menuEl.addEventListener('click', e => {
      const opt = e.target.closest('.theme-opt');
      if (!opt) return;
      set(opt.dataset.theme);
      closeMenu(true);
    });
    menuEl.addEventListener('keydown', onMenuKey);
    document.body.appendChild(menuEl);
    renderMenu();
    return menuEl;
  }

  function renderMenu() {
    if (!menuEl) return;
    const cur = get();
    menuEl.innerHTML = '<div class="theme-menu-title">Colour theme</div>' +
      THEMES.map(t => {
        const on = t.key === cur;
        const chips = t.swatch.map(c => `<span style="background:${c}"></span>`).join('');
        return `<button type="button" class="theme-opt" role="menuitemradio"` +
          ` aria-checked="${on}" data-theme="${t.key}">` +
          `<span class="theme-opt-swatches" aria-hidden="true">${chips}</span>` +
          `<span class="theme-opt-text"><span class="theme-opt-name">${t.name}</span>` +
          `<span class="theme-opt-desc">${t.desc}</span></span>` +
          `<span class="theme-opt-check" aria-hidden="true">${on ? '✓' : ''}</span>` +
          `</button>`;
      }).join('');
  }

  function positionMenu() {
    if (!menuEl || !triggerBtn) return;
    const r = triggerBtn.getBoundingClientRect();
    const w = menuEl.offsetWidth;
    menuEl.style.top = Math.round(r.bottom + 4) + 'px';
    // Right-align under the button, clamped to the viewport: on a phone the
    // header wraps and the button can sit at the far left.
    const left = Math.min(r.right - w, window.innerWidth - w - 8);
    menuEl.style.left = Math.round(Math.max(8, left)) + 'px';
  }

  function openMenu() {
    ensureMenu();
    renderMenu();
    menuEl.hidden = false;
    positionMenu();
    triggerBtn && triggerBtn.setAttribute('aria-expanded', 'true');
    const cur = menuEl.querySelector('.theme-opt[aria-checked="true"]') ||
      menuEl.querySelector('.theme-opt');
    cur && cur.focus();
    document.addEventListener('mousedown', onOutside, true);
    window.addEventListener('resize', positionMenu);
  }

  function closeMenu(refocus) {
    if (!menuEl || menuEl.hidden) return;
    menuEl.hidden = true;
    triggerBtn && triggerBtn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
    window.removeEventListener('resize', positionMenu);
    if (refocus && triggerBtn) triggerBtn.focus();
  }

  function toggleMenu() {
    if (menuEl && !menuEl.hidden) closeMenu(false); else openMenu();
  }

  function onOutside(e) {
    if (menuEl.contains(e.target) || (triggerBtn && triggerBtn.contains(e.target))) return;
    closeMenu(false);
  }

  function onMenuKey(e) {
    const opts = [...menuEl.querySelectorAll('.theme-opt')];
    const i = opts.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); opts[(i + 1) % opts.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); opts[(i - 1 + opts.length) % opts.length].focus(); }
    else if (e.key === 'Tab') closeMenu(false);
  }

  // ---- Boot ---------------------------------------------------------------

  // Re-validate what the <head> script applied: a key from a theme that no
  // longer exists falls back to the default instead of a half-styled page.
  const stored = readStored();
  apply(stored && known(stored) ? stored : DEFAULT_KEY);

  // Another tab changed the theme: follow it.
  window.addEventListener('storage', e => {
    if (e.key !== STORAGE_KEY) return;
    const k = e.newValue && known(e.newValue) ? e.newValue : DEFAULT_KEY;
    apply(k);
    renderMenu();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', insertTrigger, { once: true });
  } else {
    insertTrigger();
  }

  return { list, get, set, DEFAULT_KEY };
})();
window.Theme = Theme;
