// lookup.js — Universal search/lookup modal over every entry in
// `dnd35.db`. Acts as a Spotlight-style reference layer on top of
// the existing 13 per-tab pickers.
//
// Activation:
//   - Ctrl/Cmd+K from anywhere on the page
//   - The "?" button injected into the header next to the title
//
// Behavior:
//   - Modal overlay; click backdrop or press Esc to close
//   - Search box auto-focused
//   - Filter chips for the most common entry types
//   - ↑/↓ to navigate result list; Enter to expand selected row;
//     Esc to close the modal
//
// Phase 1 (this file): modal shell + hotkey + button + keyboard
// nav. Search and result rendering are stubbed out — the index
// build and ranked filter happen in Phase 2; rich result rows +
// inline expand in Phase 3; errata badges in Phase 4; empty-state
// in Phase 5.

(function () {
  if (!window.DB) {
    console.warn('[lookup] DB module not loaded');
    return;
  }

  // ---- DOM construction ---------------------------------------------------

  let modalEl = null;       // the overlay root
  let inputEl = null;       // the search input
  let resultsEl = null;     // the results list container
  let footerEl = null;      // status / hint text at the bottom
  let chipsEl = null;       // the type-filter chip strip
  let selectedIdx = 0;      // index of the highlighted row (for ↑↓ nav)
  let lastResults = [];     // last rendered result list (cached for Enter)

  // Cross-type search index built at DB.ready. Each entry:
  //   { id, name, type, source, tags: Set<string>, nameKey, searchKey }
  // `nameKey` is lowercased+squashed for prefix/contains matching;
  // `searchKey` includes name + type + source + tags for fuzzy fallback.
  let entries = [];
  // Type → count, for the chip strip.
  const typeCounts = new Map();
  // Tag → number of indexed entries carrying it. Populated in buildIndex
  // and used ONLY by the `tag:` suggestion strip — a tag filter you have
  // to guess the spelling of is a filter nobody can use (report
  // rmt1jde3r-heq3).
  const tagCounts = new Map();
  // Set of active type filters (empty = no filter).
  const activeTypes = new Set();
  // Lowercase book abbreviation → lowercase full book name. Used by the
  // @source:DMG / source:DMG filter to match against entries that carry
  // the full source string ("Dungeon Master's Guide"). Without this,
  // typing the abbreviation never matches; populated in buildIndex.
  let bookAbbrevMap = new Map();
  // Book name → publication_date. The reprint tiebreak every PICKER already
  // applies (3.5 first, then newest printing) and the lookup did not — see
  // the dedupe in rankParsed. Report fmsuwe0gw-c0rh.
  let bookDateMap = new Map();
  // Reprint key (type · version · name) → the set of distinct creature
  // variants (CR span · Hit Dice count) printed under that name. More than
  // one means the name is shared by DIFFERENT creatures, which the dedupe
  // must not collapse. Filled by buildIndex; see creatureVariant.
  let creatureVariants = new Map();
  // Books that are ADVENTURES: a web product whose rules key encounters (a rule
  // with an encounter_level). Their section rules ("Adventure Background",
  // "Concluding the Adventure", "Preparation") are each book's own text, so
  // dedupeKeyOf keeps them apart. Filled by buildIndex from the DB.
  let adventureSources = new Set();
  // Dedupe key (dedupeKeyOf) → every index entry under it, and entry id → its
  // index entry. The results list shows ONE row per key; the detail panel's
  // "Same name in other books" row offers the rest. Filled by buildIndex.
  let printingGroups = new Map();
  let entriesById = new Map();
  // Lowercased entry name → [entry, …]. Feeds the "As X, except…" base-entry
  // resolver (report fmt0bmlw6-898g).
  let entriesByName = new Map();

  // The 8 chips shown by default; everything else is grouped under
  // a "More…" expander. Order is tuned for player-facing utility.
  const PRIMARY_TYPES = [
    'spell', 'feat', 'item', 'creature', 'rule',
    'class', 'prc', 'race',
    // Synthetic: one row per creature ability name (buildCreatureAbilityIndex).
    'creature_ability',
  ];
  // Display-friendly labels.
  const TYPE_LABELS = {
    spell: 'Spell', feat: 'Feat', item: 'Item', weapon: 'Weapon',
    armor: 'Armor', gear: 'Gear', creature: 'Creature', rule: 'Rule',
    class: 'Class', prc: 'PrC', race: 'Race', template: 'Template',
    domain: 'Domain', deity: 'Deity', region: 'Region', plane: 'Plane',
    maneuver: 'Maneuver', power: 'Power', mystery: 'Mystery',
    vestige: 'Vestige', utterance: 'Utterance', invocation: 'Invocation',
    soulmeld: 'Soulmeld', acf: 'ACF', subst_level: 'Subst. level',
    organization: 'Organization', poison: 'Poison', disease: 'Disease',
    ravage_affliction: 'Ravage/Affliction', skill: 'Skill',
    skill_use: 'Skill use', skill_trick: 'Skill trick',
    condition: 'Condition', legacy_item: 'Legacy item',
    bloodline: 'Bloodline', mantle: 'Mantle',
    trait: 'Trait', flaw: 'Flaw',
    // Three types shipped with no label until 2026-11-15, so their badge read
    // the raw key ("MAGICAL_LOCATION"). `test_pickers.js` now renders a header
    // for every type in the DB, so a new type without a label fails there.
    magical_location: 'Magical location', touchstone_site: 'Touchstone site',
    trap: 'Trap',
    // `npc` (2026-09-06) — a CHARACTER, statted, as against a species: named
    // individuals (Elminster, Libris Mortis' Thraesus) AND reusable class-levelled
    // builds ("Drow Priestess", the DMG's sample NPCs), told apart by
    // `is_unique`. It carries the full creature stat block plus an identity line,
    // so it renders through renderCreatureExtra. A 1st-level sample of a SPECIES
    // ("Dwarf, 1st-Level Warrior") stays a creature (Ryan, 2026-11-22).
    npc: 'NPC',
    // Not a DB type: an ability name across creatures (buildCreatureAbilityIndex).
    creature_ability: 'Creature ability',
  };

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement('div');
    modalEl.id = 'lookup-modal';
    modalEl.className = 'lookup-modal';
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.setAttribute('aria-label', 'Universal lookup');
    modalEl.style.display = 'none';
    modalEl.innerHTML = `
      <div class="lookup-backdrop" data-close="1"></div>
      <div class="lookup-card">
        <div class="lookup-search-row">
          <input id="lookup-input" type="text" autocomplete="off"
                 spellcheck="false"
                 placeholder="${PLACEHOLDER.db}">
          <span class="lookup-mode" role="group" aria-label="Search the database or this sheet">
            <button type="button" data-mode="db" aria-pressed="true"
                    title="Search the rules database">DB</button>
            <button type="button" data-mode="sheet" aria-pressed="false"
                    title="Search this character's sheet: every field on every tab">Sheet</button>
          </span>
          <button type="button" class="lookup-dock" aria-pressed="false"
                  title="Dock beside the sheet: keep the lookup open while you use the sheet and switch tabs">⇥</button>
          <button type="button" class="lookup-close" data-close="1"
                  aria-label="Close (Esc)">×</button>
        </div>
        <div class="lookup-dock-resizer" title="Drag to resize" aria-hidden="true"></div>
        <div class="lookup-chips" id="lookup-chips">
          <!-- Phase 2 will populate type-filter chips here -->
        </div>
        <div class="lookup-tag-hints" id="lookup-tag-hints"
             style="display:none"></div>
        <div class="lookup-results" id="lookup-results" role="listbox">
          <!-- Phase 2/3 will render results here -->
        </div>
        <div class="lookup-footer" id="lookup-footer">
          <span class="lookup-hint">
            <kbd>↑</kbd><kbd>↓</kbd> navigate &nbsp;
            <kbd>Enter</kbd> <span class="lookup-hint-enter">expand</span> &nbsp;
            <kbd>Esc</kbd> close
          </span>
          <span class="lookup-count" id="lookup-count"></span>
        </div>
      </div>
    `;
    document.body.appendChild(modalEl);

    inputEl   = modalEl.querySelector('#lookup-input');
    resultsEl = modalEl.querySelector('#lookup-results');
    footerEl  = modalEl.querySelector('#lookup-footer');
    chipsEl   = modalEl.querySelector('#lookup-chips');
    // Phase 5: wire click delegation for the empty-state widgets.
    wireEmptyStateClicks();
    wireTagHintClicks();

    // Close on backdrop / × click.
    modalEl.addEventListener('click', (ev) => {
      if (ev.target instanceof Element && ev.target.dataset.close === '1') {
        close();
      }
    });

    inputEl.addEventListener('input', onInput);
    inputEl.addEventListener('keydown', onInputKey);
    wireDock();
    wireMode();
    return modalEl;
  }

  // ---- Search mode: the database, or this sheet ---------------------------
  //
  // Report rmx3rg49v-ixoo (Ryan's ruling, 2026-12-01): Sheet mode finds any
  // field on the sheet and jumps to it (sheet-search.js does the finding and
  // the jumping). A per-browser preference like the dock, never in a save.
  const MODE_KEY = 'dnd35-lookup-mode';
  const PLACEHOLDER = {
    db: 'Search anything — feat, spell, rule, item, tag:metamagic, @source:DMG …',
    sheet: 'Search this sheet — any field on any tab: names, notes, feats, spells, items …',
  };
  let mode = (() => {
    try { return localStorage.getItem(MODE_KEY) === 'sheet' ? 'sheet' : 'db'; }
    catch (e) { return 'db'; }
  })();
  function setMode(m) {
    mode = m === 'sheet' && window.SheetSearch ? 'sheet' : 'db';
    try {
      if (mode === 'sheet') localStorage.setItem(MODE_KEY, 'sheet');
      else localStorage.removeItem(MODE_KEY);
    } catch (e) { /* private mode */ }
    applyMode();
    selectedIdx = 0;
    render(inputEl.value.trim());
    inputEl.focus();
  }
  function applyMode() {
    if (!modalEl) return;
    modalEl.classList.toggle('sheet-mode', mode === 'sheet');
    modalEl.querySelectorAll('.lookup-mode [data-mode]').forEach(b =>
      b.setAttribute('aria-pressed', b.dataset.mode === mode ? 'true' : 'false'));
    inputEl.placeholder = PLACEHOLDER[mode];
    const hint = modalEl.querySelector('.lookup-hint-enter');
    if (hint) hint.textContent = mode === 'sheet' ? 'jump to it' : 'expand';
  }
  function wireMode() {
    modalEl.querySelector('.lookup-mode').addEventListener('click', (ev) => {
      const b = ev.target.closest && ev.target.closest('[data-mode]');
      if (b && b.dataset.mode !== mode) setMode(b.dataset.mode);
    });
    applyMode();
  }

  // Sheet results: Tab › sub-tab › section, then the field's label and value,
  // the match marked. Picking one jumps to it (expandSelected).
  function renderSheetResults(query, keepLimit) {
    if (!keepLimit) resultLimit = MAX_RESULTS;
    renderTagHints('');
    if (!query) {
      resultsEl.innerHTML =
        '<div class="lookup-empty">Type to search every field on every tab: ' +
        'names, notes, feats, special abilities, spells, items, skills. ' +
        '<b>Enter</b> or a click jumps to it.</div>';
      setCount('');
      lastResults = [];
      return;
    }
    const found = SheetSearch.search(query);
    lastResults = found.results.slice(0, resultLimit);
    resultsEl.innerHTML = '';
    if (!lastResults.length) {
      resultsEl.innerHTML = '<div class="lookup-empty">Nothing on this sheet matches.</div>';
      setCount('0');
      return;
    }
    const mark = (text) => {
      const t = String(text);
      const i = t.toLowerCase().indexOf(query.toLowerCase());
      if (i < 0) return escapeHtml(t);
      return escapeHtml(t.slice(0, i)) + '<mark>' + escapeHtml(t.slice(i, i + query.length)) +
        '</mark>' + escapeHtml(t.slice(i + query.length));
    };
    lastResults.forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'lookup-row sheet-row' + (i === selectedIdx ? ' selected' : '');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === selectedIdx ? 'true' : 'false');
      const kind = r.kind === 'heading' ? 'Section' : 'Field';
      const name = r.kind === 'heading' ? mark(r.label)
        : (r.label ? `<span class="sheet-row-label">${mark(r.label)}</span>` : '') +
          (r.value ? `<span class="sheet-row-value">${mark(SheetSearch.snippet(r.value, query))}</span>`
                   : '<span class="sheet-row-empty">(empty)</span>');
      row.innerHTML =
        `<span class="lookup-row-type">${kind}</span>` +
        `<span class="lookup-row-name">${name}</span>` +
        `<span class="lookup-row-meta">${escapeHtml(r.path.join(' › '))}</span>`;
      row.addEventListener('click', () => {
        selectedIdx = i;
        paintSelection();
        expandSelected();
      });
      resultsEl.appendChild(row);
    });
    if (found.total > lastResults.length) {
      const step = Math.min(MAX_RESULTS, found.total - lastResults.length);
      setCountHtml(`showing ${lastResults.length} of ${found.total} ` +
        `<button type="button" id="lookup-more">show ${step} more</button>`);
      const btn = document.getElementById('lookup-more');
      if (btn) btn.addEventListener('click', () => {
        resultLimit += MAX_RESULTS;
        render(inputEl.value.trim(), true);
      });
    } else {
      setCount(`${found.total} on this sheet`);
    }
    if (selectedIdx >= lastResults.length) selectedIdx = 0;
    paintSelection();
  }

  // Jump to a Sheet result. As an overlay the lookup covers the sheet, so it
  // closes; docked, it stays beside it.
  function jumpToSheetResult(r) {
    if (!r || !window.SheetSearch) return;
    if (!dock.docked) close();
    SheetSearch.jump(r);
  }

  // ---- Docked (split view) ------------------------------------------------
  //
  // Report rmwvflvo4-58xe (2026-11-26): "use the universal lookup in a split
  // view rather than an overlay, so you can interact with the sheet (including
  // switching between tabs) without closing the lookup". Docked, the card is a
  // panel on the right, there is no backdrop, and the sheet reflows into the
  // space left of it (body margin: the header and tab bar are sticky, in flow,
  // so they narrow with it). The width drags from the panel's left edge.
  //
  // A per-browser preference in localStorage, like the theme, and never in a
  // save: it is how this screen is laid out, not part of the character.
  const DOCK_KEY = 'dnd35-lookup-dock';
  const DOCK_MIN = 320;
  const DOCK_DEFAULT = 460;
  function loadDockPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(DOCK_KEY) || '{}');
      return { docked: !!p.docked, width: Number(p.width) || DOCK_DEFAULT };
    } catch (e) { return { docked: false, width: DOCK_DEFAULT }; }
  }
  let dock = loadDockPrefs();
  function saveDockPrefs() {
    try { localStorage.setItem(DOCK_KEY, JSON.stringify(dock)); } catch (e) { /* private mode */ }
  }
  function dockWidth() {
    return Math.round(Math.max(DOCK_MIN, Math.min(dock.width, window.innerWidth * 0.7)));
  }
  const isOpen = () => !!modalEl && modalEl.style.display !== 'none';
  function applyDock() {
    if (!modalEl) return;
    const on = dock.docked;
    modalEl.classList.toggle('docked', on);
    modalEl.setAttribute('aria-modal', on ? 'false' : 'true');
    const btn = modalEl.querySelector('.lookup-dock');
    if (btn) {
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.textContent = on ? '⇤' : '⇥';
      btn.title = on ? 'Undock: back to an overlay'
        : 'Dock beside the sheet: keep the lookup open while you use the sheet and switch tabs';
    }
    document.documentElement.style.setProperty('--lookup-dock-w', `${dockWidth()}px`);
    document.body.classList.toggle('lookup-docked', on && isOpen());
  }
  function wireDock() {
    modalEl.querySelector('.lookup-dock').addEventListener('click', () => {
      dock.docked = !dock.docked;
      saveDockPrefs();
      applyDock();
      inputEl.focus();
    });
    const grip = modalEl.querySelector('.lookup-dock-resizer');
    grip.addEventListener('pointerdown', (ev) => {
      if (!dock.docked) return;
      ev.preventDefault();
      grip.setPointerCapture(ev.pointerId);
      const move = (e) => {
        dock.width = window.innerWidth - e.clientX;
        document.documentElement.style.setProperty('--lookup-dock-w', `${dockWidth()}px`);
      };
      const up = () => {
        dock.width = dockWidth();
        saveDockPrefs();
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    window.addEventListener('resize', () => { if (dock.docked) applyDock(); });
  }

  function ensureTriggerButton() {
    // Inject a "?" button into the header. Find the header — falls
    // back to body if the header structure changes.
    if (document.getElementById('lookup-trigger-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'lookup-trigger-btn';
    btn.type = 'button';
    btn.className = 'lookup-trigger';
    btn.title = 'Lookup anything (Ctrl+K)';
    btn.setAttribute('aria-label', 'Open universal lookup');
    btn.innerHTML = '🔍';
    btn.addEventListener('click', open);
    // Try to attach to the header; fall back to a corner-fixed
    // floating button so the user always has the affordance.
    const header = document.querySelector('header');
    if (header) {
      header.appendChild(btn);
    } else {
      btn.classList.add('lookup-trigger-floating');
      document.body.appendChild(btn);
    }
  }

  // ---- Open / close -------------------------------------------------------

  function open() {
    ensureModal();
    modalEl.style.display = '';
    applyDock();
    // Defer focus until the browser has painted so the input is
    // actually focusable (Firefox quirk with display toggling).
    requestAnimationFrame(() => inputEl.focus());
    // Re-render in case the DB just loaded or the query persisted.
    render(inputEl.value.trim());
  }

  function close() {
    if (!modalEl) return;
    modalEl.style.display = 'none';
    document.body.classList.remove('lookup-docked');
    // Return focus to whatever opened the modal — best-effort by
    // re-clicking the originating element isn't possible, so we just
    // blur our own input.
    inputEl?.blur();
  }

  function toggle() {
    if (!modalEl || modalEl.style.display === 'none') open();
    // Docked, the sheet stays usable beside it: Ctrl+K from the sheet comes
    // back to the search instead of closing the panel.
    else if (dock.docked && !modalEl.contains(document.activeElement)) {
      inputEl.focus();
      inputEl.select();
    }
    else close();
  }

  // ---- Keyboard handling --------------------------------------------------

  function onInput() {
    selectedIdx = 0;
    render(inputEl.value.trim());
  }

  function onInputKey(ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      close();
      return;
    }
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      moveSelection(1);
      return;
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      moveSelection(-1);
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      expandSelected();
      return;
    }
  }

  function moveSelection(delta) {
    if (!lastResults.length) return;
    selectedIdx = (selectedIdx + delta + lastResults.length) % lastResults.length;
    paintSelection();
    scrollSelectedIntoView();
  }

  function paintSelection() {
    const rows = resultsEl.querySelectorAll('.lookup-row');
    rows.forEach((r, i) => {
      r.classList.toggle('selected', i === selectedIdx);
      r.setAttribute('aria-selected', i === selectedIdx ? 'true' : 'false');
    });
  }

  function scrollSelectedIntoView() {
    const row = resultsEl.querySelectorAll('.lookup-row')[selectedIdx];
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
  }

  function expandSelected() {
    const row = resultsEl.querySelectorAll('.lookup-row')[selectedIdx];
    if (!row) return;
    if (mode === 'sheet') { jumpToSheetResult(lastResults[selectedIdx]); return; }
    if (row.classList.contains('expanded')) {
      row.classList.remove('expanded');
      row.querySelector('.lookup-row-detail')?.remove();
      return;
    }
    // Record the query that produced this result. Saving here (instead
    // of on every input change) keeps the recent list signal-rich:
    // it captures queries the user actually found something useful in.
    if (inputEl) recordRecent(inputEl.value);
    // Collapse any other expanded row (single-expansion mode keeps
    // the list scannable).
    resultsEl.querySelectorAll('.lookup-row.expanded').forEach(r => {
      r.classList.remove('expanded');
      r.querySelector('.lookup-row-detail')?.remove();
    });
    // Render the detail panel inline.
    const entryId = parseInt(row.dataset.entryId, 10);
    const entryType = row.dataset.entryType;
    const detail = renderDetail(entryId, entryType);
    if (detail) {
      row.appendChild(detail);
      row.classList.add('expanded');
    }
  }

  // ---- Detail rendering ---------------------------------------------------

  // Cache fetched detail JSON by entry id; opening the same row twice
  // is cheap.
  const detailCache = new Map();

  function fetchDetail(entryId) {
    if (detailCache.has(entryId)) return detailCache.get(entryId);
    const row = DB.queryOne(
      "SELECT id, type, name, source, version, school, subschool, "
      + "descriptor, types_csv, item_type, body_slot, aura, "
      + "caster_level, price, weight, creature_size, creature_type, "
      + "cr, alignment, discipline, data "
      + "FROM entry WHERE id = ?", [entryId]
    );
    if (!row) { detailCache.set(entryId, null); return null; }
    let parsed = {};
    try { parsed = JSON.parse(row.data || '{}'); }
    catch (e) { /* leave parsed empty */ }
    // The blob IS the entry; the index columns are a build-time copy of a few
    // of its fields. Until 2026-11-15 the columns were laid OVER the blob, so a
    // NULL column blanked the blob's own value (all 78 mystery schools, 747 npc
    // alignments, 175 poison prices) and a degraded copy replaced a printed one
    // (356 items' "Minor Artifact" / "Wondrous Item" read "item"). Now a column
    // only fills a field the blob lacks.
    //
    // The entry type is `entry_type`. `type` is the blob's own printed type when
    // it has one (a maneuver's "Stance", a poison's "Ingested", a creature's
    // "Magical Beast (Swarm)"): the meta rows that read `type` always meant that,
    // and showed "maneuver" on all 208 maneuvers instead.
    const combined = Object.assign({}, parsed);
    // A column that only restates the entry type ('item' on an item, 'Weapon'
    // on 277 weapons) is a placeholder, and would shadow a printed `type`
    // ("Wondrous Item (Figurine)") in the rows that read item_type first.
    const restates = v => typeof v === 'string' && v.trim().toLowerCase() === String(row.type).toLowerCase();
    for (const [k, v] of Object.entries(row)) {
      if (k === 'data' || k === 'type') continue;
      if (v == null || v === '' || (k !== 'id' && restates(v))) continue;
      if (k === 'id' || combined[k] == null || combined[k] === '') combined[k] = v;
    }
    combined.entry_type = row.type;
    detailCache.set(entryId, combined);
    return combined;
  }

  function renderDetail(entryId, entryType) {
    const isAbility = entryType === 'creature_ability';
    const data = isAbility ? null : fetchDetail(entryId);
    if (!data && !isAbility) return null;
    const wrap = document.createElement('div');
    wrap.className = 'lookup-row-detail';
    wrap.innerHTML = isAbility ? renderCreatureAbilityDetail(entryId)
      : renderDetailHtml(data, entryType);
    // Stop click bubbling so clicking inside the detail (e.g. on a
    // link) doesn't collapse the row.
    //
    // EXCEPTION: see_also cross-link clicks (rule entries) need to be
    // handled here, because stopPropagation prevents the document-
    // level [data-lookup-search] handler from firing. Intercept the
    // click, run search(), then stopPropagation so the row stays put
    // — search() will re-render the results list anyway, so the
    // currently expanded row is about to be replaced regardless.
    wrap.addEventListener('click', (ev) => {
      const tgt = ev.target instanceof Element ? ev.target : null;
      // See-also pill → toggle inline-expanded nested view of the
      // linked entry. Multiple can be open at once; clicking an
      // already-open pill closes it.
      const seeAlsoPill = tgt?.closest('[data-see-also-name]');
      if (seeAlsoPill) {
        ev.preventDefault();
        ev.stopPropagation();
        const name = seeAlsoPill.getAttribute('data-see-also-name');
        const container = seeAlsoPill
          .closest('.lookup-rule-see-also')
          ?.querySelector('.lookup-see-also-expansions');
        if (!container) return;
        const existing = container.querySelector(
          `[data-nested-name="${cssAttrEscape(name)}"]`
        );
        if (existing) {
          existing.remove();
          seeAlsoPill.setAttribute('aria-expanded', 'false');
          const caret = seeAlsoPill.querySelector('.lookup-see-also-caret');
          if (caret) caret.textContent = '▸';
        } else {
          container.insertAdjacentHTML(
            'beforeend', renderPillExpansion(seeAlsoPill, name)
          );
          seeAlsoPill.setAttribute('aria-expanded', 'true');
          const caret = seeAlsoPill.querySelector('.lookup-see-also-caret');
          if (caret) caret.textContent = '▾';
        }
        return;
      }
      // Legacy data-lookup-search → switch the modal's search query.
      // Still wired for any non-see_also caller that uses it; the
      // see-also flow no longer touches this code path.
      const link = tgt?.closest('[data-lookup-search]');
      if (link) {
        ev.preventDefault();
        ev.stopPropagation();
        search(link.getAttribute('data-lookup-search'));
        return;
      }
      // Entry-review flag: add a flag (prompt for an optional note) or
      // resolve an existing one. Re-renders just the flag row in place.
      const flagBtn = tgt?.closest('[data-action="flag-entry"]');
      if (flagBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        const row = flagBtn.closest('.lookup-flag-row');
        const form = row?.querySelector('.lookup-flag-form');
        if (form) {
          flagBtn.hidden = true;
          form.hidden = false;
          form.querySelector('.lookup-flag-note')?.focus();
        }
        return;
      }
      const flagCancel = tgt?.closest('[data-action="flag-cancel"]');
      if (flagCancel) {
        ev.preventDefault();
        ev.stopPropagation();
        const row = flagCancel.closest('.lookup-flag-row');
        let ref = null;
        try { ref = row && JSON.parse(row.getAttribute('data-flag-ref')); }
        catch (e) { /* ignore */ }
        if (row && ref) row.outerHTML = renderFlagRow(ref);
        return;
      }
      const flagSubmit = tgt?.closest('[data-action="flag-submit"]');
      if (flagSubmit) {
        ev.preventDefault();
        ev.stopPropagation();
        const row = flagSubmit.closest('.lookup-flag-row');
        let ref = null;
        try { ref = row && JSON.parse(row.getAttribute('data-flag-ref')); }
        catch (e) { return; }
        const note = row?.querySelector('.lookup-flag-note')?.value || '';
        if (ref && window.ReviewFlags) {
          ReviewFlags.add(ref, note).then(() => {
            if (row) row.outerHTML = renderFlagRow(ref);
          });
        }
        return;
      }
      const resolveBtn = tgt?.closest('[data-action="resolve-flag"]');
      if (resolveBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        const row = resolveBtn.closest('.lookup-flag-row');
        let ref = null;
        try { ref = row && JSON.parse(row.getAttribute('data-flag-ref')); }
        catch (e) { /* ignore */ }
        const id = resolveBtn.getAttribute('data-flag-id');
        if (window.ReviewFlags) {
          ReviewFlags.resolve(id).then(() => {
            if (row && ref) row.outerHTML = renderFlagRow(ref);
          });
        }
        return;
      }
      // Show more / less toggle for collapsed rule descriptions.
      const toggle = tgt?.closest('[data-action="toggle-desc"]');
      if (toggle) {
        ev.preventDefault();
        ev.stopPropagation();
        const container = toggle.closest('.lookup-detail-desc');
        if (!container) return;
        const collapsed = container.dataset.collapsed === '1';
        const rest = container.querySelector('.lookup-desc-rest');
        if (rest) {
          if (collapsed) {
            rest.hidden = false;
            container.dataset.collapsed = '0';
            toggle.textContent = 'Show less ▴';
          } else {
            rest.hidden = true;
            container.dataset.collapsed = '1';
            toggle.textContent = 'Show full prose ▾';
          }
        }
        return;
      }
      ev.stopPropagation();
    });
    // If this entry has errata of any kind (applied or advisory),
    // append a clickable ✦ errata button to the header that opens a
    // popover listing each record. Anchored to the header so it sits
    // next to the type label.
    if (window.ErrataBadge) {
      // Show even advisory-only records here — the user has opted in
      // by expanding the row.
      const btn = ErrataBadge.badge(entryId, { applied: false });
      if (btn) {
        const head = wrap.querySelector('.lookup-detail-head');
        if (head) head.appendChild(btn);
      }
    }
    return wrap;
  }

  // ---- The every-type catch-all (Ryan, 2026-11-15) -------------------------
  //
  // A field the DB ships that no renderer shows was simply invisible, and the
  // suites stayed green over it. A census on 2026-11-15 found 518 (type, field)
  // pairs shown on under half the entries carrying them: deity favored weapon
  // on 35 of 398, every touchstone site's base ability, every maneuver's
  // prerequisite. So every field no renderer READ is rendered as a plain
  // labelled row at the end of the panel, and the only way a shipped field
  // stays off it is to be named in HIDDEN_FIELDS / HIDDEN_FIELDS_BY_TYPE with
  // the reason.
  //
  // "Handled" is decided by what the renderers read, through a Proxy, not by
  // searching the panel's text: a one-word value (a region's capital) turns up
  // in description prose by accident, and a text match would then drop its row.
  // Code that reads prose only to SEARCH it (the "As X, except" scanners, the
  // see-also cue scan, the inherited stat block) runs inside `scanning()`, so
  // its reads do not count. tests/test_pickers.js renders every (type, field)
  // the DB ships and fails when one is neither visible nor on a hide list.
  let readPause = 0;
  function scanning(fn) {
    readPause++;
    try { return fn(); } finally { readPause--; }
  }
  function trackReads(d) {
    const read = new Set();
    const note = k => { if (!readPause && typeof k === 'string') read.add(k); };
    const proxy = new Proxy(d, {
      get(t, k, r) { note(k); return Reflect.get(t, k, r); },
      has(t, k) { note(k); return Reflect.has(t, k); },
    });
    return { proxy, read };
  }

  // Never shown as a row, every type. Each says why.
  const HIDDEN_FIELDS = new Map(Object.entries({
    // Identity: the panel header shows it.
    name: 'header', source: 'header', version: 'header', id: 'internal',
    entry_type: 'header badge',
    // Rendered elsewhere for every type, from the raw entry.
    tags: 'tag chips', see_also: 'see-also pills', errata: 'errata badge',
    // The extractor's commentary (OCR repairs, why a value is stored as it is):
    // an audit trail, never book text (DB rule, 2026-10-21).
    extraction_notes: 'extractor commentary',
    // Provenance bookkeeping for the DB's own audits.
    corpus_lines: 'DB provenance', corpus_file: 'DB provenance',
    page: 'DB provenance (a page cite in the header would be its own change)',
    // Inheritance machinery: shown as the italic "inherited from" marks.
    inherited_fields: 'inheritance marks', inheritance_skipped: 'inheritance note',
    inherited_from: 'inheritance marks', inherited_items: 'inheritance marks',
    // The parent's book (DB 2026-11-15): shown as the "Base spell: X — <book>" block.
    inherited_from_source: 'base-entry block',
    parent_relation: 'template relation line', parent_alternatives: 'template relation line',
    // Machine-readable parses the sheet APPLIES; the printed text they were
    // parsed from is what a reader needs, and it is shown.
    bonuses: 'parse of the printed text, for the sheet to apply',
    // Derived from `types` at build time for the pickers' SQL.
    types_csv: 'derived copy of types',
    // A search classification the DB assigns ("overview", "environmental").
    rule_type: 'DB classification, not printed',
    // The shape of the table an entry was cut from, not its content.
    table_caption: 'extraction structure', table_row_name: 'extraction structure',
    table_footnote_markers: 'extraction structure',
    // The spell-list key for a class ("AnKn"), coined for the DB.
    abbrev: 'DB key, not printed with the class',
    // Which of a spell's class levels are printed and which a class access
    // rule derived. The Level row should mark derived levels itself; until it
    // does, this audit dict is not a reader's row.
    level_provenance: 'audit trail for derived spell levels',
  }));
  // `summary` was checked against the corpus per type (2026-11-15, first eight
  // words, a sample of 12 each): the book's own line on skill uses (10/12) and
  // vestiges (4/5), extractor prose on rules (10 of 12 not in the corpus),
  // bloodlines (0/12 in it), deities (1/12) and organizations (1/4). Shown
  // where it is the book's, hidden where it is ours.
  const EXTRACTOR_SUMMARY = 'an extractor-written summary (corpus-checked), not the book\'s words';
  const CREATURE_PARSES = {
    movement: 'parse of Speed', space_ft: 'parse of Space/Reach', reach_ft: 'parse of Space/Reach',
    advancement_steps: 'parse of Advancement', natural_armor: 'parse of the AC line',
    damage_reduction: 'parse of Special Qualities', resistances: 'parse of Special Qualities',
    immunities: 'parse of Special Qualities', spell_resistance: 'parse of Special Qualities',
    fast_healing: 'parse of Special Qualities', regeneration: 'parse of Special Qualities',
    // The structured twin of the printed Sp line. The SLAs row renders the printed
    // `spell_like_abilities` and falls back to this when an entry has no printed
    // line; the catch-all used to dump it raw beside the SLAs row (2026-11-17:
    // "spell name animate objects, frequency at will, caster level formula 20, ...").
    spell_likes: 'parse of the Sp line (the SLAs row)',
  };
  const HIDDEN_FIELDS_BY_TYPE = Object.fromEntries(Object.entries({
    rule: {
      summary: EXTRACTOR_SUMMARY,
      // A family section's ability paragraphs (DB apply_rule_links, 2026-11-23):
      // verbatim slices of the description this panel already shows, kept so a
      // creature can link ONE of them (renderInheritedRules).
      special_abilities: 'slices of the description, for creatures to link',
    },
    bloodline: { summary: EXTRACTOR_SUMMARY },
    deity: { summary: EXTRACTOR_SUMMARY },
    organization: { summary: EXTRACTOR_SUMMARY },
    spell: {
      // The whole printed entry, stat block and all; all 767 spells that
      // carry it also show its stat block and description separately.
      raw_text: 'the full printed entry, shown as its stat block + description',
      level_text: 'the printed level line the Level row is built from',
    },
    feat: {
      metamagic: 'parse of the benefit, for the sheet',
      // Three feats hold an errata instruction here ("Remove the superscript
      // 2 in the Feats Table"), not a type: a DB defect, reported, not shown.
      type: 'holds errata instructions on 3 feats (DB defect)',
    },
    prc: {
      advancement: 'derived spellcasting spec; the class table shows it',
      invocation_advancement: 'derived spec; the class table shows it',
      maneuver_advancement: 'derived spec; the class table shows it',
      mystery_advancement: 'derived spec; the class table shows it',
      meldshaping_advancement: 'derived spec; the class table shows it',
      caster_level_rule: 'derived rule, for the sheet',
      meldshaper_level_rule: 'derived rule, for the sheet',
      spell_access_rules: 'derived rule, for the sheet',
      type: '"Prestige Class", the badge',
    },
    class: {
      advancement: 'derived spellcasting spec; the class table shows it',
      spell_access_rules: 'derived rule, for the sheet',
    },
    // Structured copies the DB derives from a printed creature line, for the
    // sheet's companion and wild-shape code (DB `_creature_metadata`); the
    // printed line itself shows (Speed, Space/Reach, AC, Advancement, the
    // Type line, Special Qualities).
    creature: CREATURE_PARSES,
    // npc carries every one of these since 2026-11-29 (the DB folds the creature
    // metadata onto it), so it hides the same parses a creature does.
    npc: CREATURE_PARSES,
    // renderTemplateExtra has its own catch-all and skips these; declared here
    // so the reason is on record where the rest are.
    template: {
      template_type: 'classification (acquired / inherited); the description states it',
    },
    race: {
      subtypes: 'parse of the printed type line', racial_hd_type: 'parse of the racial HD line',
      base_speed_ft: 'parse of the printed speed', swim_speed_ft: 'parse of the printed speed',
      climb_speed_ft: 'parse of the printed speed', fly_speed_ft: 'parse of the printed speed',
      fly_maneuverability: 'parse of the printed speed', movement: 'parse of the printed speed',
    },
    // Parses of the Base / Higher-Order Ability text, which renders in full.
    touchstone_site: {
      spell_likes: 'parse of the ability text', resistances: 'parse of the ability text',
      damage_reduction: 'parse of the ability text', fast_healing: 'parse of the ability text',
    },
    invocation: { kind: 'DB category ("warlock_invocation")' },
    subst_level: { kind: 'DB category ("racial_substitution_levels")' },
  }).map(([t, m]) => [t, new Map(Object.entries(m))]));

  // Labels where the humanized field name is not what the book prints.
  const FIELD_LABELS = {
    also_known_as: 'Also known as',
    space_reach: 'Space/Reach',
    face_reach: 'Face/Reach',
    base_attack_grapple: 'Base Attack/Grapple',
    xp_cost: 'XP cost',
    raw_text: 'Book text',
    hp: 'hp',
    cr: 'CR',
    gp_limit: 'gp limit',
  };

  // Whitespace, case and typographic-quote/dash differences only: two texts
  // that differ in nothing else are the same printed words.
  function dedupeNorm(s) {
    return String(s || '')
      .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
      .replace(/[–—]/g, '-')
      .replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function renderRemainingFields(d, type, read) {
    // renderTemplateExtra has its own catch-all (it reads every key).
    if (type === 'template') return '';
    const own = HIDDEN_FIELDS_BY_TYPE[type];
    const lines = [];
    // A text field the description already prints word for word is not shown
    // a second time. 453 spells carry "Material Component: …" in their prose
    // AND a material_component field, and the panel printed it twice
    // (Temporal Stasis, flag fmtlyr5st-kimw). Only WHOLE containment counts,
    // so nothing that differs by a single word is dropped.
    const descNorm = dedupeNorm(d.description);
    for (const k of Object.keys(d)) {
      if (read.has(k) || HIDDEN_FIELDS.has(k) || (own && own.has(k))) continue;
      const v = d[k];
      if (typeof v === 'string' && descNorm && v.trim().length > 20
          && descNorm.includes(dedupeNorm(v))) continue;
      const html = formatFieldValue(v);
      if (!html) continue;
      lines.push(`<b>${escapeHtml(FIELD_LABELS[k] || humanizeField(k))}:</b> ${html}`);
    }
    return lines.length
      ? `<div class="lookup-detail-extra lookup-detail-more">${lines.join('<br>')}</div>` : '';
  }

  // For a picker's own compact panel (the spell / power rows' ⓘ, the spell
  // and power pickers' info lines): every printed field it does NOT lay out
  // itself, through the same hide lists and labels the lookup uses. Those
  // panels used to print a fixed handful of fields, so a spell's material
  // component, focus or XP cost (Psychic Reformation, flag fmtkadqqb-an7r)
  // never reached them when the description did not repeat it.
  function renderUnshownFields(d, type, shownKeys) {
    if (!d || typeof d !== 'object') return '';
    return renderRemainingFields(d, type, new Set(shownKeys || []));
  }

  // `opts.embedded`: the same panel for a sheet surface outside this modal (a
  // skill row's ⓘ). It leaves out the two parts that only work INSIDE the
  // modal: the browse-by-tag chips and the ⚑ review-flag row, whose clicks
  // the modal's own handler serves.
  function renderDetailHtml(d, type, opts) {
    const embedded = !!(opts && opts.embedded);
    const bits = [];
    // Renderers get `t`, which records every field they read; whatever no one
    // read renders in the catch-all below (renderRemainingFields).
    const { proxy: t, read } = trackReads(d);
    bits.push(renderHeader(d, type));
    bits.push(renderMeta(t, type));
    // A class's level table comes first: it is what a reader opens a class for.
    if (type === 'class' || type === 'prc') bits.push(renderClassTableBlock(t));
    // Near the top, where a reader sees it before reading the text: one of the
    // printings it lists may be a different entry sharing this name. Not on an
    // embedded panel (another tab's ⓘ), which is not where a search ends.
    if (!embedded) bits.push(renderOtherPrintingsRow(d));
    if (d.description) {
      // An INHERITED description says whose words it is (DB step 9b, 2026-12-18:
      // Secrets of Sarlona's Common Powers print no text of their own and take
      // their spell's, entry flag fmx5w8y4u-1owr). Without this it would read as
      // the entry's own print.
      const descFrom = shippedFrom(d, 'description');
      if (descFrom) {
        bits.push(`<div class="lookup-detail-extra lookup-inherited-desc"><i>Description: ` +
          `${escapeHtml(descFrom)}'s text` +
          (d.inherited_from_source ? ` (${escapeHtml(d.inherited_from_source)})` : '') +
          `, inherited. This entry's own differences are its other fields.</i></div>`);
      }
      bits.push(renderDescription(t, type));
    }
    // "As X, except…" — the base entry this one is a delta against, inline.
    // OUTSIDE the description gate: a feat's rules prose lives in `benefit`,
    // so gating on description hid the reference on exactly the types that
    // do not use that field.
    bits.push(renderBaseReference(d, type));
    bits.push(renderTypeSpecific(t, type));
    // Text the BOOK prints trailing the entry - a caveat, a table footnote, a
    // labelled Skills/Society paragraph, a PrC epigraph. Every type, once,
    // here; until 2026-10-22 only the template catch-all showed it.
    bits.push(renderPrintedNotes(t));
    // Structured data tables for every non-rule type (rules render
    // theirs inside renderRuleExtra, ordered before See-also).
    const tables = type !== 'rule' ? renderEntryTables(t) : '';
    bits.push(renderRemainingFields(d, type, read));
    bits.push(tables);
    // Cross-links: rule and deity render theirs inside their own renderer.
    if (type !== 'rule' && type !== 'deity') bits.push(renderEntrySeeAlso(d, type));
    if (!embedded) {
      bits.push(renderTags(d));
      bits.push(renderFlagRow({ name: d.name || '', source: d.source || '', type }));
    }
    return bits.filter(Boolean).join('');
  }

  // `notes` is the book's own words, as one string with blank-line paragraph
  // breaks (the DB split the extractor's commentary out into
  // `extraction_notes`, which is never shown here). A non-string `notes` is
  // the pre-split shape, which mixed in that commentary - so it is not shown.
  function renderPrintedNotes(d) {
    const n = typeof d.notes === 'string' ? d.notes.trim() : '';
    if (!n) return '';
    return `<div class="lookup-detail-notes"><b>Notes:</b>` +
      `<div class="lookup-detail-desc">${escapeHtml(n)}</div></div>`;
  }

  // Entry-review flag control (DB-facing). Shows any open flags for this entry
  // (with a resolve button) + a "Flag for review" button. No-op if ReviewFlags
  // isn't loaded (graceful degradation). Keyed by name/source/type ref.
  function renderFlagRow(ref) {
    if (!window.ReviewFlags) return '';
    const refAttr = escapeHtml(JSON.stringify(ref));
    const open = ReviewFlags.openFor(ref);
    const openHtml = open.map(f =>
      `<div class="lookup-flag-open">⚑ ${escapeHtml(f.note || 'Flagged for review')}` +
      ` <button type="button" class="lookup-flag-resolve" data-action="resolve-flag"` +
      ` data-flag-id="${escapeHtml(f.id)}">resolve</button></div>`).join('');
    return `<div class="lookup-flag-row" data-flag-ref="${refAttr}">${openHtml}` +
      `<button type="button" class="lookup-flag-btn" data-action="flag-entry"` +
      ` data-flag-ref="${refAttr}">⚑ Flag for review</button>` +
      `<div class="lookup-flag-form" hidden>` +
        `<textarea class="lookup-flag-note" rows="2"` +
        ` placeholder="Note (optional): what's wrong with this entry?"></textarea>` +
        `<div class="lookup-flag-form-actions">` +
          `<button type="button" class="lookup-flag-submit" data-action="flag-submit">Add flag</button>` +
          `<button type="button" class="lookup-flag-cancel" data-action="flag-cancel">Cancel</button>` +
        `</div></div></div>`;
  }

  // Collapse rule descriptions when structured tables/mechanics make
  // most of the prose redundant. Many Core rule entries now have BOTH
  // a thorough prose description AND a table that lists the same
  // data — when both are present, the table wins and the prose drops
  // to its first paragraph (or `summary` field if available) behind a
  // "Show more" toggle. For entries without tables/mechanics (the
  // vast majority of legacy rules), description stays fully expanded
  // as before.
  // A rule's `raw_text` is verbatim book prose; `description` is our
  // restructured/editorialized version (ALL-CAPS section headers, reordered
  // for scanning). Report fms3l7sjd-u7t: the verbatim text should be the
  // DEFAULT prose, not tucked behind a "Verbatim source text" toggle.
  //
  // But raw_text is not always the rule's prose. Two of the 23 rules that
  // carry it are named after a TABLE (Size Modifiers (Table 8-1), Carrying
  // Capacity) and their raw_text is the table dump — preferring it there
  // would cut Size Modifiers from 1334 chars of explanation to 155 chars of
  // numbers. The tell is structural, not length: a table extract opens with
  // a "Table N-N:" line. (Length would be the wrong axis anyway — Flanking's
  // verbatim is SHORTER than its summary and is still the right default.)
  function verbatimRuleProse(d, type) {
    if (type !== 'rule') return '';
    const raw = String(d.raw_text || '').trim();
    if (!raw) return '';
    if (/^\s*Table\s+\d+[-–—]\d+\s*:/i.test(raw)) return '';
    // Drop a leading header line that just repeats the entry name — the
    // panel header already shows it.
    const lines = raw.split('\n');
    const name = String(d.name || '').replace(/\s*\(.*\)\s*$/, '').trim().toLowerCase();
    const first = (lines[0] || '').trim().toLowerCase();
    if (first && name && first.replace(/[^a-z]/g, '') === name.replace(/[^a-z]/g, '')) {
      lines.shift();
    }
    return lines.join('\n').trim();
  }

  // ---- "As X, except…" base-entry references ------------------------------
  //
  // 167 powers and spells define themselves as a DELTA against another entry:
  // "As analyze dweomer (PH 197), except as noted here." In the book that is
  // fine — the base is a page-turn away, usually the same page. In a picker it
  // is a dead end, because nothing here is next to anything (Ryan, 2026-08-23).
  // So the reference is parsed, resolved, and the base entry is offered inline.
  //
  // THREE of them are the same NAME in a later book (Astral Construct, Energy
  // Missile, Energy Stun — all Complete Psionic over Expanded Psionics
  // Handbook). Those are not two powers; they are one power reprinted with
  // changes, and since the source-recency tiebreak already hands the reader
  // the later printing, the earlier one is the base text it amends — errata in
  // all but name. They get a label that says so rather than "base power".
  //
  // Measured before building: 167 references, 160 resolve. The 7 that do not
  // point at 3.0 names we do not carry ("polymorph self", "polymorph other")
  // or at non-entries ("dream spell", "monstrous spiders") — showing nothing
  // there is correct, so a miss is silent by design.

  // TWO idioms, and the one I shipped first was the MINORITY. The psionics
  // books write "As energy stun (EPH 104), except…" (188 entries); the PHB and
  // most splatbooks write "This spell functions like teleport, except…" (356).
  // Greater Teleport carries no range, casting time, components, duration,
  // save or SR of its own, and went unreferenced entirely until the second
  // pattern existed — Ryan spotted it from the outside (2026-08-23).
  //
  // Deliberately no lookbehind: `(?:^|[.!?]\s+)` consumes the sentence break
  // instead, which keeps this parseable by older engines. The reference is not
  // always the opening sentence — Energy Stun leads with a line of flavour.
  const XREF_NAME = '([a-z][a-z0-9\'’\\- ]{2,50}?)';
  const XREF_CITE =
    '\\s*(?:\\(\\s*(?:page\\s+\\d+\\s+of\\s+the\\s+([^)]+?)' +
    '|([A-Za-z]{2,5})\\.?\\s*\\d+)\\s*\\))?';
  // The noun and the verb both vary, and both cost coverage when guessed.
  // Scanned every type and every prose field: the idiom is NOT confined to
  // spells and powers (Ryan asked, since "this *is* 3.5"). 40 magic items,
  // 22 mysteries, 16 rules, 6 feats, 4 maneuvers and one each of invocation /
  // weapon / soulmeld / skill_use use it — "This feat works like Cleave,
  // except…", "Works like dominate monster, except…". A noun list of
  // spell|power|ability missed all of them.
  const XREF_NOUN = '(?:spell|power|ability|feat|item|weapon|armor|rule|' +
                    'maneuver|stance|invocation|mystery|utterance|soulmeld|' +
                    'vestige|trick|effect|attack)';
  // The referenced thing can be introduced BY ITS KIND: the shadowcaster
  // mysteries are written "This mystery functions like the spell summon
  // monster I, except…" and "…like the mystery flesh fails, except…". Without
  // this the name captured was "spell summon monster i", which resolves to
  // nothing — 24 mysteries were silently unresolvable and I reported that as
  // "zero mysteries resolve" as though it were a fact about the corpus
  // rather than about my pattern (Ryan called it, 2026-08-23).
  // The kind noun is a lead ONLY after "the" (2026-11-04). Taken bare, it turned
  // "functions like spell resistance" into a reference to RESISTANCE (Spell
  // Resistance, Mass). The pipeline's ported copy has the same rule.
  const XREF_LEAD = '(?:the\\s+(?:' + XREF_NOUN + '\\s+)?)?';
  const XREF_VERB = '(?:functions?|works?|operates?|acts?)\\s+(?:just\\s+)?like';
  const XREF_RES = [
    new RegExp('(?:^|[.!?]\\s+)As\\s+(?:the\\s+)?' + XREF_NAME + XREF_CITE +
               '\\s*,?\\s*except\\b', 'i'),
    new RegExp('\\bThis\\s+' + XREF_NOUN + '\\s+' + XREF_VERB + '\\s+' +
               XREF_LEAD + XREF_NAME + XREF_CITE +
               '\\s*' + XREF_NOUN + '?\\s*,?\\s*(?:except|but)\\b', 'i'),
    // Subject-less: "Works like dominate monster, except…" (the Faiths and
    // Pantheons divine abilities are written this way throughout).
    new RegExp('(?:^|[.!?;—]\\s*)(?:' + XREF_VERB + '|is\\s+identical\\s+to)' +
               '\\s+' + XREF_LEAD + XREF_NAME + XREF_CITE +
               '\\s*' + XREF_NOUN + '?\\s*,?\\s*(?:except|but)\\b', 'i'),
    // …and the ones that say "functions like X" with no except-clause at all.
    new RegExp('\\bThis\\s+' + XREF_NOUN + '\\s+' + XREF_VERB + '\\s+' +
               XREF_LEAD + XREF_NAME + XREF_CITE +
               '\\s*' + XREF_NOUN + '?\\s*[.,]', 'i'),
  ];

  // The books cite each other by their own shorthand, which is not always the
  // abbreviation the `book` table carries: the PHB is "PH" inside the psionics
  // books, and the XPH is "EPH".
  const XREF_BOOK_ALIASES = {
    ph: "player's handbook (premium edition)",
    phb: "player's handbook (premium edition)",
    eph: 'expanded psionics handbook',
    xph: 'expanded psionics handbook',
  };

  // D&D inverts qualifiers between prose and entry name: the book writes "as
  // greater teleport" and the entry is "Teleport, Greater". Without this, 11
  // of the 167 references resolve to nothing.
  const XREF_QUALIFIERS = ['greater', 'lesser', 'mass', 'psionic',
                           'improved', 'superior'];

  function xrefNameVariants(raw) {
    const n = String(raw || '').trim().toLowerCase();
    const out = [n];
    for (const q of XREF_QUALIFIERS) {
      if (n.startsWith(q + ' ')) out.push(n.slice(q.length + 1) + ', ' + q);
      if (n.endsWith(', ' + q)) out.push(q + ' ' + n.slice(0, -q.length - 2));
    }
    return out;
  }

  // → { target, sameName } | null. `d` is a fetched detail row.
  // Where a type keeps its rules prose. EVERY one of these is scanned, not
  // just the first populated one: Great Cleave has a flavour `description`
  // AND the actual reference in `benefit` ("This feat works like Cleave,
  // except…"), so stopping at the first non-empty field found nothing.
  const XREF_PROSE_FIELDS = ['description', 'benefit', 'effect', 'body', 'text'];

  // A delta that names TWO bases — Black Candle "functions like the spell
  // light or the spell darkness", Languor "like either the spell slow or the
  // spell hold monster", Dark Air or Water. Which base applies depends on
  // what the caster chose when they used it, so there is no single value to
  // inherit and no single entry to call THE base. Ryan's call (2026-08-23):
  // leave those fields blank. They already resolved to nothing by accident —
  // the captured name was the whole "X or the spell Y" string — but an
  // accident is not a rule, and the reader still deserves the pointers.
  const XREF_MULTI = new RegExp(
    '\\b(?:functions?|works?)\\s+(?:just\\s+)?like\\s+(?:either\\s+)?' +
    XREF_LEAD + '([a-z][a-z0-9\'’\\- ]{2,50}?)\\s+or\\s+' +
    XREF_LEAD + '([a-z][a-z0-9\'’\\- ]{2,50}?)\\s*[.,]', 'i');

  // → [entry, …] when the prose names several alternatives, else null.
  function resolveAlternativeBases(d, type) {
    return scanning(() => resolveAlternativeBasesScan(d, type));
  }
  function resolveAlternativeBasesScan(d, type) {
    if (!d) return null;
    if (!entries.length && DB.isLoaded()) buildIndex();
    if (!entriesByName.size) return null;
    for (const f of XREF_PROSE_FIELDS) {
      const v = d[f];
      if (typeof v !== 'string' || v.length < 20) continue;
      if (shippedFrom(d, f)) continue;   // the parent's text: see resolveBaseReferenceScan
      const m = XREF_MULTI.exec(v.replace(/\s+/g, ' ').slice(0, 700));
      if (!m) continue;
      const found = [];
      for (const raw of [m[1], m[2]]) {
        for (const variant of xrefNameVariants(raw)) {
          const hit = (entriesByName.get(variant) || []).filter(e => e.id !== d.id);
          if (hit.length) { found.push(hit[0]); break; }
        }
      }
      if (found.length >= 2) return found;
    }
    return null;
  }

  // The parent the pipeline's inheritance step resolved, by name AND book. Null
  // unless that pair is exactly one spell / power / mystery.
  const INHERIT_PARENT_TYPES = new Set(['spell', 'power', 'mystery']);
  function declaredBase(d) {
    const name = d.inherited_from || (d.data && d.data.inherited_from);
    const src = d.inherited_from_source || (d.data && d.data.inherited_from_source);
    if (!name || !src) return null;
    const hit = (entriesByName.get(String(name).toLowerCase()) || []).filter(e =>
      e.id !== d.id && e.source === src && INHERIT_PARENT_TYPES.has(e.type));
    return hit.length === 1 ? { target: hit[0], sameName: sameNameAs(hit[0], d) } : null;
  }

  function resolveBaseReference(d, type) {
    return scanning(() => resolveBaseReferenceScan(d, type));
  }
  function resolveBaseReferenceScan(d, type) {
    if (!d) return null;
    // Never pick one arm of an either/or.
    // Belt-and-braces TODAY: these strings also fail the main patterns, so
    // removing this line currently changes no resolution (checked by
    // mutation). It is kept because the patterns keep getting broader — the
    // bare "functions like X." form would happily capture "light or the
    // spell darkness" as a name, and the day that garbage happens to match a
    // real entry is the day one arm gets picked silently.
    if (resolveAlternativeBases(d, type)) return null;
    // A picker can call this before the modal has ever been opened, and the
    // name index is built lazily on first render.
    if (!entries.length && DB.isLoaded()) buildIndex();
    if (!entriesByName.size) return null;
    let m = null;
    // The entry's OWN NAME as the subject: "Control Creatures works like a
    // dominate monster spell, except..." (Faiths and Pantheons p.216, as
    // printed; the pre-walk data paraphrased it to the subject-less "Works like
    // dominate monster, except", which the third pattern above was written for).
    // Built per entry so no other capitalised subject can match; same capture
    // groups as XREF_RES, plus an optional article before the referenced name.
    const ownSubject = d.name ? [new RegExp(
      '(?:^|[.!?;—]\\s*)' + String(d.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
      '\\s+' + XREF_VERB + '\\s+(?:an?\\s+)?' + XREF_LEAD + XREF_NAME + XREF_CITE +
      '\\s*' + XREF_NOUN + '?\\s*,?\\s*(?:except|but)\\b', 'i')] : [];
    for (const f of XREF_PROSE_FIELDS) {
      const v = d[f];
      if (typeof v !== 'string' || v.length < 20) continue;
      // An INHERITED prose field is the parent's text, so a reference in it is the
      // parent's, not this entry's: Psionic Make Whole inherits Make Whole's "This
      // spell functions like mending" (DB 20261218-abacc338) and showed Mending as
      // its base. The pipeline's resolved parent (declaredBase) answers instead.
      if (shippedFrom(d, f)) continue;
      const text = v.replace(/\s+/g, ' ').slice(0, 700);
      for (const re of XREF_RES.concat(ownSubject)) {
        m = re.exec(text);
        if (m) break;
      }
      if (m) break;
    }
    // No phrase names the parent: Secrets of Sarlona's Common Powers are "identical to
    // the spell it is based on", with the spell in a table row. The pipeline resolves
    // those by a DECLARED relation and ships the exact printing (inherited_from +
    // inherited_from_source, DB 2026-11-15, Ryan), so read it rather than re-resolve a
    // name: Hardening alone has three printings. Only when no phrase matched, so a
    // prose reference resolves exactly as before.
    if (!m) return declaredBase(d);
    const [, refName, bookFull, bookAbbr] = m;
    let hint = null;
    if (bookFull) {
      const b = bookFull.trim().toLowerCase().replace(/^the /, '');
      hint = XREF_BOOK_ALIASES[b] || null;
      if (!hint) {
        for (const full of bookAbbrevMap.values()) {
          if (full.startsWith(b) || full.includes(b)) { hint = full; break; }
        }
      }
    } else if (bookAbbr) {
      const a = bookAbbr.toLowerCase();
      hint = XREF_BOOK_ALIASES[a] || bookAbbrevMap.get(a) || null;
    }
    let cands = [];
    for (const v of xrefNameVariants(refName)) {
      cands = (entriesByName.get(v) || []).filter(e => e.id !== d.id);
      if (cands.length) break;
    }
    if (!cands.length) {
      // No entry by that bare name — but the sibling shorthand may still know
      // what is meant. The DMG's armor affixes are the whole class: "Acid
      // Resistance, Greater (armor special ability)" says "As acid
      // resistance, except…", and there IS no entry called plain "Acid
      // Resistance" — it is "Acid Resistance (armor special ability)".
      // This used to return null here, and I reported the miss as missing DATA
      // when it was this ordering (Ryan corrected it, 2026-08-23).
      const sibOnly = siblingBase(d, refName, type);
      return sibOnly
        ? { target: sibOnly, sameName: sameNameAs(sibOnly, d) }
        : null;
    }
    if (hint) {
      const hit = cands.find(e => (e.source || '').toLowerCase() === hint);
      if (hit) return { target: hit, sameName: sameNameAs(hit, d) };
    }
    // SAME BOOK FIRST. An uncited reference means the book's own entry — the
    // DMG's "As shadow, except…" is the DMG's shadow armor ability, and
    // without this it resolved to the Shadow DOMAIN in Eberron. Bare
    // single-word bases collide across a 20,000-entry corpus constantly.
    const ownSource = (d.source || '').toLowerCase();
    if (ownSource) {
      const local = cands.filter(e => (e.source || '').toLowerCase() === ownSource);
      if (local.length) {
        const localTyped = local.filter(e => e.type === type);
        const pick = (localTyped.length ? localTyped : local)[0];
        return { target: pick, sameName: sameNameAs(pick, d) };
      }
    }
    // SIBLING SHORTHAND. "Ring of Jumping, Improved" says "As jumping,
    // except…" and means the DMG's Ring of Jumping — not Magic of Faerun's
    // unrelated item called Jumping, which is what a bare name match found.
    // Only fires when the entry's own name minus its qualifier exists in the
    // same book AND contains the referenced word, so it cannot hijack a real
    // reference: Mass Cure Critical Wounds cites "mass cure light wounds",
    // which is NOT a substring of "cure critical wounds", so that stays put.
    const sib = siblingBase(d, refName, type);
    if (sib) return { target: sib, sameName: sameNameAs(sib, d) };
    const sameType = cands.filter(e => e.type === type);
    const pool = (sameType.length ? sameType : cands).slice().sort((a, b) =>
      (a.version === '3.5' ? 0 : 1) - (b.version === '3.5' ? 0 : 1));
    return { target: pool[0], sameName: sameNameAs(pool[0], d) };
  }

  // The entry's own name with a trailing/leading qualifier stripped, if that
  // names a real sibling in the same book.
  function siblingBase(d, refName, type) {
    const self = String(d.name || '');
    const ref = String(refName || '').trim().toLowerCase();
    if (!self || !ref) return null;
    const stripped = [
      self.replace(/,\s*(greater|lesser|improved|superior|major|minor)\b/i, ''),
      self.replace(/^(greater|lesser|improved|superior|major|minor)\s+/i, ''),
    ];
    for (const cand of stripped) {
      if (cand === self) continue;
      const key = cand.toLowerCase();
      if (!key.includes(ref)) continue;      // must be the thing referenced
      const rows = (entriesByName.get(key) || []).filter(e =>
        e.id !== d.id &&
        (e.source || '').toLowerCase() === (d.source || '').toLowerCase());
      if (rows.length) {
        const typed = rows.filter(e => e.type === type);
        return (typed.length ? typed : rows)[0];
      }
    }
    return null;
  }

  function sameNameAs(target, d) {
    return (target.name || '').toLowerCase() === (d.name || '').toLowerCase();
  }

  // The whole chain of bases, nearest first, as fetched DETAIL rows.
  //
  // A delta can reference a delta: psionic greater teleport → greater teleport
  // → teleport, and True Creation goes three deep (→ Major Creation, Psionic →
  // Major Creation → Minor Creation). Measured over the corpus: 464 chains are
  // one hop, 19 are two, exactly one is three. The cap and the cycle guard are
  // cheap and this is 3.5 — Ryan's "it shouldn't nest more than that, but who
  // knows" was right to hedge, since depth 3 exists.
  const XREF_MAX_DEPTH = 5;

  function resolveBaseChain(d, type) {
    const out = [];
    const seen = new Set([d && d.id]);
    let cur = d, curType = type;
    while (out.length < XREF_MAX_DEPTH) {
      const ref = resolveBaseReference(cur, curType);
      if (!ref || seen.has(ref.target.id)) break;
      seen.add(ref.target.id);
      const detail = fetchDetail(ref.target.id);
      if (!detail) break;
      out.push({ stub: ref.target, detail, sameName: ref.sameName });
      cur = detail;
      curType = ref.target.type;
    }
    return out;
  }

  // The stat-block fields a delta entry legitimately inherits. A spell that
  // "functions like teleport, except…" prints only what CHANGES, so its own
  // range / casting time / components / duration / save / SR are simply
  // absent — 297 entries have at least one such gap. Showing the reader a
  // blank stat block for a spell whose stat block is in the book, one
  // cross-reference away, is the same page-turn problem one level down.
  const XREF_INHERIT = {
    spell: ['casting_time', 'range', 'components', 'duration', 'saving_throw',
            'spell_resistance', 'target', 'area', 'effect', 'school',
            'subschool', 'descriptor'],
    power: ['manifesting_time', 'range', 'display', 'duration', 'saving_throw',
            'power_resistance', 'target', 'area', 'effect', 'discipline',
            'subdiscipline'],
    // Shadowcaster mysteries are deltas of PHB spells, and 19 of the 20 that
    // resolve have a real gap. The list is short for a measured reason:
    // ONLY INHERIT A FIELD THE TYPE ITSELF USES. Across all 78 mysteries,
    // `level` is populated 0 times — a mystery is graded by path and tier,
    // not by a spell level, so inheriting Summon Monster I's "1" would
    // invent a concept the type does not have. `casting_time` is populated
    // on 9 of 78 (11%) and is left out for the same reason. The five below
    // run 64-92%, so a delta missing one is a genuine hole.
    mystery: ['range', 'duration', 'saving_throw', 'spell_resistance', 'target'],
  };

  // WHAT THE SPELL HITS is the one part of a stat block a variant can change
  // WITHOUT restating, and "mass" is the word that does it: Mass Contagion is
  // an area, and inheriting Contagion's "Living creature touched" would print
  // a wrong target on a spell the player is about to cast.
  //
  // The discriminator is NOT the variant's own name — checked against all ten
  // mass/chain deltas that have a shape gap, and SIX of them are right to
  // inherit, because their base is already a mass spell (Mass Cure Critical
  // Wounds references mass cure light wounds, whose "one creature/level" IS
  // its target). It is whether the delta adds a mass/chain the base lacks.
  // "Greater" does not qualify: greater teleport, greater arcane sight and
  // greater blink all keep their base's target, which is why the rule is this
  // narrow rather than "any qualifier".
  const XREF_SHAPE_FIELDS = ['target', 'area', 'effect'];
  const XREF_SHAPE_WORDS = /\b(mass|chain)\b/i;

  function changesShape(deltaName, baseName) {
    return XREF_SHAPE_WORDS.test(String(deltaName || '')) &&
           !XREF_SHAPE_WORDS.test(String(baseName || ''));
  }

  function xrefEmpty(v) {
    return v == null || v === '' || v === '-' || v === '—';
  }

  // → { fields: {name: {value, from}}, chain } — only the fields the entry
  // does NOT print itself, taken from the NEAREST base that has one. Never
  // overwrites a printed value: a delta that states its own duration is
  // stating a change, and that is the whole point of the entry.
  // The PIPELINE resolves spell inheritance now (apply_spell_inheritance.py,
  // rebuild step 9b) and ships the answer: the value is written into the entry,
  // with `inherited_fields` naming the parent per field and `inheritance_skipped`
  // listing what it refused. Read that instead of recomputing it.
  //
  // WHY, and it is not tidiness (Ryan, 2026-09-17). Two implementations of one
  // rule is the drift this project keeps paying for, and it had already started:
  // the pipeline shipped Mass Contagion with contagion's "Living creature
  // touched" because it lacked the mass/chain shape rule THIS FILE had already
  // worked out and covered with tests. The rule had to be hand-ported to fix it.
  // Whichever side computes, the other must be told — so only one side computes.
  //
  // 2026-11-04: the pipeline now resolves powers and mysteries as well (and
  // chains, citations, the except-clause guard), so the sheet no longer COMPUTES
  // inheritance for any type - it only reads what shipped. The computed path
  // was also the wrong one in both directions: it never honoured an exception
  // (Bigby's Clenched Fist shown as "Saving Throw: None" when the fist stuns on
  // a failed Fortitude save), and the pipeline's old guard refused 80 values it
  // should have taken. resolveBaseChain stays: it is what shows the base entry.
  function shippedInheritance(d) {
    const blob = (d && d.data) || {};
    const map = (d && d.inherited_fields) || blob.inherited_fields;
    const parsed = typeof map === 'string' ? (() => {
      try { return JSON.parse(map); } catch (e) { return null; }
    })() : map;
    const rawSkip = (d && d.inheritance_skipped) || blob.inheritance_skipped;
    const skip = typeof rawSkip === 'string' ? (() => {
      try { return JSON.parse(rawSkip); } catch (e) { return null; }
    })() : rawSkip;
    return { map: (parsed && typeof parsed === 'object') ? parsed : null,
             skipped: Array.isArray(skip) ? skip : [] };
  }

  // The entry the PIPELINE filled one of these fields from, or null. Read
  // straight off `inherited_fields`, for any type: the value itself is already
  // written into the entry, so this is the only thing that tells it from print.
  function shippedFrom(d, keys) {
    const map = shippedInheritance(d).map;
    if (!map) return null;
    for (const k of (Array.isArray(keys) ? keys : [keys])) {
      if (map[k]) return map[k];
    }
    return null;
  }

  function inheritedStatBlock(d, type) {
    return scanning(() => inheritedStatBlockScan(d, type));
  }
  function inheritedStatBlockScan(d, type) {
    const shipped = shippedInheritance(d);
    const chain = resolveBaseChain(d, type);
    // A shipped answer stands on its own — the chain is only needed to COMPUTE
    // one, and an entry the pipeline resolved may no longer look like a delta.
    if (!chain.length && !shipped.map && !shipped.skipped.length) return null;
    const wanted = XREF_INHERIT[type];
    if (!wanted) return null;
    const fields = {};
    const skipped = shipped.skipped.slice();
    if (shipped.map) {
      // `inherited_fields` maps field -> parent NAME, not parent book. The
      // tooltip shows the book, so recover it from the chain when the entry
      // still resolves to the same parent — and degrade to no book rather than
      // guess when it does not, since `got.source` is already optional there.
      const bookOfParent = {};
      for (const hop of chain) {
        if (hop.detail && hop.detail.name) bookOfParent[hop.detail.name] = hop.detail.source;
      }
      for (const [f, from] of Object.entries(shipped.map)) {
        if (!wanted.includes(f)) continue;
        const v = d[f] != null ? d[f] : (d.data && d.data[f]);
        if (xrefEmpty(v)) continue;   // shipped then cleared: do not claim it
        fields[f] = { value: v, from, source: bookOfParent[from] || null };
      }
    }
    return (Object.keys(fields).length || skipped.length)
      ? { fields, chain, skipped } : null;
  }

  // The same inheritance, as a ready-made strip for a picker that builds its
  // own meta line. Returns '' when there is nothing to add, so a caller can
  // append it unconditionally.
  const XREF_LABELS = {
    casting_time: 'Casting', manifesting_time: 'Manifesting',
    range: 'Range', components: 'Components', display: 'Display',
    duration: 'Duration', saving_throw: 'Save',
    spell_resistance: 'SR', power_resistance: 'PR',
    target: 'Target', area: 'Area', effect: 'Effect',
    school: 'School', discipline: 'Discipline',
  };

  function renderInheritedMeta(d, type) {
    const inh = inheritedStatBlock(d, type);
    if (!inh) return '';
    const bits = Object.entries(inh.fields)
      .filter(([f]) => XREF_LABELS[f])
      .map(([f, got]) =>
        `<span class="lookup-meta-inherited" title="Inherited from ` +
        `${escapeHtml(got.from)}"><b>${escapeHtml(XREF_LABELS[f])}:</b> ` +
        `${escapeHtml(formatValue(got.value))}</span>`);
    if (!bits.length && !(inh.skipped || []).length) return '';
    const froms = [...new Set(Object.values(inh.fields).map(f => f.from))];
    let note = bits.length
      ? `<div class="lookup-meta-inherit-note">italic values are inherited ` +
        `from ${escapeHtml(froms.join(' → '))}</div>`
      : '';
    if ((inh.skipped || []).length) {
      note += `<div class="lookup-meta-inherit-note">` +
        `${escapeHtml(inh.skipped.join(', '))} not inherited — this variant's ` +
        `own text changes it</div>`;
    }
    return `<div class="lookup-detail-meta lookup-inherited-strip">` +
      bits.join(' &nbsp;·&nbsp; ') + note + `</div>`;
  }

  function renderBaseReference(d, type) {
    // Either/or: name BOTH and inherit nothing. The reader picks, because the
    // book made it their choice.
    const alts = resolveAlternativeBases(d, type);
    if (alts) {
      const label = `Behaves as one of ${alts.length} — you choose which when ` +
        `you use it, so no stat block is inherited`;
      const bodies = alts.map(a =>
        renderNestedExpansionById(a.id, a.name)).join('');
      return `<details class="lookup-base-ref"><summary>${label}: ` +
        alts.map(a => escapeHtml(a.name)).join(' / ') +
        `</summary>${bodies}</details>`;
    }
    const ref = resolveBaseReference(d, type);
    if (!ref) return '';
    const t = ref.target;
    const label = ref.sameName
      // Same name, later book: one power reprinted with changes. The entry the
      // reader is looking at already won the recency tiebreak, so it is the
      // authoritative one — what it is missing is the text it amends.
      ? `Full rules from the earlier printing — ${escapeHtml(t.source || '')}` +
        ` (this ${escapeHtml(d.source || '')} printing supersedes it; only ` +
        `the changes above are new)`
      : `Base ${escapeHtml(TYPE_LABELS[t.type] || t.type).toLowerCase()}: ` +
        `${escapeHtml(t.name)} — ${escapeHtml(t.source || '')}`;
    return `<details class="lookup-base-ref"><summary>${label}</summary>` +
      renderNestedExpansionById(t.id, t.name) + `</details>`;
  }

  function renderDescription(d, type) {
    // Verbatim-first for rules that have real book prose. The editorialized
    // `description` is NOT dropped — it moves into a collapsed block below
    // (renderRuleExtra), so the scannable version stays one click away.
    const verbatim = verbatimRuleProse(d, type);
    if (verbatim) {
      return `<div class="lookup-detail-desc lookup-detail-verbatim">` +
        `${escapeHtml(verbatim)}</div>`;
    }
    const desc = String(d.description || '');
    const hasStructured = type === 'rule' && (
      (Array.isArray(d.tables) && d.tables.length) ||
      (d.mechanics && typeof d.mechanics === 'object'
        && Object.keys(d.mechanics).length)
    );
    // A class / PrC description is the book's multi-page writeup —
    // Adventures, Characteristics, Alignment, Religion, Background, Races,
    // Other Classes, Role — and the things a reader opened the entry FOR
    // (the class table, the features) sit below it. Warlock's is 23,374
    // characters of it (report fmszwndfi-40pg: "entry above class features
    // is just raw text; at least make it collapsible").
    //
    // 1,500 is chosen off the distribution rather than taste: the median
    // class description is 282 chars and p75 is 806, so the short ones —
    // which read fine above the table — are untouched, while the 100 of 634
    // that genuinely scroll get the lead paragraph plus a toggle.
    const longClassProse =
      (type === 'class' || type === 'prc') && desc.length > 1500;
    // Threshold: only collapse when there's meaningfully more prose
    // than the lead paragraph. Below ~350 chars the toggle adds more
    // friction than it saves.
    if ((!hasStructured && !longClassProse) || desc.length < 350) {
      return `<div class="lookup-detail-desc">${escapeHtml(desc)}</div>`;
    }
    const lead = firstParagraph(desc, d.summary);
    // If the lead is the entire description (no second paragraph to
    // hide), no toggle needed.
    if (lead.length >= desc.length - 10) {
      return `<div class="lookup-detail-desc">${escapeHtml(desc)}</div>`;
    }
    return (
      `<div class="lookup-detail-desc lookup-desc-collapsed" data-collapsed="1">` +
      `<div class="lookup-desc-lead">${escapeHtml(lead)}</div>` +
      `<div class="lookup-desc-rest" hidden>${escapeHtml(desc.slice(lead.length).trim())}</div>` +
      `<button type="button" class="lookup-desc-toggle" ` +
      `data-action="toggle-desc">Show full prose ▾</button>` +
      `</div>`
    );
  }

  // Pick the shortest sensible lead: prefer `summary` if it exists
  // AND is a real prefix of (or close enough to) the description's
  // first paragraph; otherwise use the first paragraph break.
  function firstParagraph(desc, summary) {
    if (summary && desc.startsWith(summary)) {
      return summary;
    }
    const breakIdx = desc.indexOf('\n\n');
    if (breakIdx > 0) return desc.slice(0, breakIdx);
    // No paragraph break. Try first sentence.
    const sentMatch = desc.match(/^[^.!?]*[.!?](?:\s|$)/);
    if (sentMatch && sentMatch[0].length > 40
        && sentMatch[0].length < desc.length - 50) {
      return sentMatch[0].trim();
    }
    return summary || desc;
  }

  function renderHeader(d, type) {
    const pieces = [];
    if (d.source) pieces.push(escapeHtml(d.source));
    // Visible "3.0" pill via VersionBadge so the edition is impossible
    // to miss. The header used to inline the version as plain "·
    // 3.0" text, which blended in too easily — the Dimensional Lock
    // confusion (2026-05-19) made that clear.
    const verBadge = (window.VersionBadge ? VersionBadge.html(d.version) : '');
    return `<div class="lookup-detail-head">` +
      `<span class="lookup-detail-type">${escapeHtml(TYPE_LABELS[type] || type)}</span>` +
      (pieces.length ? `<span class="lookup-detail-source">${pieces.join(' · ')}</span>` : '') +
      verBadge +
      `</div>`;
  }

  // Top-of-detail "meta strip" with the most common at-a-glance
  // fields per entry type. School/components for spells, prereq for
  // feats, body slot/price for items, etc.
  function renderMeta(d, type) {
    const fields = META_FIELDS_BY_TYPE[type] || META_FIELDS_BY_TYPE._default;
    const items = [];
    // A delta entry prints only what CHANGES, so its own casting time / range
    // / components / duration / save / SR are often simply absent — Greater
    // Teleport has NONE of them. Fill those gaps from the base it references
    // (report follow-up, Ryan 2026-08-23: "superimpose it onto any empty
    // fields in the referencing spell"). Marked, never silent: an inherited
    // value is italicised and names where it came from, because a player
    // adjudicating an edge case needs to know which book to open.
    const inh = inheritedStatBlock(d, type);
    const markedFrom = new Set();
    const inheritedFor = (keys) => {
      if (!inh) return null;
      for (const k of (Array.isArray(keys) ? keys : [keys])) {
        if (inh.fields[k]) return inh.fields[k];
      }
      return null;
    };
    for (const [label, key] of fields) {
      // Every alternate key of a row is the same concept: read them all, so
      // the catch-all does not show a fallback (a creature's `size` beside
      // the `creature_size` the row used) as a second row.
      for (const k of (Array.isArray(key) ? key : [key])) void d[k];
      // Spells: collapse School / Subschool / Descriptor into the
      // canonical book-print form "School (Subschool) [Descriptor]"
      // under a single "School:" label, and skip the bare Subschool
      // / Descriptor rows that would otherwise duplicate the info.
      // Powers print the same shape: "Discipline: Metacreativity
      // (Creation) [Fire]" (XPH).
      if (((type === 'spell' || type === 'mystery') && label === 'School') ||
          (type === 'power' && label === 'Discipline')) {
        const head = type === 'power' ? d.discipline : d.school;
        const sub = type === 'power' ? d.subdiscipline : d.subschool;
        if (!head) continue;
        let v = String(head);
        if (sub) v += ` (${sub})`;
        const desc = descriptorText(d);
        if (desc) v += ` [${desc}]`;
        items.push(`<span class="lookup-meta-item">` +
          `<b>${escapeHtml(label)}:</b> ${escapeHtml(v)}</span>`);
        continue;
      }
      if (type === 'spell' && (label === 'Subschool' || label === 'Descriptor')) {
        continue; // folded into the School line above
      }
      // A maneuver prints its level per class: "Level: Swordsage 1,
      // warblade 1" (ToB). `level` is the number, `classes` the list.
      if (type === 'maneuver' && label === 'Level') {
        const lvl = d.level;
        const cls = Array.isArray(d.classes) ? d.classes.filter(Boolean) : [];
        if (lvl == null || lvl === '') continue;
        const v = cls.length ? cls.map(c => `${c} ${lvl}`).join(', ') : String(lvl);
        items.push(`<span class="lookup-meta-item"><b>Level:</b> ${escapeHtml(v)}</span>`);
        continue;
      }
      // A power's cost per class, derived from its level by XPH p.63 Table
      // 4-2, with any printed number that differs beside it (report
      // rmx5yirhw-3dmi; one formatter for the lookup, the picker and the ⓘ).
      if (type === 'power' && label === 'PP' && typeof DND35 !== 'undefined' && DND35.formatPowerPoints) {
        const v = DND35.formatPowerPoints(d);
        if (v) items.push(`<span class="lookup-meta-item"><b>PP:</b> ${escapeHtml(v)}</span>`);
        continue;
      }
      if (label === 'HD') {
        // hit_die is stored as an INT (the DB coerces "d8"->8); show the die
        // form "d8" for display. Tolerant of a stray legacy "d8" string.
        const hd = pickField(d, key);
        if (hd == null || hd === '' || hd === '—') continue;
        const disp = /^\d+$/.test(String(hd)) ? `d${hd}` : String(hd);
        items.push(`<span class="lookup-meta-item"><b>HD:</b> ${escapeHtml(disp)}</span>`);
        continue;
      }
      const v = pickField(d, key);
      if (v == null || v === '' || v === '—') {
        const got = inheritedFor(key);
        if (!got) continue;
        items.push(
          `<span class="lookup-meta-item lookup-meta-inherited" ` +
          `title="Inherited from ${escapeHtml(got.from)}` +
          (got.source ? ` (${escapeHtml(got.source)})` : '') + `">` +
          `<b>${escapeHtml(label)}:</b> ${escapeHtml(formatValue(got.value))}` +
          `</span>`
        );
        continue;
      }
      // PRESENT but filled by the pipeline (it writes the inherited value into
      // the entry): still marked. Without this the italic path above only ever
      // fired for an EMPTY field, so every value the pipeline filled rendered
      // exactly like print.
      const from = shippedFrom(d, key);
      if (from) {
        markedFrom.add(from);
        items.push(
          `<span class="lookup-meta-item lookup-meta-inherited" ` +
          `title="Inherited from ${escapeHtml(from)}">` +
          `<b>${escapeHtml(label)}:</b> ${escapeHtml(formatValue(v))}` +
          `</span>`
        );
        continue;
      }
      items.push(
        `<span class="lookup-meta-item">` +
        `<b>${escapeHtml(label)}:</b> ${escapeHtml(formatValue(v))}` +
        `</span>`
      );
    }
    if (!items.length) return '';
    let note = '';
    if (items.some(s => s.includes('lookup-meta-inherited'))) {
      const froms = [...new Set([
        ...(inh ? Object.values(inh.fields).map(f => f.from) : []), ...markedFrom])];
      note = `<div class="lookup-meta-inherit-note">italic values are ` +
        `inherited from ${escapeHtml(froms.join(' → '))}</div>`;
    }
    if (inh && inh.skipped && inh.skipped.length) {
      // A field the pipeline refused: a mass/chain variant that does not hit
      // what its base hits, or (2026-11-04) a variant whose own text contradicts
      // the base's value - a printed component line, a save it adds. The
      // silence is stated rather than left to look like the book printed nothing.
      note += `<div class="lookup-meta-inherit-note">` +
        `${escapeHtml(inh.skipped.join(', '))} not inherited — this variant's ` +
        `own text changes it; see the base entry below</div>`;
    }
    return `<div class="lookup-detail-meta">${items.join('')}${note}</div>`;
  }

  // A spell's or power's descriptor(s), as printed in brackets. The DB holds
  // the concept under two names: `descriptor` (a string) on most spells and
  // `descriptors` (a list) on 328 others, never both. The School line read
  // only the first, so those 328 showed no descriptor at all until
  // 2026-11-15. (Drift for the DB side to coerce; read both until it does.)
  function descriptorText(d) {
    if (d.descriptor) return String(d.descriptor);
    const ds = d.descriptors;
    if (Array.isArray(ds)) return ds.filter(Boolean).join(', ');
    return ds ? String(ds) : '';
  }

  // First non-null field from a list. Handles dotted paths into the
  // parsed `data` blob.
  function pickField(d, keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      const v = d[k];
      if (v != null && v !== '') return v;
    }
    return null;
  }

  function formatValue(v) {
    if (v == null) return '';
    if (Array.isArray(v)) return v.join(', ');
    if (typeof v === 'object') {
      // dicts like spell.level → "Sor/Wiz 3, Fire 3"
      return Object.entries(v).map(([k, vv]) => `${k} ${vv}`).join(', ');
    }
    return String(v);
  }

  // Render a creature's `spell_like_abilities`. The DB canon (2026-06-25)
  // is a structured list, but two row shapes exist: per-ability
  // ({ability, frequency, caster_level?, dc?}) and frequency-grouped
  // ({frequency, abilities:[...]}). Older/odd entries may still be a
  // plain string (a couple of misfiled ones). Returns ESCAPED HTML.
  //
  // `opts` (psi_likes, 2026-11-19): `levelLabel` ('ML') adds the row's level
  // and `withCondition` its printed condition — a psi-like's manifester level
  // and qualifiers ("cold, +2 ranged touch, 2d6+2 damage", "at 9th level") are
  // what tell one energy ray from another. The SLAs row is unchanged.
  function formatSLAs(v, opts) {
    const o = opts || {};
    if (v == null) return '';
    if (typeof v === 'string') return escapeHtml(v);
    if (!Array.isArray(v)) return escapeHtml(formatValue(v));
    return v.map(row => {
      if (row == null) return '';
      if (typeof row === 'string') return escapeHtml(row);
      if (Array.isArray(row.abilities)) {
        const ab = row.abilities.map(a => escapeHtml(String(a))).join(', ');
        const freq = row.frequency ? `${escapeHtml(row.frequency)}: ` : '';
        return `${freq}${ab}`;
      }
      // Per-ability row. Accept both the spell_like_abilities keys
      // (ability/spell, dc) and the canonical structured spell_likes keys
      // (spell_name, save_dc_formula like "DC 16", caster_level_formula).
      const name = escapeHtml(String(row.ability || row.spell || row.spell_name || ''));
      const bits = [];
      if (row.frequency) bits.push(escapeHtml(String(row.frequency)));
      if (o.levelLabel && row.caster_level_formula != null && row.caster_level_formula !== '') {
        bits.push(`${o.levelLabel} ${escapeHtml(String(row.caster_level_formula))}`);
      }
      if (row.dc != null) bits.push('DC ' + escapeHtml(String(row.dc)));
      else if (row.save_dc_formula) {
        // A bare number (SoS writes the DC as an int) needs its "DC"; a
        // printed formula ("DC 16", "Charisma-based") already says what it is.
        const f = String(row.save_dc_formula);
        bits.push((/^\d+$/.test(f) ? 'DC ' : '') + escapeHtml(f));
      }
      if (o.withCondition && row.condition) bits.push(escapeHtml(String(row.condition)));
      return bits.length ? `${name} (${bits.join(', ')})` : name;
    }).filter(Boolean).join('; ');
  }

  // Render a creature's `special_abilities` — the structured rules text
  // for each named ability (Pale Aura, Frightful Presence, breath weapons,
  // etc.). Canonical shape is a list of {name, kind?, description,
  // save_type?/save_dc?/save_ability_basis?}; tolerate a plain string, a
  // single dict, or a {name: description} map for older/odd entries.
  // Returns an array of ESCAPED HTML lines (one per ability) so the caller
  // can splice them into its `lines[]` list. Without this the lookup modal
  // showed only the one-line `special_attacks`/`special_qualities` SUMMARY
  // and dropped the actual mechanics (the Slaymate "missing mechanics"
  // report, 2026-07-08 — 1074/2113 creatures carry this block).
  function formatSpecialAbilities(v) {
    if (v == null) return [];
    if (typeof v === 'string') {
      const s = v.trim();
      return s ? [escapeHtml(s)] : [];
    }
    let rows;
    if (Array.isArray(v)) rows = v;
    else if (typeof v === 'object') {
      // {name: description} map, or a single ability dict.
      rows = ('description' in v || 'name' in v)
        ? [v]
        : Object.entries(v).map(([name, description]) => ({ name, description }));
    } else return [escapeHtml(formatValue(v))];
    return rows.map(row => {
      if (row == null) return '';
      if (typeof row === 'string') return escapeHtml(row);
      const name = String(row.name || '').trim();
      const kind = String(row.kind || '').trim();
      const head = name
        ? `<b>${escapeHtml(name)}${kind ? ` (${escapeHtml(kind)})` : ''}:</b> `
        : '';
      const desc = escapeHtml(String(row.description || row.text || '').trim());
      // Some rows carry save fields separately from the prose.
      const saveBits = [];
      if (row.save_type || row.save_dc != null) {
        const st = row.save_type ? escapeHtml(String(row.save_type)) : 'Save';
        const dc = row.save_dc != null ? ` DC ${escapeHtml(String(row.save_dc))}` : '';
        const basis = row.save_ability_basis
          ? ` (${escapeHtml(String(row.save_ability_basis))}-based)` : '';
        saveBits.push(`${st}${dc}${basis}`);
      }
      const saveStr = saveBits.length && !desc.includes('DC ')
        ? ` <i>[${saveBits.join('; ')}]</i>` : '';
      return (head + desc + saveStr).trim();
    }).filter(Boolean);
  }

  // Per-type meta fields, in display order. The first key in each
  // tuple is the label; the second is the key (or list of keys) on
  // the entry/data dict.
  const META_FIELDS_BY_TYPE = {
    spell: [
      ['School',     ['school']],
      ['Subschool',  ['subschool']],
      ['Descriptor', ['descriptor']],
      ['Level',      ['level']],
      ['Components', ['components']],
      ['Casting',    ['casting_time']],
      ['Range',      ['range']],
      ['Target',     ['target']],
      ['Area',       ['area']],
      ['Effect',     ['effect']],
      ['Duration',   ['duration']],
      ['Save',       ['saving_throw']],
      ['SR',         ['spell_resistance']],
    ],
    feat: [
      ['Type',       ['types_csv', 'types']],
      // Prereq moved to renderFeatExtra (2026-05-24) so it can render
      // feat names as inline-expandable see-also pills.
    ],
    trait: [['Type', ['types_csv', 'types']]],
    flaw:  [['Type', ['types_csv', 'types']]],
    item: [
      ['Type',       ['item_type', 'type']],
      ['Slot',       ['body_slot']],
      ['Aura',       ['aura']],
      ['CL',         ['caster_level']],
      ['Price',      ['price']],
      ['Weight',     ['weight']],
      // Prereq moved to renderItemExtra (2026-05-24) so it can render
      // Craft feats and spell-name material prereqs as see-also pills.
    ],
    legacy_item: [
      ['Kind',       ['base_kind', 'item_type']],
      ['Base item',  ['base_item']],
      ['Slot',       ['body_slot']],
      ['Discipline', ['discipline']],
      ['Price',      ['price']],
    ],
    weapon: [
      ['Type',       ['item_type', 'type', 'weapon_type']],
      ['Damage',     ['damage']],
      ['Critical',   ['critical']],
      ['Range',      ['range_increment']],
      ['Price',      ['price']],
      ['Weight',     ['weight']],
    ],
    armor: [
      ['Type',       ['item_type', 'armor_type']],
      ['Bonus',      ['armor_bonus']],
      ['Max Dex',    ['max_dex']],
      ['Check pen.', ['armor_check_penalty']],
      ['ASF',        ['arcane_spell_failure']],
      ['Price',      ['price']],
      ['Weight',     ['weight']],
    ],
    gear: [
      ['Type',       ['item_type', 'type']],
      ['Price',      ['price', 'cost']],
      ['Weight',     ['weight']],
    ],
    creature: [
      ['Size',       ['creature_size', 'size']],
      ['Type',       ['creature_type', 'type']],
      ['CR',         ['cr', 'challenge_rating']],
      ['HD',         ['hit_dice']],
      ['LA',         ['level_adjustment']],
      ['AC',         ['armor_class']],
      ['Alignment',  ['alignment']],
    ],
    // A named individual carries the creature stat block (renderCreatureExtra),
    // and until 2026-11-15 had no meta strip at all: 747 alignments, its size,
    // CR and type showed nowhere.
    npc: [
      ['Size',       ['creature_size', 'size']],
      ['Type',       ['creature_type', 'type']],
      ['CR',         ['cr', 'challenge_rating']],
      ['HD',         ['hit_dice']],
      ['LA',         ['level_adjustment']],
      ['AC',         ['armor_class']],
      ['Alignment',  ['alignment']],
    ],
    race: [
      ['Size',       ['creature_size', 'size']],
      ['Type',       ['creature_type', 'type']],
      ['LA',         ['level_adjustment']],
      ['Favored',    ['favored_class']],
    ],
    template: [
      ['CR adj',     ['cr_adjustment']],
      ['LA',         ['level_adjustment']],
      ['Type',       ['new_creature_type', 'type_change']],
      ['Source ct',  ['source_creature_type']],
    ],
    class: [
      ['HD',         ['hit_die']],
      ['Skill pts',  ['skill_points_per_level']],
      ['Alignment',  ['alignment_restriction', 'alignment']],
    ],
    prc: [
      ['HD',         ['hit_die']],
      ['Skill pts',  ['skill_points_per_level']],
      ['Alignment',  ['alignment_restriction', 'alignment']],
    ],
    // ToB's stat-block order. Prerequisite, target, area and duration were
    // read by nothing until 2026-11-15 (152 prerequisites shown on 0).
    maneuver: [
      ['Discipline', ['discipline']],
      ['Type',       ['type']],
      ['Descriptor', ['descriptors']],
      ['Level',      ['level', 'classes']],
      ['Prereq',     ['prerequisites']],
      ['Action',     ['initiation_action']],
      ['Range',      ['range']],
      ['Target',     ['target']],
      ['Area',       ['area']],
      ['Duration',   ['duration']],
      ['Save',       ['saving_throw']],
    ],
    power: [
      ['Discipline', ['discipline']],
      ['Level',      ['level']],
      // "Display: Material and visual" (XPH): every power prints one, and
      // no row read it until 2026-11-15.
      ['Display',    ['display']],
      ['Time',       ['manifesting_time']],
      ['Range',      ['range']],
      ['Target',     ['target']],
      ['Area',       ['area']],
      ['Effect',     ['effect']],
      ['Duration',   ['duration']],
      ['PP',         ['power_points']],
      ['Save',       ['saving_throw']],
      ['PR',         ['power_resistance']],
    ],
    // The whole stat block, in the strip and in a spell's order (flag
    // fmwpypvnj-5rvx, "layout for mysteries should mirror that of spells").
    // It used to render BELOW the description through renderMysteryExtra,
    // which also never printed Effect (10 mysteries) or Subschool (29). That
    // renderer is gone, so nothing prints twice (the 2026-08-23 trap: adding
    // these here while it still existed doubled every line). Inherited values
    // are marked by renderMeta like a spell's.
    mystery: [
      ['Path',       ['path']],
      ['Progression',['level_in_progression']],
      ['Level',      ['mystery_level']],
      ['Type',       ['type']],
      ['School',     ['school']],
      ['Casting',    ['casting_time']],
      ['Range',      ['range']],
      ['Target',     ['target']],
      ['Area',       ['area']],
      ['Effect',     ['effect']],
      ['Duration',   ['duration']],
      ['Save',       ['saving_throw']],
      ['SR',         ['spell_resistance']],
    ],
    // Tome of Magic's stat block; the Normal / Reverse effects render below
    // (renderUtteranceExtra). None of this showed until 2026-11-15.
    utterance: [
      ['Lexicon',    ['lexicon']],
      ['Level',      ['level']],
      ['Range',      ['range']],
      ['Target',     ['target']],
      ['Area',       ['area']],
      ['Duration',   ['duration']],
      ['Save',       ['saving_throw']],
      ['SR',         ['spell_resistance']],
    ],
    // "THE BLEAK TOWER (EL 13)": the heading prints it; the rest renders below.
    touchstone_site: [['EL', ['encounter_level']]],
    vestige: [
      ['Level',      ['vestige_level']],
      ['DC',         ['binding_dc']],
    ],
    soulmeld: [
      ['Chakra',     ['chakra']],
      ['Classes',    ['classes_csv']],
    ],
    invocation: [
      ['Grade',      ['grade']],
      ['Lvl equiv',  ['spell_level_equivalent']],
      ['Subcategory',['subcategory']],
    ],
    domain: [
      ['Deities',    ['deities']],
    ],
    deity: [
      // A god's epithets, printed under its name ("The Uncaring, Lord of All
      // Magics, Archmage of the Deities"). DB 2026-11-15 coerced `title` ->
      // `titles` and restored PHB's full lists (Nerull had shipped 1 of 6);
      // `title` is the fallback for an older blob, as in deity-picker.js.
      ['Titles',     ['titles', 'title']],
      // A god's stat block, in the PHB / Complete Divine order. Until
      // 2026-11-15 only alignment, domains and symbol showed: favored weapon
      // on 35 of 476 gods, and then only where the description repeats it.
      ['Rank',       ['rank']],
      ['Divine rank', ['divine_rank']],
      ['Symbol',     ['symbol']],
      ['Home plane', ['home_plane']],
      ['Alignment',  ['alignment']],
      ['Portfolio',  ['portfolio']],
      ['Worshipers', ['worshipers']],
      ['Cleric alignments', ['cleric_alignments']],
      ['Domains',    ['domains']],
      ['Favored weapon', ['favored_weapon']],
      ['Pantheon',   ['pantheon']],
    ],
    region: [],
    plane: [
      ['Type',       ['type']],
      ['Alignment',  ['alignment']],
    ],
    rule: [
      ['Category',   ['category']],
    ],
    skill: [
      ['Key ability',['key_ability']],
      ['Trained only',['trained_only']],
    ],
    skill_use:   [['Skill', ['skill']]],
    skill_trick: [['Category', ['category']], ['Type', ['type']],
                  ['Prereq', ['prerequisites']]],
    poison:      [['Type', ['type']], ['DC', ['save_dc']], ['Price', ['price']]],
    acf:         [['Class', ['class', 'class_name']], ['Level', ['level']],
                  ['Replaces', ['replaces']],
                  ['Prereq', ['prerequisite']]],
    subst_level: [['Class', ['class', 'class_name', 'base_class']],
                  ['Level', ['level']],
                  ['Replaces', ['replaces']],
                  ['Prereq', ['prerequisite', 'requirements']]],
    organization:[['Type', ['type']]],
    ravage_affliction: [['Type', ['type']]],
    condition:   [['Category', ['category']]],
    // "Major Artifact" printed under Teeth of the Three's heading (DB 2026-11-15,
    // Ryan's ruling: magical_location `category`, as item artifacts carry it).
    // It used to head the description; with no row here it would show nowhere.
    magical_location: [['Category', ['category']]],
    mantle:      [['Classes', ['classes']]],
    _default:    [],
  };

  // Type-specific extras shown below the description.
  function renderTypeSpecific(d, type) {
    if (type === 'feat')        return renderFeatExtra(d);
    if (type === 'trait')       return renderTraitExtra(d);
    if (type === 'flaw')        return renderFlawExtra(d);
    if (type === 'vestige')     return renderVestigeExtra(d);
    if (type === 'domain')      return renderDomainExtra(d);
    if (type === 'mantle')      return renderMantleExtra(d);
    if (type === 'deity')       return renderDeitySections(d) + renderDeityExtra(d);
    if (type === 'utterance')   return renderUtteranceExtra(d);
    if (type === 'touchstone_site') return renderTouchstoneExtra(d);
    if (type === 'magical_location') return renderMagicalLocationExtra(d);
    if (type === 'bloodline')   return renderBloodlineExtra(d);
    if (type === 'power'        && d.augment)
      return `<div class="lookup-detail-extra"><b>Augment:</b> ${escapeHtml(d.augment)}</div>`;
    if (type === 'class' || type === 'prc') return renderClassExtra(d);
    if (type === 'race')        return renderRaceExtra(d);
    if (type === 'region')      return renderRegionExtra(d);
    if (type === 'template')    return renderTemplateExtra(d);
    // `npc` shares the creature stat block; the identity fields it adds
    // (gender / age_category / gender_race / class_levels) fall through to the
    // catch-all field renderer, so no separate renderer is needed.
    if (type === 'creature' || type === 'npc') return renderCreatureExtra(d);
    if (type === 'weapon')      return renderWeaponExtra(d);
    if (type === 'item' || type === 'armor' || type === 'gear')
      return renderItemExtra(d);
    if (type === 'legacy_item') return renderLegacyItemExtra(d);
    if (type === 'skill')       return renderSkillExtra(d);
    if (type === 'rule')        return renderRuleExtra(d);
    if (type === 'acf' || type === 'subst_level'
        || type === 'skill_trick') {
      return renderBenefitExtra(d);
    }
    return '';
  }

  // A UA bloodline as the book prints it (entry flag fmwzmz8ek-fhey, 2026-12-18:
  // "bloodline entries should be restructured back into the tables from the
  // book"). The book prints ONE table, Character Level x Minor / Intermediate /
  // Major ("Water Elemental Bloodline Traits", unearthed_arcana_oef.txt
  // L3036-3054); the DB keeps a per-tier trait list, every trait with its level
  // (40 of 40 bloodlines). This pivots the lists back into the grid, so nothing
  // is lost and no schema changes. A trait's own description (a table
  // footnote the extraction attached to it) and the tier's bloodline levels
  // follow the table as notes.
  const BLOODLINE_TIERS = [['minor', 'Minor'], ['intermediate', 'Intermediate'], ['major', 'Major']];
  function ordinalLevel(n) {
    const v = n % 100;
    const suf = (v >= 11 && v <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
    return `${n}${suf}`;
  }
  function bloodlineTable(d) {
    const st = d && d.strengths;
    if (!st || typeof st !== 'object') return null;
    const tiers = BLOODLINE_TIERS.filter(([k]) => st[k] && Array.isArray(st[k].traits));
    if (!tiers.length) return null;
    const byLevel = new Map();   // level -> { tierKey: [names] }
    const notes = [];
    for (const [k, label] of tiers) {
      for (const tr of st[k].traits) {
        if (!tr || tr.level == null) continue;
        const cell = byLevel.get(tr.level) || {};
        (cell[k] = cell[k] || []).push(tr.name || '');
        byLevel.set(tr.level, cell);
        if (tr.description) {
          const line = `${tr.name}: ${tr.description}`;
          if (!notes.includes(line)) notes.push(line);
        }
      }
      // Table 1-2: Bloodline Levels (unearthed_arcana_oef.txt L2339-2344): the
      // character level BEFORE which each bloodline level must be taken.
      const req = st[k].bloodline_levels_required;
      if (Array.isArray(req) && req.length) {
        const lv = req.map(ordinalLevel);
        const list = lv.length > 1 ? `${lv.slice(0, -1).join(', ')} and ${lv[lv.length - 1]}` : lv[0];
        notes.push(`${label} bloodline: take ${req.length > 1 ? 'a bloodline level before each of' : 'a bloodline level before'} ${list} character level (Table 1-2).`);
      }
    }
    const levels = [...byLevel.keys()].sort((a, b) => a - b);
    return {
      caption: `${d.name || ''} Bloodline Traits`.trim(),
      columns: ['Character Level', ...tiers.map(([, label]) => label)],
      rows: levels.map((lv) => [ordinalLevel(lv),
        ...tiers.map(([k]) => (byLevel.get(lv)[k] || []).join('; ') || '—')]),
      notes,
    };
  }
  function renderBloodlineExtra(d) {
    const t = bloodlineTable(d);
    if (!t) return '';
    const html = renderRuleTable(t);
    return html ? `<div class="lookup-detail-extra lookup-entry-tables">${html}</div>` : '';
  }

  // Weapons of Legacy subsystem: the unbonded baseline, omen, wielder
  // requirements, Least/Lesser/Greater rituals, the granted legacy
  // abilities by wielder level, the DC-tiered history lore, and the
  // signature per-level personal-cost / ability progression table.
  function renderLegacyItemExtra(d) {
    const lines = [];
    const nl = d.nonlegacy_stats;
    if (nl && typeof nl === 'object') {
      const head = [];
      if (nl.enhancement_bonus != null) head.push(`+${nl.enhancement_bonus}`);
      if (Array.isArray(nl.special_properties) && nl.special_properties.length)
        head.push(escapeHtml(nl.special_properties.join(' ')));
      if (d.base_item) head.push(escapeHtml(d.base_item));
      const cost = nl.cost_gp != null ? `; Cost ${nl.cost_gp} gp` : '';
      const wt = nl.weight_lb != null ? `; ${nl.weight_lb} lb.` : '';
      const notes = nl.notes ? ` ${escapeHtml(nl.notes)}` : '';
      lines.push(`<b>Nonlegacy:</b> ${head.join(' ') || '—'}${cost}${wt}.${notes}`);
    }
    if (d.omen) lines.push(`<b>Omen:</b> ${escapeHtml(d.omen)}`);
    if (Array.isArray(d.wielder_requirements) && d.wielder_requirements.length)
      lines.push(`<b>Wielder requirements:</b> ${escapeHtml(d.wielder_requirements.join('; '))}`);
    if (Array.isArray(d.rituals) && d.rituals.length) {
      const r = d.rituals.map(rt => {
        const tier = rt.tier ? rt.tier.charAt(0).toUpperCase() + rt.tier.slice(1) : '';
        const cost = rt.cost_gp != null ? `${tier ? ', ' : ''}${rt.cost_gp} gp` : '';
        const feat = rt.feat_granted ? ` → ${escapeHtml(rt.feat_granted)}` : '';
        return `<div><b>${escapeHtml(rt.name)}</b> <span style="opacity:.8">(${tier}${cost})</span>${feat}` +
               (rt.description ? `<br>${escapeHtml(rt.description)}` : '') + `</div>`;
      }).join('');
      lines.push(`<b>Legacy rituals:</b>${r}`);
    }
    if (Array.isArray(d.abilities) && d.abilities.length) {
      const a = d.abilities.map(ab => {
        const kind = ab.kind ? ` (${escapeHtml(ab.kind)})` : '';
        const lvl = ab.level_acquired != null ? `<b>L${ab.level_acquired}</b> ` : '';
        return `<div>${lvl}<b>${escapeHtml(ab.name)}</b>${kind}` +
               (ab.description ? ` — ${escapeHtml(ab.description)}` : '') + `</div>`;
      }).join('');
      lines.push(`<b>Legacy abilities:</b>${a}`);
    }
    if (Array.isArray(d.history) && d.history.length) {
      const h = d.history.map(t => {
        const dc = t.dc != null ? `DC ${t.dc}` : '';
        const rite = t.rite ? `${dc ? '; ' : ''}${escapeHtml(t.rite)}` : '';
        return `<div><span style="opacity:.8">(${dc}${rite})</span> ${escapeHtml(t.text || '')}</div>`;
      }).join('');
      lines.push(`<b>History:</b>${h}`);
    }
    const lp = d.legacy_progression;
    if (lp && Array.isArray(lp.columns) && Array.isArray(lp.rows) && lp.rows.length) {
      const head = `<tr>${lp.columns.map(c => `<th>${escapeHtml(String(c))}</th>`).join('')}</tr>`;
      const body = lp.rows.map(row =>
        `<tr>${(row || []).map(cell =>
          `<td>${escapeHtml(String(cell == null || cell === '' ? '—' : cell))}</td>`).join('')}</tr>`
      ).join('');
      lines.push(`<b>${escapeHtml(lp.caption || 'Legacy progression')}:</b>` +
                 `<table class="lookup-class-table">${head}${body}</table>`);
    }
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // Reused for ACF / substitution-level / skill-trick — all three
  // entry types carry their actual mechanics in the `benefit` field
  // (with optional `normal` / `special`), exactly like feats. Before
  // 2026-05-20 the lookup modal had no renderer for any of these,
  // which left the panel showing a flavor-only `description` with
  // no rules text — the Decisive Strike (PHB2 ACF) and the 42
  // Complete Scoundrel skill tricks all surfaced this way despite
  // having complete benefit text in the DB. Identical to
  // renderFeatExtra; kept as a separate function so future fields
  // diverging per-type don't entangle.
  //
  // For substitution-level entries: MoI-style entries store their
  // mechanics inside a nested `levels` array of `{level, special,
  // description}` rows (the alt-class-feature for each substitution
  // level: e.g. Aasimar Incarnate replaces L1 + L3 + L7). PlH-style
  // entries store a single replacement at the top level in
  // benefit/replaces. Render both shapes so the modal surfaces the
  // mechanics either way.
  // UA character trait: a benefit AND a paired drawback (the tradeoff is the
  // whole point, so render both prominently). Prereq + normal/special too.
  function renderTraitExtra(d) {
    const lines = [];
    const prereq = d.prerequisites || d.prerequisite || '';
    if (prereq && !/^none$/i.test(prereq.trim()))
      lines.push(`<b>Prereq:</b> ${escapeHtml(prereq)}`);
    if (d.benefit)  lines.push(`<b>Benefit:</b> ${escapeHtml(d.benefit)}`);
    if (d.drawback) lines.push(`<b>Drawback:</b> ${escapeHtml(d.drawback)}`);
    if (d.normal)   lines.push(`<b>Normal:</b> ${escapeHtml(d.normal)}`);
    if (d.special)  lines.push(`<b>Special:</b> ${escapeHtml(d.special)}`);
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // UA flaw: take the `effect` penalty to gain a bonus feat.
  function renderFlawExtra(d) {
    const lines = [];
    const prereq = d.prerequisites || d.prerequisite || '';
    if (prereq && !/^none$/i.test(prereq.trim()))
      lines.push(`<b>Prereq:</b> ${escapeHtml(prereq)}`);
    if (d.effect)  lines.push(`<b>Effect:</b> ${escapeHtml(d.effect)}`);
    if (d.benefit) lines.push(`<b>Benefit:</b> ${escapeHtml(d.benefit)}`);
    if (d.normal)  lines.push(`<b>Normal:</b> ${escapeHtml(d.normal)}`);
    if (d.special) lines.push(`<b>Special:</b> ${escapeHtml(d.special)}`);
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  function renderBenefitExtra(d) {
    const lines = [];
    if (d.benefit) lines.push(`<b>Benefit:</b> ${escapeHtml(d.benefit)}`);
    if (d.normal)  lines.push(`<b>Normal:</b> ${escapeHtml(d.normal)}`);
    if (d.special) lines.push(`<b>Special:</b> ${escapeHtml(d.special)}`);
    if (Array.isArray(d.levels) && d.levels.length) {
      // MoI-style per-level breakdown. Each row: {level, special,
      // description}.  Render as a stacked list so the player can
      // see exactly what changes at each substitution level.
      const blocks = d.levels.map(lvl => {
        const sp = lvl.special
          ? ` <span style="opacity:.85">(${escapeHtml(lvl.special)})</span>`
          : '';
        const desc = lvl.description
          ? `<br>${escapeHtml(lvl.description)}`
          : '';
        return `<div class="lookup-sublvl">` +
               `<b>L${escapeHtml(String(lvl.level))}:</b>${sp}${desc}</div>`;
      });
      lines.push(`<b>Substitution levels:</b>` + blocks.join(''));
    }
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // Feats: prereqs become a row of see-also-style pills for any
  // chunk that resolves to a real feat in the DB; the rest renders
  // as plain text (ability scores, BAB, skill ranks, alignment, etc.).
  // Plus a "Required by" section that surfaces downstream feats — the
  // user reading Power Attack sees the chain Cleave → Great Cleave →
  // Improved Bull Rush all as one-click expansions.
  //
  // `opts.nested = true` suppresses Required-by (the prereq pills
  // inside a nested feat would still work — they reuse the same
  // see_also expansion container — but we skip downstream-feat
  // querying to keep the nested view focused).
  function renderFeatExtra(d, opts) {
    const nested = !!(opts && opts.nested);
    const parts = [];

    // PREREQUISITES — pills for feats, plain text for everything else
    const prereqText = d.prerequisites || d.prerequisite || '';
    if (prereqText) {
      // Tag with both .lookup-feat-prereq (feat-specific spacing)
      // and .lookup-rule-see-also (so the pill-click handler's
      // `closest('.lookup-rule-see-also')` finds this container and
      // can locate the sibling .lookup-see-also-expansions div).
      parts.push(
        `<div class="lookup-feat-prereq lookup-rule-see-also">` +
        `<b>Prereq:</b> ${renderPrereqWithPills(prereqText, { selfId: d.id, source: d.source })}` +
        `</div>`
      );
    }

    if (d.benefit) {
      parts.push(`<div><b>Benefit:</b> ${escapeHtml(d.benefit)}</div>`);
    }
    if (d.normal) {
      parts.push(`<div><b>Normal:</b> ${escapeHtml(d.normal)}</div>`);
    }
    if (d.special) {
      parts.push(`<div><b>Special:</b> ${escapeHtml(d.special)}</div>`);
    }

    // REQUIRED BY — feats whose prerequisite chain includes this one.
    if (!nested) {
      const dependents = findFeatsRequiring(d.name);
      if (dependents.length) {
        // Every name here is a feat, so resolve it as one: by name alone the
        // Trample feat, listed under Mounted Combat, opened the Monster
        // Manual's Trample rule.
        const pills = dependents.map(name => {
          const hit = resolveSeeAlsoEntry(name,
            { id: d.id, source: d.source, preferTypes: ['feat'] });
          return renderSeeAlsoPill(name, hit ? hit.id : null);
        }).join(' ');
        parts.push(
          `<div class="lookup-rule-see-also lookup-feat-required-by">` +
          `<b>Required by:</b> ${pills}` +
          `<div class="lookup-see-also-expansions"></div>` +
          `</div>`
        );
      }
    }

    return parts.length
      ? `<div class="lookup-detail-extra">${parts.join('')}</div>` : '';
  }

  // Parse a prereq string ("Str 13, Power Attack, base attack bonus +4")
  // into HTML where chunks become clickable pills when they resolve
  // to a DB entry of an allowed type, and plain text otherwise.
  //
  // `opts.allowedTypes` controls which DB entry types can pillify;
  // default `['feat']` (works for feat prereqs). Item creation prereqs
  // pass `['feat', 'spell']` so spell names in "Craft Wondrous Item,
  // haste" pillify too. PrC requirements use renderRequirementsWithPills
  // below instead — that one normalizes the Feats / Skills / Race / etc.
  // categories across every dict and string shape in the DB.
  //
  // `opts.skipExpansionsContainer` (default false) — when nested
  // inside another already-has-expansions container, skip the
  // trailing .lookup-see-also-expansions div so we don't end up
  // with two of them inside the same .lookup-rule-see-also (the
  // pill-click handler's querySelector would pick the wrong one).
  //
  // `opts.selfId` / `opts.source` (optional): the entry the prereq is printed
  // on, so a chunk never resolves to it and a same-book match wins a tie.
  // `allowedTypes` also RANK first: SEE_ALSO_TYPE_PRIORITY puts rule ahead of
  // feat, so "Two-Weapon Fighting" used to resolve to the PHB combat rule and
  // render as plain text in 46 feats' prerequisites (and "fear" / "web" /
  // "heal" in ~380 item prereq chunks, to a rule or the Heal skill).
  function renderPrereqWithPills(text, opts) {
    const allowed = opts?.allowedTypes || ['feat'];
    const skipExpansions = !!(opts && opts.skipExpansionsContainer);
    const ctx = { id: opts && opts.selfId, source: opts && opts.source, preferTypes: allowed };
    const chunks = String(text).split(/,\s*/);
    const rendered = chunks.map(chunk => {
      const trimmed = chunk.replace(/[.;]+\s*$/, '').trim();
      if (!trimmed) return '';
      // Plain-text categories: ability scores, BAB, caster level,
      // skill ranks, alignment, special prose. Anything that doesn't
      // look like a bare proper-noun-phrase.
      if (isNonFeatPrereqChunk(trimmed)) {
        return escapeHtml(chunk);
      }
      // Try to resolve as an allowed type. If it matches, render as
      // a pill. Spell-case (item prereqs): D&D book convention writes
      // spell names in italics or lowercase, so resolveSeeAlsoEntry's
      // case-insensitive match works for "haste" → Haste spell.
      const resolved = resolveSeeAlsoEntry(trimmed, ctx);
      if (resolved && allowed.includes(resolved.type)) {
        return renderSeeAlsoPill(trimmed, resolved.id);
      }
      return escapeHtml(chunk);
    });
    // Wrap the prereq block in a container so the pill-expansion
    // logic finds a `.lookup-see-also-expansions` sibling. Match the
    // see-also row's structure so the existing click handler works.
    return rendered.filter(Boolean).join(', ') +
      (skipExpansions ? '' :
        `<div class="lookup-see-also-expansions"></div>`);
  }

  // Render a PrC/class entry's requirements as a labeled block, with
  // feat names pillified (clickable inline-expand) and the rest as
  // plain text. The container carries .lookup-rule-see-also so the
  // pill click handler finds the .lookup-see-also-expansions sibling.
  //
  // Requirements come in FOUR shapes across the DB, because different
  // extraction passes serialized them differently:
  //   1. dict, Capitalized keys   {Race:"…", Feats:"…", Skills:"…"}
  //        — hand-keyed core books (DMG).
  //   2. dict, lowercase/snake    {race:"…", base_attack_bonus:"…",
  //        feats:"…", special:"…"} — v3-walked books (Stormwrack &c).
  //   3. string, labeled prose    "Alignment: … Skills: … Feats: …"
  //        — XPH, parts of Complete Warrior, Libris Mortis, &c.
  //   4. string under `prerequisites` instead of `requirements`
  //        (Dragon Compendium) — reached via renderEntryRequirements.
  // Shapes 3 & 4 used to render NOTHING (this fn bailed on non-objects),
  // and shape 2 rendered raw "base_attack_bonus:" labels with feats
  // that weren't clickable — the bug the walked-book PrCs surfaced.
  // renderRequirementsWithPills now normalizes all of them: `req` may
  // be a dict (1/2) OR a labeled string (3/4).
  // `ctx` (optional): {selfId, source} of the entry, passed on to the pills.
  function renderRequirementsWithPills(req, ctx) {
    let rows;
    if (req && typeof req === 'object' && !Array.isArray(req)) {
      rows = reqRowsFromDict(req);
    } else if (typeof req === 'string' && req.trim()) {
      rows = reqRowsFromString(req);
    } else {
      return '';
    }
    return emitRequirementsBlock(rows, ctx);
  }

  // Field-fallback dispatcher: requirements → prerequisites →
  // prerequisite, first non-empty. Lives here (rather than at each
  // call site) so the lookup detail panel and the class-picker info
  // panel resolve the same way. Accepts the parsed entry `data` object.
  function renderEntryRequirements(d) {
    if (!d) return '';
    const ctx = { selfId: d.id, source: d.source };
    if (d.requirements != null && d.requirements !== '')
      return renderRequirementsWithPills(d.requirements, ctx);
    if (typeof d.prerequisites === 'string' && d.prerequisites.trim())
      return renderRequirementsWithPills(d.prerequisites, ctx);
    if (typeof d.prerequisite === 'string' && d.prerequisite.trim())
      return renderRequirementsWithPills(d.prerequisite, ctx);
    return '';
  }

  // Canonical display labels for requirement keys. Maps the
  // lowercase/snake_case variants the walk engine emits onto the
  // book-print form. Anything not listed falls through to a generic
  // snake→Title-Case / capitalize transform in prettyReqLabel.
  const REQ_LABEL_MAP = {
    'bab': 'Base Attack Bonus',
    'base_attack_bonus': 'Base Attack Bonus',
    'base_save_bonus': 'Base Save Bonus',
    'base_save_bonuses': 'Base Save Bonuses',
    'base_will_save': 'Base Will Save',
    'base_will_save_bonus': 'Base Will Save Bonus',
    'base_fort_save': 'Base Fortitude Save',
    'base_fortitude_save': 'Base Fortitude Save',
    'base_ref_save': 'Base Reflex Save',
    'base_reflex_save': 'Base Reflex Save',
    'essentia_pool': 'Essentia Pool',
    'skill_tricks': 'Skill Tricks',
    'martial_maneuvers': 'Martial Maneuvers',
    'martial_stances': 'Martial Stances',
    'natural_armor_bonus': 'Natural Armor Bonus',
    'weapon_proficiency': 'Weapon Proficiency',
    'patron_deity': 'Patron Deity',
  };

  function prettyReqLabel(k) {
    const key = String(k).trim();
    const low = key.toLowerCase();
    if (REQ_LABEL_MAP[low]) return REQ_LABEL_MAP[low];
    if (key.indexOf('_') !== -1) {
      return key.split('_').filter(Boolean)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    }
    // Single lowercased word ("skills", "feats", "race", "special").
    if (/^[a-z]/.test(key)) return key.charAt(0).toUpperCase() + key.slice(1);
    return key; // already a Capitalized phrase (DMG core / string labels)
  }

  // Display order — matches the stat-block convention. Keyed on the
  // canonicalized (pretty, lowercased) label so dict shapes 1 & 2 sort
  // identically regardless of original casing.
  const REQ_PRIORITY = [
    'alignment', 'race', 'gender', 'base attack bonus', 'base save bonus',
    'base fortitude save', 'base reflex save', 'base will save',
    'skills', 'feats', 'spells', 'spellcasting', 'psionics', 'powers',
    'class', 'weapon proficiency', 'special',
  ];
  function reqKeyRank(k) {
    const i = REQ_PRIORITY.indexOf(prettyReqLabel(k).toLowerCase());
    return i === -1 ? 99 : i;
  }

  // Is this row's key a feats category (so its value should pillify)?
  // Catches Feats / feats / Feat / feat / Epic Feats / Epic Feat.
  function isFeatReqKey(key) {
    return /^(epic\s+)?feats?$/i.test(String(key || ''));
  }

  // Shape 1 & 2: dict → ordered rows. `_`-prefixed keys are internal
  // markers (e.g. a homebrew progressive-bond stub) and are skipped.
  function reqRowsFromDict(req) {
    const rows = [];
    Object.keys(req)
      .filter(k => k && k[0] !== '_')
      .sort((a, b) => reqKeyRank(a) - reqKeyRank(b))
      .forEach(k => {
        const v = req[k];
        if (v == null || v === '') return;
        const value = formatValue(v);
        if (value === '') return;
        rows.push({ key: k, label: prettyReqLabel(k), value });
      });
    return rows;
  }

  // Shape 3 & 4: labeled prose string → rows. A label is a Capitalized
  // word-phrase followed by ": " at the start of the string or after a
  // sentence break (". "). Everything before the first label — or the
  // whole string when there are no labels (Dragon Compendium's bare
  // comma-list prereqs) — becomes an unlabeled lead row that pillifies
  // feats AND spells. Trailing periods on each value are trimmed.
  function reqRowsFromString(raw) {
    const s = String(raw).trim();
    const re = /(?:^|\.\s+)([A-Z][A-Za-z][A-Za-z '()\/-]*?):\s+/g;
    const marks = [];
    let m;
    while ((m = re.exec(s)) !== null) {
      marks.push({
        label: m[1].trim(),
        valueStart: m.index + m[0].length,
        labelStart: m.index,
      });
    }
    const rows = [];
    const leadEnd = marks.length ? marks[0].labelStart : s.length;
    const lead = s.slice(0, leadEnd).trim().replace(/[.;]\s*$/, '').trim();
    if (lead) rows.push({ key: '_lead', label: null, value: lead });
    for (let i = 0; i < marks.length; i++) {
      const end = (i + 1 < marks.length) ? marks[i + 1].labelStart : s.length;
      const value = s.slice(marks[i].valueStart, end).trim()
        .replace(/[.;]\s*$/, '').trim();
      if (value) rows.push({
        key: marks[i].label, label: prettyReqLabel(marks[i].label), value,
      });
    }
    return rows;
  }

  // Emit the requirements block from normalized rows. Feat-labeled
  // rows (and the unlabeled lead blob) get pill rendering; everything
  // else is plain escaped text. One .lookup-see-also-expansions sink
  // serves every pill in the block (the click handler walks up to the
  // enclosing .lookup-rule-see-also to find it).
  function emitRequirementsBlock(rows, ctx) {
    if (!rows || !rows.length) return '';
    const selfId = ctx && ctx.selfId, source = ctx && ctx.source;
    const body = rows.map(r => {
      let valueHtml;
      if (isFeatReqKey(r.key)) {
        valueHtml = renderPrereqWithPills(r.value,
          { allowedTypes: ['feat'], skipExpansionsContainer: true, selfId, source });
      } else if (r.key === '_lead') {
        valueHtml = renderPrereqWithPills(r.value,
          { allowedTypes: ['feat', 'spell'], skipExpansionsContainer: true, selfId, source });
      } else {
        valueHtml = escapeHtml(r.value);
      }
      return r.label
        ? `<div><b>${escapeHtml(r.label)}:</b> ${valueHtml}</div>`
        : `<div>${valueHtml}</div>`;
    }).join('');
    if (!body) return '';
    return `<div class="lookup-class-requirements lookup-rule-see-also">` +
      `<b>Requirements</b>${body}` +
      `<div class="lookup-see-also-expansions"></div>` +
      `</div>`;
  }

  function isNonFeatPrereqChunk(chunk) {
    // Ability score: "Str 13", "Dex 13"
    if (/^(Str|Dex|Con|Int|Wis|Cha)\s+\d+/i.test(chunk)) return true;
    // BAB
    if (/^base attack bonus/i.test(chunk)) return true;
    if (/^bab\s*[+\-]/i.test(chunk)) return true;
    // Caster level
    if (/^caster level/i.test(chunk)) return true;
    // Skill ranks: "5 ranks in Tumble", "Tumble 5 ranks"
    if (/\b(ranks?)\b/i.test(chunk)) return true;
    // Spellcasting requirements
    if (/^(?:able to cast|ability to cast|able to use|must be )/i.test(chunk)) return true;
    if (/^(?:any\s+\d|spellcaster|arcane caster|divine caster)/i.test(chunk)) return true;
    // Class level: "fighter level 4th"
    if (/\blevel\b/i.test(chunk) && /^\w+\s+(level|class)/i.test(chunk)) return true;
    // Alignment
    if (/(?:^|\s)(?:lawful|chaotic|neutral|good|evil)\b/i.test(chunk)
        && /\balignment\b/i.test(chunk)) return true;
    // Race
    if (/^(?:elf|dwarf|halfling|gnome|half-elf|half-orc|human|orc|drow|tiefling|aasimar)\b/i.test(chunk)) return true;
    // Class membership ("any 2 metamagic feats" is a special, not a feat)
    if (/^(any|two|three|four|five|\d+)\s+\w/i.test(chunk)) return true;
    return false;
  }

  // Find feats whose prerequisite string contains the given feat's
  // name. Used by renderFeatExtra to surface the chain downstream
  // ("Required by" section). LIKE %name% as a coarse filter, then
  // a comma-split exact-match per result row to filter false positives
  // (e.g. "Cleave" matching "Great Cleave"'s prereq list — that one's
  // a real positive — but also avoiding "Power Attack" matching a
  // feat that only mentions it in benefit text).
  function findFeatsRequiring(featName) {
    if (!featName || !DB.isLoaded()) return [];
    const rows = DB.query(
      "SELECT name FROM entry " +
      "WHERE type='feat' " +
      "  AND json_extract(data, '$.prerequisites') LIKE ? " +
      "ORDER BY name",
      ['%' + featName + '%']
    );
    if (!rows || !rows.length) return [];
    const lowerName = featName.toLowerCase();
    const matches = new Set();
    for (const row of rows) {
      const stub = DB.queryOne(
        "SELECT data FROM entry WHERE type='feat' AND name=? LIMIT 1",
        [row.name]
      );
      if (!stub) continue;
      let d;
      try { d = JSON.parse(stub.data || '{}'); } catch { continue; }
      const prereq = String(d.prerequisites || d.prerequisite || '');
      const chunks = prereq.split(/,\s*/)
        .map(c => c.replace(/[.;]+\s*$/, '').trim().toLowerCase());
      if (chunks.includes(lowerName)) {
        matches.add(row.name);
      }
    }
    // De-dupe (same name across sources) by name only.
    return Array.from(matches).sort();
  }

  // A labelled prose row, in the book's own label. Some walked values keep
  // their printed label at the front ("Legend: Scholars know..."), which would
  // read "Legend: Legend: ..." under a label, so a repeated one is dropped.
  function printedRow(label, v) {
    if (v == null) return '';
    let s = typeof v === 'string' ? v.trim() : formatFieldValue(v);
    if (!s) return '';
    if (typeof v === 'string') {
      const lead = new RegExp('^' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:\\s*', 'i');
      s = escapeHtml(s.replace(lead, '')).replace(/\n/g, '<br>');
    }
    return `<b>${escapeHtml(label)}:</b> ${s}`;
  }
  function printedBlock(rows) {
    const lines = rows.filter(Boolean);
    return lines.length ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // Tome of Magic prints each utterance's two effects as "Normal:" and
  // "Reverse:"; they ARE the utterance's rules, and until 2026-11-15 no
  // renderer read either one (65 of 65 hidden).
  function renderUtteranceExtra(d) {
    return printedBlock([printedRow('Normal', d.normal), printedRow('Reverse', d.reverse)]);
  }

  // A planar touchstone (Planar Handbook, More Planar Touchstones, Sandstorm),
  // in the books' entry order and labels (More Planar Touchstones L160-200).
  // The base and higher-order abilities are what the Planar Touchstone feat
  // grants; until 2026-11-15 all 70 sites showed neither.
  function renderTouchstoneExtra(d) {
    return printedBlock([
      printedRow('Location', d.location),
      // Sandstorm prints the singular; Planar Handbook and More Planar
      // Touchstones the plural (corpus counts, 2026-11-15).
      printedRow(String(d.source || '').startsWith('Sandstorm') ? 'Initial Encounter' : 'Initial Encounters',
        d.initial_encounter),
      printedRow('Subsequent Encounters', d.subsequent_encounters),
      printedRow('Base Ability', d.base_ability),
      printedRow('Recharge Condition', d.recharge_condition),
      printedRow('Higher-Order Ability', d.higher_order_ability),
      printedRow('Higher-Order Uses', d.higher_order_uses),
    ]);
  }

  // A holy site / magical location (Complete Champion's format, shared by
  // Complete Scoundrel, Drow of the Underdark, Fiendish Codex II and Secrets of
  // Sarlona), in the printed order: Lore (DC-graded), Description,
  // Prerequisite, Activation, Recharge, Special Ability, Duration, Aura,
  // Ability Value (CC L16846-16935). Until 2026-11-15 only the opening
  // paragraph showed.
  function renderMagicalLocationExtra(d) {
    const rows = [];
    const lore = Array.isArray(d.lore) ? d.lore : [];
    if (d.lore_note || lore.length) {
      const dcs = lore.map(l => (l && typeof l === 'object')
        ? `<b>DC ${escapeHtml(String(l.dc ?? '?'))}:</b> ${escapeHtml(String(l.text || ''))}`
        : escapeHtml(String(l)));
      rows.push(`<b>Lore:</b> ${d.lore_note ? escapeHtml(d.lore_note) : ''}` +
        (dcs.length ? '<br>' + dcs.join('<br>') : ''));
    }
    rows.push(printedRow('Description', d.location_description));
    rows.push(printedRow('Prerequisite', d.prerequisites));
    // Complete Champion prints "Site Activation"; Complete Scoundrel, Drow of
    // the Underdark, Fiendish Codex II and Secrets of Sarlona print "Location
    // Activation" (corpus counts, 2026-11-15).
    rows.push(printedRow(d.source === 'Complete Champion' ? 'Site Activation' : 'Location Activation',
      d.activation));
    rows.push(printedRow('Recharge', d.recharge_condition));
    const sa = formatSpecialAbilities(d.special_abilities);
    if (sa.length) rows.push(sa.join('<br>'));
    rows.push(printedRow('Duration', d.duration));
    rows.push(printedRow('Aura', d.aura));
    rows.push(printedRow('Ability Value', d.ability_value));
    return printedBlock(rows);
  }

  // Complete Divine's per-god sections, labelled and ordered as its legend
  // prints them (CD L10871-10895), plus the same blocks in Races of the Wild,
  // Libris Mortis and Heroes of Horror. 45 gods carry them; none showed
  // until 2026-11-15.
  function renderDeitySections(d) {
    return printedBlock([
      printedRow('Cleric Training', d.cleric_training),
      printedRow('Quests', d.quests),
      printedRow('Prayers', d.prayers),
      printedRow('Temples', d.temples),
      printedRow('Rites', d.rites),
      printedRow('Relics', d.relics),
      printedRow('Herald and Allies', d.herald_and_allies),
    ]);
  }

  function renderVestigeExtra(d) {
    const lines = [];
    // Tome of Magic's order: Legend, Special Requirement, Manifestation, then
    // Sign / Influence / Granted Abilities. The first three were read by no
    // renderer until 2026-11-15. Four vestiges hold the summary table's "Yes"
    // in `special_requirement` and the text in `special_requirement_text`.
    const req = d.special_requirement_text ||
      (/^yes$/i.test(String(d.special_requirement || '').trim()) ? '' : d.special_requirement);
    for (const row of [printedRow('Legend', d.legend),
                       printedRow('Special Requirement', req),
                       printedRow('Manifestation', d.manifestation)]) {
      if (row) lines.push(row);
    }
    if (d.sign)       lines.push(`<b>Sign:</b> ${escapeHtml(d.sign)}`);
    if (d.influence)  lines.push(`<b>Influence:</b> ${escapeHtml(d.influence)}`);
    if (Array.isArray(d.granted_abilities) && d.granted_abilities.length) {
      const list = d.granted_abilities.map(a =>
        `${escapeHtml(a.name || '')}${a.type ? ` (${escapeHtml(a.type)})` : ''}` +
        (a.description ? `: ${escapeHtml(a.description)}` : '')
      ).join('<br>');
      const intro = d.granted_abilities_intro
        ? `${escapeHtml(d.granted_abilities_intro)}<br>` : '';
      lines.push(`<b>Granted:</b><br>${intro}${list}`);
    } else if (d.granted_abilities_intro) {
      lines.push(`<b>Granted:</b> ${escapeHtml(d.granted_abilities_intro)}`);
    }
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // Region: the CHARACTER-REGION fields (DB 2026-11-14, Ryan: "let's make them structured";
  // Player's Guide to Faerun's Tables 1-2..1-10 and Unapproachable East's region blocks),
  // plus Eberron's `languages_spoken`. Before this, `region` had no renderer, so these
  // regions showed only their paragraph - and UE's seven lost the lines they had shown
  // while folded into description. `source_marks` {item: book} is the book's printed
  // source code for an item, shown beside it. The code is printed on the NAME it marks,
  // which can sit inside a longer option: Champions of Valor's "(B) potion of easy
  // trail[Mag]" marks the spell, and Player's Guide to Faerun's "Aquatic longbow" sits
  // inside its option. Those keys matched no whole item and never rendered (DB
  // 2026-12-03), so a mark not equal to an item goes right after its name inside one.
  function renderRegionExtra(d) {
    const lines = [];
    const marks = (d.source_marks && typeof d.source_marks === 'object') ? d.source_marks : {};
    const keys = Object.keys(marks).filter(Boolean).sort((a, b) => b.length - a.length);
    const withMark = (x) => {
      if (marks[x]) return `${x} (${marks[x]})`;
      let out = String(x);
      for (const k of keys) {
        let i = out.indexOf(k);
        // whole words only: "Theocrat" does not mark "Theocrats"
        while (i >= 0 && (/\w/.test(out[i - 1] || '') || /\w/.test(out[i + k.length] || '')))
          i = out.indexOf(k, i + 1);
        if (i >= 0) out = `${out.slice(0, i + k.length)} (${marks[k]})${out.slice(i + k.length)}`;
      }
      return out;
    };
    const list = (label, v) => {
      if (Array.isArray(v) && v.length)
        lines.push(`<b>${label}:</b> ${escapeHtml(v.map(withMark).join(', '))}`);
    };
    if (d.race_group) lines.push(`<b>Race:</b> ${escapeHtml(d.race_group)}`);
    list('Recommended subraces', d.recommended_subraces);
    list('Preferred classes', d.preferred_classes);
    if (Array.isArray(d.languages) && d.languages.length) {
      const auto = d.languages.filter(l => l && l.is_automatic).map(l => l.language);
      const bonus = d.languages.filter(l => l && !l.is_automatic).map(l => l.language);
      const parts = [];
      if (auto.length)  parts.push(`automatic: ${auto.join(', ')}`);
      if (bonus.length) parts.push(`bonus: ${bonus.join(', ')}`);
      lines.push(`<b>Languages:</b> ${escapeHtml(parts.join('; '))}`);
    }
    if (d.languages_spoken) lines.push(`<b>Languages spoken:</b> ${escapeHtml(formatValue(d.languages_spoken))}`);
    list('Favored deities', d.favored_deities);
    list('Regional feats', d.regional_feats);
    if (Array.isArray(d.bonus_equipment) && d.bonus_equipment.length) {
      const opts = d.bonus_equipment.map((o, i) => `(${String.fromCharCode(65 + i)}) ${withMark(o)}`);
      lines.push(`<b>Bonus equipment:</b> ${escapeHtml(opts.join('; or '))}`);
    }
    if (d.knowledge_local) lines.push(`<b>Knowledge (local):</b> ${escapeHtml(d.knowledge_local)}`);
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  function renderDomainExtra(d) {
    const lines = [];
    if (d.granted_power) lines.push(`<b>Granted:</b> ${escapeHtml(d.granted_power)}`);
    if (d.spells && typeof d.spells === 'object') {
      const lvls = Object.keys(d.spells)
        .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
        .map(k => `<b>${escapeHtml(k)}:</b> ${escapeHtml(d.spells[k])}`)
        .join(' · ');
      lines.push(`<b>Spells:</b> ${lvls}`);
    }
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // Which of a mantle's `deities` a LATER book granted. Complete Psionic's
  // Table 1-4 is the divine mind's gate (a divine mind "chooses from among that
  // deity's assigned mantles", CPsi L997-999), and Secrets of Sarlona grants
  // two more faiths in prose. The DB appends those names to the CPsi entry's
  // `deities` and stamps ONE `extraction_notes` line per name, of the form
  // "deities: 'The Dreaming Dark' appended from Secrets of Sarlona (L4992-4994),
  // ..." (DB `_mantle_deities_overlay_data.note_for`, 2026-11-15). That line is
  // the only marker it ships; a machine-readable per-item provenance field is
  // Ryan's call (DB TODO). It is read here so the CPsi entry does not claim a
  // grant its table never printed, and is never shown. The quote is Python's
  // repr, so a name with an apostrophe arrives in double quotes.
  // `test_pickers.js` fails if a "deities:" note stops parsing, so a change to
  // the wording cannot drop the marks silently.
  const MANTLE_GRANT_NOTE = /^deities:\s*(['"])(.+?)\1\s+appended from\s+(.+?)\s+\(/;
  function mantleDeityGrants(d) {
    const out = new Map();
    const notes = d && Array.isArray(d.extraction_notes) ? d.extraction_notes : [];
    for (const n of notes) {
      const m = typeof n === 'string' ? n.match(MANTLE_GRANT_NOTE) : null;
      if (m) out.set(m[2].trim().toLowerCase(), m[3].trim());
    }
    return out;
  }

  // A mantle (Complete Psionic ch. 4) is the ardent's and the divine mind's
  // counterpart of a cleric domain: a granted ability, powers by level, the
  // divine mind's specialized aura (printed in that class, CPsi p.12, not under
  // the mantle), and the deities whose divine minds may take it. Until
  // 2026-11-15 the type had no renderer, so all 30 showed a header and a tag.
  //
  // Powers and deities are pills, as the domain's deities are elsewhere:
  // measured over all 30, 229 of 229 powers resolve to a power and 275 of 291
  // deity names to a deity. The 16 that do not are four names CPsi's table
  // spells differently from the deity entries ("Selune", "Silver Flame", "The
  // Dragon Below", and the OCR's "Olidarnmara"); they stay pills with no id, as
  // an unresolved deity see_also does. Nested, both are plain names.
  // A mantle power's pill target. Mind's Eye: Expanded Classes, Part Four prints some of its
  // elemental mantles' powers with the element inside the name ("Energy (Fire) Burst",
  // "Control Object (Water)"), because "some powers are modified or limited to a single
  // elemental aspect or energy" (EC4 L78-79). Each is the base power, limited, so the pill keeps
  // the printed name and opens the base power. The exact name always comes first (all of
  // Complete Psionic's resolve that way, its "Charm, Psionic" names included). The retry happens
  // only when the exact name finds nothing and holds exactly one "(X)" group, and it is kept only
  // if the name without the group is a POWER. Otherwise the pill has no target, as before
  // (DB 2026-12-08, the walk seat's ruling).
  function resolveMantlePower(name, ctx) {
    const hit = resolveSeeAlsoEntry(name, ctx);
    if (hit) return hit;
    const n = String(name || '');
    if ((n.match(/\([^()]*\)/g) || []).length !== 1) return null;
    const base = n.replace(/\s*\([^()]*\)/, '').replace(/\s+/g, ' ').trim();
    const b = base && base !== n ? resolveSeeAlsoEntry(base, ctx) : null;
    return b && b.type === 'power' ? b : null;
  }

  function renderMantleExtra(d, opts) {
    const nested = !!(opts && opts.nested);
    const lines = [];
    // The book's label is "Granted Ability"; the DB field is `granted_power`.
    if (d.granted_power) lines.push(`<b>Granted ability:</b> ${escapeHtml(d.granted_power)}`);
    if (d.divine_mind_aura) lines.push(`<b>Divine mind aura:</b> ${escapeHtml(d.divine_mind_aura)}`);
    const rows = [];

    const byLvl = new Map();
    for (const p of (Array.isArray(d.powers) ? d.powers : [])) {
      if (!p || !p.name) continue;
      const l = p.level != null ? String(p.level) : '?';
      if (!byLvl.has(l)) byLvl.set(l, []);
      byLvl.get(l).push(String(p.name));
    }
    if (byLvl.size) {
      const ctx = { id: d.id, source: d.source, preferTypes: ['power'] };
      const groups = [...byLvl.keys()]
        .sort((a, b) => (parseInt(a, 10) || 99) - (parseInt(b, 10) || 99))
        .map(l => {
          const names = byLvl.get(l);
          const shown = nested ? escapeHtml(names.join(', ')) : names.map(n => {
            const hit = resolveMantlePower(n, ctx);
            return renderSeeAlsoPill(n, hit ? hit.id : null);
          }).join(' ');
          return `<b>${escapeHtml(l)}:</b> ${shown}`;
        });
      rows.push(['Powers', groups.join(' · ')]);
    }

    const deities = (Array.isArray(d.deities) ? d.deities : [])
      .filter(n => typeof n === 'string' && n.trim());
    if (deities.length) {
      const grants = mantleDeityGrants(d);
      const ctx = { id: d.id, source: d.source, preferTypes: ['deity'] };
      const items = deities.map(n => {
        const from = grants.get(n.trim().toLowerCase());
        const mark = from
          ? ` <span class="lookup-mantle-xbook" style="opacity:.75" title="` +
            escapeHtml(`Granted in ${from}; ${d.source || 'this book'} does not print it`) +
            `">(${escapeHtml(from)})</span>`
          : '';
        if (nested) return escapeHtml(n) + mark;
        const hit = resolveSeeAlsoEntry(n, ctx);
        return renderSeeAlsoPill(n, hit ? hit.id : null) + mark;
      });
      rows.push(['Deities', items.join(nested ? ', ' : ' ')]);
    }

    let html = lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
    for (const [label, body] of rows) {
      html += nested
        ? `<div class="lookup-detail-extra"><b>${escapeHtml(label)}:</b> ${body}</div>`
        : `<div class="lookup-detail-extra"><div class="lookup-rule-see-also">` +
          `<b>${escapeHtml(label)}:</b> ${body}` +
          `<div class="lookup-see-also-expansions"></div></div></div>`;
    }
    return html;
  }

  // Class / PrC: spellcasting metadata, class skills, hit die / BAB / save
  // progressions (from data.bab_progression etc.), and a compact list of
  // class features. The full class_table is too long for the modal — we
  // show the first 5 rows plus a "(20 levels total)" hint.
  function renderClassExtra(d) {
    const lines = [];
    // PrC requirements — render as a labeled block with feat-name
    // pills (Race / Alignment / Skills / etc. plain text). Goes
    // first because it gates entry to the class. Handles every shape
    // (Capitalized dict, lowercase/snake walked dict, labeled string,
    // and the `prerequisites` string fallback) via the dispatcher.
    const reqHtml = renderEntryRequirements(d);
    if (reqHtml) lines.push(reqHtml);
    // Five prestige classes print their spellcasting as a sentence ("At every
    // even-numbered level, gains +1 level of existing divine spellcasting"),
    // which the object form below skipped (2026-11-15).
    if (typeof d.spellcasting === 'string' && d.spellcasting.trim()) {
      lines.push(`<b>Spellcasting:</b> ${escapeHtml(d.spellcasting.trim())}`);
    }
    if (d.spellcasting && typeof d.spellcasting === 'object') {
      const sc = d.spellcasting;
      const parts = [];
      if (sc.key_ability)  parts.push(`Ability: ${sc.key_ability}`);
      if (sc.style)        parts.push(`Style: ${sc.style}`);
      if (sc.type)         parts.push(`Type: ${sc.type}`);
      if (sc.list)         parts.push(`List: ${sc.list}`);
      if (parts.length)
        lines.push(`<b>Spellcasting:</b> ${escapeHtml(parts.join(' · '))}`);
    }
    const progs = [];
    // An epic prestige class has none of its own (ELH p.24): say what it uses instead.
    if (d.bab_progression === 'epic') {
      lines.push('<b>Progressions:</b> epic: the epic attack and save bonuses by ' +
        'character level (ELH Table 1-1)');
    } else {
      if (d.bab_progression)  progs.push(`BAB: ${d.bab_progression}`);
      if (d.fort_progression) progs.push(`Fort: ${d.fort_progression}`);
      if (d.ref_progression)  progs.push(`Ref: ${d.ref_progression}`);
      if (d.will_progression) progs.push(`Will: ${d.will_progression}`);
    }
    if (progs.length)
      lines.push(`<b>Progressions:</b> ${escapeHtml(progs.join(' · '))}`);
    // Canonical DB field is `weapon_armor_proficiencies` (plural); the
    // 2026-05-26 field-canon sweep enforces that name. Read plural,
    // fall back to the legacy singular for any un-rebuilt blob.
    const wap = d.weapon_armor_proficiencies || d.weapon_armor_proficiency;
    if (wap)
      lines.push(`<b>Proficiencies:</b> ${escapeHtml(wap)}`);
    if (Array.isArray(d.class_skills) && d.class_skills.length) {
      lines.push(`<b>Class skills:</b> ${escapeHtml(d.class_skills.join(', '))}`);
    }
    if (d.starting_age || d.starting_gold) {
      const parts = [];
      if (d.starting_gold) parts.push(`Starting gold: ${d.starting_gold}`);
      if (d.starting_age)  parts.push(`Starting age: ${d.starting_age}`);
      lines.push(parts.map(escapeHtml).join(' · '));
    }
    if (Array.isArray(d.class_features) && d.class_features.length) {
      // Render full descriptions — previously truncated to 140 chars,
      // which made data inaccessible (a Druid's Wild Shape description
      // is ~1k chars; truncating mid-sentence defeats the point of
      // having it in the DB at all). Per-class total is bounded — max
      // ~20 features, most under 200 chars each — so unbounded render
      // is well within the modal's scroll budget.
      //
      // Prefer `raw_text` (verbatim corpus) over `description` (old
      // summary): the bounds-script sweep populates raw_text with the
      // full feature text from the book. The Wilder Wild Surge case
      // (2026-05-25) — `description`=233ch summary vs `raw_text`=
      // 2011ch full mechanics — was the cautionary tale: the user
      // saw the truncated summary in the lookup modal and assumed
      // the rules were missing, when actually the verbatim was
      // already in the DB on a different field. Falls back to
      // description for features that haven't been swept yet.
      // Body runs through RichText.formatFeatureText (2026-06-09):
      //   - newlines render as <br> instead of collapsing to spaces,
      //   - line-start sub-headings ("Calling a Spell:") bold,
      //   - 3000+ char walls (Geomancer Drift 7k, Binder Soul
      //     Binding 4.6k, ~23 total DB-wide) auto-collapse into a
      //     native <details> "show full text" expander.
      const feats = d.class_features.map(f => {
        const lvl = f.level_acquired != null
          ? `L${f.level_acquired} ` : '';
        const body = f.raw_text || f.description || '';
        const bodyHtml = window.RichText
          ? RichText.formatFeatureText(body) : escapeHtml(body);
        const desc = body ? `: ${bodyHtml}` : '';
        return `<div class="lookup-class-feature">` +
               `<b>${escapeHtml(lvl + (f.name || ''))}</b>${desc}</div>`;
      }).join('');
      lines.push(`<b>Class features:</b>${feats}`);
    }
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // Header text for a class table's extra columns: the Pattern B `columns`
  // dict AND the top-level row keys (see EXTRA_COL_EXCLUDE below). ONE table
  // for both, and for renderProgressionTables' standalone Pattern B block, which
  // used to carry its own copy that had already fallen behind this one.
  //
  // Each label is the header the book prints, so it cannot be produced by
  // transforming the key: Factotum's `max_spell_level` column is printed
  // "Spell Level", Combat Trapsmith's `traps_known` "Combat Traps Known", and a
  // monster class's `cr` is "CR", where prettifyColKey() would give "Cr".
  // tests/test_pickers.js derives every column key from the DB and fails on
  // one without a label here, so a new book's column is labelled at deploy
  // time rather than found later as a raw header. (Until 2026-11-22 the
  // `columns` path fell back to the raw key and 11 rendered as snake_case.)
  const CLASS_TABLE_COL_LABELS = {
    // `spellcasting` is the ONE home of a PrC's caster-advancement cell
    // ("+1 level of existing arcane spellcasting class") since DB build
    // 2026-10-07 — it used to sit in `special`, `spells_per_day` or
    // `spells` depending on the book. The older shapes are still handled
    // by extractAdvance / effectiveSpd in renderClassTableBlock for a blob
    // built before that.
    spellcasting: 'Spellcasting',
    spells: 'Spells', spells_per_day: 'Spells/Day', spells_known: 'Spells Known',
    power_points_day: 'PP/Day', powers_known: 'Powers Known',
    max_power_level: 'Max Lvl', invocations_known: 'Invocations',
    maneuvers_known: 'Mnv Known', maneuvers_readied: 'Mnv Readied',
    maneuvers_granted: 'Mnv Granted', stances_known: 'Stances',
    infusions_per_day: 'Infusions/Day', essentia: 'Essentia',
    soulmelds: 'Soulmelds', chakra_binds: 'Chakra Binds',
    mind_blade_enhancement: 'Mind Blade', craft_reserve: 'Craft Reserve',
    ac_bonus: 'AC Bonus', unarmed_damage: 'Unarmed',
    unarmored_speed_bonus: 'Speed', flurry_attack_bonus: 'Flurry',
    flailing_strikes: 'Flailing Strikes', natural_armor: 'Nat. Armor',
    natural_armor_bonus: 'Nat. Armor', racial_hd: 'Racial HD',
    size: 'Size', speed: 'Speed',
    manifesting: 'Manifesting', mysteries_spellcasting: 'Mysteries',
    max_power_level_known: 'Max Lvl', auras_known: 'Auras',
    unique_powers_day: 'Unique/Day', draconic_auras_known: 'Draconic Auras',
    // Miniatures Handbook Marshal, Table 1-5 "Auras Known: Minor / Major" (DB 2026-11-22).
    minor_auras_known: 'Minor Auras', major_auras_known: 'Major Auras',
    // A monster class's casting level as the class it casts as (homebrew psionic Mind
    // Flayer; Savage Species' six casting classes, DB 2026-11-23). No book prints the
    // column; Aranea prints it in Special as "Spells (Sor1)".
    casts_as_level: 'Casts As',
    mysteries_known: 'Mysteries', utterances_evolving_mind: 'Utt: Evolving Mind',
    utterances_crafted_tool: 'Utt: Crafted Tool',
    utterances_perfected_map: 'Utt: Perfected Map',
    benefits: 'Benefits', class_features_progression: 'Class Features',
    // Read off each book's printed table header, 2026-11-22.
    cr: 'CR',                                    // monster classes: Savage Species 55, Planar Handbook 5, RotW 1
    arcane_spells_per_day: 'Arcane Spells/Day',  // Savant, Dragon Compendium Tables 2-8 / 2-9
    divine_spells_per_day: 'Divine Spells/Day',  //   (spell levels 1st-4th)
    device_powers_known: 'Device Powers Known',  // Gnome Artificer, MoF Table 3-1 (power levels 0-4)
    dodge_bonus: 'Dodge Bonus',                  // Shou Disciple, Unapproachable East Table 2-10
    initiative_modifier: 'Init Mod',             // Percipient, Mind's Eye: The Percipient (printed header, L169-170)
    graft_reserve: 'Graft Reserve',              // Fleshwarper, Lords of Madness Table 9-6
    inspiration_points: 'Inspiration Points',    // Factotum, Dungeonscape Table 1-1
    shadow_points: 'Shadow Points',              // Shadow Sentinel, Races of Destiny Table 5-7
    max_spell_level: 'Spell Level',              // Factotum, ibid. (the book prints "Spell Level")
    masks_known: 'Masks Known',                  // Master of Masks, Complete Scoundrel Table 2-11
    title: 'Title',                              // Spinemeld Warrior, Magic of Incarnum Table 6-7
    traps_known: 'Combat Traps Known',           // Combat Trapsmith, Complete Scoundrel Table 2-5
    class_level: 'Class Level',                  // Complete Psionic racial classes
  };
  // Fallback only, for a key not yet labelled (homebrew, or a blob newer than
  // this file): readable words instead of snake_case.
  function prettifyColKey(k) {
    return String(k).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }
  function classTableColLabel(k) {
    return CLASS_TABLE_COL_LABELS[k] || prettifyColKey(k);
  }
  // One class-table cell. A LIST is a per-level sub-table the book prints as
  // several columns under one header (Artificer's Infusions/Day 1st-6th, Gnome
  // Artificer's Device Powers Known 0-4, Savant's spells per day): joined the way
  // fmtSpd joins a spells-per-day row, since the DB does not record which level
  // the list starts at and a sub-column label would be a guess. String() on it
  // gave "2,-,-,-,-,-".
  function fmtClassTableCell(v) {
    if (v == null || v === '') return '—';
    if (Array.isArray(v)) {
      return v.map(x => (x == null || x === '' || x === '-' || x === '—')
        ? '—' : String(x)).join(' / ') || '—';
    }
    return String(v);
  }
  // The <td> for one cell. A list cell keeps to one line: wrapped in a narrow
  // column it left a lone "—" under the row, which reads as a separate value.
  function classTableTd(v) {
    const cls = Array.isArray(v) ? ' class="lookup-list-cell"' : '';
    return `<td${cls}>${escapeHtml(fmtClassTableCell(v))}</td>`;
  }

  // The class table and its spells/day / resource progression tables, as their
  // own block so renderDetailHtml can put them FIRST on a class or PrC - above
  // the description (Ryan, 2026-10-22: "that's usually the first thing I look at
  // when I pull up a class", and the panel resets its scroll when reopened).
  function renderClassTableBlock(d) {
    const lines = [];
    // Class table — first 5 rows visible; the rest render hidden so
    // the "… N more levels" footer can reveal them on click without
    // re-running the renderer. The "Special" cell renders full — it
    // used to be truncated to 80 chars but that hid level-tier
    // descriptors (Crusader's "Furious counterstrike, steely resolve"
    // fit, but PrC entries with long "Special" prose got cut).
    // Set when the main class table renders per-level Spells/Day columns, so
    // the standalone "Spells per day:" progression table below can be suppressed
    // as redundant (the class table now IS the spells/day grid).
    let mainTableHasSpdCols = false;
    if (Array.isArray(d.class_table) && d.class_table.length) {
      // Every level shown (Ryan, 2026-10-22): the table now sits at the top of
      // the entry and is what a class is opened for, and a 5-row cut meant
      // re-expanding it every time the lookup was reopened. The expand footer
      // only renders when rows are hidden, so it simply drops out.
      const VISIBLE = Infinity;
      // Unified class table that combines:
      //   - BAB / Fort / Ref / Will / Special (always)
      //   - Spells/Day column when ANY row carries spells_per_day
      //     (handles the 4 distinct shapes: array, dict, "+1 level"
      //     advance string, "1st: 0; 2nd: 1" per-level string)
      //   - Pattern B columns (per-row `columns: {key: N}` dict —
      //     XPH/ToB/MoI/etc. style for power_points_day,
      //     powers_known, max_power_level, maneuvers_known, etc.)
      //   - Spell-advance text extracted from `special` when the
      //     advance is baked there instead of in spells_per_day
      //     (Cerebremancer, Psion Uncarnate, dual-progression PrCs).
      //
      // Goal: one table that matches the book layout. User
      // 2026-05-26: Black Flame Zealot rendered as full-progression
      // because per-level spell info was missing; XPH Psion's PP/Day
      // / Powers Known / Max Lvl rendered as a separate table below
      // instead of merged; Cerebremancer's "+1 level of existing
      // arcane spellcasting class and manifesting class" was stuck
      // in Special instead of its own column.

      // Extract advance text from special, return [cleanedSpecial, advanceText|null]
      // Handles both the long form ("+1 level of existing arcane
      // spellcasting class") and the short form ("+1 level manifesting"
      // — Psion Uncarnate's L2 special) AND the dual-progression form
      // ("+1 level of existing arcane spellcasting class and
      // manifesting class" — Cerebremancer).
      const ADVANCE_RE = /,?\s*\+\d+\s+level(?:s)?(?:\s+of\s+(?:existing\s+)?[a-zA-Z'\-\s]+?)?\s+(?:spellcasting|manifesting)(?:\s+class(?:es)?(?:\s+and\s+(?:spellcasting|manifesting)\s+class(?:es)?)?)?/i;
      function extractAdvance(special) {
        if (typeof special !== 'string') return [special, null];
        const m = special.match(ADVANCE_RE);
        if (!m) return [special, null];
        // Trim trailing/leading comma+space artifacts after extraction
        const cleaned = special.replace(m[0], '').replace(/^[\s,]+|[\s,]+$/g, '').replace(/,\s*,/g, ',').trim();
        return [cleaned || '—', m[0].replace(/^[\s,]+/, '').trim()];
      }

      // Determine row's effective spells_per_day, preferring the
      // dedicated field but falling back to extracted advance text.
      function effectiveSpd(r) {
        if (r.spells_per_day != null) return r.spells_per_day;
        const [, adv] = extractAdvance(r.special || '');
        return adv;  // null when no advance text in special
      }

      function fmtSpd(v) {
        if (v == null) return '—';
        if (Array.isArray(v)) {
          return v.map(x => (x == null || x === '' || x === '-')
            ? '—' : String(x)).join(' / ');
        }
        if (typeof v === 'object') {
          const keys = Object.keys(v).map(k => parseInt(k, 10))
            .filter(n => !isNaN(n)).sort((a, b) => a - b);
          return keys.map(k => {
            const x = v[String(k)];
            return (x == null || x === '' || x === '-' || x === '—')
              ? '—' : String(x);
          }).join(' / ') || '—';
        }
        if (typeof v === 'string') return v;
        return String(v);
      }

      // Collect Pattern B column keys present in this class_table
      const colKeysOrder = [];
      const seenColKey = new Set();
      for (const r of d.class_table) {
        if (r.columns && typeof r.columns === 'object') {
          for (const k of Object.keys(r.columns)) {
            if (!seenColKey.has(k)) {
              seenColKey.add(k);
              colKeysOrder.push(k);
            }
          }
        }
      }
      // Keep only columns with at least one non-empty/non-zero value
      const activeColKeys = colKeysOrder.filter(k =>
        d.class_table.some(r => {
          const v = r.columns && r.columns[k];
          return v != null && v !== '' && v !== '-' && v !== '—' && v !== 0;
        }));
      // Header text: CLASS_TABLE_COL_LABELS / classTableColLabel, above.

      // Extra per-level columns that live as TOP-LEVEL row keys rather
      // than in the Pattern B `columns` dict — e.g. the Monk's
      // flurry_attack_bonus / unarmed_damage / ac_bonus /
      // unarmored_speed_bonus, monster-class size / natural_armor /
      // racial_hd, psionic powers_known, truenamer utterances, the
      // "+1 level..." advance carried in a dedicated `spellcasting` key,
      // etc. (User 2026-07-01: class tables should show ALL columns the
      // book prints, not just the common BAB/save/spell ones.) Excludes
      // structural keys, the spell-progression fields rendered elsewhere,
      // and class-level metadata that leaked onto rows.
      const EXTRA_COL_EXCLUDE = new Set([
        'level', 'bab', 'fort', 'ref', 'will', 'special',
        'spells_per_day', 'spells_per_day_note', 'spells_known', 'spells',
        'columns', 'ability_changes',
        'good_save', 'poor_save', 'hit_dice', 'skill_points',
        'ability_score_increases',
      ]);
      const extraKeysOrder = [];
      const seenExtra = new Set();
      for (const r of d.class_table) {
        for (const k of Object.keys(r)) {
          if (EXTRA_COL_EXCLUDE.has(k) || seenExtra.has(k)) continue;
          const v = r[k];
          // Only scalars become columns; dict/list shapes are handled by
          // the Pattern A / monster-extension renderers (or skipped).
          if (v != null && (typeof v === 'string' || typeof v === 'number')) {
            seenExtra.add(k);
            extraKeysOrder.push(k);
          }
        }
      }
      // Keep only columns that carry at least one meaningful value
      // (treat 0 / '+0' / '+0 ft.' / '—' as empty for the presence test).
      const EMPTY_CELL = new Set(['', '-', '—', '+0', '+0 ft.', '0']);
      const activeExtraKeys = extraKeysOrder.filter(k =>
        d.class_table.some(r => {
          const v = r[k];
          return v != null && v !== 0 && !EMPTY_CELL.has(String(v).trim());
        }));
      // Spells/Day columns. The DB normalizes array spells_per_day to 10
      // absolute-level columns (index = spell level), so we render ONE column
      // per spell level the class actually casts — dropping the all-dash levels
      // it can't — labeled by spell level (0 / 1st / … / 9th). This replaces the
      // old single slash-joined cell ("— / 3 / 3 / 3 / 3 / — / …") with a clean,
      // book-faithful grid. A non-array (advance-string) spells_per_day — the
      // "+1 level of existing spellcasting class" PrCs — keeps the single cell.
      const spellLvlLabel = (i) => i === 0 ? '0'
        : i === 1 ? '1st' : i === 2 ? '2nd' : i === 3 ? '3rd' : `${i}th`;
      const isDashCell = (v) => v == null || v === '' || v === '-' || v === '—';
      const arrSpdRows = d.class_table.filter(
        r => Array.isArray(r.spells_per_day) && r.spells_per_day.length);
      const spellCols = [];
      if (arrSpdRows.length) {
        const maxLen = Math.max(...arrSpdRows.map(r => r.spells_per_day.length));
        for (let i = 0; i < maxLen; i++) {
          if (arrSpdRows.some(r => !isDashCell(r.spells_per_day[i]))) spellCols.push(i);
        }
      }
      const usePerLevelSpd = spellCols.length > 0;
      mainTableHasSpdCols = usePerLevelSpd;
      // Non-array (advance-string) spells_per_day still uses a single cell.
      const hasStringSpd = !usePerLevelSpd
        && d.class_table.some(r => effectiveSpd(r) != null);
      const spdHead = usePerLevelSpd
        ? spellCols.map(i =>
            `<th class="lookup-spd-col" title="Spells per day: ${spellLvlLabel(i)}-level">` +
            `${spellLvlLabel(i)}</th>`).join('')
        : (hasStringSpd ? `<th>Spells/Day</th>` : '');
      const colHeads = activeColKeys.map(k =>
        `<th title="${escapeHtml(k)}">${escapeHtml(classTableColLabel(k))}</th>`).join('');
      const extraHeads = activeExtraKeys.map(k =>
        `<th title="${escapeHtml(k)}">${escapeHtml(classTableColLabel(k))}</th>`).join('');
      const head = `<tr><th>L</th><th>BAB</th><th>Fort</th><th>Ref</th>` +
        `<th>Will</th><th>Special</th>${spdHead}${colHeads}${extraHeads}</tr>`;
      const body = d.class_table.map((r, i) => {
        const [cleanedSpecial, advText] = extractAdvance(r.special || '');
        const specialDisplay = cleanedSpecial || '—';
        const spdCell = usePerLevelSpd
          ? spellCols.map(idx => {
              const v = Array.isArray(r.spells_per_day) ? r.spells_per_day[idx] : null;
              return `<td>${escapeHtml(isDashCell(v) ? '—' : String(v))}</td>`;
            }).join('')
          : (hasStringSpd
              ? `<td>${escapeHtml(fmtSpd(r.spells_per_day != null ? r.spells_per_day : advText))}</td>`
              : '');
        const colCells = activeColKeys.map(k => classTableTd(r.columns && r.columns[k])).join('');
        const extraCells = activeExtraKeys.map(k => classTableTd(r[k])).join('');
        const hidden = i >= VISIBLE ? ' class="lookup-row-extra"' : '';
        return `<tr${hidden}><td>${escapeHtml(String(r.level))}</td>` +
               `<td>${escapeHtml(String(r.bab || ''))}</td>` +
               `<td>${escapeHtml(String(r.fort || ''))}</td>` +
               `<td>${escapeHtml(String(r.ref || ''))}</td>` +
               `<td>${escapeHtml(String(r.will || ''))}</td>` +
               `<td>${escapeHtml(specialDisplay)}</td>${spdCell}${colCells}${extraCells}</tr>`;
      }).join('');
      const extra = d.class_table.length - VISIBLE;
      const more = extra > 0
        ? `<div class="lookup-expand-more" data-action="expand-table" ` +
          `tabindex="0" role="button" ` +
          `title="Click to show all ${d.class_table.length} levels">` +
          `… ${extra} more level${extra === 1 ? '' : 's'} (click to expand)` +
          `</div>`
        : '';
      lines.push(`<b>Class table:</b>` +
        `<table class="lookup-class-table">${head}${body}</table>${more}`);
    }
    // Spell-progression / power-progression / maneuver-progression
    // sub-tables: only render Pattern A (per-spell-level slots) here.
    // Pattern B columns are now merged into the main class_table above,
    // so the standalone "Class resources" sub-table is suppressed for
    // them. See renderProgressionTables for the per-shape logic.
    const progTables = renderProgressionTables(d.class_table, true, mainTableHasSpdCols);
    if (progTables) lines.push(progTables);
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // Spell / power / maneuver / invocation progression tables for
  // class entries. Two data shapes coexist in the DB:
  //
  //   A) PHB-style — per-row `spells_per_day: [3, 1, "-", ...]`
  //      indexed by spell level 0-9. Sorcerer / Bard also carry
  //      `spells_known: [4, 2, "-", ...]` in parallel. Rendered as
  //      a Spells/Day table + optional Spells Known table; all-"-"
  //      spell-level columns are dropped so a Paladin (4 levels)
  //      doesn't render six empty columns.
  //   B) PHB2 / XPH / ToB / CArc style — per-row `columns: {key: N}`
  //      dict for non-spell-slot resources. Keys observed:
  //      invocations_known, power_points_day, powers_known,
  //      max_power_level, maneuvers_known, maneuvers_readied,
  //      maneuvers_granted, stances_known, infusions_per_day,
  //      essentia, soulmelds, chakra_binds, mind_blade_enhancement,
  //      craft_reserve, ac_bonus, unarmed_damage, spells. Rendered
  //      as a single table keyed by L + one column per non-zero key.
  //
  // A class can carry both shapes simultaneously (rare; some
  // manifesters carry both). Both tables render in that case. Same
  // 5-rows-visible + "(click to expand)" treatment as the BAB/save
  // table — uses the existing data-action="expand-table" handler.
  function renderProgressionTables(classTable, suppressPatternB, suppressSpd) {
    if (!Array.isArray(classTable) || !classTable.length) return '';
    // Every level shown (Ryan, 2026-10-22), like the main class table: the
    // expand footer only renders when rows are hidden, so it simply drops out.
    const VISIBLE = Infinity;
    const blocks = [];

    // --- Normalize spells_per_day across the 4 PrC data shapes -------
    // PrC class_table rows carry `spells_per_day` in one of FOUR shapes
    // (audited 2026-05-26 across 111 spellcasting PrCs):
    //   1. Array `[3, 1, "-", "-"]` — PHB-style per-spell-level slots.
    //      Renders via Pattern A. (4 PrCs)
    //   2. Dict `{"1": "1", "2": "—"}` — same data, dict-keyed by spell
    //      level as string. Convert to array. (4 PrCs)
    //   3. String "1st: 0; 2nd: 1" — Assassin-style compact per-level
    //      string. Parse to array. (42 PrCs)
    //   4. String "+1 level of existing arcane spellcasting class" —
    //      spell-advancing PrC pattern. Surface as a compact summary
    //      line instead of a per-level table. (61 PrCs)
    //
    // Shapes 2–4 were silently invisible before this normalization;
    // most spellcasting PrCs showed BAB/saves/special only. User
    // flagged 2026-05-26: this is THE first thing checked to decide if
    // a PrC is worth taking as a caster.
    function normalizeSpd(row) {
      const v = row.spells_per_day;
      if (v == null) return { kind: null };
      if (Array.isArray(v)) {
        row.spells_per_day = v;
        return { kind: 'array' };
      }
      if (typeof v === 'object') {
        // Dict keyed by spell level as string (or int)
        const keys = Object.keys(v).map(k => parseInt(k, 10))
          .filter(n => !isNaN(n));
        if (!keys.length) return { kind: null };
        const max = Math.max(...keys);
        // Build array indexed by spell level (0..max). PHB convention
        // is 0-indexed (cantrips at index 0); dicts here seem 1-keyed
        // (no zero level — sub-9 caster pattern). We preserve the
        // 1-based indexing in the array (index 0 stays "—") so the
        // rendered column headers match expectations.
        const out = [];
        for (let i = 0; i <= max; i++) {
          const k = String(i);
          out.push(v[k] != null ? v[k] : '—');
        }
        row.spells_per_day = out;
        return { kind: 'array' };
      }
      if (typeof v === 'string') {
        const s = v.trim();
        // Shape 4: spell-advancing PrC. Keep string for compact render.
        if (/\+\d+\s*level\s+of\s+(?:existing\s+)?/i.test(s)) {
          return { kind: 'advance', text: s };
        }
        // Shape 3: "1st: 0; 2nd: 1; 3rd: —" — parse to array
        const re = /(\d+)(?:st|nd|rd|th):\s*([\d—\-]+)/g;
        const out = [];
        let m;
        while ((m = re.exec(s)) !== null) {
          const lvl = parseInt(m[1], 10);
          while (out.length <= lvl) out.push('—');
          out[lvl] = m[2];
        }
        if (out.length) {
          row.spells_per_day = out;
          return { kind: 'array' };
        }
        // Unknown string shape — surface as plain text fallback
        return { kind: 'plain', text: s };
      }
      return { kind: null };
    }
    const spdMeta = classTable.map(normalizeSpd);

    // (We no longer emit a separate "Spellcasting:" summary block —
    // per-row spells_per_day is now in the main class_table's
    // Spells/Day column, which is more book-faithful. Pattern A's
    // per-spell-level slot table still renders below for PrCs with
    // their own spell list.)

    // --- Pattern A: spells_per_day / spells_known --------------------
    // Determine which spell-level columns to render. A column is
    // included if any row has a non-"-" non-null value at that index.
    function activeSpellCols(field) {
      const has = classTable.some(r => Array.isArray(r[field]));
      if (!has) return null;
      const len = Math.max(...classTable.map(
        r => Array.isArray(r[field]) ? r[field].length : 0));
      const active = [];
      for (let i = 0; i < len; i++) {
        const used = classTable.some(r => {
          const v = Array.isArray(r[field]) ? r[field][i] : null;
          return v != null && v !== '' && v !== '-' && v !== '—';
        });
        if (used) active.push(i);
      }
      return active.length ? active : null;
    }

    function buildSpellTable(field, label) {
      const cols = activeSpellCols(field);
      if (!cols) return '';
      const headCells = ['<th>L</th>']
        .concat(cols.map(i => `<th>${i}</th>`)).join('');
      const head = `<tr>${headCells}</tr>`;
      const body = classTable.map((r, i) => {
        const arr = Array.isArray(r[field]) ? r[field] : [];
        const cells = cols.map(idx => {
          const v = arr[idx];
          const display = (v == null || v === '') ? '—'
            : (v === '-' ? '—' : String(v));
          return `<td>${escapeHtml(display)}</td>`;
        }).join('');
        const hidden = i >= VISIBLE ? ' class="lookup-row-extra"' : '';
        return `<tr${hidden}><td>${escapeHtml(String(r.level))}</td>${cells}</tr>`;
      }).join('');
      const extra = classTable.length - VISIBLE;
      const more = extra > 0
        ? `<div class="lookup-expand-more" data-action="expand-table" ` +
          `tabindex="0" role="button" ` +
          `title="Click to show all ${classTable.length} levels">` +
          `… ${extra} more level${extra === 1 ? '' : 's'} (click to expand)` +
          `</div>`
        : '';
      return `<b>${escapeHtml(label)}</b>` +
        `<table class="lookup-class-table">${head}${body}</table>${more}`;
    }

    // Skip the standalone Spells/Day table when the main class table already
    // renders per-level Spells/Day columns (redundant); Spells Known still
    // renders (the class table doesn't carry it).
    const spdHtml = suppressSpd ? '' : buildSpellTable('spells_per_day', 'Spells per day:');
    if (spdHtml) blocks.push(spdHtml);
    const skHtml = buildSpellTable('spells_known', 'Spells known:');
    if (skHtml) blocks.push(skHtml);

    // --- Pattern B: per-row columns dict -----------------------------
    // Skipped when caller (the main class_table renderer) has already
    // merged these columns into the unified table. Without that
    // suppression, we'd double-render PP/Day / Powers Known / Max Lvl
    // for every XPH manifester. Standalone Pattern B render is kept
    // for callers that don't pass the flag (no current callers, but
    // future direct renderProgressionTables() invocations work fine).
    if (suppressPatternB) return blocks.join('<br>');
    const colKeys = [];
    const seenKey = new Set();
    for (const r of classTable) {
      if (r.columns && typeof r.columns === 'object') {
        for (const k of Object.keys(r.columns)) {
          if (!seenKey.has(k)) {
            seenKey.add(k);
            colKeys.push(k);
          }
        }
      }
    }
    // Filter out keys that are uniformly empty / 0 / "-" / "—".
    const activeKeys = colKeys.filter(k =>
      classTable.some(r => {
        const v = r.columns && r.columns[k];
        return v != null && v !== '' && v !== '-' && v !== '—' && v !== 0;
      }));
    if (activeKeys.length) {
      const headCells = ['<th>L</th>']
        .concat(activeKeys.map(k =>
          `<th title="${escapeHtml(k)}">${escapeHtml(classTableColLabel(k))}</th>`))
        .join('');
      const head = `<tr>${headCells}</tr>`;
      const body = classTable.map((r, i) => {
        const cells = activeKeys.map(k => classTableTd(r.columns && r.columns[k])).join('');
        const hidden = i >= VISIBLE ? ' class="lookup-row-extra"' : '';
        return `<tr${hidden}><td>${escapeHtml(String(r.level))}</td>${cells}</tr>`;
      }).join('');
      const extra = classTable.length - VISIBLE;
      const more = extra > 0
        ? `<div class="lookup-expand-more" data-action="expand-table" ` +
          `tabindex="0" role="button" ` +
          `title="Click to show all ${classTable.length} levels">` +
          `… ${extra} more level${extra === 1 ? '' : 's'} (click to expand)` +
          `</div>`
        : '';
      blocks.push(`<b>Class resources:</b>` +
        `<table class="lookup-class-table">${head}${body}</table>${more}`);
    }

    return blocks.join('<br>');
  }

  // Magic-item / armor / gear creation prereqs: Craft feats + spell
  // names pillify; non-resolvable chunks ("creator must be good")
  // stay as plain text.
  function renderItemExtra(d, opts) {
    const nested = !!(opts && opts.nested);
    const prereqText = d.prerequisites || d.prerequisite || '';
    if (!prereqText) return '';
    const pillText = renderPrereqWithPills(prereqText, {
      allowedTypes: ['feat', 'spell'], selfId: d.id, source: d.source,
    });
    return `<div class="lookup-detail-extra">` +
      `<div class="lookup-rule-see-also">` +
      `<b>Prereq:</b> ${pillText}` +
      `</div>` +
      `</div>`;
  }

  // The DB's structured `bonuses` rows ({amount, bonus_category, bonus_type,
  // target, condition, scaling}) as the books word them: "+8 racial bonus on
  // Hide, Listen, Move Silently, Search, Sense Motive, and Spot checks".
  // Adjacent rows that differ only in target are one sentence. Returns plain
  // strings (the caller escapes). Until 2026-11-21 a template's rows reached
  // the panel through the raw catch-all ("amount 8, bonus category racial,
  // bonus type skill, target Hide, …", flag fmtd2l8qd-46ky), and a race's
  // read "+2 skill to Listen", printing the target KIND where the bonus TYPE
  // belonged.
  function formatBonuses(list) {
    const rows = (Array.isArray(list) ? list : []).filter(b => b && typeof b === 'object');
    // An attack / damage row's scope lives in `applies_to` (DB canon, round 7
    // T5: a printed "melee" moved out of `target`, which is then null). Words
    // for canonical_fields.BONUS_APPLIES_TO.
    const SCOPE_WORDS = { melee: 'melee', ranged: 'ranged', natural: 'natural weapons', bite: 'bite',
      manufactured: 'manufactured weapons', unarmed: 'unarmed strikes', one_weapon: 'one weapon' };
    const labelOf = (b) => {
      const ty = String(b.bonus_type || '').toLowerCase();
      if ((ty === 'attack' || ty === 'damage') && b.applies_to && b.applies_to !== 'all'
          && (b.target == null || String(b.target).trim() === '' || /^all$/i.test(String(b.target)))) {
        return SCOPE_WORDS[b.applies_to] || String(b.applies_to).replace(/_/g, ' ');
      }
      return b.target;
    };
    const groups = [];
    for (const b of rows) {
      const key = JSON.stringify([b.amount ?? null, b.bonus_category || '', b.bonus_type || '',
        b.condition || '', b.scaling || null, b.applies_to || null]);
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.targets.push(labelOf(b));
      else groups.push({ key, b, targets: [labelOf(b)] });
    }
    const listOf = (ts) => {
      const t = ts.filter(x => x != null && String(x).trim() !== '').map(String);
      if (t.length <= 1) return t.join('');
      if (t.length === 2) return `${t[0]} and ${t[1]}`;
      return `${t.slice(0, -1).join(', ')}, and ${t[t.length - 1]}`;
    };
    const ord = (n) => `${n}${(n % 100 >= 11 && n % 100 <= 13) ? 'th'
      : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;
    const signed = (n) => (n < 0 ? '−' + Math.abs(n) : '+' + n);
    return groups.map(({ b, targets }) => {
      let amt = '';
      if (typeof b.amount === 'number') amt = signed(b.amount);
      else if (b.amount != null && String(b.amount).trim()) amt = String(b.amount).trim();
      const sc = b.scaling;
      let scaleNote = '';
      if (sc && sc.kind === 'table' && Array.isArray(sc.rows) && sc.rows.length) {
        const steps = sc.rows.filter(r => r && r.amount != null)
          .map(r => `${signed(r.amount)} at ${ord(r.level)}`);
        if (!amt) amt = signed(sc.rows[0].amount);
        scaleNote = ` (${steps.join(', ')})`;
      } else if (sc && sc.kind === 'ability' && sc.ability) {
        // "a deflection bonus equal to its Charisma modifier (minimum +1)".
        scaleNote = ` equal to its ${sc.ability} modifier` +
          (sc.minimum != null ? ` (minimum ${signed(sc.minimum)})` : '');
      } else if (sc && sc.kind === 'per_level' && sc.per) {
        scaleNote = ` (${signed(sc.step || 1)} per ${sc.per} levels)`;
      } else if (sc && typeof sc === 'object') {
        scaleNote = ` (${Object.entries(sc).filter(([, v]) => v != null && typeof v !== 'object')
          .map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', ')})`;
      }
      const negative = typeof b.amount === 'number' ? b.amount < 0 : /^[-−]/.test(amt);
      let cat = String(b.bonus_category || '').toLowerCase().replace(/_armor$/, '');
      if (cat === 'untyped' || cat === 'none') cat = '';
      const what = `${cat ? cat + ' ' : ''}${negative ? 'penalty' : 'bonus'}`;
      const t = listOf(targets);
      const all = !t || /^all$/i.test(t);
      // A target that already names its noun ("…, and grapple checks",
      // "Fortitude saves") is not given a second one.
      const noun = (word) => (new RegExp(`\\b${word}\\w*$`, 'i').test(t) ? '' : ` ${word}`);
      let on;
      switch (String(b.bonus_type || '').toLowerCase()) {
        case 'skill':
          on = all ? 'on skill checks' : `on ${t}${noun('checks')}`; break;
        case 'save': case 'base save': case 'save_bonus':
          on = all ? 'on saving throws'
            : `on ${t}${/sav(e|ing)/i.test(t) ? '' : ' saves'}`; break;
        case 'ability_check':
          on = all ? 'on ability checks' : `on ${t}${noun('checks')}`; break;
        case 'ac':
          on = (all || /^ac$/i.test(t)) ? 'to Armor Class' : `to ${t}`; break;
        case 'attack':
          on = (all || /^attack rolls?$/i.test(t)) ? 'on attack rolls' : `on attack rolls (${t})`; break;
        case 'damage':
          on = (all || /^damage/i.test(t)) ? 'on damage rolls' : `on damage rolls (${t})`; break;
        case 'initiative':
          on = 'on initiative checks'; break;
        case 'caster_level':
          on = 'to caster level'; break;
        case 'spell_dc':
          on = all ? 'to spell save DCs' : `to the save DCs of ${t} spells`; break;
        default:
          on = t ? `to ${t}` : (b.bonus_type ? `to ${String(b.bonus_type).replace(/_/g, ' ')}` : '');
      }
      const head = [amt, what, on].filter(Boolean).join(' ');
      return head + scaleNote + (b.condition ? ` (${b.condition})` : '');
    }).filter(Boolean);
  }

  function renderRaceExtra(d) {
    const lines = [];
    if (Array.isArray(d.ability_mods) && d.ability_mods.length) {
      const mods = d.ability_mods.map(m => {
        const ab = (m.ability || '').toString();
        const sign = (m.modifier || 0) >= 0 ? '+' : '';
        return `${ab} ${sign}${m.modifier}`;
      }).join(', ');
      lines.push(`<b>Ability adjustments:</b> ${escapeHtml(mods)}`);
    }
    if (d.speed) lines.push(`<b>Speed:</b> ${escapeHtml(formatValue(d.speed))}`);
    if (Array.isArray(d.languages) && d.languages.length) {
      const auto = d.languages.filter(l => l.is_automatic).map(l => l.language);
      const bonus = d.languages.filter(l => !l.is_automatic).map(l => l.language);
      const parts = [];
      if (auto.length)  parts.push(`automatic: ${auto.join(', ')}`);
      if (bonus.length) parts.push(`bonus: ${bonus.join(', ')}`);
      lines.push(`<b>Languages:</b> ${escapeHtml(parts.join('; '))}`);
    }
    if (Array.isArray(d.bonuses) && d.bonuses.length) {
      const bs = formatBonuses(d.bonuses);
      if (bs.length) lines.push(`<b>Bonuses:</b> ${escapeHtml(bs.join('; '))}`);
    }
    if (Array.isArray(d.traits) && d.traits.length) {
      // Every trait's text in full. It was cut at 200 characters (report
      // rmwq0462m-fzot: "info chips in general shouldn't truncate").
      const ts = d.traits.map(t => {
        const desc = t.description
          ? ': ' + escapeHtml(String(t.description).trim()).replace(/\n/g, '<br>') : '';
        return `<div style="margin-left:0.5rem"><b>${escapeHtml(t.name)}</b>${desc}</div>`;
      }).join('');
      lines.push(`<b>Traits:</b>${ts}`);
    }
    // The structured psi-likes a trait prints (DB `psi_likes`, 2026-11-19):
    // this row is what the sheet's Psi-Like Abilities tab is filled from.
    if (Array.isArray(d.psi_likes) && d.psi_likes.length) {
      lines.push(`<b>Psi-likes:</b> ${formatSLAs(d.psi_likes, { levelLabel: 'ML', withCondition: true })}`);
    }
    if (d.favored_class) lines.push(`<b>Favored class:</b> ${escapeHtml(d.favored_class)}`);
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // A `senses` row as the books print it: "darkvision 60 ft.", "low-light
  // vision", "superior low-light vision (×4)", "tremorsense 60 ft. (see below)".
  // Low-light vision's ×2 is its definition and is never printed. Until
  // 2026-11-26 this wrote "low-light-vision" and dropped the multiplier and note.
  function formatSenseRow(r) {
    let s = String(r.sense).replace(/_/g, ' ')
      .replace(/\blow light\b/, 'low-light').replace(/\ball around\b/, 'all-around');
    if (r.range_ft != null) s += ` ${r.range_ft} ft.`;
    if (r.plus_ft != null) s += ` (+${r.plus_ft} ft.)`;
    if (r.multiplier != null && r.multiplier !== 2) s += ` (×${r.multiplier})`;
    if (r.note) s += ` (${r.note})`;
    return s;
  }

  function renderCreatureExtra(d) {
    const lines = [];
    // Ability scores.
    if (d.abilities && typeof d.abilities === 'object') {
      const order = ['Str','Dex','Con','Int','Wis','Cha'];
      const parts = order.map(k => {
        const v = d.abilities[k] ?? d.abilities[k.toLowerCase()];
        return `${k} ${v == null ? '—' : v}`;
      });
      lines.push(`<b>Abilities:</b> ${escapeHtml(parts.join(', '))}`);
    }
    if (d.hit_dice)       lines.push(`<b>HD:</b> ${escapeHtml(d.hit_dice)}`);
    if (d.initiative)     lines.push(`<b>Init:</b> ${escapeHtml(formatValue(d.initiative))}`);
    // Senses, where the books print them: right after Init. The printed line
    // (DB `senses_line`, 2026-11-26) is shown verbatim, since it carries the
    // Listen / Spot and qualifiers the rows do not; an older blob still holds
    // that line in `senses` itself. Without a printed line, the rows.
    {
      const senses = d.senses;
      const line = typeof d.senses_line === 'string' ? d.senses_line
        : (typeof senses === 'string' ? senses : '');
      if (line.trim()) {
        lines.push(`<b>Senses:</b> ${escapeHtml(line)}`);
      } else if (Array.isArray(senses) && senses.length) {
        const parts = senses.map(r => (r && typeof r.sense === 'string')
          ? formatSenseRow(r) : String(r == null ? '' : r)).filter(Boolean);
        if (parts.length) lines.push(`<b>Senses:</b> ${escapeHtml(parts.join(', '))}`);
      }
    }
    if (d.speed)          lines.push(`<b>Speed:</b> ${escapeHtml(formatValue(d.speed))}`);
    if (d.armor_class)    lines.push(`<b>AC:</b> ${escapeHtml(formatValue(d.armor_class))}`);
    if (d.saves || (d.fort_save != null || d.ref_save != null || d.will_save != null)) {
      // `creature.saves` became a STRUCTURED dict on 2026-09-02
      // ({fort, ref, will, conditional?, text}). `text` is the book's printed
      // line kept verbatim, so it is what a reader should see — it already
      // includes any situational bonus ("Fort +13 (+17 against poison)").
      //
      // Without this branch `formatValue` would render the dict by joining its
      // entries and print "fort 13, ref 8, will 10, text Fort +13 (…),
      // conditional [object Object]" — lowercased, unsigned, and with the
      // internals leaking into the UI.
      let sv;
      if (d.saves && typeof d.saves === 'object' && !Array.isArray(d.saves)) {
        sv = d.saves.text || formatValue({
          Fort: d.saves.fort, Ref: d.saves.ref, Will: d.saves.will,
        });
      } else {
        sv = d.saves || {
          Fort: d.fort_save, Ref: d.ref_save, Will: d.will_save,
        };
      }
      lines.push(`<b>Saves:</b> ${escapeHtml(formatValue(sv))}`);
    }
    // The DB ships these lines as printed, "Base Attack/Grapple: +5/+12" and
    // "Space/Reach: 5 ft./0 ft." (1,702 and 1,987 creatures); the split
    // fields read first exist on almost none, so until 2026-11-15 both lines
    // showed on almost no creature.
    if (d.base_attack || d.grapple)
      lines.push(`<b>Atk/Grp:</b> ${escapeHtml((d.base_attack || '') + ' / ' + (d.grapple || ''))}`);
    else if (d.base_attack_grapple)
      lines.push(`<b>Base Attack/Grapple:</b> ${escapeHtml(formatValue(d.base_attack_grapple))}`);
    if (d.attack)         lines.push(`<b>Attack:</b> ${escapeHtml(formatValue(d.attack))}`);
    if (d.full_attack)    lines.push(`<b>Full attack:</b> ${escapeHtml(formatValue(d.full_attack))}`);
    if (d.space || d.reach) {
      const parts = [];
      if (d.space) parts.push(`Space: ${d.space}`);
      if (d.reach) parts.push(`Reach: ${d.reach}`);
      lines.push(parts.map(escapeHtml).join(' · '));
    } else if (d.space_reach || d.face_reach) {
      // 3.0 books print "Face/Reach: 5 ft. by 5 ft./5 ft." in its place.
      const label = d.space_reach ? 'Space/Reach' : 'Face/Reach';
      lines.push(`<b>${label}:</b> ${escapeHtml(formatValue(d.space_reach || d.face_reach))}`);
    }
    if (d.special_attacks)    lines.push(`<b>Special attacks:</b> ${escapeHtml(formatValue(d.special_attacks))}`);
    if (d.special_qualities)  lines.push(`<b>Special qualities:</b> ${escapeHtml(formatValue(d.special_qualities))}`);
    // Full rules text for each named special ability (the mechanics behind
    // the one-line special_attacks/special_qualities summaries above).
    formatSpecialAbilities(d.special_abilities).forEach(l => lines.push(l));
    // The general rules this creature inherits (DB `rule_links`).
    const inherited = renderInheritedRules(d);
    if (inherited) lines.push(inherited);
    // Prefer the legacy spell_like_abilities field; fall back to the
    // canonical structured spell_likes (the 2026-06 standard) so creatures
    // whose SLAs live there (e.g. Infernal Conflagration Ooze) still show.
    const slaData = d.spell_like_abilities || d.spell_likes;
    // Psi-like abilities (DB `psi_likes`, 2026-11-19) get a row of their own.
    // An npc's printed Sp block is kept as prose in spell_like_abilities, and
    // when that print carries its own "Psi-Like Abilities" label the block is
    // already on screen as printed: name the row for what it holds and skip
    // the structured twin, so the same powers don't show twice. Read
    // psi_likes either way, so the catch-all never dumps it raw.
    const psi = d.psi_likes;
    const printed = typeof d.spell_like_abilities === 'string' ? d.spell_like_abilities : '';
    const printsPsi = /psi-like abilit/i.test(printed);
    if (slaData) {
      const label = !printsPsi ? 'SLAs'
        : (/spell-like abilit/i.test(printed) ? 'SLAs / Psi-likes' : 'Psi-likes');
      lines.push(`<b>${label}:</b> ${formatSLAs(slaData)}`);
    }
    if (Array.isArray(psi) && psi.length && !printsPsi) {
      lines.push(`<b>Psi-likes:</b> ${formatSLAs(psi, { levelLabel: 'ML', withCondition: true })}`);
    }
    if (d.feats)          lines.push(`<b>Feats:</b> ${escapeHtml(formatValue(d.feats))}`);
    if (d.skills)         lines.push(`<b>Skills:</b> ${escapeHtml(formatValue(d.skills))}`);
    if (d.environment)    lines.push(`<b>Environment:</b> ${escapeHtml(d.environment)}`);
    if (d.organization)   lines.push(`<b>Organization:</b> ${escapeHtml(formatValue(d.organization))}`);
    if (d.treasure)       lines.push(`<b>Treasure:</b> ${escapeHtml(d.treasure)}`);
    if (d.advancement)    lines.push(`<b>Advancement:</b> ${escapeHtml(formatValue(d.advancement))}`);
    // How this creature is made (e.g. "created by create undead at 15th level").
    // Curated creature render has no catch-all, so name it explicitly.
    if (d.construction)   lines.push(`<b>Construction:</b> ${escapeHtml(formatValue(d.construction))}`);
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // ---- Inherited rules (DB `rule_links`, 2026-11-23, Ryan's entry flag
  // fmwscv50v-3urb on MM's Red Dragon: "creature entries should also inherit from
  // overarching rules; so all dragons should have frightful presence") ----------
  // apply_rule_links.py (DB step 11b) links each creature / npc to its FAMILY
  // section (Dragon, True), its TYPE and SUBTYPE rules, and the glossary rule for
  // every ability its stat line names but its own entry does not describe. Links
  // only: the text is read here from the linked rule, and every line says where it
  // comes from, so an inherited rule is never mistaken for the creature's own.
  const inheritedRuleCache = new Map();
  // A link's target is a rule unless it says otherwise (`target_type`: class, prc,
  // spell, feat; DB 2026-11-23, Ryan: class features, spells and feats link too).
  function inheritedRule(name, source, type) {
    const t = type || 'rule';
    const key = `${t}|${name}|${source}`;
    if (inheritedRuleCache.has(key)) return inheritedRuleCache.get(key);
    let out = null;
    try {
      const row = DB.queryOne(
        "SELECT id, data FROM entry WHERE type = ? AND name = ? AND source = ?",
        [t, name, source]);
      if (row) out = { id: row.id, d: JSON.parse(row.data) };
    } catch (e) { out = null; }
    inheritedRuleCache.set(key, out);
    return out;
  }
  function inheritedProse(text) {
    const s = String(text || '').trim();
    return window.RichText ? RichText.formatFeatureText(s, { collapseAt: Infinity }) : escapeHtml(s);
  }
  function renderInheritedRules(d) {
    const links = Array.isArray(d.rule_links) ? d.rule_links : [];
    if (!links.length) return '';
    const from = (l) => `${l.name}, ${l.source}`;
    const shownItems = new Set();
    const abilityLines = links.filter(l => l.relation === 'ability').map(l => {
      const r = inheritedRule(l.name, l.source, l.target_type);
      if (!r) return '';
      let head, body;
      if (l.feature) {
        // A class feature of a class the entry has levels in.
        const f = (Array.isArray(r.d.class_features) ? r.d.class_features : [])
          .find(x => x && x.name === l.feature);
        if (!f) return '';
        head = f.name;
        // raw_text first, as the class panel does: `description` is often an old summary.
        body = f.raw_text || f.description || '';
      } else if (l.target_type === 'feat') {
        head = r.d.name;
        body = r.d.benefit || r.d.description || '';
      } else if (l.ability) {
        const it = (Array.isArray(r.d.special_abilities) ? r.d.special_abilities : [])
          .find(a => a && a.name === l.ability);
        if (!it) return '';
        shownItems.add(`${l.name}|${l.ability}`);
        head = it.name + (it.kind ? ` (${it.kind})` : '');
        body = it.description;
      } else {
        head = r.d.name;
        body = r.d.description;
      }
      return `<div class="lookup-inherited-item"><b>${escapeHtml(head)}</b>` +
        ` <span class="lookup-inherited-from">(for “${escapeHtml(l.via || '')}” · from ${escapeHtml(from(l))})</span>: ` +
        `${inheritedProse(body)}</div>`;
    }).filter(Boolean);
    const blocks = [];
    for (const l of links.filter(x => x.relation === 'family')) {
      const r = inheritedRule(l.name, l.source);
      if (!r) continue;
      const items = (Array.isArray(r.d.special_abilities) ? r.d.special_abilities : [])
        .filter(a => a && !shownItems.has(`${l.name}|${a.name}`));
      const body = items.length
        ? items.map(a => `<div class="lookup-inherited-item"><b>${escapeHtml(a.name + (a.kind ? ` (${a.kind})` : ''))}</b>: ${inheritedProse(a.description)}</div>`).join('')
        : inheritedProse(r.d.description);
      blocks.push(`<details class="lookup-inherited-block"><summary>General rules for its family: ` +
        `<b>${escapeHtml(l.name)}</b> <span class="lookup-inherited-from">(${escapeHtml(l.source)})</span>` +
        `${items.length ? ` · ${items.length} more` : ''}</summary>${body}</details>`);
    }
    for (const l of links.filter(x => x.relation === 'type' || x.relation === 'subtype')) {
      const r = inheritedRule(l.name, l.source);
      if (!r) continue;
      blocks.push(`<details class="lookup-inherited-block"><summary>${l.relation === 'type' ? 'Type' : 'Subtype'}: ` +
        `<b>${escapeHtml(l.name)}</b> <span class="lookup-inherited-from">(${escapeHtml(l.source)})</span></summary>` +
        `${inheritedProse(r.d.description)}</details>`);
    }
    if (!abilityLines.length && !blocks.length) return '';
    return `<div class="lookup-inherited"><div class="lookup-inherited-title"><b>Inherited rules</b> ` +
      `<span class="lookup-inherited-from">(printed once elsewhere: its family, type, the glossary, its class, a spell or a feat)</span></div>` +
      abilityLines.join('') + blocks.join('') + `</div>`;
  }

  // A field name as a row label: "higher_order_uses" -> "Higher order uses",
  // with the game's abbreviations as the books print them ("Section AC",
  // "Rigging hp", "XP cost"; hp and gp stay lower case even first).
  const FIELD_ABBREVIATIONS = { ac: 'AC', dc: 'DC', xp: 'XP', cr: 'CR', el: 'EL', hd: 'HD',
    sr: 'SR', pr: 'PR', bab: 'BAB', hp: 'hp', gp: 'gp', ecl: 'ECL', la: 'LA' };
  function humanizeField(k) {
    const words = String(k).split('_').filter(Boolean);
    return words.map((w, i) => {
      const abbr = FIELD_ABBREVIATIONS[w.toLowerCase()];
      if (abbr) return abbr;
      return i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w;
    }).join(' ');
  }

  // One value → ESCAPED HTML across the shapes the data uses: string
  // (newlines → <br>), array<string>, array<object> ({name,description} or
  // DR {amount,bypass}), and dict (ability_changes {"Str":"+4"}). Recurses
  // into nested objects (e.g. a sample_creature stat block) so nothing
  // renders as "[object Object]". Shared by the template renderer and the
  // every-type catch-all (renderRemainingFields).
  function formatFieldValue(v) {
    if (v == null) return '';
    if (typeof v === 'string') {
      const s = v.trim();
      return (!s || s === '—') ? '' : escapeHtml(s).replace(/\n/g, '<br>');
    }
    if (Array.isArray(v)) {
      const items = v.map(formatFieldValue).filter(Boolean);
      if (!items.length) return '';
      return items.some(i => /<b>|<br>/.test(i)) ? items.join('<br>') : items.join(', ');
    }
    if (typeof v === 'object') {
      if ('amount' in v && 'bypass' in v) return escapeHtml(`${v.amount}/${v.bypass}`);
      // The DB's structured senses / energy resistance / movement rows, in the
      // form the books print them: "darkvision 60 ft.", "cold 10", "fly 40 ft. (good)".
      if (typeof v.sense === 'string') return escapeHtml(formatSenseRow(v));
      if (typeof v.damage_type === 'string' && v.amount != null) {
        return escapeHtml(`${v.damage_type} ${v.amount}`);
      }
      if (typeof v.mode === 'string' && v.speed_ft != null) {
        return escapeHtml(`${v.mode} ${v.speed_ft} ft.` + (v.maneuverability ? ` (${v.maneuverability})` : ''));
      }
      const nmKey = v.name ? 'name' : (v.ability ? 'ability' : null);
      const nm = nmKey ? v[nmKey] : '';
      const descKey = ['description', 'text', 'effect'].find(k => v[k]);
      const desc = descKey ? v[descKey] : '';
      const keyCount = Object.keys(v).length;
      // Small named item (a special-attack / quality entry): "name (rest): desc".
      // Every other key shows too. Until 2026-11-15 this printed the name and
      // text only, so a {name, cost, description} variant lost its "150 gp", a
      // sample stat block its "sword archon fighter 1; CR 12", an ally its
      // alignment.
      if (nm && desc && keyCount <= 4) {
        const rest = Object.entries(v)
          .filter(([k, vv]) => k !== nmKey && k !== descKey && vv != null && vv !== '' && vv !== '—')
          .map(([k, vv]) => {
            if (typeof vv === 'object') {
              const inner = formatFieldValue(vv);
              return inner ? `${escapeHtml(humanizeField(k).toLowerCase())} ${inner}` : '';
            }
            return (k === 'kind' || k === 'type') ? escapeHtml(String(vv))
              : `${escapeHtml(humanizeField(k).toLowerCase())} ${escapeHtml(String(vv))}`;
          }).filter(Boolean);
        return `<b>${escapeHtml(String(nm))}</b>` + (rest.length ? ` (${rest.join('; ')})` : '') +
          `: ${escapeHtml(String(desc))}`;
      }
      if (nm && keyCount === 1) return escapeHtml(String(nm));
      // Generic (possibly nested) dict — recurse each non-empty entry. A
      // snake_case key reads as words ("cargo speed penalty"); a key the book
      // capitalizes itself (Str, S / M / L) is kept as it is.
      const e = Object.entries(v).filter(([, vv]) => vv != null && vv !== '' && vv !== '—');
      const keyText = k => /^[A-Z]/.test(k) ? k
        : humanizeField(k).replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase());
      return e.map(([k, vv]) => {
        const inner = (typeof vv === 'object') ? formatFieldValue(vv) : escapeHtml(String(vv));
        return inner ? `${escapeHtml(keyText(k))} ${inner}` : '';
      }).filter(Boolean).join(', ');
    }
    return escapeHtml(String(v));
  }

  // Templates carry a large, drift-prone field set (~90 distinct keys, many
  // variant-named). Rather than hand-list a subset (the old behaviour: only
  // the 4 meta-strip fields showed, everything else was hidden), render the
  // common fields in a curated stat-block order AND a catch-all that surfaces
  // every remaining non-empty field — so the panel exposes ALL of a template's
  // data, robust to naming drift and future fields.
  function renderTemplateExtra(d) {
    const lines = [];
    const shown = new Set();
    const humanize = humanizeField;
    const fmtVal = formatFieldValue;
    // Values the pipeline filled from a parent template (Alhoon <- Lich) are
    // written into the entry, so the row has to SAY so: whole fields via
    // `inherited_fields`, single items of a merged list via `inherited_items`
    // (Lichfiend prints its DR and takes the lich's other qualities).
    const fromTag = (from) =>
      ` <i class="lookup-meta-inherited" title="Not printed on this template's page">` +
      `(from ${escapeHtml(from)})</i>`;
    let inhItems = d.inherited_items || (d.data && d.data.inherited_items) || null;
    if (typeof inhItems === 'string') { try { inhItems = JSON.parse(inhItems); } catch (e) { inhItems = null; } }
    const inhFrom = d.inherited_from || (d.data && d.data.inherited_from) || null;
    const row = (label, keys, fmt) => {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach(k => shown.add(k));
      const val = pickField(d, list);
      const itemKey = list.find(k => inhItems && Array.isArray(inhItems[k]) && d[k] === val);
      let rendered;
      if (itemKey && Array.isArray(val)) {
        const mark = new Set(inhItems[itemKey]);
        rendered = val.map((it, i) => {
          const s = fmtVal(it);
          return s ? s + (mark.has(i) && inhFrom ? fromTag(inhFrom) : '') : '';
        }).filter(Boolean).join('<br>');
      } else {
        rendered = (fmt || fmtVal)(val);
        const from = shippedFrom(d, list);
        if (rendered && from) rendered += fromTag(from);
      }
      // The alternates are variant NAMES for one concept, but a template can
      // carry two of them with different content: Lycanthrope's `ability_changes`
      // dict and its printed `ability_changes_full` prose, Spectral Savant's
      // `alignment_change` and `alignment_note`. Until 2026-11-15 the second
      // never showed. Every distinct one does now.
      for (const k of list) {
        const other = d[k];
        if (other == null || other === '' || other === val) continue;
        const s = (fmt || fmtVal)(other);
        if (s) rendered = rendered ? `${rendered}<br>${s}` : s;
      }
      if (rendered) lines.push(`<b>${escapeHtml(label)}:</b> ${rendered}`);
    };
    // The relation itself, from the DB's declaration.
    const parentName = d.parent || (d.data && d.data.parent);
    const relation = d.parent_relation || (d.data && d.data.parent_relation);
    if (parentName && relation === 'inherits') {
      lines.push(`<b>Built on:</b> ${escapeHtml(parentName)} — applied instead of it; ` +
        `it takes every ${escapeHtml(parentName)} rule this page does not restate (marked "from ${escapeHtml(parentName)}")`);
    } else if (parentName && relation === 'requires') {
      let alts = d.parent_alternatives || (d.data && d.data.parent_alternatives) || [];
      if (typeof alts === 'string') { try { alts = JSON.parse(alts); } catch (e) { alts = []; } }
      const or = (Array.isArray(alts) && alts.length)
        ? ` or ${alts.map(a => escapeHtml(a.name)).join(', ')}` : '';
      lines.push(`<b>Stacks on:</b> ${escapeHtml(parentName)}${or} — apply that first; ` +
        `the values below add to it`);
    }
    // Ability changes keep "—" (canonical stat-block notation for "no
    // ability score" — undead have no Con, mindless no Int). The generic
    // fmtVal drops "—" as empty, which would hide exactly that fact.
    const fmtAbilities = (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return fmtVal(v);
      return Object.entries(v)
        .filter(([, vv]) => vv != null && vv !== '')
        .map(([k, vv]) => `${escapeHtml(k)} ${escapeHtml(String(vv))}`)
        .join(', ');
    };

    // Curated, roughly stat-block order; pickField folds variant key names.
    row('Subtypes',                  ['subtypes']);
    row('Size change',               ['size_change']);
    row('Alignment change',          ['alignment_change', 'alignment_note']);
    row('Ability changes',           ['ability_changes', 'ability_changes_full', 'abilities_change'], fmtAbilities);
    row('Hit Dice',                  ['hit_dice_change', 'hit_dice_note']);
    row('Natural armor',             ['natural_armor_change', 'natural_armor_set']);
    row('Armor Class',               ['armor_class', 'armor_class_change']);
    row('Speed',                     ['speed_change']);
    row('Initiative',                ['initiative']);
    row('Attack',                    ['attack', 'attack_changes', 'attacks_change', 'attack_note']);
    row('Full attack',               ['full_attack']);
    row('Base atk/grapple',          ['base_attack_grapple', 'base_attack_grapple_change', 'base_attack_change']);
    row('Damage',                    ['damage', 'damage_change']);
    row('Special attacks',           ['special_attacks_change']);
    row('Special attacks (added)',   ['special_attacks_added']);
    row('Special attacks (removed)', ['special_attacks_removed']);
    row('Special qualities',         ['special_qualities_change']);
    row('Special qualities (added)', ['special_qualities_added']);
    row('Damage reduction',          ['damage_reduction']);
    row('Spell resistance',          ['spell_resistance']);
    row('Fast healing',              ['fast_healing']);
    row('Immunities',                ['immunities']);
    row('Resistances',               ['resistances']);
    row('Senses',                    ['senses']);
    row('Saves',                     ['saves_change', 'saves_changes', 'saves_bonus', 'save_dc_note']);
    row('Skills',                    ['skill_changes', 'skills_change', 'skills_bonus', 'skills_note', 'skills', 'strips_racial_skill_bonuses']);
    // The structured bonuses, worded (they used to fall to the raw catch-all
    // below; flag fmtd2l8qd-46ky). For four templates this is the only place
    // a printed line survives, so it is shown rather than hidden as a parse.
    row('Bonuses',                   ['bonuses'],
        (v) => escapeHtml(formatBonuses(v).join('; ')));
    row('Feats',                     ['feat_changes', 'feats_change', 'feats']);
    row('Languages',                 ['languages_added']);
    row('Challenge Rating',          ['challenge_rating', 'challenge_rating_change', 'cr_modifier']);
    row('Space/Reach',               ['space_reach']);
    row('Advancement',               ['advancement', 'advancement_change']);
    row('Organization',              ['organization']);
    row('Environment',               ['environment', 'environment_change']);
    row('Treasure',                  ['treasure', 'typical_treasure']);
    row('Combat notes',              ['combat']);
    row('Construction',              ['construction']);
    row('Sample creature',           ['sample_creature', 'sample_creatures', 'sample', 'vampire_characters']);

    // Catch-all: every remaining non-empty field not already shown here or
    // rendered elsewhere (header / meta strip / description / tables / tags /
    // errata badge). This is what makes the panel expose ALL info.
    const skip = new Set([
      'name', 'source', 'version', 'tags', 'description',
      'tables', 'errata',
      'cr_adjustment', 'level_adjustment', 'la_adjustment',
      'type_change', 'new_creature_type', 'source_creature_type',
      'type', 'page', 'parent', 'template_category', 'template_type',
      // The relation + its provenance render above as the "Built on" /
      // "Stacks on" line and the "(from X)" marks, not as raw maps.
      'parent_relation', 'parent_alternatives',
      'inherited_from', 'inherited_fields', 'inherited_items',
      // Denormalized index columns fetchDetail() merges onto the data object
      // (not part of the template's own JSON) — skip so they never show as
      // noise or duplicate the real *_change fields.
      'id', 'entry_type', 'school', 'subschool', 'descriptor', 'types_csv', 'item_type',
      'body_slot', 'aura', 'caster_level', 'price', 'weight',
      'creature_size', 'creature_type', 'cr', 'alignment', 'discipline',
      // The extractor's notes on the entry (OCR repairs, why a value is
      // stored as it is) - an audit trail, not book text. Split out of
      // `notes` on the DB side 2026-10-21.
      'extraction_notes',
      // Rendered for every type by renderPrintedNotes (2026-10-22).
      'notes',
      // Clickable pills for every type by renderEntrySeeAlso (2026-11-13).
      'see_also',
    ]);
    for (const k of Object.keys(d)) {
      if (shown.has(k) || skip.has(k)) continue;
      const rendered = fmtVal(d[k]);
      if (rendered) lines.push(`<b>${escapeHtml(humanize(k))}:</b> ${rendered}`);
    }

    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  function renderWeaponExtra(d) {
    const lines = [];
    const group = d.weapon_group || d.group;
    const category = d.weapon_category || d.category;
    if (group)    lines.push(`<b>Group:</b> ${escapeHtml(group)}`);
    if (category) lines.push(`<b>Category:</b> ${escapeHtml(category)}`);
    if (d.damage_type) lines.push(`<b>Damage type:</b> ${escapeHtml(d.damage_type)}`);
    if (Array.isArray(d.properties) && d.properties.length)
      lines.push(`<b>Properties:</b> ${escapeHtml(d.properties.join(', '))}`);
    if (d.special) lines.push(`<b>Special:</b> ${escapeHtml(d.special)}`);
    // Damage by size, if structured.
    if (d.damage_by_size && typeof d.damage_by_size === 'object') {
      // Keys are full size names on some weapons and the tables' column
      // letters (S / M / L) on others; the latter rendered nothing until
      // 2026-11-15 (3 of 4 weapons carrying the field). The nine initials are
      // distinct, so a letter key is unambiguous.
      const order = ['Fine','Diminutive','Tiny','Small','Medium','Large','Huge','Gargantuan','Colossal'];
      const val = s => d.damage_by_size[s] ?? d.damage_by_size[s[0]];
      const parts = order.filter(s => val(s)).map(s => `${s} ${val(s)}`);
      if (parts.length) lines.push(`<b>Damage by size:</b> ${escapeHtml(parts.join(' · '))}`);
    }
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }

  // Skills: surface synergies from data.js. The DB doesn't carry synergy
  // information today; data.js has the canonical PHB Table 4-5 (plus
  // expansion-book additions). Match by name on either side.
  function renderSkillExtra(d) {
    const lines = [];
    // Six skills print an "Untrained:" PARAGRAPH (Appraise: "For common items,
    // failure on an untrained check means no estimate..."), which the yes/no
    // reduction below threw away. A flag stays a flag; prose shows as printed.
    if (typeof d.untrained === 'string' && d.untrained.trim().split(/\s+/).length > 3)
      lines.push(`<b>Untrained:</b> ${escapeHtml(d.untrained.trim())}`);
    else if (d.untrained != null)
      lines.push(`<b>Untrained:</b> ${d.untrained === false || /no/i.test(String(d.untrained)) ? 'no' : 'yes'}`);
    if (d.armor_check_penalty)
      lines.push(`<b>Armor check penalty:</b> applies`);
    if (d.check)        lines.push(`<b>Check:</b> ${escapeHtml(d.check)}`);
    if (d.action)       lines.push(`<b>Action:</b> ${escapeHtml(d.action)}`);
    if (d.try_again)    lines.push(`<b>Try again:</b> ${escapeHtml(d.try_again)}`);
    if (d.synergy)      lines.push(`<b>Synergy:</b> ${escapeHtml(d.synergy)}`);
    // Pull synergies from data.js. SKILL_SYNERGIES is keyed by source
    // skill → list of { target, bonus, condition }. Show synergies
    // both granted by this skill and granted to this skill.
    // `DND35` is a top-level `const` (script-scope binding), not a
    // `window` property. Use a typeof guard for cross-module access.
    if (typeof DND35 !== 'undefined' && DND35.SKILL_SYNERGIES) {
      const grants = [];
      const receives = [];
      const name = d.name || '';
      const key = name.toLowerCase();
      for (const [src, list] of Object.entries(DND35.SKILL_SYNERGIES)) {
        if (src.toLowerCase() === key) {
          for (const s of list) grants.push(`+${s.bonus || 2} ${s.target}${s.condition ? ` (${s.condition})` : ''}`);
        }
        for (const s of list) {
          if ((s.target || '').toLowerCase() === key) {
            receives.push(`from ${src} (5+ ranks) — +${s.bonus || 2}${s.condition ? ` ${s.condition}` : ''}`);
          }
        }
      }
      if (grants.length)
        lines.push(`<b>Grants synergy:</b> ${escapeHtml(grants.join('; '))}`);
      if (receives.length)
        lines.push(`<b>Receives synergy:</b> ${escapeHtml(receives.join('; '))}`);
    }
    return lines.length
      ? `<div class="lookup-detail-extra">${lines.join('<br>')}</div>` : '';
  }


  // Rules: render mechanics, tables, see_also cross-links, page ref,
  // and raw_text (collapsed). The 2026-05-24 Core rules pass added
  // structured `mechanics` (dict) + `tables` (list of {name, headers,
  // rows, notes}) + `see_also` (list of cross-link names) + `page`
  // (int) + `raw_text` (verbatim corpus excerpt). All optional; the
  // renderer skips blocks for absent fields so older rules still
  // display cleanly.
  //
  // Tables historically used `caption`/`title`; new ones use `name`.
  // Try all three so legacy data isn't broken by the schema change.
  function renderRuleExtra(d, opts) {
    const nested = !!(opts && opts.nested);
    const parts = [];

    // PAGE (small, leading) — only if not already shown above.
    // Cite the entry's OWN book. This used to print the hardcoded string
    // "PHB / DMG / MM p.N" for every rule, which was wrong for most of them:
    // rules carrying a page come from 17 different books, so a Monster Manual V
    // rule on page 83 rendered as "PHB / DMG / MM p.83" (found 2026-09-06 while
    // measuring `page` coverage DB-wide — 2,722 entries, 20 of 73 books).
    if (d.page) {
      const book = d.source ? `${escapeHtml(String(d.source))} ` : '';
      parts.push(`<div class="lookup-rule-page">${book}p.${escapeHtml(String(d.page))}</div>`);
    }

    // MECHANICS — structured dict rendered as <dl>. Recursively
    // renders nested dicts + lists so multi-level fields like
    // initiation_sequence + size_step_up_baseline come through readable.
    if (d.mechanics && typeof d.mechanics === 'object'
        && Object.keys(d.mechanics).length) {
      parts.push(
        `<div class="lookup-rule-mechanics"><b>Mechanics</b>${
          renderMechValue(d.mechanics)
        }</div>`,
      );
    }

    // TABLES — structured {name, headers, rows, notes}. Note also
    // legacy {caption, title, text}.
    if (Array.isArray(d.tables) && d.tables.length) {
      const blocks = d.tables.map(renderRuleTable).filter(Boolean);
      if (blocks.length) parts.push(blocks.join(''));
    }

    // SEE ALSO — clickable pills that expand the linked entry INLINE
    // below the see-also row. The use case is mid-read clarification:
    // reading Grapple, want to know if Pinning makes someone Helpless,
    // click Pinned → its content drops in beneath the see-also row,
    // read it, close it, keep reading Grapple. Multiple can be open
    // at once. The pill toggles its own expansion. Each nested
    // expansion is compact (no further see_also nesting, no raw_text)
    // to keep the focus on the main entry.
    //
    // Suppressed when `nested` is true so a nested expansion's own
    // see_also can't open further levels (would lose the user in a
    // rabbit hole).
    //
    // Resolved here, never this rule itself, same book first, and stamped:
    // three rules list their own name meaning the same-named FEAT (PHB
    // Mounted Combat cites "the Mounted Combat feat, page 98"; Two-Weapon
    // Fighting; BoVD Dark Speech), and by name alone the rule opened itself.
    if (!nested && Array.isArray(d.see_also) && d.see_also.length) {
      const pills = d.see_also.map(n => {
        const hit = resolveSeeAlsoEntry(String(n), { id: d.id, source: d.source,
          preferTypes: seeAlsoCueTypes(d, n), bookFirst: true });
        return renderSeeAlsoPill(n, hit ? hit.id : null);
      }).join(' ');
      parts.push(
        `<div class="lookup-rule-see-also"><b>See also:</b> ${pills}` +
        `<div class="lookup-see-also-expansions"></div>` +
        `</div>`
      );
    }

    // RAW TEXT — collapsible. Only Core re-extracted rules carry this today;
    // the rest of the corpus comes from data extractions that aren't backed
    // by verbatim text. Suppressed in nested view — verbatim corpus is for
    // audit / deep-read, not the glance-and-go clarification use case.
    //
    // 2026-08-03 (fms3l7sjd-u7t): when the verbatim prose is now the MAIN
    // body (see verbatimRuleProse), the roles swap — showing raw_text again
    // here would just duplicate it, so this block carries the editorialized
    // `description` instead. Nothing is lost either way; the difference is
    // only which one you have to click for.
    if (!nested) {
      const usingVerbatim = !!verbatimRuleProse(d, 'rule');
      if (usingVerbatim && String(d.description || '').trim()) {
        parts.push(
          `<details class="lookup-rule-raw-text">` +
          `<summary>Summarized / restructured</summary>` +
          `<pre>${escapeHtml(String(d.description))}</pre></details>`
        );
      } else if (!usingVerbatim && d.raw_text && String(d.raw_text).trim()) {
        parts.push(
          `<details class="lookup-rule-raw-text"><summary>Verbatim source text</summary>` +
          `<pre>${escapeHtml(String(d.raw_text))}</pre></details>`
        );
      }
    }

    if (!parts.length) return '';
    return `<div class="lookup-detail-extra">${parts.join('')}</div>`;
  }

  // Render one table entry into HTML. Delegates to the shared
  // RichText renderer (rich-text.js), which normalizes BOTH key
  // dialects — {caption, columns, rows} (the 439-table walk shape)
  // and {name, headers, rows} (the 2026-05-24 Core rules shape) —
  // plus the notes/footnotes/footnote/note and spanning-`header`
  // extras. The pre-RichText local renderer only understood the
  // `headers` dialect, so the `columns` dialect (42 rule tables —
  // Epic Spell development, Siege Engines, …) fell through to a
  // raw-JSON <pre> dump.
  function renderRuleTable(t) {
    if (window.RichText) return RichText.renderTable(t);
    console.warn('[lookup] RichText module missing — table dropped');
    return '';
  }

  // Generic structured-tables block for NON-rule entries (items,
  // templates, creatures, feats, skills, …— 17 types carry `tables`
  // today). Rule entries render their tables inside renderRuleExtra
  // instead, where they sit between Mechanics and See-also.
  function renderEntryTables(d) {
    if (!window.RichText) return '';
    const html = RichText.renderTables(d.tables);
    return html
      ? `<div class="lookup-detail-extra lookup-entry-tables">${html}</div>`
      : '';
  }

  // Recursive renderer for the `mechanics` dict. Dicts → <dl>;
  // arrays → <ul>; primitives → escaped text. Keys are humanized
  // (snake_case → "Title Case") so a JSON-shaped dict reads like
  // a normal rules-text block.
  function renderMechValue(v) {
    if (v == null) return '';
    if (Array.isArray(v)) {
      if (!v.length) return '';
      // Arrays of primitives → bulleted list; arrays of objects →
      // recurse.
      const items = v.map(x => {
        if (x && typeof x === 'object') return `<li>${renderMechValue(x)}</li>`;
        return `<li>${escapeHtml(String(x))}</li>`;
      }).join('');
      return `<ul class="lookup-mech-list">${items}</ul>`;
    }
    if (typeof v === 'object') {
      const rows = Object.entries(v).map(([k, val]) => {
        const label = humanizeKey(k);
        // Inline primitives directly on the dt line; nest objects/
        // arrays as their own dd.
        if (val && typeof val === 'object') {
          return `<dt>${escapeHtml(label)}</dt><dd>${renderMechValue(val)}</dd>`;
        }
        return `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(val))}</dd>`;
      }).join('');
      return `<dl class="lookup-mech-dl">${rows}</dl>`;
    }
    return escapeHtml(String(v));
  }

  function humanizeKey(k) {
    return String(k)
      .replace(/_/g, ' ')
      .replace(/\b([a-z])/g, (_, c) => c.toUpperCase());
  }

  // Resolve a see-also name string to the most appropriate DB entry.
  // Cross-link names like "Pinned", "Improved Grapple", "Escape
  // Artist" need a type-priority tiebreak: a "Pinned" link from a
  // grapple rule wants the Pinned CONDITION, not (hypothetically)
  // a Pinned feat. Order: condition > rule > feat > skill > spell >
  // class > prc > everything else. Case-insensitive exact match on
  // name; first hit at the best-priority tier wins.
  //
  // Every type is listed (2026-11-13). The list used to stop at `item`, so
  // two of the other ~30 types tied and the DB's row order decided: Races of
  // the Wild's "Elf" opened an FRCS DOMAIN rather than the race, Complete
  // Champion's "Chaos" a Complete Psionic MANTLE rather than the domain.
  // `creature` sits above `class` so a monster's name opens the monster, not
  // Savage Species' monster class of the same name ("Treant", "green hag",
  // both cited to the Monster Manual by the page that links them).
  const SEE_ALSO_TYPE_PRIORITY = [
    'condition', 'rule', 'feat', 'skill', 'skill_use',
    'spell', 'creature', 'class', 'prc', 'maneuver', 'power', 'item',
    'race', 'deity', 'npc', 'organization', 'domain', 'template', 'plane',
    'region', 'magical_location', 'touchstone_site', 'weapon', 'armor', 'gear',
    'legacy_item', 'invocation', 'mystery', 'utterance', 'soulmeld', 'vestige',
    'acf', 'subst_level', 'skill_trick', 'trait', 'flaw', 'poison', 'disease',
    'ravage_affliction', 'trap', 'mantle', 'bloodline',
  ];
  // A book and its web extras are one family for a see_also tie: the Masters
  // of the Wild FAQ's "Foe Hunter" is the book's prestige class, which the
  // FAQ's text names ("the foe hunter prestige class"), not an FRCS feat. The
  // suffixes are the products' own names; a bare prefix test would make the
  // Monster Manual family with Monster Manual III.
  function bookFamily(source) {
    return String(source || '').replace(/(: .*| Web Enhancement| FAQ)$/, '');
  }
  // Types the entry's OWN text gives a linked name, strongest first. The see_also
  // list is a bare name; the page usually says what it is. Measured over the 792
  // links whose name matches more than one type (2026-11-13), the type order
  // alone overrode the page: Asmodeus's "Feats: ... Dark Speech" opened the Dark
  // Speech rule, an npc's "2nd- ... sadism" spell list the BoVD rule Sadism,
  // "an unhallow spell spreads" and "see the fire trap spell" Stronghold
  // Builder's Guidebook's stronghold notes on those spells. Structured fields
  // are matched by whole list element, so a feat line's "Empower Spell-Like
  // Ability (hellfire storm)" is not a feat cue for "hellfire". The extractor's
  // `extraction_notes` are not the book and are not read.
  const SEE_ALSO_CUE_WORDS = {
    spell: 'spell', feat: 'feat', domain: 'domain', 'prestige class': 'prc',
    skill: 'skill', power: 'power', template: 'template', maneuver: 'maneuver',
  };
  const SEE_ALSO_CUE_SKIP = new Set(['see_also', 'tags', 'extraction_notes',
    'source', 'type', 'slug', 'id', 'errata', 'inherited_fields', 'corpus_lines',
    'corpus_file', 'inherited_from_source']);
  function seeAlsoCueTypes(d, linkName) {
    return scanning(() => seeAlsoCueTypesScan(d, linkName));
  }
  function seeAlsoCueTypesScan(d, linkName) {
    const n = String(linkName || '').trim().toLowerCase();
    if (!n || !d) return [];
    const out = [];
    const add = t => { if (!out.includes(t)) out.push(t); };
    // Whole elements of a feat line or a spell list: "Dark Speech*",
    // "2nd—bull's strength, invisibility, sadism", [{spell_name: 'hellfire'}].
    const elements = v => {
      const strs = [];
      const walk = x => {
        if (typeof x === 'string') strs.push(x);
        else if (Array.isArray(x)) x.forEach(walk);
        else if (x && typeof x === 'object') {
          for (const k of ['spell_name', 'name', 'spell']) if (typeof x[k] === 'string') strs.push(x[k]);
        }
      };
      walk(v);
      return strs.flatMap(s => s.split(/[,;]|[—–]|\s-\s/))
        .map(s => s.replace(/\([^)]*\)/g, '').replace(/^\s*(\d+(st|nd|rd|th)|0)\b[^a-z]*/i, '')
          .replace(/[*†‡§]+/g, '').replace(/\s+/g, ' ').trim().toLowerCase())
        .filter(Boolean);
    };
    for (const [k, v] of Object.entries(d)) {
      if (SEE_ALSO_CUE_SKIP.has(k) || v == null) continue;
      if (/^(feats|bonus_feats|epic_feats)$/.test(k) && elements(v).includes(n)) add('feat');
      if (/^(spells(_(known|prepared|per_day))?|spell_like_abilities|spell_likes|domain_spells)$/.test(k)
          && elements(v).includes(n)) add('spell');
    }
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const typeWord = new RegExp('\\b' + esc + '\\s+(spell|feat|domain|prestige class|skill|power|template|maneuver)s?\\b', 'i');
    const idiom = new RegExp('(?:^|[.;:!?]\\s+|\\n)(?:as|unlike)\\s+' + esc + '\\s*,|functions like (?:the )?' + esc + '\\b', 'i');
    const monster = new RegExp('\\b' + esc + '\\b[^.\\n]{0,25}\\(\\s*(?:see\\s+(?:the\\s+)?)?monster manual', 'i');
    const prose = [];
    const collect = x => {
      if (typeof x === 'string') prose.push(x);
      else if (Array.isArray(x)) x.forEach(collect);
      else if (x && typeof x === 'object') Object.values(x).forEach(collect);
    };
    for (const [k, v] of Object.entries(d)) if (!SEE_ALSO_CUE_SKIP.has(k)) collect(v);
    for (const s of prose) {
      const m = s.match(typeWord);
      if (m) add(SEE_ALSO_CUE_WORDS[m[1].toLowerCase()]);
    }
    if (prose.some(s => idiom.test(s))) add('spell');
    if (prose.some(s => monster.test(s))) add('creature');
    return out;
  }
  // `ctx` (optional) is the entry the link is printed ON: {id, source,
  // preferTypes}. Without it the behaviour is unchanged for every existing
  // caller. With it, three things a bare name cannot express:
  //   * the entry itself is never the answer. Faiths and Pantheons' 30 gods
  //     carry `see_also: [<own name>]` pointing at their stat-block npc
  //     (Ryan, 2026-11-10: "npc, with a reference in the deity entry pointing
  //     at it"), and by name alone that resolved to the deity being read;
  //   * `preferTypes` rank ahead of SEE_ALSO_TYPE_PRIORITY (which has neither
  //     deity nor npc in it, so the two tied);
  //   * among equals, the same book wins: FRCS and F&P both print Tyr.
  // `ctx.bookFirst` puts the same book ahead of type rank altogether. The
  // see_also rows use it (renderRuleExtra, renderEntrySeeAlso): a book's
  // cross-references point into the book. For rules, measured 2026-11-13, it
  // changed 88 of 9,946 picks, nearly all to the book's own entry (FCI's layer
  // sections to FCI's planes, PHB Overrun's "Trample" to the PHB feat over the
  // Monster Manual rule, BoED's domain list to its domains); "Pinned" from
  // Grapple, the case the type order exists for, does not move.
  //
  // A pill should not be resolved by bare name on click: the producer knows
  // what the pill means and the click handler does not. Producers resolve here
  // with their context and stamp the id on the pill (renderSeeAlsoPill).
  // Until 2026-11-13 most did not, and by name alone (measured that day):
  // rule *Mounted Combat*'s link to the Mounted Combat feat opened the rule
  // itself (also *Two-Weapon Fighting*, *Dark Speech*); "Two-Weapon
  // Fighting" in 46 feat prerequisites and ~380 item/armor prereq chunks
  // ("fear", "web", "heal") resolved to a rule or skill and so rendered as
  // plain text; and "Probe Thoughts" among the telepathy powers opened the
  // SPELL Probe Thoughts (82 same-type sibling / Required-by names).
  function resolveSeeAlsoEntry(name, ctx) {
    if (!name || !DB.isLoaded()) return null;
    // `COLLATE NOCASE` (not LOWER(name) = LOWER(?)): both fold ASCII only, so
    // they match the same rows, but this one uses idx_entry_name. The LOWER
    // form scanned all ~27k rows, ~19 ms a call, which was tolerable on a
    // click and not once pills resolve as they render (74 links: 3.2 s).
    let rows = DB.query(
      "SELECT e.id, e.type, e.name, e.source, e.version, b.publication_date AS pub " +
      "FROM entry e LEFT JOIN book b ON b.name = e.source " +
      "WHERE e.name = ? COLLATE NOCASE",
      [String(name)]
    );
    if (ctx && ctx.id != null && rows) rows = rows.filter(r => r.id !== ctx.id);
    if (!rows || !rows.length) return null;
    const prefer = (ctx && Array.isArray(ctx.preferTypes)) ? ctx.preferTypes : [];
    const rankOf = r => {
      const p = prefer.indexOf(r.type);
      if (p !== -1) return p;
      const i = SEE_ALSO_TYPE_PRIORITY.indexOf(r.type);
      return prefer.length + (i === -1 ? 99 : i);
    };
    // Last, the reprint tiebreak every picker applies (3.5 before 3.0, then the
    // newest printing): when two books print the same name as the same type and
    // nothing above prefers one, the link opens the current printing. Until
    // 2026-11-13 this comment promised it and the code fell back to DB row
    // order, so "Chaos" from Complete Champion opened the 2001 FRCS domain.
    const recency = (a, b) => {
      const v = (a.version === '3.5' ? 0 : 1) - (b.version === '3.5' ? 0 : 1);
      if (v) return v;
      const pa = String(a.pub || ''), pb = String(b.pub || '');   // ISO dates
      return pa === pb ? 0 : (pa > pb ? -1 : 1);
    };
    const fam = ctx && ctx.source ? bookFamily(ctx.source) : null;
    const book = r => !(ctx && ctx.source) ? 2
      : r.source === ctx.source ? 0 : bookFamily(r.source) === fam ? 1 : 2;
    const bookFirst = !!(ctx && ctx.bookFirst);
    const ranked = rows.slice().sort((a, b) => {
      if (bookFirst) {
        const s = book(a) - book(b);
        if (s) return s;
      }
      const d = rankOf(a) - rankOf(b);
      if (d) return d;
      if (!bookFirst) {
        const s = book(a) - book(b);
        if (s) return s;
      }
      return recency(a, b);
    });
    return ranked[0];
  }

  // Render the inline-expanded view of a see-also entry. Compact
  // header (name · type · source) + description + structured extras
  // (mechanics, tables) — see_also and raw_text are suppressed in
  // this view to keep the focus on the parent entry the user is
  // really reading.
  function renderNestedExpansion(name) {
    const stub = resolveSeeAlsoEntry(name);
    if (!stub) {
      return `<div class="lookup-nested-expansion lookup-nested-notfound">` +
        `<b>${escapeHtml(name)}</b> — not found in the DB.</div>`;
    }
    return renderNestedExpansionById(stub.id, name);
  }

  // Same renderer, addressed by ID. The base-entry reference needs this
  // because its target can be the SAME NAME in a different book (Energy Stun
  // in Complete Psionic pointing at Energy Stun in the XPH), and resolving
  // that by name would find the entry we are already reading.
  function renderNestedExpansionById(id, name) {
    const data = fetchDetail(id);
    if (!data) {
      return `<div class="lookup-nested-expansion lookup-nested-notfound">` +
        `<b>${escapeHtml(name)}</b> — entry lookup failed.</div>`;
    }
    // The ENTRY type; `data.type` is the entry's own printed type (fetchDetail).
    const type = data.entry_type;
    const typeLabel = TYPE_LABELS[type] || type;
    const head =
      `<div class="lookup-nested-head">` +
      `<span class="lookup-nested-name">${escapeHtml(data.name)}</span>` +
      ` <span class="lookup-nested-type">${escapeHtml(typeLabel)}</span>` +
      (data.source ?
        ` <span class="lookup-nested-source">· ${escapeHtml(data.source)}</span>` : '') +
      `</div>`;
    const desc = data.description
      ? `<div class="lookup-nested-desc">${escapeHtml(String(data.description))}</div>`
      : '';
    // Reuse the type-specific renderer but pass nested=true where
    // supported so the renderer skips its own see_also / required-by
    // / raw_text (which would otherwise let the user open further
    // expansions inside an already-nested one and rabbit-hole).
    // Renderers without nested support are called as-is.
    let extras = '';
    if (type === 'rule') {
      extras = renderRuleExtra(data, { nested: true });
    } else if (type === 'feat') {
      extras = renderFeatExtra(data, { nested: true });
    } else if (type === 'item' || type === 'armor' || type === 'gear') {
      extras = renderItemExtra(data, { nested: true });
    } else if (type === 'class' || type === 'prc') {
      extras = renderClassExtra(data);
    } else if (type === 'deity') {
      extras = renderDeityExtra(data, { nested: true });
    } else if (type === 'mantle') {
      extras = renderMantleExtra(data, { nested: true });
    } else {
      extras = renderTypeSpecific(data, type);
    }
    // Tables are content (not navigation), so unlike see_also /
    // raw_text they stay visible in the nested view. Rule entries
    // already include theirs via renderRuleExtra above.
    if (type !== 'rule') extras += renderEntryTables(data);
    // A class's level table first, as in the full view.
    const tableTop = (type === 'class' || type === 'prc') ? renderClassTableBlock(data) : '';
    return `<div class="lookup-nested-expansion" data-nested-name="${escapeHtml(name)}">` +
      head + tableTop + desc + extras + `</div>`;
  }

  function renderTags(d) {
    if (!Array.isArray(d.tags) || !d.tags.length) return '';
    // `<mechanic>-core` tags are a ranking-internal signal (they float the
    // build-defining maneuver content up the results — see score()); don't
    // surface them as browse chips, where they'd read as jargon beside the
    // real descriptor tags. Still fully searchable via `tag:grapple-core`.
    const shown = d.tags.filter(t => !t.endsWith('-core'));
    if (!shown.length) return '';
    const tags = shown.map(t =>
      `<span class="lookup-tag">${escapeHtml(t)}</span>`).join('');
    return `<div class="lookup-detail-tags">${tags}</div>`;
  }

  // ---- Search index -------------------------------------------------------

  function buildIndex() {
    if (entries.length) return;          // already built
    if (!DB.isLoaded()) return;
    // Pull description/benefit/effect text into a `bodyKey` so the
    // search can match on entry contents, not just titles. We query
    // the most commonly populated narrative fields via json_extract
    // (everything per-type ends up here, falling back to NULLs).
    // Roughly ~5 MB of strings in memory for 12.5k entries — fine.
    //
    // For class / prc entries we ALSO pull `class_features` (raw
    // JSON) so the body match can hit feature names. This is what
    // makes "Wild Shape" surface Druid, "Rage" surface Barbarian,
    // "Bardic Music" surface Bard, etc. — without it, a player
    // searching for a feature they remember by name has to guess
    // the parent class to navigate to it. Parsed client-side
    // because SQLite's json1 doesn't ergonomically flatten an
    // array-of-objects into a text blob.
    const rows = DB.query(
      // `version` was MISSING from this SELECT until 2026-08-23, and three
      // separate things quietly depended on it: the dedupe key claimed to
      // keep 3.0 and 3.5 counterparts distinct (it could not — the component
      // was always undefined, so they collapsed into one row), the result
      // row's edition badge never rendered, and BookFilter's `counterpart`
      // hide-3.0 mode had no edition to test. Found via report
      // fmsuwe0gw-c0rh, which is about the neighbouring question of WHICH
      // printing wins.
      "SELECT id, name, type, source, version, types_csv, " +
      // prereq_raw feeds the prereq-in-degree "foundational-ness" signal used as
      // a within-tier tiebreak (see the centrality pass after the map). Feats
      // carry `prerequisites` (string); PrCs carry `requirements` (JSON array) —
      // squash() flattens either into matchable tokens.
      "  COALESCE(json_extract(data, '$.prerequisites'), " +
      "           json_extract(data, '$.requirements'), '') AS prereq_raw, " +
      // CONCATENATE the narrative/mechanics fields, don't COALESCE them: a
      // COALESCE picks only the FIRST non-null field, so a feat whose flavor
      // `description` is present but whose mechanics live in `benefit`/`normal`/
      // `special` had those never indexed — "selected weapon" found Greater
      // Weapon Focus (phrase happens to be in its description) but NOT plain
      // Weapon Focus (phrase only in its benefit). Report rmsf7qe99.
      "  (COALESCE(json_extract(data, '$.description'),   '') || ' ' || " +
      "   COALESCE(json_extract(data, '$.benefit'),       '') || ' ' || " +
      "   COALESCE(json_extract(data, '$.normal'),        '') || ' ' || " +
      "   COALESCE(json_extract(data, '$.special'),       '') || ' ' || " +
      "   COALESCE(json_extract(data, '$.effect'),        '') || ' ' || " +
      "   COALESCE(json_extract(data, '$.granted_power'), '') || ' ' || " +
      // `sections` is the walk's container for the book's OWN named sections —
      // {heading, text} rows carrying SAMPLE ENCOUNTERS, ECOLOGY, SOCIETY,
      // IN EBERRON, IN FAERUN. Same failure as rmsf7qe99 one field over: the
      // content is in the entry and was invisible to search because its field
      // was not in this list. It matters most for MM IV and MM V, where the
      // book REPLACED the one-line Organization entry with a full Sample
      // Encounters section (MM IV says so itself: "The older monster write-ups
      // had a one-line entry titled Organization. This adds more depth and
      // detail."), so the ELs and adventure seeds a DM searches for live here
      // and nowhere else. json_extract on an array yields its JSON text, which
      // carries the headings and a little punctuation along with the prose —
      // fine for substring matching, marginally noisier than plain prose.
      "   COALESCE(json_extract(data, '$.sections'),       '') || ' ' || " +
      "   COALESCE(json_extract(data, '$.text'),          '')) AS body, " +
      "  CASE WHEN type IN ('class','prc') " +
      "       THEN json_extract(data, '$.class_features') ELSE NULL END " +
      "    AS class_features_json, " +
      // Creature filter columns (report rmsur3jhq-gtgo). These are real
      // columns on `entry`, not JSON — only hit_dice has to be dug out.
      "  creature_size, creature_type, cr, alignment, " +
      // Former names, and what this entry absorbed. A later book routinely
      // RENAMES what it reprints — Spell Compendium's "Renamed Spells" table
      // alone retitles 85 spells (Snilloc's snowball swarm -> snowball swarm)
      // — and the DB records the old name in `also_known_as` rather than
      // overwriting the printed one. Indexing it is what makes a search for
      // the name actually on the reader's page find the entry. `incorporates`
      // names what was FOLDED INTO this one and no longer exists separately (a
      // spell, a 3.0 skill or feat). An exact search on such a name finds this
      // entry (score 90), and the dedupe below hides an absorbed SPELL.
      "  json_extract(data, '$.also_known_as') AS also_known_as_json, " +
      "  json_extract(data, '$.incorporates')  AS incorporates_json, " +
      "  CASE WHEN type IN ('creature', 'npc') " +
      "       THEN json_extract(data, '$.hit_dice') ELSE NULL END AS hit_dice " +
      "FROM entry WHERE name IS NOT NULL"
    );
    // Pull tags in one shot.
    const tagRows = DB.query(
      "SELECT entry_id, tag FROM tag"
    );
    const tagsById = new Map();
    for (const r of tagRows) {
      if (!tagsById.has(r.entry_id)) tagsById.set(r.entry_id, new Set());
      tagsById.get(r.entry_id).add(r.tag);
    }
    // Build an abbreviation→full-name map so @source:DMG matches
    // entries whose source is "Dungeon Master's Guide" (and similar).
    // Without this, the user-natural query @source:DMG fails because
    // entry.source carries the full book name, not the abbreviation.
    const bookRows = DB.query(
      "SELECT name, abbreviation, publication_date FROM book");
    bookAbbrevMap = new Map();   // lowercase abbrev → lowercase full name
    bookDateMap = new Map();     // full book name → publication_date
    for (const b of bookRows) {
      if (b.abbreviation) {
        bookAbbrevMap.set(
          b.abbreviation.toLowerCase(),
          (b.name || '').toLowerCase()
        );
      }
      if (b.name) bookDateMap.set(b.name, b.publication_date || '');
    }
    adventureSources = new Set(DB.query(
      "SELECT DISTINCT e.source AS source FROM entry e JOIN book b ON b.name = e.source " +
      "WHERE e.type = 'rule' AND b.book_type = 'web' " +
      "AND json_extract(e.data, '$.encounter_level') IS NOT NULL").map(r => r.source));
    typeCounts.clear();
    tagCounts.clear();
    entries = rows.map(r => {
      const nameKey = squash(r.name);
      const tags = tagsById.get(r.id) || new Set();
      typeCounts.set(r.type, (typeCounts.get(r.type) || 0) + 1);
      // Count over INDEXED entries, so a suggested tag always has
      // something behind it in this modal.
      for (const t of tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      // Parse class_features for class / prc rows. Stores the
      // original feature names (preserved case + punctuation) so
      // rankEntry can return WHICH feature matched as attribution,
      // and folds each feature's name + description into bodyKey for
      // the tier-10 contains match. Defensive try/catch so a single
      // malformed entry can't blank the whole index.
      let featureNames = null;     // null when not class/prc
      let featureBody = '';
      if (r.class_features_json) {
        try {
          const arr = JSON.parse(r.class_features_json);
          if (Array.isArray(arr)) {
            featureNames = [];
            const bits = [];
            for (const f of arr) {
              if (!f || typeof f !== 'object') continue;
              if (f.name) {
                featureNames.push(String(f.name));
                bits.push(f.name);
              }
              // Fold BOTH the old curated summary (description) AND
              // the verbatim corpus excerpt (raw_text) into the
              // search body. raw_text is the higher-fidelity source
              // populated by the bounds-script sweeps; description
              // is the older synthesized version that still exists
              // on un-swept features. Including both maximizes match
              // surface without double-counting (rankEntry uses
              // contains-match, not term-frequency).
              if (f.description) bits.push(String(f.description));
              if (f.raw_text) bits.push(String(f.raw_text));
            }
            featureBody = bits.join(' ');
          }
        } catch (_) {
          // Bad JSON on a class — leave featureNames=null so
          // rank skips feature attribution for this entry.
        }
      }
      // bodyKey is a lower-case, punctuation-flattened version of the
      // entry's primary descriptive text. Used for tier-10 body-text
      // matches in rankEntry. Includes class-feature text for
      // class/prc entries so "Wild Shape" finds Druid.
      const bodyKey = squash(((r.body || '') + ' ' + featureBody).trim());
      // Former names + absorbed names. Both are JSON arrays on the entry (a
      // bare string is tolerated because older rows may carry one). Defensive
      // parse: a single malformed value must not blank the whole index.
      const jsonList = (raw) => {
        if (!raw) return [];
        try {
          const v = JSON.parse(raw);
          if (Array.isArray(v)) return v.filter(x => typeof x === 'string');
          return typeof v === 'string' ? [v] : [];
        } catch { return typeof raw === 'string' ? [raw] : []; }
      };
      const aliasKeys = jsonList(r.also_known_as_json)
        .map(squash).filter(Boolean);
      const incorporatesNames = jsonList(r.incorporates_json)
        .map(s => s.toLowerCase()).filter(Boolean);
      // The same names squashed, for SCORING. The parsed query `q` is squashed
      // (parseQuery), so a key compared with it must be too, or a name with an
      // apostrophe or a comma never matches. The dedupe compares entry NAMES,
      // so it keeps the lowercased list above.
      const incorporatesKeys = jsonList(r.incorporates_json)
        .map(squash).filter(Boolean);
      return {
        id: r.id,
        name: r.name,
        type: r.type,
        source: r.source,
        version: r.version,
        // Epic feats carry a hidden character-level-21+ prereq, so they almost
        // never apply to a real build — demote them in ranking (see rankWeight).
        // Detect from types_csv (the authoritative per-printing marker), NOT the
        // source-derived `epic` TAG, which false-positives on ELH REPRINTS of
        // non-epic feats (Greater Two-Weapon Fighting is types=General there).
        epic: (r.types_csv || '').split(',').some(s => s.trim().toLowerCase() === 'epic'),
        // Prereq text (squashed) + prereq in-degree, filled by the centrality
        // pass below. centrality = how many entries name THIS one as a prereq.
        prereqKey: squash(r.prereq_raw),
        centrality: 0,
        tags,
        nameKey,
        // searchKey lets a fuzzy fallback hit tag names and the type
        // label (so a user typing "evocation" still surfaces evocation
        // spells even if their names don't include the word).
        // Former names (see the index query). Squashed the same way nameKey
        // is, so an alias can be ranked with the same comparisons.
        aliasKeys,
        // Names this entry ABSORBED — an absorbed SPELL is hidden by the dedupe
        // when this one is present. Lowercased for comparison.
        incorporates: incorporatesNames,
        // The same names squashed, for the exact-hit tier in score() (90).
        // Deliberately NOT in searchKey: the ruling is exact hits only, so no
        // contains fallback reaches an absorbed name.
        incorporatesKeys,
        searchKey: nameKey + '·' +
          (TYPE_LABELS[r.type] || r.type).toLowerCase() + '·' +
          (r.source || '').toLowerCase() + '·' +
          aliasKeys.join('·') + '·' +
          [...tags].join('·'),
        bodyKey,
        featureNames,    // null OR list of preserved-case names
        // Creature facts, pre-parsed once, for the cr:/hd:/size:/align:
        // filters. null for everything that isn't a creature or an npc.
        // `npc` shares the creature stat block, so it carries the same facts
        // (the DB fills its typed columns since 2026-11-29). The criteria
        // filter lets an npc through only when the reader asks for npcs
        // (the NPC chip or a `type:npc` token); by default a criterion means
        // creatures (Ryan, 2026-11-27).
        creature: (r.type === 'creature' || r.type === 'npc') ? {
          cr:    parseCRSpan(r.cr),
          hd:    parseHDCount(r.hit_dice),
          size:  (r.creature_size || '').toLowerCase(),
          ctype: (r.creature_type || '').toLowerCase(),
          // Codes read as words ("Always CE" -> "always chaotic evil").
          align: expandAlignmentCodes(r.alignment).toLowerCase(),
        } : null,
      };
    });
    entriesByName = new Map();
    for (const e of entries) {
      const k = (e.name || '').toLowerCase();
      if (!entriesByName.has(k)) entriesByName.set(k, []);
      entriesByName.get(k).push(e);
    }
    creatureVariants = new Map();
    for (const e of entries) {
      const v = creatureVariant(e);
      if (!v) continue;
      const k = reprintKey(e);
      if (!creatureVariants.has(k)) creatureVariants.set(k, new Set());
      creatureVariants.get(k).add(v);
    }
    // After creatureVariants: dedupeKeyOf reads it, and the groups must use
    // exactly the key the results list collapses on.
    printingGroups = new Map();
    entriesById = new Map();
    for (const e of entries) {
      entriesById.set(e.id, e);
      const k = dedupeKeyOf(e);
      if (!printingGroups.has(k)) printingGroups.set(k, []);
      printingGroups.get(k).push(e);
    }
    // Prereq in-degree ("foundational-ness") — a within-tier tiebreak so the
    // feats a build chains OFF of (required by many others) float above their
    // peers instead of sorting alphabetically (Improved Grapple over Clever
    // Wrestling). Computed at index time; matched by squashed-name n-gram over
    // each entry's prereq text, so it fires on real entry references, not prose.
    // Ranked AFTER category weight (see rankParsed) — it only reorders ties.
    {
      const nameToEntries = new Map();
      for (const e of entries) {
        if (e.nameKey.length < 5) continue;        // skip ultra-short names (noise)
        let arr = nameToEntries.get(e.nameKey);
        if (!arr) nameToEntries.set(e.nameKey, (arr = []));
        arr.push(e);
      }
      const MAX_NAME_WORDS = 5;
      for (const e of entries) {
        if (!e.prereqKey) continue;
        const words = e.prereqKey.split(' ');
        const targets = new Set();                 // dedupe per source entry
        for (let i = 0; i < words.length; i++) {
          let gram = '';
          for (let n = 0; n < MAX_NAME_WORDS && i + n < words.length; n++) {
            gram = n === 0 ? words[i] : gram + ' ' + words[i + n];
            const hits = nameToEntries.get(gram);
            if (hits) for (const t of hits) { if (t !== e) targets.add(t); }
          }
        }
        for (const t of targets) t.centrality++;
      }
    }
    buildCreatureAbilityIndex();
    console.log(`[lookup] indexed ${entries.length} entries across ` +
      `${typeCounts.size} types`);
    renderChips();
  }

  // ---- Creature abilities as search results (report rmwsd1q1u-fou5, 2026-11-23:
  // "add option to universal lookup to specifically search creature abilities";
  // Ryan's ruling: abilities AS results). One row per ability NAME across every
  // creature and npc that describes it in `special_abilities`, its members listed
  // in the detail, each with ITS OWN text (Improved Grab reads differently on a
  // kraken and a mind flayer) and openable in place. The rows are synthetic: a
  // negative id, type `creature_ability`, and they appear only under the
  // "Creature ability" chip or an `ability:` / `creature_ability:` prefix, so an
  // ordinary search is not flooded with them.
  const creatureAbilities = new Map();   // synthetic id -> {name, members}
  function abilityKey(name) {
    return squash(String(name || '').replace(/\((?:ex|su|sp|ps|psi)\)/ig, ''));
  }
  function buildCreatureAbilityIndex() {
    creatureAbilities.clear();
    let rows;
    try {
      rows = DB.query(
        "SELECT id, name, type, source, version, json_extract(data, '$.special_abilities') AS sa " +
        "FROM entry WHERE type IN ('creature', 'npc') " +
        "AND json_extract(data, '$.special_abilities') IS NOT NULL");
    } catch (e) { return; }
    const groups = new Map();
    for (const r of rows) {
      let list;
      try { list = JSON.parse(r.sa); } catch (e) { continue; }
      if (!Array.isArray(list)) continue;
      for (const a of list) {
        if (!a || typeof a !== 'object' || !a.name) continue;
        const k = abilityKey(a.name);
        if (!k) continue;
        if (!groups.has(k)) groups.set(k, { names: new Map(), members: [] });
        const g = groups.get(k);
        g.names.set(a.name, (g.names.get(a.name) || 0) + 1);
        g.members.push({ id: r.id, creature: r.name, type: r.type, source: r.source,
                         version: r.version, kind: a.kind || '',
                         description: String(a.description || '') });
      }
    }
    let n = 0;
    for (const [k, g] of groups) {
      const name = [...g.names.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const id = -(++n);
      creatureAbilities.set(id, { name, members: g.members });
      const count = new Set(g.members.map(m => m.id)).size;
      entries.push({
        id, name, type: 'creature_ability',
        source: `${count} creature${count === 1 ? '' : 's'}`,
        version: null, epic: false, prereqKey: '', centrality: count,
        tags: new Set(), nameKey: k, aliasKeys: [], incorporates: [], incorporatesKeys: [],
        searchKey: k + '·creature ability',
        bodyKey: squash(g.members.map(m => m.description).join(' ').slice(0, 4000)),
      });
    }
    typeCounts.set('creature_ability', n);
  }
  function renderCreatureAbilityDetail(id) {
    const g = creatureAbilities.get(id);
    if (!g) return '';
    const shown = g.members.filter(m => !window.BookFilter
      || window.BookFilter.allowsEntry({ source: m.source, version: m.version,
                                         name: m.creature, type: m.type }));
    shown.sort((a, b) => a.creature.localeCompare(b.creature) || String(a.source).localeCompare(String(b.source)));
    const rows = shown.map(m =>
      `<div class="lookup-ability-member">` +
      `<div class="lookup-rule-see-also">${renderSeeAlsoPill(m.creature, m.id)}` +
      ` <span class="lookup-inherited-from">${escapeHtml(TYPE_LABELS[m.type] || m.type)} · ${escapeHtml(m.source || '')}` +
      `${m.kind ? ` · ${escapeHtml(m.kind)}` : ''}</span>` +
      `<div class="lookup-see-also-expansions"></div></div>` +
      `<div class="lookup-ability-text">${inheritedProse(m.description)}</div></div>`).join('');
    const hidden = g.members.length - shown.length;
    return `<div class="lookup-detail-extra"><b>${escapeHtml(g.name)}</b>: ` +
      `${shown.length} printing${shown.length === 1 ? '' : 's'}` +
      `${hidden ? ` <span class="lookup-inherited-from">(${hidden} hidden by the book filter)</span>` : ''}` +
      ` <span class="lookup-inherited-from">(open a creature to see its full entry)</span>${rows}</div>`;
  }

  // Drop case, punctuation, and runs of whitespace so "Bull's Strength"
  // and "Bull-Headed" both reduce to a stable lowercase key.
  function squash(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/['']/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ---- Search ranking -----------------------------------------------------

  // ---- creature filter parsing (report rmsur3jhq-gtgo) --------------------
  //
  // "an option to filter creatures by various criteria (HD, CR, etc) …
  // would be very helpful for spells like planar ally" — which asks for a
  // creature of at most N HD, of a particular alignment and type. So:
  // `cr:<=6`, `hd:12`, `size:large`, `align:chaotic good`,
  // `type:outsider`.

  // A printed alignment CODE read as its words, for `align:` only; the
  // printed value is shown as printed. The later books print "CE", "Always
  // LE" or "LE, NE, or CE" where the Monster Manual spells it out, so a
  // substring match on the printed text missed 813 creature / npc rows
  // (DB 20261201-6d85d229). N reads as "neutral", the spelling the stat
  // blocks print. CASE-SENSITIVE on purpose: the same column prints "n/a".
  // The DB tags them the same way (tag_inference.expand_alignment_codes), and
  // test_pickers holds this map equal to deity-picker's ALIGNMENT_BY_CODE.
  const ALIGNMENT_CODE_WORDS = {
    LG: 'lawful good',    NG: 'neutral good',    CG: 'chaotic good',
    LN: 'lawful neutral', N: 'neutral', TN: 'neutral',
    CN: 'chaotic neutral',
    LE: 'lawful evil',    NE: 'neutral evil',    CE: 'chaotic evil',
  };
  function expandAlignmentCodes(s) {
    return String(s || '').replace(/\b(LG|NG|CG|LN|TN|CN|LE|NE|CE|N)\b/g,
      (code) => ALIGNMENT_CODE_WORDS[code]);
  }
  // `align:chaotic evil` typed with a space (see parseQuery).
  const ALIGN_TWO_WORDS_RX =
    /(^|\s)((?:align|alignment):(?:lawful|neutral|chaotic))\s+(good|neutral|evil)(?=\s|$)/gi;

  // "1/2" → 0.5, "13" → 13. Returns null for "—" and other non-numbers.
  function crToNumber(s) {
    const frac = /^(\d+)\s*\/\s*(\d+)$/.exec(s);
    if (frac) return Number(frac[1]) / Number(frac[2]);
    const n = Number(s);
    return isNaN(n) ? null : n;
  }

  // A creature's CR as a SPAN [min, max]. Most are a single number, but a
  // dragon prints one CR per age category ("Wyrmling 3; … great wyrm 25")
  // and a few print alternatives ("3 (without pipes) or 5 (with pipes)").
  // Treating those as a span is what keeps the dragons from silently
  // vanishing out of a `cr:<=6` search — they DO have a CR-6 form.
  function parseCRSpan(raw) {
    if (raw == null) return null;
    const nums = String(raw).match(/\d+\s*\/\s*\d+|\d+(?:\.\d+)?/g);
    if (!nums || !nums.length) return null;
    const vals = nums.map(crToNumber).filter(n => n != null);
    if (!vals.length) return null;
    return [Math.min(...vals), Math.max(...vals)];
  }

  // "10d8+20 (65 hp)" → 10; "22 HD" → 22. The second form is how the
  // MM IV-style stat blocks print it (every Fiendish Codex aspect), and
  // reading only the first left those creatures out of hd: filters and out
  // of the same-name test in creatureVariant below.
  function parseHDCount(raw) {
    const s = String(raw || '');
    const m = /(\d+)\s*d\s*\d+/i.exec(s) || /^\s*(\d+)\s*HD\b/i.exec(s);
    return m ? Number(m[1]) : null;
  }

  // The reprint key: one game element printed in several books shares it.
  function reprintKey(e) {
    return e.type + '\u0000' + (e.version || '') + '\u0000' + (e.name || '').toLowerCase();
  }

  // A creature's identity beyond its name: CR span and Hit Dice count, or ''
  // when either is unknown (an unknown is no evidence of a different creature).
  // Measured on 2026-10-27 over every same-name creature group in the DB: the
  // true reprints agree on both even where a later printing corrected other
  // numbers (Salt Mummy's hp, Aspect of Bahamut's touch AC), and the different
  // creatures disagree on at least one - the Fiendish Codex II aspects on both,
  // and Dragon Magic's vs the web enhancement's Aspect of Tiamat on Hit Dice
  // alone (both CR 13; 12 HD vs 14 HD). CR alone would have merged those two.
  function creatureVariant(e) {
    if (e.type !== 'creature' || !e.creature) return '';
    return identityOf(e.creature.cr, e.creature.hd);
  }

  function identityOf(cr, hd) {
    return (!cr || hd == null) ? '' : cr[0] + '-' + cr[1] + '|' + hd;
  }

  // The same identity from raw DB columns, for pickers that resolve a creature
  // by name (companion.js). Exported so there is ONE definition of "same
  // creature" in the sheet, not one per picker.
  function creatureIdentity(crRaw, hitDiceRaw) {
    return identityOf(parseCRSpan(crRaw), parseHDCount(hitDiceRaw));
  }

  // The dedupe key: the reprint key, split by creature variant only when the
  // name is shared by creatures that disagree. A variant-less entry under a
  // split name (Bogun's CR-less Spell Compendium printing, if its sibling ever
  // gained a twin) stays on the bare key, shown once.
  function dedupeKeyOf(e) {
    const k = reprintKey(e);
    // Templates never collapse across books (Ryan, 2026-12-03: "axiomatic, and yeah,
    // fix the sheet"). Same-name templates are separate adaptations often enough
    // (Planar Handbook's and Bestiary of Krynn Revised's "Axiomatic", each its own
    // revision of Manual of the Planes' 3.0 template) that the newest must not hide
    // the other, and no field tells a reprint from a re-adaptation: their mechanics
    // agree in both cases. Measured 2026-12-03: two groups move, Axiomatic and Living
    // Spell (Eberron Campaign Setting / Monster Manual III, which differ on whose
    // caster level a multi-spell living spell uses).
    if (e.type === 'template') return k + '\u0000' + (e.source || '');
    // An adventure's section rules never collapse across books either (Ryan,
    // 2026-12-04: "yeah, they should definitely stay separate"): The Flow of Fresh
    // Brains' and Vanrakdoom's "Adventure Background" are two adventures, and the
    // newer one hid the other. "Adventure" is read from the data (adventureSources),
    // not from a list of headings; a true reprint (the epic progressions in both the
    // 3.5 Accessory Update and Epic Insights, neither an adventure) still collapses.
    // Measured 2026-12-04: ten rule groups split, every one an adventure section or
    // an adventure's own intro sharing a heading with another book's rule.
    if (e.type === 'rule' && adventureSources.has(e.source)) return k + '\u0000' + e.source;
    const vs = creatureVariants.get(k);
    if (!vs || vs.size < 2) return k;
    const v = creatureVariant(e);
    return v ? k + '\u0000' + v : k;
  }

  // A numeric filter expression: "6", "<=6", "≤6", ">=3", "<6", ">3",
  // "3-7", "1/2". Returns {min, max} or null when it isn't numeric (so a
  // non-numeric `size:` value falls through to the text filters).
  function parseRangeExpr(raw) {
    const s = String(raw || '').trim().replace(/\s+/g, '');
    if (!s) return null;
    let m = /^(\d+(?:\/\d+)?|\d+\.\d+)-(\d+(?:\/\d+)?|\d+\.\d+)$/.exec(s);
    if (m) {
      const a = crToNumber(m[1]), b = crToNumber(m[2]);
      return (a == null || b == null) ? null : { min: Math.min(a, b), max: Math.max(a, b) };
    }
    m = /^(<=|>=|<|>|=|≤|≥)?(\d+(?:\/\d+)?|\d+\.\d+)$/.exec(s);
    if (!m) return null;
    const n = crToNumber(m[2]);
    if (n == null) return null;
    switch (m[1]) {
      case '<':  return { min: -Infinity, max: n - 0.001 };
      case '<=': case '≤': return { min: -Infinity, max: n };
      case '>':  return { min: n + 0.001, max: Infinity };
      case '>=': case '≥': return { min: n, max: Infinity };
      default:   return { min: n, max: n };
    }
  }

  // Parse `feat:metamagic` / `spell:fireball` / `tag:combat-maneuver`
  // / `@source:DMG` prefixes out of the raw query. Returns
  // `{ q, types: Set<string>, tags: Set<string>, sources: Set<string> }`.
  function parseQuery(raw) {
    const out = {
      q: '',
      types: new Set(),
      tags: new Set(),
      sources: new Set(),
      flaggedOnly: false,
      // Creature-only filters; stays null unless one is used, so nothing
      // else in the pipeline has to know about them.
      creature: null,
    };
    const cre = (k, v) => {
      if (!out.creature) out.creature = {};
      out.creature[k] = v;
    };
    const parts = [];
    // `align:chaotic evil` is ONE alignment, the way `align:chaotic-evil`
    // is. The tokenizer splits on whitespace, so until 2026-12-01 it read as
    // `align:chaotic` plus a free-text `evil`, which hits any chaotic entry
    // whose text says "evil". A law/chaos word followed by a good/evil word
    // joins, as the hyphen would.
    const src = String(raw || '').replace(ALIGN_TWO_WORDS_RX, '$1$2-$3');
    for (const token of src.split(/\s+/)) {
      if (!token) continue;
      const m = token.match(/^(@?[a-z_]+):(.*)$/i);
      if (m) {
        const k = m[1].toLowerCase();
        const v = m[2];
        // Creature criteria. `cr`/`hd` are numeric ranges; `size` and
        // `align` are text (hyphens read as spaces so `align:chaotic-good`
        // survives the whitespace tokenizer).
        const asText = () => v.replace(/[-_]+/g, ' ').toLowerCase();
        if ((k === 'cr' || k === 'hd') && v) {
          const r = parseRangeExpr(v);
          if (r) { cre(k, r); continue; }
          parts.push(token);        // "cr:huge" isn't a range — plain text
          continue;
        }
        if ((k === 'size' || k === 'align' || k === 'alignment') && v) {
          // A whole `align:` value that is a code reads as its words, the way
          // the entry side does, so `align:ce` keeps reaching "CE" rows and
          // reaches "Always chaotic evil" too.
          const t = asText();
          cre(k === 'size' ? 'size' : 'align',
            k === 'size' ? t : (ALIGNMENT_CODE_WORDS[t.toUpperCase()] || t));
          continue;
        }
        if (k === 'tag' && v)       out.tags.add(v.toLowerCase());
        else if (k === 'flag' && v.toLowerCase() === 'open')
                                    out.flaggedOnly = true;
        else if ((k === '@source' || k === 'source') && v)
                                    out.sources.add(v.toLowerCase());
        else if (k === 'type' && v) {
          // `type:spell` filters by ENTRY type; `type:outsider` is a
          // creature type. Falling through to the creature filter beats
          // the old behavior, which accepted the token and then matched
          // nothing at all.
          if (v.toLowerCase() in TYPE_LABELS) out.types.add(v.toLowerCase());
          else cre('ctype', asText());
        }
        else if (k === 'ability' || k === 'abilities') {
          // `ability:grab` = creature abilities named or describing "grab".
          out.types.add('creature_ability');
          if (v) parts.push(v);
        }
        else if (k in TYPE_LABELS || k === 'prc' || k === 'class') {
          // `feat:` (no value) filters to feats; `feat:metamagic`
          // filters to feats AND pushes "metamagic" into the query.
          out.types.add(k);
          if (v) parts.push(v);
        }
        else parts.push(token);    // unknown prefix → treat as bare text
      } else {
        parts.push(token);
      }
    }
    out.q = squash(parts.join(' '));
    return out;
  }

  // Find the best-matching class feature for an entry, given the
  // raw query string. Returns the feature's preserved-case name when
  // found, else null. Used only for the visible result page to
  // annotate "(via Wild Shape)" on a Druid row when the user typed
  // "wild shape". Returns null for non-class entries (those have
  // featureNames === null) and when the query doesn't match any
  // feature name (e.g. the entry surfaced via name match, not body).
  //
  // Prefers: exact (case-insensitive) > startsWith > contains.
  function findMatchedFeature(entry, q) {
    if (!entry.featureNames || !entry.featureNames.length) return null;
    if (!q) return null;
    const ql = q.toLowerCase();
    // Don't bother annotating when the entry's NAME already contains
    // the query — the user already sees why it matched.
    if (entry.nameKey.includes(squash(q))) return null;
    let best = null;
    let bestRank = 0;
    for (const f of entry.featureNames) {
      const fl = f.toLowerCase();
      let rank = 0;
      if (fl === ql) rank = 3;
      else if (fl.startsWith(ql)) rank = 2;
      else if (fl.includes(ql)) rank = 1;
      if (rank > bestRank) { bestRank = rank; best = f; }
    }
    return best;
  }

  // Rank a single entry against the parsed query.
  // 0 = no match; higher = better.
  // Category weight — the primary WITHIN-TIER ordering signal (2026-08-08).
  // Ranking asked: order a mechanic's results by CATEGORY more than source —
  // feats/classes/PrCs are the build-defining core; spells are situational;
  // items/creatures are nice-to-haves usually searched separately at the end.
  // Epic feats sink to the floor (hidden level-21+ prereq → almost never usable).
  // Used as a tiebreak WITHIN a score tier (see rankParsed's sort) so it reorders
  // e.g. the curated `-core` set without disturbing the tier structure in score().
  const CAT_WEIGHT = {
    feat: 10, class: 10, prc: 10, rule: 10,
    acf: 9, subst_level: 9, domain: 9, invocation: 9, maneuver: 9,
    soulmeld: 9, power: 9, mystery: 9, vestige: 9,
    condition: 7, skill: 6, skill_trick: 6, skill_use: 6,
    spell: 5,
    item: 2, weapon: 2, armor: 2, gear: 2,
    creature: 1,
  };
  function rankWeight(entry) {
    if (entry.epic) return 1;            // epic: level-21+ hidden prereq → floor
    return CAT_WEIGHT[entry.type] != null ? CAT_WEIGHT[entry.type] : 4;
  }

  function score(entry, parsed) {
    // Hard filters first.
    // Creature-ability rows only when asked for (chip or ability: prefix).
    if (entry.type === 'creature_ability' && !parsed.types.has('creature_ability')
        && !activeTypes.has('creature_ability')) return 0;
    // `flag:open` — restrict to entries with an open review flag.
    if (parsed.flaggedOnly) {
      if (!window.ReviewFlags ||
          !ReviewFlags.isFlagged({ name: entry.name, source: entry.source, type: entry.type })) {
        return 0;
      }
    }
    if (parsed.types.size && !parsed.types.has(entry.type)) {
      // Also accept type:item matching item/weapon/armor/gear.
      if (!(parsed.types.has('item') &&
            ['item', 'weapon', 'armor', 'gear'].includes(entry.type))) {
        return 0;
      }
    }
    if (activeTypes.size && !activeTypes.has(entry.type)) {
      // Same item-bucket aggregation for chip filters.
      if (!(activeTypes.has('item') &&
            ['item', 'weapon', 'armor', 'gear'].includes(entry.type))) {
        return 0;
      }
    }
    if (parsed.tags.size) {
      // `tag:X` filter: accept entries that have an exact-matching
      // tag OR a tag containing the typed string. Permissive matching
      // is consistent with the bare-text partial-tag behavior — typing
      // `tag:fighter-bonu` should reach the same fighter-bonus-tagged
      // feats as `tag:fighter-bonus`. Same direction works in reverse
      // (a tag is a substring of the typed string) for cases where
      // the user types more than the canonical tag name.
      for (const t of parsed.tags) {
        let hit = false;
        if (entry.tags.has(t)) {
          hit = true;
        } else {
          for (const et of entry.tags) {
            if (et.includes(t) || t.includes(et)) { hit = true; break; }
          }
        }
        if (!hit) return 0;
      }
    }
    if (parsed.creature) {
      // Any creature criterion restricts the search to creatures.
      const c = entry.creature;
      if (!c) return 0;
      // npcs carry the same facts (the DB folds a creature's derivations onto
      // them, 2026-11-29) but join a criteria search only when the reader asks
      // for npcs: the NPC chip, or a typed `type:npc` / `npc:` token. Ryan,
      // 2026-11-27: "let's have a filter for that so they only show up if
      // you're looking for them".
      if (entry.type === 'npc' && !activeTypes.has('npc') && !parsed.types.has('npc')) {
        return 0;
      }
      const f = parsed.creature;
      if (f.cr) {
        // Span overlap, not point containment — see parseCRSpan.
        if (!c.cr || c.cr[0] > f.cr.max || c.cr[1] < f.cr.min) return 0;
      }
      if (f.hd) {
        if (c.hd == null || c.hd < f.hd.min || c.hd > f.hd.max) return 0;
      }
      // Size matches either way round so "medium" reaches the 46 rows
      // printed as "Medium-size".
      if (f.size && !(c.size.startsWith(f.size) || f.size.startsWith(c.size))) {
        return 0;
      }
      // Type and alignment are substrings: `type:outsider` hits
      // "Outsider (Chaotic, Eladrin, Extraplanar, Good)", and
      // `align:chaotic good` hits "Always chaotic good".
      if (f.ctype && !c.ctype.includes(f.ctype)) return 0;
      if (f.align && !c.align.includes(f.align)) return 0;
    }
    if (parsed.sources.size) {
      const src = (entry.source || '').toLowerCase();
      let ok = false;
      for (const s of parsed.sources) {
        // Direct substring match against the full source string handles
        // "@source:dungeon" / "@source:realms" / etc.
        if (src.includes(s)) { ok = true; break; }
        // Abbreviation match: @source:DMG should match entries whose
        // source is "Dungeon Master's Guide". The bookAbbrevMap is
        // {dmg: "dungeon master's guide", ...}. If `s` resolves to a
        // book name AND entry.source matches that name, it's a hit.
        const fullName = bookAbbrevMap.get(s);
        if (fullName && src === fullName) { ok = true; break; }
      }
      if (!ok) return 0;
    }
    // No remaining query text: any entry passing the filters scores 1.
    if (!parsed.q) return 1;

    const q = parsed.q;
    // Tiered scoring on the name:
    //   100 — exact match
    //    95 — exact former name (`also_known_as`)
    //    90 — exact absorbed name (`incorporates`)
    //    80 — name-prefix match (feat/spell/class/rule/prc). For a magic
    //         ITEM/WEAPON/ARMOR/GEAR a name-prefix drops to 68 — below curated
    //         -core (70) — so gear that merely starts with a mechanic word does
    //         not bury the build-defining set. See the item-demote below.
    //    70 — curated `<mechanic>-core` membership (see the block below)
    //    68 — item/gear name-prefix (demoted; see the name-prefix block below)
    //    65 — exact tag match (typing "metamagic" surfaces all
    //         entries tagged metamagic, even if the name doesn't
    //         contain the word). Placed between word-boundary
    //         (60) and prefix (80) — an entry tagged X is more
    //         relevant than a name-substring hit when the user is
    //         clearly searching for a tag.
    //    60 — word-boundary contains match in name
    //    50 — partial tag match (q is a prefix or substring of a
    //         tag name, e.g. "fighter" matching "fighter-bonus";
    //         or a tag's name contains q). Above name-contains so
    //         the dozens of fighter-bonus feats surface before
    //         random entries whose name happens to contain
    //         "fighter".
    //    40 — anywhere contains in name
    //    20 — searchKey contains (type/source fallback)
    //    10 — bodyKey contains (description/benefit/effect full-text)
    if (entry.nameKey === q) return 100;
    // An exact hit on a FORMER name ranks just under an exact name hit. A
    // reader typing "snilloc's snowball swarm" — the name printed in the book
    // in their hands — is being every bit as precise as one typing "snowball
    // swarm"; the only reason it is not 100 is so a genuine name match wins a
    // tie against an alias on some other entry.
    if (entry.aliasKeys && entry.aliasKeys.some(a => a === q)) return 95;
    // An exact hit on a name this entry ABSORBED ranks just under a former
    // name (Ryan, 2026-12-10: "split and sheet search"). The 3.5 Accessory
    // Update folded 3.0's Innuendo into Bluff, Intuit Direction into Survival,
    // Read Lips into Spot and Ambidexterity into Two-Weapon Fighting, and
    // Spell Compendium folded three spells the same way. A reader typing the
    // name in a 3.0 book is as precise as one typing a former name, but a fold
    // is not a rename: a former name names the whole entry, an absorbed name
    // names a part of it. So 90 sits below an exact alias (95), which a
    // genuine former name on another entry wins, and above every name prefix
    // (80 / 68), so "intuit direction" leads to Survival ahead of ELH's
    // "Intuit Direction (Epic Usage)". Exact hits only, by the same ruling:
    // there is no prefix or contains tier for an absorbed name.
    if (entry.incorporatesKeys && entry.incorporatesKeys.some(k => k === q)) return 90;
    if (entry.nameKey.startsWith(q)) {
      // A name-prefix hit on a magic ITEM/GEAR is a weak signal for a
      // mechanic/build query: the ~35 "Metamagic Rod (X)" SKUs and the
      // "Summoning Stone (X)" family would otherwise bury the curated
      // build-defining `<mechanic>-core` set (tier 70). Demote item/gear
      // name-prefix to 68 (still above tag 65 / word-boundary 60 / body 10) so
      // for a mechanic/archetype query the build content floats above incidental
      // gear; feat/spell/class/rule/prc name-prefix stays authoritative at 80.
      // (item #6, 2026-08-06 — refines pt-4's "core sits below name-prefix":
      // it still does, except below CURATED core for gear specifically.)
      return (entry.type === 'item' || entry.type === 'weapon' ||
              entry.type === 'armor' || entry.type === 'gear') ? 68 : 80;
    }
    // 70 — curated "core" membership for a combat maneuver OR a build archetype.
    // An entry hand-marked as canonical carries `<key>-core` (e.g.
    // `grapple-core`, `metamagic-core`); when the query names that mechanic or
    // archetype, the build-DEFINING set outranks both the broad exact-tag pile
    // (65, which for a full-word query like "grapple" would otherwise flatten
    // all 72 grapple-tagged entries) and the dozens that merely mention the
    // word. So "grapple" / "grappl" surfaces the Grapple rule, Improved Grab,
    // Constrict, Legendary Wrestler ahead of Weapon Focus (which CAN be
    // taken *for* grapple but stays in the broad tier — breadth preserved).
    // Below a literal feat/spell/class/rule name prefix (80) but ABOVE an
    // item/gear name prefix (68) — so "metamagic" floats Divine Metamagic over
    // the "Metamagic Rod (X)" SKUs. Curated by hand in the DB project's
    // tag_inference.py (MECHANIC_CORE + ARCHETYPE_CORE) — the domain knowledge
    // the body-text ranker can't infer. Hyphen/space-insensitive so "bull rush"
    // reaches
    // the `bull-rush-core` tag.
    if (q.length >= 3) {
      const qc = q.replace(/[-\s]/g, '');
      for (const tag of entry.tags) {
        if (!tag.endsWith('-core')) continue;
        const base = tag.slice(0, -5).replace(/[-\s]/g, '');   // "bull-rush-core" -> "bullrush"
        if (base.startsWith(qc) || qc.startsWith(base)) return 70;
      }
    }
    for (const tag of entry.tags) {
      if (tag === q) return 65;
    }
    // Word boundary: " " + q must appear, OR nameKey starts with q.
    if ((' ' + entry.nameKey).includes(' ' + q)) return 60;
    // Partial tag matches — tag-name prefix or substring of q.
    // Tag names use dashes ("fighter-bonus"); the bare q is alphanumeric
    // ("fighter"), so use raw includes both directions.
    for (const tag of entry.tags) {
      if (tag.startsWith(q + '-') || tag.includes(q) || q.includes(tag)) return 50;
    }
    if (entry.nameKey.includes(q)) return 40;
    if (entry.searchKey.includes(q)) return 20;
    // Body-text fallback — least specific. Skip for very short queries
    // (<3 chars) to avoid swamping results with noise.
    //
    // NB: term-density weighting was tried here (2026-08-05) and reverted — it
    // rewards entries that REPEAT the term, which helps the verbose ones but
    // demotes canonically-relevant-but-text-sparse entries (Constrict is a
    // grapple ability whose text says "crush", so density sank it 141->290).
    // Body TEXT can't tell "about this mechanic" from "mentions it once"; that's
    // domain knowledge, and it belongs in a TAG (tier 50, above this), applied
    // by hand. See the mechanic-tagging pass tracked for the DB project.
    if (q.length >= 3 && entry.bodyKey && entry.bodyKey.includes(q)) return 10;
    return 0;
  }

  // ---- Chips --------------------------------------------------------------

  function renderChips() {
    if (!chipsEl) return;
    chipsEl.innerHTML = '';
    // Primary chips: PRIMARY_TYPES, with item aggregated.
    for (const t of PRIMARY_TYPES) {
      const count = countForChip(t);
      if (!count) continue;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'lookup-chip' + (activeTypes.has(t) ? ' active' : '');
      chip.dataset.type = t;
      chip.textContent = `${TYPE_LABELS[t] || t} (${count})`;
      chip.addEventListener('click', () => toggleChip(t));
      chipsEl.appendChild(chip);
    }
    // "Clear" chip when filters are active.
    if (activeTypes.size) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'lookup-chip lookup-chip-clear';
      clear.textContent = 'Clear';
      clear.addEventListener('click', () => {
        activeTypes.clear();
        renderChips();
        render(inputEl.value.trim());
      });
      chipsEl.appendChild(clear);
    }
  }

  // ---- `tag:` suggestions -------------------------------------------------
  //
  // Report rmt1jde3r-heq3: "filtering by tag is pretty much guesswork —
  // there's no way to know if the tag you're looking for is formulated the
  // way you think it is, or even exists at all." The results list answers
  // that question for entry NAMES as you type; nothing answered it for
  // tags, and a mistyped tag returns a clean, confident, empty list.
  //
  // So while the query carries a `tag:` token, the strip under the type
  // chips lists the tags that match it, with counts, clickable. An empty
  // `tag:` lists the commonest ones — which is also the answer to "what
  // tags are there at all".

  // The tag token currently being typed: the LAST `tag:` in the query, so
  // `tag:fire tag:evo` suggests against "evo".
  function currentTagToken(raw) {
    let last = null;
    for (const token of String(raw || '').split(/\s+/)) {
      const m = token.match(/^tag:(.*)$/i);
      if (m) last = m[1].toLowerCase();
    }
    return last;
  }

  function matchTags(partial) {
    const exact = [], prefix = [], contains = [];
    for (const [tag, count] of tagCounts) {
      if (!partial) { contains.push([tag, count]); continue; }
      if (tag === partial) exact.push([tag, count]);
      else if (tag.startsWith(partial)) prefix.push([tag, count]);
      else if (tag.includes(partial)) contains.push([tag, count]);
    }
    const byCount = (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]);
    exact.sort(byCount); prefix.sort(byCount); contains.sort(byCount);
    // Nothing CONTAINS what was typed — but the filter in score() also
    // matches the other way round (a tag that is a substring of the typed
    // text), so `tag:teleportation-magic` still returns the teleport pile.
    // Surface those, or the hint would contradict the result list.
    const reverse = [];
    if (!exact.length && !prefix.length && !contains.length && partial) {
      for (const [tag, count] of tagCounts) {
        if (partial.includes(tag)) reverse.push([tag, count]);
      }
      reverse.sort(byCount);
    }
    return { exact, reverse, ordered: exact.concat(prefix, contains, reverse) };
  }

  // The creature criteria are query syntax, so they need somewhere to be
  // discovered. This line appears whenever the search is about creatures —
  // the chip is active, `creature:` is typed, or a criterion is already in
  // use — and each token is clickable, so it doubles as the filter UI.
  function creatureHintHtml(parsed) {
    const onCreatures = activeTypes.has('creature') || activeTypes.has('npc') ||
      parsed.types.has('creature') || parsed.types.has('npc') || !!parsed.creature;
    if (!onCreatures) return '';
    const f = parsed.creature || {};
    const bits = [
      ['cr:', 'cr:&lt;=6', !!f.cr],
      ['hd:', 'hd:&lt;=12', !!f.hd],
      ['size:', 'size:large', !!f.size],
      ['type:', 'type:outsider', !!f.ctype],
      ['align:', 'align:chaotic-good', !!f.align],
    ].map(([tok, label, on]) =>
      `<button type="button" class="lookup-chip lookup-crit-chip` +
      `${on ? ' active' : ''}" data-token="${escapeHtml(tok)}">${label}</button>`
    ).join('');
    // npcs carry the creature facts but join a criteria search only when asked
    // for (Ryan, 2026-11-27); this token is the clickable way to ask (2026-11-29:
    // "yeah, add it"). It toggles `type:npc`, which shows npcs instead of creatures;
    // `type:creature type:npc` shows both.
    const npcOn = parsed.types.has('npc') || activeTypes.has('npc');
    const npc = `<button type="button" class="lookup-chip lookup-npc-chip` +
      `${npcOn ? ' active' : ''}" title="npcs: toggle type:npc">npc</button>`;
    return `<span class="lookup-tag-hint-label">creature filters:</span>` + bits + npc;
  }

  // Insert or remove the `type:npc` token (the hint line's npc chip).
  function toggleNpcToken(raw) {
    const tokens = String(raw || '').trim().split(/\s+/).filter(Boolean);
    const kept = tokens.filter(t => !/^type:npc$/i.test(t));
    if (kept.length === tokens.length) kept.push('type:npc');
    return kept.join(' ');
  }

  function renderTagHints(raw) {
    const host = document.getElementById('lookup-tag-hints');
    if (!host) return;
    const creatureHtml = creatureHintHtml(parseQuery(raw));
    const partial = currentTagToken(raw);
    if (partial === null) {          // no `tag:` in the query at all
      host.innerHTML = creatureHtml;
      host.style.display = creatureHtml ? '' : 'none';
      return;
    }
    const { exact, reverse, ordered } = matchTags(partial);
    const SHOWN = 12;
    let head;
    if (!ordered.length) {
      head = `<span class="lookup-tag-hint-label">No tag named ` +
        `&quot;${escapeHtml(partial)}&quot;.</span>`;
    } else if (reverse.length) {
      head = `<span class="lookup-tag-hint-label">No tag named ` +
        `&quot;${escapeHtml(partial)}&quot; — showing entries tagged:</span>`;
    } else if (!partial) {
      head = `<span class="lookup-tag-hint-label">${tagCounts.size} tags ` +
        `— keep typing to narrow:</span>`;
    } else if (exact.length) {
      head = `<span class="lookup-tag-hint-label">tag ` +
        `&quot;${escapeHtml(partial)}&quot; ✓` +
        (ordered.length > 1 ? ` · also matching:` : '') + `</span>`;
    } else {
      head = `<span class="lookup-tag-hint-label">` +
        `${ordered.length} tag${ordered.length === 1 ? '' : 's'} matching ` +
        `&quot;${escapeHtml(partial)}&quot;:</span>`;
    }
    const chips = ordered.slice(0, SHOWN).map(([tag, count]) =>
      `<button type="button" class="lookup-chip lookup-tag-chip" ` +
      `data-tag="${escapeHtml(tag)}">${escapeHtml(tag)} ` +
      `<span class="lookup-tag-chip-count">${count}</span></button>`
    ).join('');
    const more = ordered.length > SHOWN
      ? `<span class="lookup-tag-hint-label">+${ordered.length - SHOWN} more</span>`
      : '';
    host.innerHTML = head + chips + more +
      (creatureHtml ? `<span class="lookup-hint-break"></span>` + creatureHtml : '');
    host.style.display = '';
  }

  // Clicking a suggestion rewrites the token being typed to the exact tag.
  function wireTagHintClicks() {
    const host = document.getElementById('lookup-tag-hints');
    if (!host) return;
    host.addEventListener('click', (ev) => {
      // The npc chip toggles the npc opt-in (`type:npc`).
      const npcChip = ev.target.closest('.lookup-npc-chip');
      if (npcChip) {
        inputEl.value = toggleNpcToken(inputEl.value) + ' ';
        inputEl.focus();
        render(inputEl.value.trim());
        return;
      }
      // A criterion chip drops its token into the query, ready to type a
      // value after (or removes it again when it's already in use).
      const crit = ev.target.closest('.lookup-crit-chip');
      if (crit) {
        const tok = crit.dataset.token;                // e.g. "cr:"
        const re = new RegExp('^' + tok.replace(':', '') + ':', 'i');
        const tokens = inputEl.value.trim().split(/\s+/).filter(Boolean);
        const at = tokens.findIndex(t => re.test(t));
        if (at >= 0 && crit.classList.contains('active')) tokens.splice(at, 1);
        else if (at < 0) tokens.push(tok);
        inputEl.value = tokens.join(' ') + (at < 0 ? '' : ' ');
        inputEl.focus();
        render(inputEl.value.trim());
        return;
      }
      const chip = ev.target.closest('.lookup-tag-chip');
      if (!chip) return;
      const tag = chip.dataset.tag;
      const tokens = inputEl.value.trim().split(/\s+/);
      let replaced = false;
      for (let i = tokens.length - 1; i >= 0; i--) {
        if (/^tag:/i.test(tokens[i])) { tokens[i] = 'tag:' + tag; replaced = true; break; }
      }
      if (!replaced) tokens.push('tag:' + tag);
      inputEl.value = tokens.join(' ') + ' ';
      inputEl.focus();
      render(inputEl.value.trim());
    });
  }

  function countForChip(t) {
    if (t === 'item') {
      return (typeCounts.get('item') || 0) +
             (typeCounts.get('weapon') || 0) +
             (typeCounts.get('armor') || 0) +
             (typeCounts.get('gear') || 0);
    }
    return typeCounts.get(t) || 0;
  }

  function toggleChip(t) {
    if (activeTypes.has(t)) activeTypes.delete(t);
    else activeTypes.add(t);
    renderChips();
    render(inputEl.value.trim());
  }

  // ---- Recent searches ----------------------------------------------------

  // Persistent list of queries the user actually opened something from.
  // We deliberately only record on "expand" — not every keystroke —
  // so the recent list stays signal-rich.
  const RECENT_KEY = 'dnd35-lookup-recent';
  const RECENT_MAX = 8;

  function loadRecent() {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter(s => typeof s === 'string') : [];
    } catch (e) { return []; }
  }

  function saveRecent(list) {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); }
    catch (e) { /* private mode etc. — silently ignore */ }
  }

  function recordRecent(q) {
    q = (q || '').trim();
    if (!q) return;
    const list = loadRecent();
    // De-dupe (case-insensitive) and bring to front.
    const filtered = list.filter(s => s.toLowerCase() !== q.toLowerCase());
    filtered.unshift(q);
    saveRecent(filtered.slice(0, RECENT_MAX));
  }

  function clearRecent() {
    saveRecent([]);
  }

  // ---- Render -------------------------------------------------------------

  const MAX_RESULTS = 200;  // Cap rendered rows to keep the DOM lean.
  // How many rows the CURRENT query is allowed to render. Reset to the cap
  // on every new query; the footer's "show more" raises it a page at a time
  // (report rmszxjzbo-eq45 — a cap with no way past it hides the pool).
  // Paged rather than unlimited because each row does errata + review-flag
  // lookups, and `type:spell` alone is 5,000 of them.
  let resultLimit = MAX_RESULTS;

  function renderEmptyState() {
    const recent = loadRecent();

    // Type breakdown: every type that has at least one entry, sorted by
    // count descending. We pull from typeCounts (populated at buildIndex
    // time, also used by the chip strip).
    const types = Array.from(typeCounts.entries())
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1]);

    const recentHtml = recent.length
      ? `<div class="lookup-empty-section">` +
        `<div class="lookup-empty-head">` +
        `<span>Recent searches</span>` +
        `<button type="button" class="lookup-empty-clear" ` +
        `data-action="clear-recent">Clear</button>` +
        `</div>` +
        `<div class="lookup-empty-recent">` +
        recent.map(q =>
          `<button type="button" class="lookup-recent-chip" ` +
          `data-recent="${escapeHtml(q)}">${escapeHtml(q)}</button>`
        ).join('') +
        `</div></div>`
      : '';

    const browseHtml =
      `<div class="lookup-empty-section">` +
      `<div class="lookup-empty-head">` +
      `<span>Browse by type</span>` +
      `<span class="lookup-empty-total">${entries.length} entries</span>` +
      `</div>` +
      `<div class="lookup-empty-grid">` +
      types.map(([t, n]) =>
        `<button type="button" class="lookup-type-tile" ` +
        `data-type="${escapeHtml(t)}">` +
        `<span class="lookup-type-tile-name">` +
        `${escapeHtml(TYPE_LABELS[t] || t)}</span>` +
        `<span class="lookup-type-tile-count">${n}</span>` +
        `</button>`
      ).join('') +
      `</div></div>`;

    resultsEl.innerHTML =
      `<div class="lookup-empty-state">${recentHtml}${browseHtml}</div>`;
  }

  // Delegate clicks inside the empty-state to: recent chip → re-fill
  // the input; type tile → activate that filter; clear button → wipe
  // recent searches. We attach once during ensureModal().
  function wireEmptyStateClicks() {
    if (!resultsEl || resultsEl.dataset.emptyWired) return;
    resultsEl.dataset.emptyWired = '1';
    resultsEl.addEventListener('click', (ev) => {
      const t = ev.target instanceof Element ? ev.target : null;
      if (!t) return;
      const recentChip = t.closest('[data-recent]');
      if (recentChip) {
        ev.preventDefault();
        inputEl.value = recentChip.getAttribute('data-recent') || '';
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        inputEl.focus();
        return;
      }
      const typeTile = t.closest('[data-type]');
      if (typeTile && typeTile.classList.contains('lookup-type-tile')) {
        ev.preventDefault();
        const type = typeTile.getAttribute('data-type');
        activeTypes.clear();
        activeTypes.add(type);
        renderChips();
        render(inputEl.value.trim());
        inputEl.focus();
        return;
      }
      if (t.closest('[data-action="clear-recent"]')) {
        ev.preventDefault();
        clearRecent();
        render(inputEl.value.trim());
        return;
      }
    });
    // Capture-phase handler so it runs BEFORE the row's bubble-phase
    // click handler — otherwise expanding-then-collapsing the parent
    // row would eat the expand interaction.
    resultsEl.addEventListener('click', (ev) => {
      const t = ev.target instanceof Element ? ev.target : null;
      if (!t) return;
      const expand = t.closest('[data-action="expand-table"]');
      if (!expand) return;
      ev.preventDefault();
      ev.stopPropagation();
      const tbl = expand.previousElementSibling;
      if (tbl && tbl.tagName === 'TABLE') {
        tbl.classList.add('lookup-expanded');
      }
      expand.remove();
    }, true);
    resultsEl.addEventListener('keydown', (ev) => {
      const t = ev.target instanceof Element ? ev.target : null;
      if (!t) return;
      if ((ev.key === 'Enter' || ev.key === ' ') &&
          t.matches('[data-action="expand-table"]')) {
        ev.preventDefault();
        t.click();
      }
    });
  }

  // Pure ranking core, shared by render() and the headless usability harness
  // (tests/test_lookup_recall.js). rankParsed scores + sorts the built index
  // against an already-parsed query and returns the FULL ordered entry list
  // (no MAX_RESULTS slice, no DOM). rankResults is the public entry point: it
  // ensures the index is built and parses the raw query. Separating ranking
  // from render() lets the eval harness measure retrieval quality — does query
  // X surface entry Y, and at what rank — deterministically, without a browser.
  function rankParsed(parsed) {
    const scored = [];
    for (const e of entries) {
      if (window.BookFilter && !window.BookFilter.allowsEntry(e)) continue;
      const s = score(e, parsed);
      if (s > 0) scored.push({ entry: e, score: s });
    }
    scored.sort((a, b) =>
      b.score - a.score ||
      rankWeight(b.entry) - rankWeight(a.entry) ||   // category primary, epic floored (2026-08-08)
      (b.entry.centrality || 0) - (a.entry.centrality || 0) ||  // foundational: prereq in-degree
      a.entry.name.localeCompare(b.entry.name));
    // Dedupe same-edition reprints: a feat/spell printed in several books
    // (Clever Wrestling in PHB + Complete Warrior, …) should show ONCE — keep
    // the best-ranked. Key on (type, version, name) so 3.0-vs-3.5 counterparts
    // stay distinct (the version-badge intent) and a "Rage" spell vs a "Rage"
    // creature aren't collapsed. Cleans the browse list AND lifts genuinely
    // different entries up the ranking that dup rows had been burying.
    //
    // WHICH printing survives is the SOURCE-RECENCY tiebreak every picker
    // already applies — newest publication_date wins a tie on score. The
    // lookup used to keep whichever came first in index (= DB id) order, so
    // "Fell the Greatest Foe" showed the 2003 Draconomicon printing while the
    // spell-picker showed the 2005 Spell Compendium one (report
    // fmsuwe0gw-c0rh). Measured: the two disagreed on 852 of 1,110 duplicate
    // groups.
    //
    // Decided in the DEDUPE rather than in the sort, on purpose: adding a
    // date term to the comparator would reorder every same-score pair in the
    // entire result list, which is a far larger change than choosing a
    // printing. Row POSITION still comes from the rank order; only which
    // printing sits there changes.
    // Same-name creatures are NOT always reprints: Fiendish Codex II's Aspect
    // of Bel (CR 20, 22 HD) and the 2007 web enhancement's (CR 9, 11 HD) are
    // different monsters, and keying on the name alone showed only the newer.
    // dedupeKeyOf splits a name only when its creatures disagree; see
    // creatureVariant.
    const pubDate = (e) => bookDateMap.get(e.source) || '';
    const bestByKey = new Map();
    for (const { entry, score } of scored) {
      const k = dedupeKeyOf(entry);
      const cur = bestByKey.get(k);
      if (!cur || score > cur.score ||
          (score === cur.score && pubDate(entry) > pubDate(cur.entry))) {
        bestByKey.set(k, { entry, score });
      }
    }
    // ABSORBED spells drop out when the spell that absorbed them is also in
    // the results. Spell Compendium did not RENAME "great shout" — it folded
    // it into Shout, Greater, so the old spell no longer exists as its own
    // game element. Showing both invites a reader to cast something that was
    // retired, and the two rows do NOT collide under the dedupe key above,
    // because their NAMES differ — that key only catches same-name reprints.
    //
    // Conditioned on the survivor actually being PRESENT in these results: on
    // a query that surfaces only the absorbed spell, hiding it would return
    // nothing at all, which is strictly worse than showing a real historical
    // printing. The survivor carries the explanation in its errata note.
    //
    // PRESENT means scored at ANY tier. Before the absorbed-name tier (90,
    // 2026-12-10) each of Spell Compendium's three old names already reached
    // its survivor (Shout, Greater and Breath Weapon Admixture by an alias at
    // 95, Teleport by its "teleport" tag at 50), so all three older printings
    // were already hidden. The tier did not start that; it made the survivor
    // lead. Only a SPELL is hidden here: an absorbed skill or feat (Innuendo,
    // Ambidexterity) would stay visible if the DB held a printing of it.
    const absorbed = new Set();
    for (const { entry } of scored) {
      for (const n of (entry.incorporates || [])) absorbed.add(n);
    }
    const seen = new Set();
    const out = [];
    for (const { entry } of scored) {
      // The SAME key as bestByKey's: two key builders that drift apart would
      // re-collapse here what the pass above kept apart.
      const key = dedupeKeyOf(entry);
      if (seen.has(key)) continue;
      if (entry.type === 'spell' &&
          absorbed.has((entry.name || '').toLowerCase())) {
        seen.add(key);
        continue;
      }
      seen.add(key);
      // The best-ranked row's POSITION, the newest printing's CONTENT.
      out.push((bestByKey.get(key) || { entry }).entry);
    }
    return out;
  }

  function rankResults(query) {
    if (typeof DB === 'undefined' || !DB.isLoaded()) return [];
    if (!entries.length) buildIndex();
    return rankParsed(parseQuery(query));
  }

  // A NEW search starts at the top of its results (report rmx3z201r-9423:
  // typing kept the old scroll position, so the best matches were above the
  // fold). New = the query or the filters changed. A re-render of the SAME
  // search (show more, a flag toggled, the book filter re-scoring) keeps the
  // player's place.
  let lastSearchKey = null;
  function searchKey(query) {
    return `${mode}\u0000${query}\u0000${[...activeTypes].sort().join(',')}`;
  }
  function render(query, keepLimit) {
    const key = searchKey(query);
    const isNewSearch = key !== lastSearchKey;
    lastSearchKey = key;
    try {
      if (mode === 'sheet' && window.SheetSearch && resultsEl) renderSheetResults(query, keepLimit);
      else renderResults(query, keepLimit);
    } finally { if (isNewSearch && resultsEl) resultsEl.scrollTop = 0; }
  }
  function renderResults(query, keepLimit) {
    if (!keepLimit) resultLimit = MAX_RESULTS;
    if (!resultsEl) return;
    if (!DB.isLoaded()) {
      resultsEl.innerHTML =
        '<div class="lookup-empty">Database still loading…</div>';
      setCount('');
      lastResults = [];
      return;
    }
    if (!entries.length) buildIndex();
    renderTagHints(query);

    const parsed = parseQuery(query);
    // Empty state: no query and no filters → show type breakdown + recent
    // searches. Both are clickable: a type chip narrows by type, a recent
    // chip re-fills the input.
    if (!parsed.q && !activeTypes.size && !parsed.types.size &&
        !parsed.tags.size && !parsed.sources.size && !parsed.flaggedOnly &&
        !parsed.creature) {
      renderEmptyState();
      setCount('');
      lastResults = [];
      return;
    }

    // Score + sort via the shared ranking core (also used headless by the
    // lookup usability harness). Book-filter + skip-zero-score live in there.
    const ranked = rankParsed(parsed);
    lastResults = ranked.slice(0, resultLimit);

    resultsEl.innerHTML = '';
    if (!lastResults.length) {
      resultsEl.innerHTML =
        '<div class="lookup-empty">No matches.</div>';
      setCount('0');
      return;
    }
    for (let i = 0; i < lastResults.length; i++) {
      const e = lastResults[i];
      const row = document.createElement('div');
      row.className = 'lookup-row' + (i === selectedIdx ? ' selected' : '');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === selectedIdx ? 'true' : 'false');
      row.dataset.entryId = e.id;
      row.dataset.entryType = e.type;
      // Class-feature match attribution: when a class/prc surfaces
      // because the query matched a feature name (e.g. "Wild Shape" →
      // Druid), surface WHICH feature so the user understands why
      // the parent class is in the result list. Runs only for the
      // visible page of results so it stays cheap (string includes
      // over a 20-element list per row, ~max 20 rows).
      const featNote = findMatchedFeature(e, parsed.q);
      const featNoteHtml = featNote
        ? ` <span class="lookup-row-via" title="Matched via class feature">` +
          `(via ${escapeHtml(featNote)})</span>`
        : '';
      row.innerHTML =
        `<span class="lookup-row-type">${escapeHtml(TYPE_LABELS[e.type] || e.type)}</span>` +
        `<span class="lookup-row-name">${escapeHtml(e.name)}${featNoteHtml}</span>` +
        `<span class="lookup-row-meta">${escapeHtml(e.source || '')}` +
        (window.VersionBadge ? VersionBadge.html(e.version) : '') +
        `</span>`;
      // Subtle ✦ marker if this entry has applied errata. We use the
      // indicator (non-clickable) here because the whole row is
      // clickable — the popover lives in the expanded detail panel.
      if (window.ErrataBadge) {
        const ind = ErrataBadge.indicator(e.id);
        if (ind) {
          row.querySelector('.lookup-row-name').appendChild(
            document.createTextNode(' ')
          );
          row.querySelector('.lookup-row-name').appendChild(ind);
        }
      }
      // ⚑ marker if this entry has an open review flag.
      if (window.ReviewFlags &&
          ReviewFlags.isFlagged({ name: e.name, source: e.source, type: e.type })) {
        const flag = document.createElement('span');
        flag.className = 'lookup-row-flag';
        flag.textContent = ' ⚑';
        flag.title = 'Flagged for review';
        row.querySelector('.lookup-row-name').appendChild(flag);
      }
      row.addEventListener('click', () => {
        selectedIdx = i;
        paintSelection();
        expandSelected();
      });
      resultsEl.appendChild(row);
    }
    const total = ranked.length;
    if (total > lastResults.length) {
      const step = Math.min(MAX_RESULTS, total - lastResults.length);
      setCountHtml(
        `showing ${lastResults.length} of ${total} ` +
        `<button type="button" id="lookup-more">show ${step} more</button>`);
      const btn = document.getElementById('lookup-more');
      if (btn) btn.addEventListener('click', () => {
        resultLimit += MAX_RESULTS;
        render(inputEl.value.trim(), true);
      });
    } else {
      setCount(`${total} match${total === 1 ? '' : 'es'}`);
    }
    // Ensure selection is valid.
    if (selectedIdx >= lastResults.length) selectedIdx = 0;
    paintSelection();
  }

  function setCount(text) {
    const el = document.getElementById('lookup-count');
    if (el) el.textContent = text;
  }

  // Same slot, but carrying the "show more" button. Callers pass only
  // text they built themselves — nothing user-supplied reaches here.
  function setCountHtml(html) {
    const el = document.getElementById('lookup-count');
    if (el) el.innerHTML = html;
  }

  // ---- Global hotkey ------------------------------------------------------

  function wireHotkey() {
    document.addEventListener('keydown', (ev) => {
      // Ctrl+K (Linux/Win) or Cmd+K (Mac). Skip if a modifier-K is
      // happening inside an editable field for some app-specific
      // shortcut (Slack-style); for us the hotkey wins.
      const isK = ev.key === 'k' || ev.key === 'K';
      if (!isK) return;
      if (!(ev.ctrlKey || ev.metaKey)) return;
      // Don't grab Ctrl+K inside contenteditable specifically, but
      // textarea / input is fine — that's where you'd most want it.
      ev.preventDefault();
      toggle();
    });
  }

  // ---- Bootstrap ----------------------------------------------------------

  function init() {
    ensureTriggerButton();
    wireHotkey();
    // Pre-create the modal so it's ready to open instantly. (Skips
    // first-open jank.)
    ensureModal();
    // When the book filter changes, recompute the per-type counts off
    // the cached index (without re-querying the DB) and refresh the
    // chip strip + currently-rendered results.
    document.addEventListener('book-filter-changed', () => {
      typeCounts.clear();
      for (const e of entries) {
        if (window.BookFilter && !window.BookFilter.allowsEntry(e)) continue;
        typeCounts.set(e.type, (typeCounts.get(e.type) || 0) + 1);
      }
      renderChips();
      if (modalEl && modalEl.style.display !== 'none' && inputEl) {
        render(inputEl.value.trim());
      }
    });
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Escape for use inside a CSS attribute selector value (between
  // the quotes in `[attr="..."]`). Backslash-escape the actual
  // special chars; this is narrower than CSS.escape() because we
  // only need attribute-value safety, not selector-token safety.
  function cssAttrEscape(s) {
    return String(s).replace(/(["\\])/g, '\\$1');
  }

  // Set the search query and re-render. Used by see_also cross-links
  // in rule detail panels — clicking a related-entry link opens the
  // modal (if not already open) and jumps the search to that name.
  function search(query) {
    open();
    if (inputEl) {
      inputEl.value = String(query || '');
      selectedIdx = 0;
      render(inputEl.value.trim());
    }
  }

  // Delegated click handler for see_also cross-links inside the
  // rule detail panel. Each link carries data-lookup-search="<name>";
  // clicking re-runs the search with that as the query.
  document.addEventListener('click', ev => {
    const link = ev.target.closest?.('[data-lookup-search]');
    if (!link) return;
    ev.preventDefault();
    search(link.getAttribute('data-lookup-search'));
  });

  // Render a single see-also pill (clickable button). Used by
  // renderRuleExtra and renderFeatExtra and exposed below for per-
  // picker info panels that want the same UX.
  // `id` (optional): the entry this pill was resolved to at render time, for a
  // link a bare name cannot address (a deity's own-name link to its stat
  // block). The click handlers open it by id; without it they resolve by name.
  // Called as an Array.map callback (`names.map(renderSeeAlsoPill)`), the
  // second argument is the array INDEX, and stamping it sent every pill of a
  // row to entry #0, #1, #2... (2026-11-12 to 11-13). A third argument that is
  // an array means exactly that call shape, so the index is dropped and the
  // pill resolves by name like an unstamped one.
  function renderSeeAlsoPill(name, id, mapArray) {
    if (Array.isArray(mapArray)) id = null;
    const idAttr = id != null ? `data-see-also-id="${escapeHtml(String(id))}" ` : '';
    return `<button type="button" class="lookup-see-also-pill" ` +
      `data-see-also-name="${escapeHtml(String(name))}" ` + idAttr +
      `aria-expanded="false">` +
      `<span class="lookup-see-also-caret">▸</span> ` +
      `${escapeHtml(String(name))}</button>`;
  }

  // Open a see-also pill's target: by its resolved id when it carries one.
  function renderPillExpansion(pill, name) {
    const raw = pill.getAttribute('data-see-also-id');
    if (raw != null && raw !== '') {
      const id = /^\d+$/.test(raw) ? Number(raw) : raw;
      return renderNestedExpansionById(id, name);
    }
    return renderNestedExpansion(name);
  }

  // A deity's `see_also` (about 240 links across seven books; none was shown
  // before 2026-11-12, because deity had no type-specific renderer). A link
  // naming the god ITSELF is its game-statistics npc, so it goes in its own
  // "Statistics" row, resolved past the deity to an npc, same book first. Any
  // other god's name opens that god's deity entry; everything else (pantheon
  // tables, items, PrCs) keeps the ordinary type priority.
  function renderDeityExtra(d, opts) {
    if (opts && opts.nested) return '';
    // De-duplicated case-insensitively: two F&P gods list their mount twice
    // (Torm, Uthgar), a consolidation leftover filed in the DB project's TODO.
    const seen = new Set();
    const names = (Array.isArray(d.see_also) ? d.see_also : []).filter(n => {
      if (typeof n !== 'string' || !n.trim()) return false;
      const k = n.trim().toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (!names.length) return '';
    const self = String(d.name || '').trim().toLowerCase();
    const stats = [], others = [];
    for (const n of names) {
      const own = n.trim().toLowerCase() === self;
      const hit = resolveSeeAlsoEntry(n, {
        id: d.id, source: d.source,
        preferTypes: own ? ['npc'] : ['deity', 'npc'],
      });
      if (own && hit && hit.type === 'npc') stats.push(renderSeeAlsoPill(n, hit.id));
      else others.push(renderSeeAlsoPill(n, hit ? hit.id : null));
    }
    const row = (label, pills) => pills.length
      ? `<div class="lookup-rule-see-also"><b>${escapeHtml(label)}:</b> ${pills.join(' ')}` +
        `<div class="lookup-see-also-expansions"></div></div>`
      : '';
    return row('Statistics', stats) + row('See also', others);
  }

  // The `see_also` of every type without its own renderer for it (rule and
  // deity have one). Until 2026-11-13 the lookup showed see_also for those two
  // only, so ~5,700 links on 25 other types never appeared (templates showed
  // theirs as unclickable text in the catch-all), among them feat
  // *Tashalatora*'s link to the Tashalatora monastery and npc *Volodni*'s to
  // the Volodni race.
  //
  // Resolution: never the entry itself; then the SAME BOOK; then the entry's
  // own type; then the rule-oriented SEE_ALSO_TYPE_PRIORITY. Measured over the
  // 350 of these links whose name matches more than one type: the type order
  // alone sent a spell's "Gust of Wind" and "Alarm" to Stronghold Builder's
  // rules and FRCS Chessenta's "Mulhorand" to an Unapproachable East rule; own
  // type alone sent Frostburn Ice Rift's "Hypothermia" to a Spell Compendium
  // spell instead of Frostburn's own cold rule. Same book first, own type
  // second gets all of those. For creatures and npcs a god's name means the
  // god: the deity page comes first, and it links on to its stat-block npc.
  function seeAlsoPreferTypes(type) {
    if (type === 'creature' || type === 'npc') return ['deity', 'npc', 'creature'];
    return [type];
  }
  function renderEntrySeeAlso(d, type) {
    const seen = new Set();
    const names = (Array.isArray(d.see_also) ? d.see_also : []).filter(n => {
      if (typeof n !== 'string' || !n.trim()) return false;
      const k = n.trim().toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (!names.length) return '';
    const own = seeAlsoPreferTypes(type);
    const items = names.map(n => {
      const prefer = [...new Set([...seeAlsoCueTypes(d, n), ...own])];
      const hit = resolveSeeAlsoEntry(n,
        { id: d.id, source: d.source, preferTypes: prefer, bookFirst: true });
      return { name: n, id: hit ? hit.id : null };
    });
    return `<div class="lookup-detail-extra">` + renderSeeAlsoRow('See also', items) + `</div>`;
  }

  // The other entries the results list folded into this one: same dedupe key
  // (dedupeKeyOf, so the row and the list can never disagree about what was
  // collapsed), minus this entry, minus books the book filter hides. Newest
  // printing first, as the dedupe prefers. [] when the index has no such entry.
  function otherPrintings(id) {
    if (!entries.length && DB.isLoaded()) buildIndex();
    const self = entriesById.get(id);
    if (!self) return [];
    const pub = (e) => bookDateMap.get(e.source) || '';
    return (printingGroups.get(dedupeKeyOf(self)) || [])
      .filter(e => e.id !== id)
      .filter(e => !(window.BookFilter && !window.BookFilter.allowsEntry(e)))
      .sort((a, b) => pub(b).localeCompare(pub(a)) || a.id - b.id);
  }

  // "Same name in other books" (Ryan's ruling, 2026-11-22, the "other
  // printings" row): the lookup shows one row per name, so before this an
  // entry the dedupe folded away could not be reached at all - not the
  // Player's Handbook printing of a reprinted spell, and not Stormwrack's Sink,
  // which is a DIFFERENT spell from Spell Compendium's. Some groups hold
  // different spells sharing a name (also MH's Righteous Fury, Complete
  // Arcane's Dancing Blade, ELH's Pestilence, Draconomicon's Dragon Breath and
  // Burning Blood, Lords of Madness's Darkbolt), so the heading asserts no
  // identity: not "printings", which reads as one spell printed twice, and each
  // pill names its BOOK. Each pill is stamped with its entry id: resolving the
  // shared name would open the entry already shown (the 2026-11-13 see_also
  // lesson).
  function renderOtherPrintingsRow(d) {
    if (!d || d.id == null) return '';
    const others = otherPrintings(d.id);
    if (!others.length) return '';
    const items = others.map(e => ({ name: e.source || '(unknown book)', id: e.id }));
    return `<div class="lookup-detail-extra lookup-other-printings">` +
      renderSeeAlsoRow('Same name in other books', items) + `</div>`;
  }

  // Render a complete see-also row: label + space-separated pills +
  // empty expansion container. Use as a one-liner from any picker
  // info panel that wants pill behavior. The wrapping div carries
  // .lookup-rule-see-also so the existing click handler's
  // closest('.lookup-rule-see-also').querySelector(
  // '.lookup-see-also-expansions') chain works.
  //
  // `names`: strings, or {name, id} when the caller already knows the entry.
  // A string is resolved HERE with `ctx` (resolveSeeAlsoEntry's context) and
  // the pill stamped with the result, so the click opens what was meant.
  // ⚠ Never `names.map(renderSeeAlsoPill)`: map passes the array INDEX as the
  // pill's id, and from 2026-11-12 (when the id parameter was added) to
  // 2026-11-13 every pill in this row opened entry #0, #1, #2... ("Great
  // Cleave" under Required by opened a 3.5 Accessory Update rule).
  function renderSeeAlsoRow(label, names, ctx) {
    if (!Array.isArray(names) || !names.length) return '';
    const pills = names.map(n => {
      if (n && typeof n === 'object') return renderSeeAlsoPill(n.name, n.id);
      const hit = resolveSeeAlsoEntry(n, ctx);
      return renderSeeAlsoPill(n, hit ? hit.id : null);
    }).join(' ');
    return `<div class="lookup-rule-see-also">` +
      `<b>${escapeHtml(label)}:</b> ${pills}` +
      `<div class="lookup-see-also-expansions"></div>` +
      `</div>`;
  }

  // Query DB for entries that share a group value (e.g. all maneuvers
  // of the same discipline, all mysteries of the same path) and
  // render them as a see-also pill row. Excludes the current entry
  // and caps at `limit` entries to keep the panel scannable.
  //
  // For chain-picker types (maneuver / power / mystery / invocation)
  // where a category field (discipline / path / grade) groups related
  // entries — clicking any sibling pill expands its detail inline.
  function renderSiblingsRow(label, type, groupField, groupValue,
                              currentName, limit) {
    if (!groupValue || !DB.isLoaded()) return '';
    const cap = limit || 30;
    // Within one name, the current printing first (3.5, then newest), as the
    // pickers order it; the dedupe below keeps that first row.
    const rows = DB.query(
      "SELECT e.id, e.name FROM entry e LEFT JOIN book b ON b.name = e.source " +
      "WHERE e.type = ? " +
      "  AND json_extract(e.data, '$.' || ?) = ? " +
      "  AND e.name != ? " +
      "ORDER BY e.name, CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
      "         b.publication_date DESC, e.id LIMIT ?",
      [type, groupField, String(groupValue), currentName || '', cap]
    );
    if (!rows || !rows.length) return '';
    // The query already knows each sibling's id; carry it. Resolving the name
    // again found other types first (the power "Probe Thoughts" opened the
    // Complete Divine SPELL; 60 such names across these four picker types).
    const seen = new Set();
    const items = rows.filter(r => !seen.has(r.name) && seen.add(r.name))
      .map(r => ({ name: r.name, id: r.id }));
    return renderSeeAlsoRow(label, items);
  }

  // Wire the pill-click handler onto an arbitrary container element
  // (e.g. a picker's info panel root). Idempotent — adds at most one
  // listener per element via a dataset flag. After this call, any
  // [data-see-also-name] pill inside the container will toggle its
  // own inline-expanded view in the nearest .lookup-see-also-expansions
  // sibling. This is exactly the modal's behavior, just bound to a
  // different container so picker panels reuse it.
  function wireSeeAlsoPills(containerEl) {
    if (!containerEl || containerEl.dataset.seeAlsoWired === '1') return;
    containerEl.dataset.seeAlsoWired = '1';
    containerEl.addEventListener('click', (ev) => {
      const tgt = ev.target instanceof Element ? ev.target : null;
      const pill = tgt?.closest('[data-see-also-name]');
      if (!pill) return;
      ev.preventDefault();
      ev.stopPropagation();
      const name = pill.getAttribute('data-see-also-name');
      const expansions = pill
        .closest('.lookup-rule-see-also')
        ?.querySelector('.lookup-see-also-expansions');
      if (!expansions) return;
      const existing = expansions.querySelector(
        `[data-nested-name="${cssAttrEscape(name)}"]`
      );
      if (existing) {
        existing.remove();
        pill.setAttribute('aria-expanded', 'false');
        const caret = pill.querySelector('.lookup-see-also-caret');
        if (caret) caret.textContent = '▸';
      } else {
        expansions.insertAdjacentHTML(
          'beforeend', renderPillExpansion(pill, name)
        );
        pill.setAttribute('aria-expanded', 'true');
        const caret = pill.querySelector('.lookup-see-also-caret');
        if (caret) caret.textContent = '▾';
      }
    });
  }

  // Expose minimal API for per-picker integration (Phase 4 errata
  // badge + deep-linking + rich see-also rendering).
  //
  // search() added 2026-05-24 for rule see_also cross-link rendering.
  // The renderSeeAlso* / wireSeeAlsoPills / renderPrereqWithPills /
  // findFeatsRequiring helpers (also 2026-05-24) let picker info
  // panels reuse the same UX without duplicating code — feat-picker,
  // class-picker, spell-picker etc. can render see-also pill rows
  // and the panel-level wirePills call delegates the click to the
  // existing nested-expansion logic.
  window.Lookup = {
    open, close, toggle, search,
    // A creature's inherited rules (DB rule_links), and the creature-ability
    // rows the "Creature ability" chip searches; exported for the suites.
    renderInheritedRules,
    creatureAbilityRows: () => { if (!entries.length) buildIndex();
      return entries.filter(e => e.type === 'creature_ability'); },
    renderCreatureAbilityDetail,
    // Headless ranking seam for the usability harness (returns the full
    // score-sorted entry list for a raw query; no DOM). See rankResults.
    rankResults,
    // The hint line's npc chip, as a pure query transform (for the suite).
    toggleNpcToken,
    // "Are these two same-named creatures the same creature?" (CR span + Hit
    // Dice count). Used by companion.js; see creatureVariant.
    creatureIdentity,
    renderSeeAlsoPill,
    renderSeeAlsoRow,
    renderSiblingsRow,
    renderUnshownFields,
    formatBonuses,
    // An entry's whole panel, as this modal draws it, for a sheet surface
    // elsewhere (the Skills tab's ⓘ). `null` when the id does not resolve.
    renderEntryRules: (id, type) => {
      const d = fetchDetail(id);
      return d ? renderDetailHtml(d, type || d.entry_type, { embedded: true }) : null;
    },
    renderPrereqWithPills,
    renderRequirementsWithPills,
    renderEntryRequirements,
    formatSLAs,
    findFeatsRequiring,
    wireSeeAlsoPills,
    renderNestedExpansion,
    // A deity's see_also rows (Statistics + See also), for the deity picker's
    // info panel and for tests; resolveSeeAlsoEntry with its optional context.
    renderDeityExtra,
    renderRegionExtra,
    // A UA bloodline's per-tier traits as the book's level x tier table.
    bloodlineTable,
    // A mantle's panel, and which of its deities a later book granted (the
    // mantle picker marks those too, so it reads the same parser).
    renderMantleExtra,
    mantleDeityGrants,
    resolveMantlePower,
    // For tests/test_pickers.js: the detail row exactly as the modal builds it,
    // and why a shipped field is kept off the panel (null when it is not).
    fetchDetail,
    // The class-table header labels (a copy), so the suite can require one for
    // every column key the DB ships; see CLASS_TABLE_COL_LABELS.
    classTableColLabels: () => Object.assign({}, CLASS_TABLE_COL_LABELS),
    // The printings the results list folded into entry `id` (see
    // renderOtherPrintingsRow), as {id, source}, for tests.
    otherPrintings: (id) => otherPrintings(id).map(e => ({ id: e.id, source: e.source })),
    hiddenFieldReason: (type, field) =>
      HIDDEN_FIELDS.get(field) || (HIDDEN_FIELDS_BY_TYPE[type] && HIDDEN_FIELDS_BY_TYPE[type].get(field)) || null,
    hiddenFieldLists: () => ({ all: [...HIDDEN_FIELDS.keys()],
      byType: Object.fromEntries(Object.entries(HIDDEN_FIELDS_BY_TYPE).map(([t, m]) => [t, [...m.keys()]])) }),
    resolveSeeAlsoEntry,
    // The full detail panel and the generic see_also row, for tests.
    renderDetailHtml,
    renderEntrySeeAlso,
    bookFamily,
    // The "As X, except…" base-entry reference, exposed so a picker's info
    // panel can offer the same inline base text the lookup does — the whole
    // point of the feature is that nothing in a picker is a page-turn away.
    resolveBaseReference,
    renderBaseReference,
    resolveBaseChain,
    // Exported so the either/or case can be tested directly — its correct
    // behaviour is "resolve to nothing", which is indistinguishable from a
    // parse failure unless you can ask this question separately.
    resolveAlternativeBases,
    // Stat-block fields a delta entry inherits from the chain it references,
    // for a picker that renders its own meta strip.
    inheritedStatBlock,
    renderInheritedMeta,
  };

  // Init when the DOM is ready and the DB module exists. We don't
  // need DB.ready to fire — the modal shell works without data; the
  // search just shows "loading" until DB.ready resolves.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
