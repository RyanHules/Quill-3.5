// special-ability-picker.js — Picker for the Feats & Abilities tab's
// "Special Abilities" list. Three kinds:
//
//   Skill trick       Complete Scoundrel + a handful from other splats
//                     (the original scope, 2026-05-17).
//   Creature ability  every named ability in a creature's or npc's
//                     `special_abilities` (report rmwvb6vkn-hs0e, 2026-11-26).
//   Class feature     every entry in a class's or prestige class's
//                     `class_features` (same report).
//
// One NAME has many printings (Improved Grab on 100+ creatures, Evasion on 19
// classes, each worded for its own creature or class). Ryan's ruling: the
// player picks the printing, and THAT printing's text is added, labelled
// with where it comes from. So a name resolves to a group, and a second list
// (Printing) picks the member. Same model as the lookup's ability search.
//
// The row text uses the Special Abilities idioms feats.js's ⓘ resolves:
//   [Kraken] Improved Grab (Ex)                 a creature's ability
//   [Rogue, class feature] Evasion (Ex)         a class's feature
//   Acrobatic Backstab                          a skill trick
// and that is ALL the row holds (report rmx3ypa7x-j3zs, 2026-12-01): the row
// is read-only, and carries a PIN to the printing picked ({kind, owner,
// ownerType, source, name}), which the ⓘ reads first. Until then the picker
// dumped the printing's text and "— <source>" into the row. A picked class
// feature is NOT written "[Rogue 3] Evasion": that is the form class-picker
// stamps on its OWN rows, and a level-up updates or removes every row starting
// "[Rogue ".
//
// ACFs and substitution levels are class-tied and live in class-variants.js.

(function () {
  if (!window.DB) {
    console.warn('[special-ability-picker] DB module not loaded');
    return;
  }

  const trickIndex = new Map();        // lower(name) → row
  let categories = [];                 // sorted distinct categories
  // Creature abilities and class features: key → { name, members: [...] },
  // built on first use (they read ~2,700 creatures and ~700 classes).
  let abilityIndex = null;
  let featureIndex = null;

  // Table headings in class_features, not abilities anyone adds to a list.
  const NOT_AN_ABILITY = new Set([
    'weapon and armor proficiency', 'weapon and armor proficiencies',
    'spells per day/spells known', 'spells per day', 'spells known',
    'spellcasting', 'spells', 'powers known', 'power points/day',
    'feats', 'class skills', 'skill points', 'hit die',
  ]);

  const KINDS = {
    trick:    { label: 'Skill Trick',      noun: 'skill trick',      placeholder: 'e.g. Acrobatic Backstab' },
    creature: { label: 'Creature Ability', noun: 'creature ability', placeholder: 'e.g. Improved Grab' },
    feature:  { label: 'Class Feature',    noun: 'class feature',    placeholder: 'e.g. Evasion' },
  };

  function rebuildIndex() {
    const rows = DB.query(
      "SELECT id AS trick_id, name, source, version, "
      + "json_extract(data, '$.category')      AS category, "
      + "json_extract(data, '$.prerequisites') AS prerequisites, "
      + "json_extract(data, '$.benefit')       AS benefit, "
      + "json_extract(data, '$.description')   AS description "
      + "FROM entry WHERE type = 'skill_trick' "
      + "ORDER BY name COLLATE NOCASE, "
      + "         CASE version WHEN '3.5' THEN 0 ELSE 1 END"
    );
    trickIndex.clear();
    const catSet = new Set();
    for (const r of rows) {
      if (window.BookFilter && !window.BookFilter.allowsEntry({...r, type: 'skill_trick'})) continue;
      const key = (r.name || '').toLowerCase();
      if (trickIndex.has(key)) continue;
      trickIndex.set(key, r);
      if (r.category) catSet.add(r.category);
    }
    categories = [...catSet].sort();
    abilityIndex = null;     // rebuilt on next use, under the current filter
    featureIndex = null;
    console.log(`[special-ability-picker] indexed ${trickIndex.size} ` +
      `skill tricks across ${categories.length} categories`);
  }

  // "Improved Grab (Ex)" and "improved grab" are one name.
  function nameKey(name) {
    return String(name || '').replace(/\((?:ex|su|sp|ps|psi)\)/ig, ' ')
      .replace(/\s+/g, ' ').trim().toLowerCase();
  }
  const allowed = (m) => !window.BookFilter || window.BookFilter.allowsEntry(
    { source: m.source, version: m.version, name: m.owner, type: m.ownerType });

  // name key → { name (the most printed spelling), members }
  function groupInto(index, spellings, key, name, member) {
    if (!index.has(key)) { index.set(key, { name, members: [] }); spellings.set(key, new Map()); }
    index.get(key).members.push(member);
    const s = spellings.get(key);
    s.set(name, (s.get(name) || 0) + 1);
  }
  function settleNames(index, spellings) {
    for (const [k, g] of index) {
      g.name = [...spellings.get(k).entries()].sort((a, b) => b[1] - a[1])[0][0];
      g.members.sort((a, b) => a.owner.localeCompare(b.owner)
        || String(a.source).localeCompare(String(b.source)) || (a.level || 0) - (b.level || 0));
    }
  }

  function buildAbilityIndex() {
    const index = new Map();
    const spellings = new Map();
    let rows = [];
    try {
      rows = DB.query(
        "SELECT name, type, source, version, json_extract(data, '$.special_abilities') AS sa " +
        "FROM entry WHERE type IN ('creature', 'npc') " +
        "AND json_extract(data, '$.special_abilities') IS NOT NULL");
    } catch (e) { rows = []; }
    for (const r of rows) {
      let list;
      try { list = JSON.parse(r.sa); } catch (e) { continue; }
      if (!Array.isArray(list)) continue;
      for (const a of list) {
        if (!a || typeof a !== 'object' || !a.name) continue;
        const m = { owner: r.name, ownerType: r.type, source: r.source, version: r.version,
                    aname: String(a.name), kind: a.kind || '', text: String(a.description || '') };
        if (!allowed(m)) continue;
        const k = nameKey(a.name);
        if (k) groupInto(index, spellings, k, String(a.name).replace(/\s*\((?:Ex|Su|Sp|Ps|Psi)\)\s*$/i, '').trim(), m);
      }
    }
    settleNames(index, spellings);
    return index;
  }

  function buildFeatureIndex() {
    const index = new Map();
    const spellings = new Map();
    let rows = [];
    try {
      rows = DB.query(
        "SELECT name, type, source, version, json_extract(data, '$.class_features') AS cf " +
        "FROM entry WHERE type IN ('class', 'prc') " +
        "AND json_extract(data, '$.class_features') IS NOT NULL");
    } catch (e) { rows = []; }
    for (const r of rows) {
      let list;
      try { list = JSON.parse(r.cf); } catch (e) { continue; }
      if (!Array.isArray(list)) continue;
      for (const f of list) {
        if (!f || typeof f !== 'object' || !f.name) continue;
        const k = nameKey(f.name);
        if (!k || NOT_AN_ABILITY.has(k)) continue;
        // raw_text is the verbatim printing where description is older
        // shorter prose (feats.js#renderClassFeatureRules reads it first too).
        const m = { owner: r.name, ownerType: r.type, source: r.source, version: r.version,
                    aname: String(f.name), kind: f.kind || '', level: f.level_acquired || null,
                    text: String(f.raw_text || f.description || '') };
        if (!allowed(m)) continue;
        groupInto(index, spellings, k, String(f.name).replace(/\s*\((?:Ex|Su|Sp|Ps|Psi)\)\s*$/i, '').trim(), m);
      }
    }
    settleNames(index, spellings);
    return index;
  }

  function groupsFor(kind) {
    if (kind === 'creature') { if (!abilityIndex) abilityIndex = buildAbilityIndex(); return abilityIndex; }
    if (kind === 'feature') { if (!featureIndex) featureIndex = buildFeatureIndex(); return featureIndex; }
    return null;
  }

  // The picker's Section <select>, from the list's current section headers.
  function fillSapSections() {
    const sel = document.getElementById('sap-section');
    if (sel && typeof Feats !== 'undefined' && Feats.fillSectionSelect) {
      Feats.fillSectionSelect(sel, 'special-abilities-container');
    }
  }

  function init() {
    rebuildIndex();
    document.addEventListener('feat-sections-changed', (e) => {
      if (!e.detail || e.detail.list === 'special-abilities-container') fillSapSections();
    });

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', injectUI);
    } else {
      injectUI();
    }

    document.addEventListener('book-filter-changed', () => {
      rebuildIndex();
      // Repopulate the category dropdown + datalist with the now-
      // narrower set. Re-injecting the whole UI is simpler than
      // surgically updating fields.
      const wrap = document.querySelector('.special-ability-picker');
      if (wrap) {
        wrap.remove();
        injectUI();
      }
    });
  }

  function injectUI() {
    if (document.querySelector('.special-ability-picker')) return;
    const addBtn = document.getElementById('btn-add-special-ability');
    if (!addBtn) {
      console.warn('[special-ability-picker] #btn-add-special-ability not found');
      return;
    }
    const wrap = document.createElement('div');
    wrap.className = 'special-ability-picker';
    wrap.style.cssText =
      'padding:0.5rem; margin-bottom:0.5rem; ' +
      'background:rgba(var(--overlay-rgb), 0.04); border-left:3px solid var(--steel); ' +
      'border-radius:3px;';

    const catOpts = categories
      .map(c => `<option value="${escapeAttr(c)}">${escapeHtml(c)}</option>`)
      .join('');
    const kindOpts = Object.entries(KINDS)
      .map(([k, v]) => `<option value="${k}">${escapeHtml(v.label)}</option>`).join('');

    wrap.innerHTML = `
      <div style="display:flex;gap:0.4rem;align-items:flex-end;flex-wrap:wrap">
        <div class="field" style="flex:0 1 9rem;min-width:8rem">
          <label>Kind</label>
          <select id="sap-lookup-kind">${kindOpts}</select>
        </div>
        <div class="field sap-category-field" style="flex:1 1 10rem;min-width:9rem">
          <label>Category</label>
          <select id="sap-lookup-category">
            <option value="">Any category</option>
            ${catOpts}
          </select>
        </div>
        <div class="field" style="flex:2 1 14rem;min-width:12rem">
          <label id="sap-lookup-label">Skill Trick</label>
          <input type="text" id="sap-lookup" list="sap-trick-options"
                 placeholder="e.g. Acrobatic Backstab" autocomplete="off">
          <datalist id="sap-trick-options"></datalist>
        </div>
        <div class="field sap-printing-field" style="flex:2 1 14rem;min-width:12rem;display:none">
          <label>Printing</label>
          <select id="sap-printing"></select>
        </div>
        <div class="field" style="flex:1 1 9rem;min-width:8rem">
          <label>Section</label>
          <select id="sap-section" title="Add into one of the list's named sections"></select>
        </div>
        <button type="button" id="sap-lookup-add" class="btn-add"
                style="height:2rem"
                title="Add to Special Abilities list">
          + Add to Specials
        </button>
      </div>
      <div id="sap-info"
           style="display:none;font-size:0.85em;color:var(--gray-ccc);margin-top:0.4rem">
      </div>
    `;
    addBtn.parentElement.insertBefore(wrap, addBtn);
    wirePicker(wrap);
  }

  function wirePicker(wrap) {
    const kindSel  = document.getElementById('sap-lookup-kind');
    const catSel   = document.getElementById('sap-lookup-category');
    const catField = wrap.querySelector('.sap-category-field');
    const nameIn   = document.getElementById('sap-lookup');
    const nameLbl  = document.getElementById('sap-lookup-label');
    const printSel = document.getElementById('sap-printing');
    const printFld = wrap.querySelector('.sap-printing-field');
    const info     = document.getElementById('sap-info');
    const addBtn   = document.getElementById('sap-lookup-add');
    const datalist = document.getElementById('sap-trick-options');

    // Shared browsing-chip helper. Chip click: set value + show info
    // DIRECTLY without dispatching 'input' (which would narrow the
    // chip wall to the picked entry). Spell-picker behavior.
    const results = (typeof PickerResults !== 'undefined' && wrap)
      ? PickerResults.attach(wrap, {
          itemNoun: 'skill trick',
          onPick: (name) => {
            nameIn.value = name;
            updateInfo();
            nameIn.focus();
          },
        })
      : null;

    const kind = () => kindSel.value || 'trick';
    // The group (creature ability / class feature) the typed name resolves to.
    const currentGroup = () => {
      const g = groupsFor(kind());
      return g ? g.get(nameKey(nameIn.value)) || null : null;
    };
    const currentMember = () => {
      const g = currentGroup();
      if (!g) return null;
      return g.members[parseInt(printSel.value, 10) || 0] || g.members[0] || null;
    };

    function refresh() {
      const k = kind();
      const spec = KINDS[k];
      // style.display, not `hidden`: .field's display:flex outranks [hidden].
      catField.style.display = k === 'trick' ? '' : 'none';
      nameLbl.textContent = spec.label;
      datalist.innerHTML = '';
      const names = [];
      if (k === 'trick') {
        const c = catSel.value;
        for (const r of trickIndex.values()) {
          if (c && r.category !== c) continue;
          names.push(r.name);
        }
      } else {
        for (const g of groupsFor(k).values()) names.push(g.name);
        names.sort((a, b) => a.localeCompare(b));
      }
      for (const n of names) {
        const opt = document.createElement('option');
        opt.value = n;
        // No opt.label — Firefox renders it as visible suggestion text.
        datalist.appendChild(opt);
      }
      const n = names.length;
      nameIn.placeholder = (k === 'trick' && catSel.value)
        ? `${n} ${catSel.value} skill trick${n === 1 ? '' : 's'}`
        : (k === 'trick' ? spec.placeholder : `${spec.placeholder} (${n} names)`);
      // The header names what this Kind lists (report rmx4cy3rx-i6du: it read
      // "skill tricks" for creature abilities and class features too).
      if (results) results.render(names, { typedFilter: nameIn.value.trim(), itemNoun: spec.noun });
    }

    // The Printing list for the typed name: one option per creature / class
    // that prints it, kept on the first option unless the player chose one.
    function refreshPrintings() {
      const g = currentGroup();
      printFld.style.display = g ? '' : 'none';
      if (!g) { printSel.innerHTML = ''; return; }
      const prev = printSel.dataset.forKey === nameKey(nameIn.value) ? printSel.value : '0';
      printSel.dataset.forKey = nameKey(nameIn.value);
      printSel.innerHTML = g.members.map((m, i) => {
        const lvl = m.level ? ` ${m.level}` : '';
        return `<option value="${i}">${escapeHtml(m.owner + lvl)} — ${escapeHtml(m.source || '?')}</option>`;
      }).join('');
      printSel.value = g.members[parseInt(prev, 10)] ? prev : '0';
    }

    function updateInfo() {
      if (kind() === 'trick') {
        printFld.style.display = 'none';
        const r = trickIndex.get(nameIn.value.trim().toLowerCase());
        if (!r) { info.style.display = 'none'; info.innerHTML = ''; return; }
        info.style.display = 'block';
        info.innerHTML = renderInfo(r);
        if (window.ErrataBadge) ErrataBadge.attach(info, r.trick_id);
        return;
      }
      refreshPrintings();
      const g = currentGroup();
      const m = currentMember();
      if (!g || !m) { info.style.display = 'none'; info.innerHTML = ''; return; }
      info.style.display = 'block';
      info.innerHTML = renderMemberInfo(g, m);
    }

    // Adds the NAME, pinned to the printing picked (report rmx3ypa7x-j3zs):
    // the ⓘ carries the text, and reads exactly this printing, so a name
    // shared with your race's own ability can't resolve to it (rmx3yln5y-n64).
    function addToSpecials() {
      const k = kind();
      let text, ref;
      if (k === 'trick') {
        const r = trickIndex.get(nameIn.value.trim().toLowerCase());
        if (!r) { flash('Pick a skill trick first.', '#a66'); return; }
        text = r.name;
        ref = { kind: 'trick', owner: null, ownerType: 'skill_trick',
                source: r.source || null, version: r.version || null, name: r.name };
      } else {
        const g = currentGroup();
        const m = currentMember();
        if (!g || !m) { flash(`Pick a ${KINDS[k].noun} first.`, '#a66'); return; }
        text = formatMember(k, g, m);
        ref = pinFor(k, g, m);
      }
      // De-dupe: the same printing again is a no-op; a different printing of
      // the same ability is a different row. A typed row (no pin) counts when
      // its first line is this row's text.
      const key = refKey(ref);
      const dup = Array.from(document.querySelectorAll(
        '#special-abilities-container .special-ability-entry')).some(t => {
        let r = null;
        try { r = t.dataset.ref ? JSON.parse(t.dataset.ref) : null; } catch (e) { r = null; }
        if (r) return refKey(r) === key;
        return (t.value || '').split('\n')[0].trim().toLowerCase() === text.toLowerCase();
      });
      if (dup) {
        flash(`"${text}" already in Special Abilities.`, '#aa8');
        return;
      }
      if (typeof Feats !== 'undefined' &&
          typeof Feats.addSpecialAbility === 'function') {
        const sectionSel = document.getElementById('sap-section');
        Feats.addSpecialAbility(text, null, { ref,
          section: sectionSel && sectionSel.value ? sectionSel.value : null });
        flash(`Added "${text}".`, '#7a9');
      } else {
        flash('Feats module unavailable.', '#a66');
      }
    }

    function flash(msg, color) {
      const note = document.createElement('div');
      note.style.cssText = `margin-top:0.3rem;color:${color};font-style:italic`;
      note.textContent = msg;
      info.appendChild(note);
      info.style.display = 'block';
      setTimeout(() => note.remove(), 3500);
    }

    // The Section list follows the Special Abilities list's headers (the
    // document listener is installed once, in init).
    fillSapSections();
    document.getElementById('sap-section').addEventListener('focus', fillSapSections);

    kindSel.addEventListener('change', () => {
      nameIn.value = '';
      printSel.dataset.forKey = '';
      refresh();
      updateInfo();
    });
    catSel .addEventListener('change', refresh);
    printSel.addEventListener('change', updateInfo);
    // Typed-name input refreshes BOTH the info panel and the chip wall.
    nameIn.addEventListener('input',  () => { updateInfo(); refresh(); });
    nameIn.addEventListener('change', updateInfo);
    addBtn .addEventListener('click',  addToSpecials);

    refresh();
  }

  // The Special Abilities row for one printing: its NAME only (see the file
  // header for the two bracket idioms and why a class feature carries no
  // level). The text and the book are the pin's job (pinFor), not the row's.
  function formatMember(kind, g, m) {
    const kindTag = m.kind ? ` (${m.kind})` : '';
    const owner = kind === 'feature' ? `${m.owner}, class feature` : m.owner;
    return `[${owner}] ${g.name}${kindTag}`;
  }

  // The pin a printing's row carries: name + source, never an entry id. `lead`
  // is the start of the printing's text, to tell apart an entry's same-named
  // abilities (105 creature abilities share a name with a sibling in their own
  // entry: Common Raggamoffyn prints Control Host five times, Canoloth two
  // Immunities).
  function pinFor(kind, g, m) {
    const lead = String(m.text || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 60);
    return {
      kind: kind === 'feature' ? 'feature' : 'creature',
      owner: m.owner, ownerType: m.ownerType,
      source: m.source || null, version: m.version || null,
      name: m.aname || g.name,
      level: kind === 'feature' ? (m.level || null) : undefined,
      lead: lead || undefined,
    };
  }
  function refKey(r) {
    return [r.kind, r.owner, r.source, nameKey(r.name)].map(x => String(x || '').toLowerCase()).join('|');
  }

  function renderInfo(r) {
    const bits = [];
    bits.push(`<b>${escapeHtml(r.name)}</b> ` +
      `<span style="opacity:.7">(${escapeHtml(r.source || '?')})</span>`);
    if (r.category)      bits.push(`<b>Category:</b> ${escapeHtml(r.category)}`);
    if (r.prerequisites) bits.push(`<b>Prereq:</b> ${escapeHtml(r.prerequisites)}`);
    let html = bits.join(' &nbsp;·&nbsp; ');
    if (r.benefit) {
      html += `<div class="sap-info-benefit" style="margin-top:0.4rem;` +
              `line-height:1.4"><b>Benefit:</b> ${escapeHtml(r.benefit)}</div>`;
    }
    if (r.description && r.description !== r.benefit) {
      html += `<div class="sap-info-desc" style="margin-top:0.3rem;` +
              `line-height:1.4;opacity:.85">${escapeHtml(r.description)}</div>`;
    }
    return html;
  }

  function renderMemberInfo(g, m) {
    const n = g.members.length;
    const whose = m.level ? `${m.owner} ${m.level}` : m.owner;
    let html = `<b>${escapeHtml(g.name)}</b>${m.kind ? ` (${escapeHtml(m.kind)})` : ''} ` +
      `<span style="opacity:.7">— ${escapeHtml(whose)}, ${escapeHtml(m.source || '?')}` +
      `${n > 1 ? ` · 1 of ${n} printings` : ''}</span>`;
    if (window.VersionBadge) html += VersionBadge.html(m.version);
    const body = m.text.trim();
    html += `<div class="sap-info-desc" style="margin-top:0.35rem;line-height:1.4">` +
      (body ? (window.RichText ? RichText.formatFeatureText(body, { collapseAt: Infinity })
                               : escapeHtml(body))
            : '<i style="opacity:.7">This printing has no text of its own.</i>') +
      `</div>`;
    return html;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function escapeAttr(s) { return escapeHtml(s); }

  // Exposed for the suites: the row text and the pin a printing becomes.
  window.SpecialAbilityPicker = { formatMember, pinFor, nameKey };

  DB.ready.then((db) => { if (db) init(); });
})();
