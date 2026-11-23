// mystery-picker.js — Shadowcaster mystery picker. Wires into the
// Spells > Shadowcasting sub-tab (built by shadowcaster.js).
//
// Two integrations per shadowcaster panel:
//   (1) Event-delegated autocomplete on each .sh-myst-name textarea —
//       typing an exact-match mystery name fills in the description
//       below the name.
//   (2) A per-panel picker bar (path + progression filter + mystery
//       autocomplete + add button) injected above the four group
//       sections. The add button inserts a new mystery row into the
//       group matching the mystery's progression
//       (Fundamental → fund, Apprentice → app, Initiate → init,
//        Master → mast) and fills in its textarea.

(function () {
  if (!window.DB) {
    console.warn('[mystery-picker] DB module not loaded');
    return;
  }

  const mysteryIndex = new Map();
  let datalistCounter = 0;
  let paths = [];

  // Map from progression label → shadowcaster group key.
  const PROG_TO_GROUP = {
    'Fundamental': 'fund',
    'Apprentice':  'app',
    'Initiate':    'init',
    'Master':      'mast',
  };

  function rebuildIndex() {
    const rows = DB.query(
      "SELECT id AS mystery_id, name, source, version, "
      + "json_extract(data, '$.path')                 AS path, "
      + "json_extract(data, '$.mystery_level')        AS mystery_level, "
      + "json_extract(data, '$.level_in_progression') AS progression, "
      + "json_extract(data, '$.type')                 AS type, "
      + "json_extract(data, '$.school')               AS school, "
      + "json_extract(data, '$.subschool')            AS subschool, "
      + "json_extract(data, '$.descriptor')           AS descriptor, "
      + "json_extract(data, '$.components')           AS components, "
      + "json_extract(data, '$.casting_time')         AS casting_time, "
      + "json_extract(data, '$.range')                AS range, "
      + "json_extract(data, '$.target')               AS target, "
      + "json_extract(data, '$.area')                 AS area, "
      + "json_extract(data, '$.effect')               AS effect, "
      + "json_extract(data, '$.duration')             AS duration, "
      + "json_extract(data, '$.saving_throw')         AS saving_throw, "
      + "json_extract(data, '$.spell_resistance')     AS spell_resistance, "
      + "json_extract(data, '$.inherited_fields')     AS inherited_fields, "
      + "json_extract(data, '$.tables')               AS tables_json, "
      + "json_extract(data, '$.description')          AS description "
      + "FROM entry WHERE type = 'mystery' "
      + "ORDER BY name COLLATE NOCASE, "
      + "CASE version WHEN '3.5' THEN 0 ELSE 1 END"
    );
    mysteryIndex.clear();
    const pathSet = new Set();
    for (const r of rows) {
      if (window.BookFilter && !window.BookFilter.allowsEntry({...r, type: 'mystery'})) continue;
      const key = (r.name || '').toLowerCase();
      if (mysteryIndex.has(key)) continue;
      mysteryIndex.set(key, r);
      if (r.path) pathSet.add(r.path);
    }
    paths = [...pathSet].sort();
    console.log(`[mystery-picker] indexed ${mysteryIndex.size} mysteries ` +
      `across ${paths.length} paths`);
    // Rows decide chip-vs-textarea off this index, and it can arrive AFTER a
    // character has loaded — so tell them to re-decide (vestige pattern).
    document.dispatchEvent(new CustomEvent('mystery-index-ready'));
  }

  function init() {
    rebuildIndex();

    buildSharedDatalist();
    syncTextareaAttributes();
    observePanels();

    document.addEventListener('book-filter-changed', () => {
      rebuildIndex();
      const dl = document.getElementById('mystery-picker-all');
      if (dl) {
        dl.innerHTML = '';
        for (const m of mysteryIndex.values()) {
          const opt = document.createElement('option');
          opt.value = m.name;
          dl.appendChild(opt);
        }
      }
    });
  }

  // ---------- Per-textarea autocomplete (uses sh-myst-name) ----------------

  function buildSharedDatalist() {
    let dl = document.getElementById('mystery-picker-all');
    if (dl) return;
    dl = document.createElement('datalist');
    dl.id = 'mystery-picker-all';
    for (const m of mysteryIndex.values()) {
      const opt = document.createElement('option');
      opt.value = m.name;
      // No opt.label — Firefox renders it as visible suggestion text.
      dl.appendChild(opt);
    }
    document.body.appendChild(dl);
  }

  function syncTextareaAttributes() {
    for (const ta of document.querySelectorAll('.sh-myst-name')) {
      if (ta.getAttribute('list') !== 'mystery-picker-all') {
        ta.setAttribute('list', 'mystery-picker-all');
        ta.setAttribute('autocomplete', 'off');
      }
    }
  }

  // A typed or picked name no longer copies the description into the row:
  // the row collapses to a read-only name chip whose ⓘ renders the rules
  // from the DB at click time, the way a Known-spell row does (report
  // rmvtqiluq-430i). shadowcaster.js owns the row; it asks this module
  // whether a name is a known mystery via window.MysteryPicker.

  // The printed level when the book prints one as a number. Fundamentals
  // store their progression name here, and their DC ignores level anyway
  // ("The save DC of any fundamental is equal to 10 + your Cha modifier",
  // ToM p.112), so they answer null and keep the row's level-0 default.
  function printedLevel(m) {
    const n = m && m.mystery_level;
    return Number.isInteger(n) ? n : null;
  }

  // The head line the picker used to write as a row's second line. Kept
  // verbatim (including its old `LFundamental` quirk for fundamentals) so a
  // saved row can be recognised as an auto-fill rather than player notes.
  function legacyHeadLine(m) {
    return [m.path, m.progression, `L${m.mystery_level ?? '?'}`]
      .filter(Boolean).join(' · ');
  }

  // Everything the ⓘ panel and the picker's own info line show for one
  // mystery. One builder, two callers (this picker's info line and the
  // Shadowcasting row's ⓘ), laid out the way the spell picker lays out a
  // spell (report rmwpxxksp-4415, flag fmwpypvnj-5rvx): the stat block in
  // one strip, the FULL rules text under it, then the base spell a delta
  // mystery points at, then any tables. The path siblings close it.
  function buildInfoHtml(m) {
    let html = renderInfo(m);
    // "This mystery functions like the spell summon monster I, except…" —
    // 20 of the shadowcaster mysteries are deltas of a PHB spell (and
    // Greater Flesh Fails of its own lesser mystery). Offered inline. The
    // stat-block fields the pipeline inherited are already in the strip,
    // marked; renderInheritedMeta is not called because it would print
    // them a second time.
    if (window.Lookup && Lookup.renderBaseReference) {
      const baseRef = Lookup.renderBaseReference({
        id: m.mystery_id, name: m.name, source: m.source,
        description: m.description, range: m.range, area: m.area,
        target: m.target, effect: m.effect, duration: m.duration,
        saving_throw: m.saving_throw, spell_resistance: m.spell_resistance,
      }, 'mystery');
      if (baseRef) html += baseRef;
    }
    // Structured tables (two mysteries carry them).
    if (m.tables_json && window.RichText) {
      try {
        const t = RichText.renderTables(JSON.parse(m.tables_json));
        if (t) html += `<div style="margin-top:0.4rem">${t}</div>`;
      } catch (e) { /* malformed tables JSON: skip */ }
    }
    // Other mysteries in the same path — clickable pills.
    // Shadowcaster paths typically have ~10 mysteries each across
    // Fundamental/Apprentice/Initiate/Master tiers; useful to see
    // siblings at a glance.
    if (window.Lookup && Lookup.renderSiblingsRow && m.path) {
      html += Lookup.renderSiblingsRow(
        `Other ${m.path} mysteries`,
        'mystery', 'path', m.path, m.name
      );
    }
    return html;
  }

  const lookupMystery = (name) =>
    mysteryIndex.get(String(name || '').trim().toLowerCase()) || null;

  // Public surface for shadowcaster.js's rows.
  window.MysteryPicker = {
    lookup: lookupMystery,
    printedLevel,
    legacyHeadLine,
    entryIdFor: (name) => lookupMystery(name)?.mystery_id ?? null,
    renderInfoHtml: (name) => {
      const m = lookupMystery(name);
      return m ? buildInfoHtml(m) : '';
    },
  };

  // ---------- Per-panel picker bar -----------------------------------------

  function observePanels() {
    const ob = new MutationObserver(() => {
      sweepPanels();
      syncTextareaAttributes();
    });
    ob.observe(document.body, { childList: true, subtree: true });
    sweepPanels();
  }

  function sweepPanels() {
    const panels = document.querySelectorAll(
      '#spells-content [data-caster-type="shadowcaster"]'
    );
    for (const panel of panels) {
      if (panel.querySelector('.mystery-picker')) continue;
      injectPicker(panel);
    }
  }

  function injectPicker(panel) {
    // The mystery groups (`.sh-group[data-group="fund"]`, …) are nested
    // inside a `.shadowcaster-2col` grid, NOT direct children of the panel —
    // so inject the picker bar before that grid (or before the first group's
    // actual parent) so it sits above the groups. (Inserting at the PANEL
    // level relative to firstGroup threw NotFoundError because firstGroup
    // isn't a child of the panel — the bar silently never appeared; the
    // MutationObserver swallowed the error.)
    const firstGroup = panel.querySelector('.sh-group');
    if (!firstGroup) return;
    const anchor = panel.querySelector('.shadowcaster-2col') || firstGroup;
    const anchorParent = anchor.parentElement;
    if (!anchorParent) return;

    const dlId = `mystery-picker-options-${++datalistCounter}`;
    const pathOptions = paths
      .map(p => `<option value="${escapeAttr(p)}">${escapeHtml(p)}</option>`)
      .join('');

    const wrap = document.createElement('div');
    wrap.className = 'mystery-picker';
    wrap.style.cssText =
      'padding:0.5rem; margin-bottom:0.5rem; ' +
      'background:rgba(var(--overlay-rgb), 0.04); border-left:3px solid #6a8a6a; ' +
      'border-radius:3px;';
    wrap.innerHTML = `
      <div style="display:flex;gap:0.4rem;align-items:flex-end;flex-wrap:wrap">
        <div class="field" style="flex:1 1 10rem;min-width:8rem">
          <label>Path</label>
          <select class="myp-path">
            <option value="">(any)</option>
            ${pathOptions}
          </select>
        </div>
        <div class="field" style="flex:1 1 8rem;min-width:7rem">
          <label>Progression</label>
          <select class="myp-prog">
            <option value="">(any)</option>
            <option value="Fundamental">Fundamental</option>
            <option value="Apprentice">Apprentice (1-3)</option>
            <option value="Initiate">Initiate (4-6)</option>
            <option value="Master">Master (7-9)</option>
          </select>
        </div>
        <div class="field" style="flex:1 1 11rem;min-width:9rem">
          <label>Tags</label>
          <div class="myp-tag-host"></div>
        </div>
        <div class="field" style="flex:2 1 14rem;min-width:12rem">
          <label>Mystery</label>
          <input type="text" class="myp-mystery" list="${dlId}"
                 placeholder="(filter then pick)" autocomplete="off">
          <datalist id="${dlId}"></datalist>
        </div>
        <button type="button" class="btn-add myp-add"
                title="Add a mystery row to the matching group">
          + Add
        </button>
      </div>
      <div class="myp-info"
           style="display:none;font-size:0.85em;color:var(--gray-ccc);margin-top:0.4rem">
      </div>
    `;
    anchorParent.insertBefore(wrap, anchor);
    wirePicker(panel, wrap, dlId);
  }

  function wirePicker(panel, picker, dlId) {
    const pathSel  = picker.querySelector('.myp-path');
    const progSel  = picker.querySelector('.myp-prog');
    const mysIn    = picker.querySelector('.myp-mystery');
    const info     = picker.querySelector('.myp-info');
    const addBtn   = picker.querySelector('.myp-add');
    const datalist = picker.querySelector(`#${dlId}`);
    const tagHost  = picker.querySelector('.myp-tag-host');

    // Shared tag-filter (chip widget + per-type index + contextual counts).
    const tags = (window.PickerTagFilter)
      ? PickerTagFilter.attach(tagHost, {
          type: 'mystery',
          placeholder: 'Filter by tag(s)…',
          onChange: () => refresh(),
        })
      : null;

    // Shared browsing-chip helper. Chip click: set value + show info
    // DIRECTLY without dispatching 'input' (which would narrow the
    // chip wall to the picked entry). Spell-picker behavior.
    const results = (typeof PickerResults !== 'undefined')
      ? PickerResults.attach(picker, {
          itemNoun: 'mystery',
          onPick: (name) => {
            mysIn.value = name;
            updateInfo();
            mysIn.focus();
          },
        })
      : null;

    function refresh() {
      const path = pathSel.value;
      const prog = progSel.value;
      const tagF = tags ? tags.buildFilter() : null;
      datalist.innerHTML = '';
      const names = [];
      // preTagIds = passing every filter EXCEPT tags, for contextual counts.
      const preTagIds = new Set();
      for (const m of mysteryIndex.values()) {
        if (path && m.path !== path) continue;
        if (prog && m.progression !== prog) continue;
        preTagIds.add(m.mystery_id);
        if (tagF && !tags.passes(tagF, m.mystery_id)) continue;
        const opt = document.createElement('option');
        opt.value = m.name;
        // No opt.label — Firefox renders it as visible suggestion text.
        datalist.appendChild(opt);
        names.push(m.name);
      }
      const n = names.length;
      mysIn.placeholder = n
        ? `${n} myster${n === 1 ? 'y' : 'ies'}`
        : '(no matches)';
      if (results) results.render(names, { typedFilter: mysIn.value.trim() });
      if (tags) tags.refreshCounts(preTagIds);
    }

    function updateInfo() {
      const m = mysteryIndex.get(mysIn.value.trim().toLowerCase());
      if (!m) { info.style.display = 'none'; info.innerHTML = ''; return; }
      info.style.display = 'block';
      info.innerHTML = buildInfoHtml(m);
      if (window.Lookup && Lookup.wireSeeAlsoPills) {
        Lookup.wireSeeAlsoPills(info);
      }
      if (window.ErrataBadge) ErrataBadge.attach(info, m.mystery_id);
    }

    function add() {
      const m = mysteryIndex.get(mysIn.value.trim().toLowerCase());
      if (!m) return;
      const groupKey = PROG_TO_GROUP[m.progression];
      if (!groupKey) return;
      // Every group starts with one blank row; fill that before adding
      // another, or each pick leaves an empty row sitting above it.
      const blankRow = [...panel.querySelectorAll(
        `.sh-mystery[data-group="${groupKey}"]`)]
        .find(r => !(r.querySelector('.sh-myst-name')?.value || '').trim());
      let last = blankRow || null;
      if (!last) {
        // Click the matching group's "+ Add Mystery" button so
        // shadowcaster.js wires up all the right per-row event handlers.
        const groupBtn = panel.querySelector(
          `.sh-add-mystery[data-group="${groupKey}"]`);
        if (!groupBtn) return;
        groupBtn.click();
        // Fill the just-added row (last .sh-mystery in the group).
        const rows = panel.querySelectorAll(
          `.sh-mystery[data-group="${groupKey}"]`);
        last = rows[rows.length - 1];
      }
      if (!last) return;
      const ta = last.querySelector('.sh-myst-name');
      if (!ta) return;
      // Name only: the row collapses to a chip and its ⓘ reads the rules
      // from the DB. `change` is what the row listens on — it sets the
      // printed level (report rmw5xaetn-5km6: every picked mystery used to
      // land at its tier's lowest level, so an L3 apprentice mystery showed
      // L1 and a DC two short) and collapses the row.
      ta.value = m.name;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new Event('change', { bubbles: true }));
    }

    pathSel.addEventListener('change', () => { refresh(); updateInfo(); });
    progSel.addEventListener('change', () => { refresh(); updateInfo(); });
    // Typing narrows the chip wall via substring filter.
    mysIn.addEventListener('input',    () => { updateInfo(); refresh(); });
    mysIn.addEventListener('change',   updateInfo);
    addBtn.addEventListener('click',   add);

    refresh();
  }

  // The stat block, as the spell picker builds a spell's: one labelled strip
  // in the book's order (Tome of Magic prints "Apprentice, Dark Terrain /
  // Level/School: 2nd/Evocation [Cold] / Range / Area / Duration / Saving
  // Throw / Spell Resistance"), then the WHOLE rules text. It used to cut the
  // text at 350 characters and print the stat values unlabelled, without
  // area, effect, subschool or descriptor — 43 of 78 mysteries run longer
  // than that cut, and Black Fire's Area never showed at all.
  function renderInfo(m) {
    const verBadge = (window.VersionBadge ? VersionBadge.html(m.version) : '');
    const srcSuffix = m.source
      ? ` <span style="opacity:.7; font-size:0.9em">— ${escapeHtml(m.source)}</span>` : '';
    const bits = [`<b>${escapeHtml(m.name)}</b>${verBadge}${srcSuffix}`];
    // A value the pipeline filled from the base spell ("functions like
    // project image, except…") is marked the way the lookup marks it, since
    // the book does not print it on this entry.
    let inherited = {};
    try {
      inherited = (typeof m.inherited_fields === 'string'
        ? JSON.parse(m.inherited_fields) : m.inherited_fields) || {};
    } catch (e) { inherited = {}; }
    const put = (label, key, val) => {
      if (val == null || val === '') return;
      const from = inherited[key];
      bits.push(from
        ? `<span class="lookup-meta-inherited" title="Inherited from ${escapeHtml(from)}">` +
          `<b>${label}:</b> ${escapeHtml(val)}</span>`
        : `<b>${label}:</b> ${escapeHtml(val)}`);
    };
    put('Path', 'path', m.path);
    put('Progression', 'level_in_progression', m.progression);
    const lvl = printedLevel(m);
    if (lvl != null) bits.push(`<b>Level:</b> ${lvl}`);
    if (m.school) {
      let school = escapeHtml(m.school);
      if (m.subschool) school += ` (${escapeHtml(m.subschool)})`;
      if (m.descriptor) school += ` [${escapeHtml(m.descriptor)}]`;
      bits.push(`<b>School:</b> ${school}`);
    }
    put('Components', 'components', m.components);
    put('Cast', 'casting_time', m.casting_time);
    put('Range', 'range', m.range);
    put('Target', 'target', m.target);
    put('Effect', 'effect', m.effect);
    put('Area', 'area', m.area);
    put('Duration', 'duration', m.duration);
    put('Save', 'saving_throw', m.saving_throw);
    put('SR', 'spell_resistance', m.spell_resistance);
    let html = bits.join(' &nbsp;·&nbsp; ');
    if (m.description) html += descriptionHtml(m.description);
    return html;
  }

  // Full rules text, paragraphs kept. Never collapsed: a toggle that hides
  // the second half reads as the truncation this replaced.
  function descriptionHtml(text) {
    const body = (window.RichText && RichText.formatFeatureText)
      ? RichText.formatFeatureText(text, { collapseAt: Infinity })
      : escapeHtml(text).replace(/\n/g, '<br>');
    return `<div class="sp-info-desc" style="margin-top:0.4rem;line-height:1.4">${body}</div>`;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function escapeAttr(s) { return escapeHtml(s); }

  DB.ready.then((db) => { if (db) init(); });
})();
