// template-picker.js — Apply / remove template stacks (Half-Dragon,
// Vampire, Lich, Fiendish, Celestial, etc.) on top of the base race.
//
// Templates are additive layers: ability mods stack into the new
// ability-table Template column; natural armor adds to #ac-natural;
// LA is reflected in the info panel only (the "Total Level (+LA)"
// field is user-managed); creature type may override #char-type;
// per-template traits populate Special Abilities tagged with
// data-from-template="<TemplateName>" so removing a template only
// strips that template's contributions.
//
// UI injected into the basic-info section (after #race-info):
//   #template-lookup           (input)        — autocomplete
//   #template-lookup-apply     (button)       — apply
//   #template-info             (div)          — info preview panel
//   #template-applied-list     (div)          — chips for applied templates
//   <datalist id="template-options">          — autocomplete options
//
// Persistence: monkey-patches Character.collectData / loadData,
// appending `_templates: [{name, templateId, version, abilityMods,
// naturalArmor, creatureTypeBefore}]` so removal can correctly
// reverse the contributions on load.

(function () {
  if (!window.DB) {
    console.warn('[template-picker] DB module not loaded');
    return;
  }

  let templateIndex = new Map(); // lower(name or "name (book)") → row
  let templateOptions = [];      // the datalist's names, "Name (Abbr)" where books share a name
  // A record saved WITHOUT a source (records store one since; Avor's Proto-creature does
  // not) resolves to the OLDEST printing, then the lowest id. Measured 2026-12-03 over
  // every template name: that is the row each such record resolves to today, including
  // Axiomatic (Planar Handbook was the only 3.5 one when any such save was made) and
  // Living Spell; newest-first would silently re-point both.
  const OLDEST_FIRST = "ORDER BY (SELECT publication_date FROM book WHERE book.name = entry.source) "
    + "ASC, id LIMIT 1";
  let appliedTemplates = [];     // [{ name, templateId, version, ...reversal info }]
  // The character's creature type BEFORE any template was applied (e.g. the
  // race's "Humanoid"). Captured when the first template lands; restored when
  // the last is removed. Creature type can't be reversed by delta the way
  // ability mods can (it's a string, not additive), so instead of snapshotting
  // a per-template "type before me" — which restores a STALE value when a lower
  // template is removed from a stack — we recompute the live type from the
  // remaining stack (recomputeCreatureType): the most-recently-applied template
  // that specifies a type change wins, else this base. Null when no template
  // is applied. Persisted as `_templateBaseType`.
  let baseCreatureType = null;

  const ABILITY_KEYS = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];

  function init() {
    const raceInput = document.getElementById('char-race');
    if (!raceInput) {
      console.warn('[template-picker] #char-race not found');
      return;
    }

    // Index templates (3.5 preferred over 3.0 if collisions exist;
    // ties broken by newest publication date).
    function rebuildIndex() {
      const rows = DB.query(
        "SELECT e.id AS template_id, e.name, e.source, e.version, b.abbreviation AS abbr, "
        + "json_extract(e.data, '$.template_type')      AS template_type, "
        + "json_extract(e.data, '$.level_adjustment')   AS level_adjustment, "
        + "COALESCE(json_extract(e.data, '$.new_creature_type'), "
        + "         json_extract(e.data, '$.type_change')) AS new_creature_type, "
        + "json_extract(e.data, '$.description')        AS description "
        + "FROM entry e "
        + "LEFT JOIN book b ON b.name = e.source "
        + "WHERE e.type = 'template' "
        + "ORDER BY e.name COLLATE NOCASE, "
        + "         CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, "
        + "         b.publication_date DESC, e.id"
      );
      templateIndex = new Map();
      templateOptions = [];
      const byName = new Map();
      for (const r of rows) {
        if (window.BookFilter && !window.BookFilter.allowsEntry({...r, type: 'template'})) continue;
        const key = (r.name || '').toLowerCase();
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key).push(r);
      }
      for (const [key, rs] of byName) {
        // rs is in preference order (3.5 first, newest first): the bare name keeps
        // resolving to the preferred printing, as it always has.
        templateIndex.set(key, rs[0]);
        // Same-name templates from different books must not hide each other (Ryan,
        // 2026-12-03): among the preferred version's printings, each book's is offered
        // under its own label, "Axiomatic (PlH)", the companion picker's convention for
        // same-name creatures. A 3.0 printing behind a 3.5 one stays behind it.
        const peers = rs.filter(r => r.version === rs[0].version);
        if (new Set(peers.map(r => r.source)).size < 2) {
          templateOptions.push(rs[0].name);
          continue;
        }
        for (const r of peers) {
          const label = `${r.name} (${r.abbr || r.source})`;
          if (templateIndex.has(label.toLowerCase())) continue;
          templateIndex.set(label.toLowerCase(), r);
          templateOptions.push(label);
        }
      }
    }
    rebuildIndex();

    buildUI(raceInput);
    installPersistenceHooks();
    renderAppliedList();

    document.addEventListener('book-filter-changed', () => {
      rebuildIndex();
      const dl = document.getElementById('template-options');
      if (!dl) return;
      dl.innerHTML = '';
      for (const name of templateOptions) {
        const opt = document.createElement('option');
        opt.value = name;
        dl.appendChild(opt);
      }
    });
  }

  function buildUI(raceInput) {
    // Inject AFTER the info-grid (the grandparent of the race input)
    // so the template-picker spans the full section width on its own
    // row, not squeezed into a flex cell of the info-grid.
    const infoGrid = raceInput.closest('.info-grid');
    const section = infoGrid?.parentElement || raceInput.closest('.section');
    // Preferred home: the consolidated "Lookups & Pickers" disclosure
    // (#template-lookup-host). Falls back to the old after-the-info-grid
    // placement if that host isn't present.
    const host = document.getElementById('template-lookup-host');
    if (!host && !section) return;

    const wrap = document.createElement('div');
    wrap.id = 'template-picker';
    // Template lookup is rarely needed once a campaign starts — collapse
    // by default. User can expand via the summary chevron.
    wrap.innerHTML = `
      <details class="picker-section">
        <summary>Template Lookup</summary>
        <div>
          <div class="field" style="flex:2 1 14rem; min-width:12rem">
            <label>Template Lookup</label>
            <input type="text" id="template-lookup" list="template-options"
                   placeholder="e.g. Half-Dragon, Vampire, Lich" autocomplete="off">
            <datalist id="template-options"></datalist>
          </div>
          <button type="button" id="template-lookup-apply" class="btn-add btn-add-inline">+ Apply Template</button>
        </div>
        <div id="template-info" class="race-info" style="display:none; border-left-color:#aa6a6a"></div>
        <div id="template-applied-list"></div>
      </details>
    `;
    if (host) {
      host.appendChild(wrap);
    } else if (infoGrid && infoGrid.nextSibling) {
      // Legacy placement: first child after the info-grid.
      section.insertBefore(wrap, infoGrid.nextSibling);
    } else {
      section.appendChild(wrap);
    }

    // Populate datalist
    const dl = document.getElementById('template-options');
    for (const name of templateOptions) {
      const opt = document.createElement('option');
      opt.value = name;
      dl.appendChild(opt);
    }

    const tInput = document.getElementById('template-lookup');
    const apply  = document.getElementById('template-lookup-apply');
    const info   = document.getElementById('template-info');

    const refresh = () => updatePreview(info, tInput.value);
    tInput.addEventListener('input', refresh);
    tInput.addEventListener('change', refresh);
    apply.addEventListener('click', () => applyTemplate(tInput.value, info));
  }

  function lookupTemplate(typedName) {
    if (!typedName) return null;
    return templateIndex.get(typedName.trim().toLowerCase()) || null;
  }

  // Re-derive a template's cleaned type change from the DB by name — used to
  // migrate old saves that stored per-template `creatureTypeBefore` but no
  // `typeChange`. Returns null when the template can't be resolved (DB not
  // loaded yet, book-filtered out, renamed entry) — the template then simply
  // doesn't drive a type recompute, which is the safe degradation.
  function deriveTypeChangeForName(name) {
    const idx = lookupTemplate(name);
    if (!idx) return null;
    const detail = templateDetail(idx.template_id);
    return (detail && detail.tpl && detail.tpl.new_creature_type_clean) || null;
  }

  function templateDetail(templateId) {
    // No sub-tables any more — everything lives in entry.data JSON.
    const row = DB.queryOne(
      "SELECT id AS template_id, name, source, version, data "
      + "FROM entry WHERE id = ?", [templateId]
    );
    if (!row) return null;
    let parsed = {};
    try { parsed = JSON.parse(row.data || '{}'); }
    catch (e) { console.warn('[template-picker] bad data JSON', e); }

    // `type_change` text is verbose ("Augmented (dragon) base creature",
    // "Undead (template added to evil dragon)", etc.). We keep the raw
    // text for the info panel but expose a cleaned-up version
    // (`new_creature_type_clean`) for stamping into `#char-type`.
    const rawType = parsed.new_creature_type || parsed.type_change || null;
    const tpl = {
      template_id: row.template_id,
      name: row.name,
      source: row.source,
      version: row.version,
      template_type: parsed.template_type || null,
      level_adjustment: parsed.level_adjustment || null,
      new_creature_type: rawType,
      new_creature_type_clean: cleanCreatureType(rawType),
      // Natural armor from the template's STRUCTURED fields (the sheet reads
      // the field, never re-derives from prose — the DB owns derivation).
      //   natural_armor_change: additive DELTA (Half-Dragon +4, Gelatinous −2)
      //   natural_armor_set: use-higher OVERLAP value → max(N, current NA)
      //     (Lich +5, Mummified +8/+10, Paragon +5, …). Mutually exclusive.
      natural_armor_change:
        (typeof parsed.natural_armor_change === 'number')
          ? parsed.natural_armor_change : null,
      natural_armor_set:
        (typeof parsed.natural_armor_set === 'number')
          ? parsed.natural_armor_set : null,
      description: parsed.description || null,
      // Structured data tables (Half-Dragon breath weapon by variety,
      // Lycanthrope forms, slam-damage-by-size, …) — rendered below
      // the one-line preview strip via RichText.
      tables: Array.isArray(parsed.tables) && parsed.tables.length
        ? parsed.tables : null,
      // How this template relates to the one it is built from (the DB declares
      // it; _template_relations_data.py, 2026-11-04):
      //   'inherits'  applied INSTEAD of `parent`. The DB has already filled the
      //               parent's unprinted rules in and marked them (Alhoon <- Lich)
      //   'requires'  applied ON TOP of `parent`; its values ADD to the parent's
      //               (Nimble Skeleton on Skeleton). Applying it alone adds the
      //               parent first (Ryan: "add the base for me").
      parent: (typeof parsed.parent === 'string' && parsed.parent) || null,
      parent_relation: parsed.parent_relation || null,
      parent_alternatives: Array.isArray(parsed.parent_alternatives)
        ? parsed.parent_alternatives : [],
      // Provenance of what the DB filled from the parent: whole fields, and
      // individual items of a merged list. The sheet shows it; it never computes it.
      inherited_from: parsed.inherited_from || null,
      inherited_fields: (parsed.inherited_fields && typeof parsed.inherited_fields === 'object')
        ? parsed.inherited_fields : {},
      inherited_items: (parsed.inherited_items && typeof parsed.inherited_items === 'object')
        ? parsed.inherited_items : {},
    };
    const fromOf = (field) => tpl.inherited_fields[field] || null;

    // ability_changes: dict like {Str: "+4", Cha: "+2"} → list of
    // {ability, modifier:int} rows for the existing apply loop.
    const mods = [];
    const nonAbilities = [];
    // Ability changes the template DOES express structurally.
    if (parsed.ability_changes && typeof parsed.ability_changes === 'object'
        && !Array.isArray(parsed.ability_changes)) {
      for (const [ab, raw] of Object.entries(parsed.ability_changes)) {
        const s = String(raw).trim();
        // "—" / "–" / "-" is a NONABILITY: the template removes the score
        // outright (undead have no Con, constructs no Con or Int). Not a
        // modifier — it cannot be added to anything, so it is collected
        // separately and applied as the score's nonability flag.
        if (s === '—' || s === '–' || s === '-') { nonAbilities.push(ab); continue; }
        const n = parseInt(s.replace(/^\+/, ''), 10);
        if (!Number.isFinite(n) || n === 0) continue;
        mods.push({ ability: ab, modifier: n, from: fromOf('ability_changes') });
      }
    }
    // ⚠ Ability changes it does NOT express structurally.
    //
    // 49 of 186 templates carry `ability_changes` as free PROSE ("Str +2, Wis
    // +4, Cha +2. As an undead creature…", "Intelligence is at least 3", "per
    // the size-indexed Titanic Modifiers table"). The dict check above simply
    // skipped them, so applying one of those templates changed nothing and
    // said nothing — the player had no way to tell the template from a broken
    // one (report rmtd8xl0n).
    //
    // Surfaced rather than parsed. A regex over that prose would produce
    // plausible-but-wrong numbers on the third of them that express minimums,
    // conditionals and table lookups rather than deltas — which is the exact
    // failure mode this project deleted its parsers over. Showing the printed
    // text and letting the player apply it is honest; guessing is not.
    const abilityProse =
      (typeof parsed.ability_changes === 'string' && parsed.ability_changes.trim())
        ? parsed.ability_changes.trim() : null;

    // Traits: union of special_qualities_added + special_attacks_added.
    // Each item may be a string ("Name: description") or {name, description}.
    // `from` names the parent an item came from (`inherited_items` holds its
    // index), or null for an item this template prints itself.
    const traits = [];
    const seen = new Set();
    const push = (raw, from) => {
      if (typeof raw === 'string') {
        const idx = raw.indexOf(': ');
        const name = idx > 0 ? raw.slice(0, idx) : raw;
        const description = idx > 0 ? raw.slice(idx + 2) : '';
        const key = name.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        traits.push({ name, description, from });
      } else if (raw && typeof raw === 'object') {
        const name = raw.name || '';
        if (!name) return;
        const key = name.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        traits.push({ name, description: raw.description || '', from });
      }
    };
    for (const field of ['special_qualities_added', 'special_attacks_added']) {
      if (!Array.isArray(parsed[field])) continue;
      const mine = new Set(Array.isArray(tpl.inherited_items[field]) ? tpl.inherited_items[field] : []);
      parsed[field].forEach((raw, i) =>
        push(raw, mine.has(i) ? tpl.inherited_from : null));
    }

    // Movement: best-effort parse of `speed_change` string for fly/swim
    // modes. Picker only uses {mode, speed_ft, maneuverability}.
    const movement = parseSpeedChange(parsed.speed_change);

    // Energy resistance: legacy dict shape `{cold: 10, fire: 10}` OR
    // structured bonuses rows with bonus_type='energy_resistance'.
    const resistance = [];
    if (parsed.energy_resistance &&
        typeof parsed.energy_resistance === 'object' &&
        !Array.isArray(parsed.energy_resistance)) {
      for (const [k, v] of Object.entries(parsed.energy_resistance)) {
        resistance.push({ damage_type: k, amount: v });
      }
    }
    if (Array.isArray(parsed.bonuses)) {
      for (const b of parsed.bonuses) {
        if (b?.bonus_type === 'energy_resistance' && b.target) {
          resistance.push({ damage_type: b.target, amount: b.amount });
        }
      }
    }
    return { tpl, mods, nonAbilities, abilityProse, traits, movement, resistance,
             abilityFrom: fromOf('ability_changes'),
             naFrom: fromOf('natural_armor_set') || fromOf('natural_armor_change'),
             laFrom: fromOf('level_adjustment') };
  }

  // " (from Lich)" — the provenance suffix for a value the DB filled from a
  // parent template. '' for a printed value, so callers can append it blindly.
  function fromNote(from) {
    return from ? ` (from ${from})` : '';
  }

  // The CREATURE's natural armor before the next template: race + monster
  // classes + templates already applied. Everything else in #ac-natural (an
  // amulet's enhancement bonus, a hand entry) is excluded, because it STACKS
  // with natural armor rather than competing with it. Ryan (2026-11-04), on
  // Kell's field of 7 = 3 mind flayer + 4 that stack: a use-higher template
  // ("+5 natural armor or the base creature's, whichever is better") compares
  // against the 3, so the alhoon's +5 adds +2. Comparing against the whole
  // field, as this used to, added nothing.
  function creatureNaturalArmor() {
    // ONE implementation, in class-picker.js: it also knows the classes that
    // recorded nothing (an older save's Dragonfire Adept, whose Scales are in
    // the field unrecorded). The sum below is only the fallback for a page
    // without the class picker.
    if (window.ClassPicker && typeof ClassPicker.creatureNaturalArmor === 'function') {
      try { return ClassPicker.creatureNaturalArmor() || 0; } catch (e) { /* fall through */ }
    }
    let n = 0;
    try {
      if (window.RacePicker && typeof RacePicker.racialNaturalArmor === 'function') {
        n += RacePicker.racialNaturalArmor() || 0;
      }
    } catch (e) { /* no race: 0 */ }
    try {
      if (window.ClassPicker && typeof ClassPicker.getState === 'function') {
        for (const c of ClassPicker.getState()) {
          const ext = c && c.monsterExt;
          if (!ext) continue;
          n += (ext.appliedNA != null ? ext.appliedNA : ext.naturalArmor) || 0;
        }
      }
    } catch (e) { /* no classes: 0 */ }
    for (const t of appliedTemplates) n += t.naturalArmorAdded || 0;
    return n;
  }

  // The DB row for a template NAME, honouring the book filter (null if hidden).
  function relationOf(name) {
    const idx = lookupTemplate(name);
    if (!idx) return null;
    const d = templateDetail(idx.template_id);
    return d ? d.tpl : null;
  }

  // Is a 'requires' template's base present? The parent template applied, or
  // an alternative base (LM's vampire variants: "applied either to the vampire
  // template or to the vampire spawn creature entry") named in #char-race.
  function baseSatisfied(tpl) {
    if (!tpl.parent) return true;
    const want = tpl.parent.toLowerCase();
    if (appliedTemplates.some(t => t.name.toLowerCase() === want)) return true;
    const race = String(document.getElementById('char-race')?.value || '').trim().toLowerCase();
    return (tpl.parent_alternatives || []).some(a =>
      a && a.name && race.startsWith(String(a.name).toLowerCase()));
  }

  // Human display for a template record's natural-armor effect: an additive
  // "+N" / "−N" for `natural_armor_change`, or "→ N (or base, whichever
  // higher)" for the use-higher `natural_armor_set` overlap. null when the
  // template touches no structured NA field.
  function naDisplay(tpl) {
    if (typeof tpl.natural_armor_change === 'number') {
      const n = tpl.natural_armor_change;
      return `${n >= 0 ? '+' : ''}${n}`;
    }
    if (typeof tpl.natural_armor_set === 'number') {
      return `→ ${tpl.natural_armor_set} (or base, whichever higher)`;
    }
    return null;
  }

  // Parse a speed-change string like "Fly 30 ft (perfect)" into one or
  // Reduce the verbose SRD `type_change` text down to something
  // suitable for the `#char-type` field. Returns null when the text
  // is a placeholder ("Template") or prose that doesn't describe a
  // clean type change. Patterns covered:
  //   "Augmented (X) base creature"       → "Augmented (X)"  (cap subtype)
  //   "X (template added to Y)"           → "X"
  //   "X (... type changes to Y)"         → "X"
  //   "X (Augmented)"                     → "X (Augmented)"
  //   "Type changes to X..."              → "X"
  //   "X - augmented"                     → "X"
  //   "Template" / "Retains creature type"→ null
  function cleanCreatureType(typeChange) {
    if (!typeChange || typeof typeChange !== 'string') return null;
    const s = typeChange.trim();
    if (!s) return null;

    if (/^template$/i.test(s)) return null;
    if (/^retains creature type/i.test(s)) return null;
    // Canonical no-change sentinel (Ryan, 2026-06-29): a template that
    // doesn't change creature type records type_change "None" (or
    // null/empty). Clean + enum-friendly — no prose to parse.
    if (/^none$/i.test(s)) return null;

    // ⚠ An EXPLICIT type change wins over every no-change heuristic below, and
    // must be tested first (2026-09-01).
    //
    // The `\bunchanged\b` fallback three lines down was swallowing seven
    // templates whose type change is real and stated plainly, because the same
    // sentence goes on to say what does NOT change: "Type changes to undead.
    // Do not recalculate base attack bonus, saves, or skill points. Size
    // unchanged." That trailing "unchanged" is about SIZE. Dry Lich, Dustform
    // Creature, Husk Vermin, Mirage Mullah, Tainted Minion, Unholy Scion and
    // Vivacious all applied with typeChange null — so a Dry Lich stayed
    // Humanoid, and every downstream rule keyed on creature type (an undead's
    // Cha-based Concentration, for one) silently never fired.
    //
    // Greedy to the first period so parenthetical subtypes survive
    // ("undead (augmented vermin)", "outsider (evil, native)").
    //
    // 2026-11-04: the same sentence also comes as "The creature's type changes
    // to undead (augmented aberration)" - the walk's verbatim wording - and that
    // form fell through to the `unchanged` fallback on its trailing "Size is
    // unchanged". Eight templates applied with no type change: Alhoon (Kell's
    // re-apply turned him back into an aberration), Ghostly Dragon,
    // Half-Farspawn, Husk Vermin, Pseudonatural Creature, Sepulchral Thief,
    // Tainted Minion, Unholy Scion - the last three on the 2026-09-01 list
    // above, re-broken when a re-walk restored the book's wording. The subject
    // must be the CREATURE: "If the base creature is an animal, its type
    // changes to..." is conditional, starts with "If", and stays null.
    const explicit = s.match(/^(?:the (?:base )?creature['’]s\s+)?type changes to\s+([^.]+)/i);
    if (explicit) return titleCaseHead(explicit[1].trim());
    // LEGACY FALLBACK for the ~57 un-canonized templates whose type_change
    // is free-text "no change" prose ("Same as base creature (unchanged)",
    // "Unchanged (type does not change)", …). Pending a DB canon sweep to
    // "None"; until then this keeps them from stamping prose into
    // #char-type. Imperfect for the conditional ones ("animals become
    // magical beasts; otherwise unchanged") — there null (= keep the base
    // creature's type, user adjusts) is the safe default over stamping prose.
    if (/\bunchanged\b/i.test(s)) return null;
    if (/^same as (the )?base\b/i.test(s)) return null;

    // "Augmented (X) base creature"  — title-case the subtype list.
    let m = s.match(/^Augmented\s*\(([^)]+)\)\s*base creature\.?$/i);
    if (m) return `Augmented (${titleCaseSubtype(m[1])})`;

    // "X (template added to ...)" or "X (type changes to ...)".
    m = s.match(
      /^([A-Z][A-Za-z][A-Za-z ]*?)\s*\((?:template added to|type changes to)\b/i);
    if (m) return m[1].trim();

    // "X - augmented" — return X (already includes subtype).
    m = s.match(/^(.+?)\s*-\s*augmented\.?$/i);
    if (m) return m[1].trim();

    // "Type changes to X." — X greedy up to the first period (so
    // parenthetical subtypes like "(native subtype)" are preserved).
    m = s.match(/^Type changes to\s+([^.]+)/i);
    if (m) return titleCaseHead(m[1].trim());

    // "X (Augmented)" — pass through.
    if (/^[A-Z]\w+(?:\s+\w+)*\s*\(Augmented\)\.?$/i.test(s)) {
      return s.replace(/\.?$/, '');
    }

    // Fallback: pass through (don't lose info).
    return s;
  }

  // Title-case the subtype slug inside `Augmented (...)`. Slashes and
  // commas are kept as separators; everything else gets the first
  // letter of each word capitalized.
  function titleCaseSubtype(s) {
    return s.split(/([,/])/)
      .map(part => /^[,/]$/.test(part)
        ? part
        : part.replace(/\b[a-z]/g, c => c.toUpperCase()))
      .join('');
  }

  // Capitalize the first letter of the leading type word, leave any
  // parenthetical subtype contents unchanged (the SRD uses lower-case
  // there sometimes; preserving as-is keeps the source data honest).
  function titleCaseHead(s) {
    return s.replace(/^([a-z])/, c => c.toUpperCase());
  }

  function parseSpeedChange(s) {
    if (typeof s !== 'string') return [];
    const out = [];
    const rx = /(Fly|Swim|Climb|Burrow)\s+(\d+)\s*ft\.?\s*(?:\(([^)]+)\))?/gi;
    let m;
    while ((m = rx.exec(s)) !== null) {
      out.push({
        mode: m[1].toLowerCase(),
        speed_ft: parseInt(m[2], 10),
        maneuverability: m[3] || null,
      });
    }
    return out;
  }

  function updatePreview(panel, typedName) {
    const tpl = lookupTemplate(typedName);
    if (!tpl) {
      panel.style.display = 'none';
      panel.innerHTML = '';
      return;
    }
    const detail = templateDetail(tpl.template_id);
    if (!detail) return;

    const bits = [];
    bits.push(`<b>${escapeHtml(tpl.name)}</b>` +
      ` <span style="opacity:.7">(${escapeHtml(tpl.version || '?')}, ${escapeHtml(tpl.source || '?')})</span>`);

    const t0 = detail.tpl;
    if (t0.parent && t0.parent_relation === 'requires') {
      bits.push(`<b>Stacks on:</b> ${escapeHtml(t0.parent)}` +
        ((t0.parent_alternatives || []).length
          ? ` <span style="opacity:.7">(or ${escapeHtml(t0.parent_alternatives.map(a => a.name).join(', '))})</span>`
          : '') +
        ` <span style="opacity:.7">— its values add to the base's; the base is applied first if missing</span>`);
    } else if (t0.parent && t0.parent_relation === 'inherits') {
      bits.push(`<b>Built on:</b> ${escapeHtml(t0.parent)} ` +
        `<span style="opacity:.7">— applied instead of it; values marked "from ${escapeHtml(t0.parent)}" ` +
        `are its rules, not printed on this template's page</span>`);
    }
    if (detail.mods.length) {
      const fmt = detail.mods.map(m =>
        `${m.modifier > 0 ? '+' : ''}${m.modifier} ${m.ability}`
      ).join(', ');
      bits.push(`<b>Ability:</b> ${fmt}${escapeHtml(fromNote(detail.abilityFrom))}`);
    }
    if (detail.nonAbilities && detail.nonAbilities.length) {
      bits.push(`<b>No score:</b> ${detail.nonAbilities.join(', ')}${escapeHtml(fromNote(detail.abilityFrom))} ` +
        `<span style="opacity:.7">(nonability — modifier +0, and nothing raises it)</span>`);
    }
    // A template whose ability changes are PROSE. Applying it will not move
    // any ability, so say so in the panel — the alternative is a template that
    // looks applied and silently did nothing to the scores it names.
    if (detail.abilityProse) {
      bits.push(`<b>Ability (not auto-applied):</b> ` +
        `<span style="opacity:.85">${escapeHtml(detail.abilityProse)}</span> ` +
        `<span style="opacity:.7">— apply by hand; this template states it as ` +
        `text rather than as numbers.</span>`);
    }
    if (tpl.new_creature_type) {
      bits.push(`<b>Type → ${escapeHtml(tpl.new_creature_type)}</b>`);
    }
    const naText = naDisplay(t0);
    if (naText) {
      bits.push(`<b>Natural Armor:</b> ${naText}${escapeHtml(fromNote(detail.naFrom))}`);
    }
    // The detail record, not the index row: an inherited LA (Alhoon's, from the
    // lich) is in the entry's data either way, but the detail is what carries
    // its provenance.
    if (t0.level_adjustment) {
      bits.push(`<b>LA:</b> +${escapeHtml(String(t0.level_adjustment).replace(/^\+/, ''))}` +
        escapeHtml(fromNote(detail.laFrom)));
    }
    if (detail.movement.length) {
      const moves = detail.movement.map(m =>
        `${m.mode} ${m.speed_ft || '?'} ft.${m.maneuverability ? ' (' + m.maneuverability + ')' : ''}`
      ).join(', ');
      bits.push(`<b>Movement:</b> ${moves}`);
    }
    if (detail.resistance.length) {
      const r = detail.resistance.map(x => `${x.damage_type} ${x.amount}`).join(', ');
      bits.push(`<b>Resist:</b> ${r}`);
    }
    if (detail.traits.length) {
      const t = detail.traits.slice(0, 6).map(x => {
        const desc = escapeHtml((x.from ? `From ${x.from}. ` : '') + (x.description || ''));
        return `<span title="${desc}" style="border-bottom:1px dotted">` +
               escapeHtml(x.name) + '</span>' +
               (x.from ? `<span style="opacity:.7"> (from ${escapeHtml(x.from)})</span>` : '');
      }).join(', ');
      const more = detail.traits.length > 6
        ? ` <span style="opacity:.7">+${detail.traits.length - 6} more</span>`
        : '';
      bits.push(`<b>Traits:</b> ${t}${more}`);
    }
    let html = bits.join(' &nbsp;·&nbsp; ');
    // Structured data tables render as block content below the
    // compact meta strip (Half-Dragon's breath-weapon table, etc.).
    // NB: templateDetail returns { tpl, mods, traits, … } with the
    // entry fields NESTED under .tpl — the top-level detail object
    // is the derived-lists bundle.
    const detailTables = detail.tpl && detail.tpl.tables;
    if (detailTables && window.RichText) {
      const tablesHtml = RichText.renderTables(detailTables);
      if (tablesHtml) html += `<div style="margin-top:0.4rem">${tablesHtml}</div>`;
    }
    panel.innerHTML = html;
    if (window.ErrataBadge) ErrataBadge.attach(panel, tpl.template_id);
    if (window.VersionBadge) VersionBadge.attach(panel, tpl.version);
    panel.style.display = 'block';
  }

  function applyTemplate(typedName, infoPanel) {
    const tpl = lookupTemplate(typedName);
    if (!tpl) {
      flashPanel(infoPanel, 'Pick a template first.', '#a66');
      return;
    }
    if (appliedTemplates.some(t => t.name.toLowerCase() === tpl.name.toLowerCase())) {
      flashPanel(infoPanel, `${tpl.name} already applied.`, '#aa8');
      return;
    }
    const detail = templateDetail(tpl.template_id);
    if (!detail) return;

    // Prefer the rich `detail.tpl` over the index-row `tpl`. The index
    // query only selects a subset of columns; templateDetail() builds
    // the full record including the structured natural_armor_change / _set.
    const full = detail.tpl;

    // --- Template relations (DB-declared, 2026-11-04) ----------------------
    // An 'inherits' template already CONTAINS its parent: Alhoon is the lich
    // template applied to a mind flayer. Stacking both counts the lich twice.
    if (full.parent && full.parent_relation === 'inherits'
        && appliedTemplates.some(t => t.name.toLowerCase() === full.parent.toLowerCase())) {
      flashPanel(infoPanel, `${full.name} already includes the ${full.parent} ` +
        `template. Remove ${full.parent} first.`, '#a66');
      return;
    }
    for (const t of appliedTemplates) {
      const r = relationOf(t.name);
      if (r && r.parent_relation === 'inherits' && r.parent
          && r.parent.toLowerCase() === full.name.toLowerCase()) {
        flashPanel(infoPanel, `${t.name} already includes the ${full.name} template.`, '#a66');
        return;
      }
    }
    // A 'requires' template stacks on its base; without it the deltas sit on
    // nothing. Ryan: "add the base for me" - apply the base first, then this.
    let addedBase = null;
    if (full.parent && full.parent_relation === 'requires' && !baseSatisfied(full)) {
      if (!lookupTemplate(full.parent)) {
        flashPanel(infoPanel, `${full.name} stacks on the ${full.parent} template, ` +
          `which the book filter hides. Enable its book to apply it.`, '#a66');
        return;
      }
      applyTemplate(full.parent, infoPanel);
      if (!appliedTemplates.some(t => t.name.toLowerCase() === full.parent.toLowerCase())) {
        flashPanel(infoPanel, `Could not apply ${full.parent}, which ${full.name} needs.`, '#a66');
        return;
      }
      addedBase = full.parent;
    }

    // Capture the pre-template base creature type the first time a template
    // lands, so removing the whole stack restores it (see baseCreatureType).
    if (!appliedTemplates.length) {
      const tf0 = document.getElementById('char-type');
      baseCreatureType = tf0 ? (tf0.value || '') : '';
    }

    // Track contributions for clean removal.
    const reversal = {
      name: full.name,
      templateId: full.template_id,
      source: full.source || null,
      version: full.version,
      abilityMods: {},          // ability → amount we added
      naturalArmorAdded: 0,
      // This template's own cleaned type change (or null). Used to recompute
      // the live #char-type from the stack on any apply/remove.
      typeChange: full.new_creature_type_clean || null,
    };

    // 1a. Nonabilities. A template that REMOVES a score (undead lose Con,
    //     constructs lose Con and Int) ticks the ability's nonability flag
    //     rather than writing a number, because there is no number to write —
    //     the score stops existing. Records which ones IT set so removal only
    //     unticks the ones it is responsible for, never one the player set by
    //     hand or one an earlier template already owned.
    reversal.nonAbilities = [];
    for (const ab of (detail.nonAbilities || [])) {
      const box = document.getElementById(`${ab.toLowerCase()}-nonability`);
      if (!box || box.checked) continue;
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
      reversal.nonAbilities.push(ab);
    }

    // 1. Stack ability mods into the Template column.
    for (const m of detail.mods) {
      const a = m.ability.toLowerCase();
      const el = document.getElementById(`${a}-template`);
      if (!el) continue;
      const cur = parseInt(el.value, 10) || 0;
      el.value = cur + (m.modifier || 0);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      reversal.abilityMods[m.ability] = m.modifier || 0;
    }

    // 2. Natural armor → #ac-natural. A `change` is an additive delta; a
    //    `set` is a use-higher overlap against the CREATURE's natural armor
    //    (race + monster classes + earlier templates), never the whole field:
    //    an enhancement bonus in the field stacks and must not be compared
    //    (Ryan, 2026-11-04). The amount applied is max(0, setVal − creatureNA).
    //    Either way the applied delta is stored so removal reverses exactly
    //    (max is otherwise irreversible without the recorded delta).
    {
      const na = document.getElementById('ac-natural');
      if (na) {
        const cur = parseInt(na.value, 10) || 0;
        let delta = 0;
        if (typeof full.natural_armor_change === 'number') {
          delta = full.natural_armor_change;
        } else if (typeof full.natural_armor_set === 'number') {
          delta = Math.max(0, full.natural_armor_set - creatureNaturalArmor());
        }
        if (delta !== 0) {
          na.value = cur + delta;
          na.dispatchEvent(new Event('input', { bubbles: true }));
          reversal.naturalArmorAdded = delta;
        }
      }
    }

    // 4. Populate Special Abilities with this template's traits.
    populateTemplateTraits(full.name, detail.traits, full);

    appliedTemplates.push(reversal);
    // 3 (deferred to here). Recompute creature type from the full stack now
    // that this template is on it — the cleaned form (e.g. "Augmented
    // (Dragon)") of the topmost template that specifies one, else the base.
    recomputeCreatureType();
    renderAppliedList();
    if (typeof window.recalcAll === 'function') {
      try { window.recalcAll(); } catch (e) { /* non-fatal */ }
    }

    const summary = [];
    if (Object.keys(reversal.abilityMods).length) {
      summary.push(Object.entries(reversal.abilityMods)
        .map(([a, n]) => `${n > 0 ? '+' : ''}${n} ${a}`).join(', ') + fromNote(detail.abilityFrom));
    }
    if (reversal.nonAbilities.length) {
      summary.push(`no ${reversal.nonAbilities.join('/')} score${fromNote(detail.abilityFrom)}`);
    }
    // naDisplay reads the structured NA fields, which only the detail record
    // carries (the index row never selected them, so this summary used to be
    // silent about natural armor).
    const naSummary = naDisplay(full);
    if (naSummary) {
      summary.push(`${naSummary} NA${fromNote(detail.naFrom)} ` +
        `(${reversal.naturalArmorAdded >= 0 ? '+' : ''}${reversal.naturalArmorAdded} applied)`);
    }
    if (full.level_adjustment) {
      summary.push(`LA +${String(full.level_adjustment).replace(/^\+/, '')}${fromNote(detail.laFrom)}`);
    }
    flashPanel(infoPanel,
      `${addedBase ? `Applied ${addedBase} first (${full.name} stacks on it). ` : ''}` +
      `Applied ${full.name}${summary.length ? ': ' + summary.join('; ') : ''}.`,
      '#7a9');
  }

  function removeTemplate(name) {
    const idx = appliedTemplates.findIndex(t =>
      t.name.toLowerCase() === name.toLowerCase());
    if (idx < 0) return;
    // A 'requires' template cannot stand without its base, so removing the base
    // removes what stacks on it too (the mirror of applying the base for you).
    // Dependents go first, so each reverses exactly what it added.
    for (const t of appliedTemplates.slice()) {
      if (t.name.toLowerCase() === name.toLowerCase()) continue;
      const r = relationOf(t.name);
      if (r && r.parent_relation === 'requires' && r.parent
          && r.parent.toLowerCase() === name.toLowerCase()) {
        removeTemplate(t.name);
      }
    }
    const idx2 = appliedTemplates.findIndex(t =>
      t.name.toLowerCase() === name.toLowerCase());
    if (idx2 < 0) return;
    const reversal = appliedTemplates.splice(idx2, 1)[0];

    // 1a. Untick only the nonabilities THIS template set.
    for (const ab of (reversal.nonAbilities || [])) {
      const box = document.getElementById(`${ab.toLowerCase()}-nonability`);
      if (!box || !box.checked) continue;
      box.checked = false;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // 1. Subtract ability mods.
    for (const [ab, amt] of Object.entries(reversal.abilityMods)) {
      const el = document.getElementById(`${ab.toLowerCase()}-template`);
      if (!el) continue;
      const cur = parseInt(el.value, 10) || 0;
      const next = cur - amt;
      el.value = next === 0 ? '' : String(next);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // 2. Subtract natural armor.
    if (reversal.naturalArmorAdded) {
      const na = document.getElementById('ac-natural');
      if (na) {
        const cur = parseInt(na.value, 10) || 0;
        const next = cur - reversal.naturalArmorAdded;
        na.value = next === 0 ? '0' : String(next);
        na.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    // 3. Recompute creature type from the templates that REMAIN — the
    //    topmost remaining type-changer wins, else the base. This is
    //    order-independent: removing a lower template no longer restores a
    //    stale snapshot that clobbers an upper template's type change.
    recomputeCreatureType();
    // When the stack empties, forget the base so the next first-applied
    // template re-captures a fresh one.
    if (!appliedTemplates.length) baseCreatureType = null;
    // 4. Strip this template's traits.
    document
      .querySelectorAll(`[data-from-template="${cssEscape(reversal.name)}"]`)
      .forEach(node => {
        const row = node.closest('.feat-row');
        if (row) row.remove();
      });
    renderAppliedList();
    if (typeof window.recalcAll === 'function') {
      try { window.recalcAll(); } catch (e) { /* non-fatal */ }
    }
  }

  // Set #char-type from the current template stack: the most-recently-applied
  // template that specifies a (cleaned) type change wins; if none do, fall
  // back to the captured pre-template base type. Order-independent, so it's
  // correct no matter which template in a multi-template stack is removed.
  function recomputeCreatureType() {
    const tf = document.getElementById('char-type');
    if (!tf) return;
    let val = baseCreatureType || '';
    for (let i = appliedTemplates.length - 1; i >= 0; i--) {
      if (appliedTemplates[i].typeChange) { val = appliedTemplates[i].typeChange; break; }
    }
    tf.value = val;
    tf.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // NAME ONLY, pinned to this template's printing (report rmx3ypa7x-j3zs,
  // Ryan's ruling: every sheet-written row is read-only, its text behind the
  // ⓘ). The row used to carry "Name: description" inline; the ⓘ now reads the
  // trait from the template itself through traitsOf(). Before this the ⓘ on a
  // template row said 'Creature "Lich" not found', because "[Lich] …" went to
  // the borrowed-creature resolver.
  function populateTemplateTraits(templateName, traits, tpl) {
    const container = document.getElementById('special-abilities-container');
    if (!container || typeof Feats?.addSpecialAbility !== 'function') return;
    const skipNames = new Set(['Darkvision', 'Low-Light Vision']);
    for (const t of traits) {
      if (!t.name && !t.description) continue;
      if (skipNames.has(t.name) && !t.description) continue;
      // An item the DB filled from the parent template says so, so the row can
      // be told from one printed on this template's own page.
      const tag = t.from ? `[${templateName}, from ${t.from}]` : `[${templateName}]`;
      const text = t.name ? `${tag} ${t.name}` : `${tag} ${t.description}`;
      const ref = t.name ? {
        kind: 'template', owner: templateName, ownerType: 'template',
        source: tpl && tpl.source || null, version: tpl && tpl.version || null,
        name: t.name,
      } : null;
      Feats.addSpecialAbility(text, null, {
        mark: { 'data-from-template': templateName }, ref,
      });
    }
  }

  // The traits a template prints (special qualities + attacks added, its
  // parent's inherited ones labelled), for the Special Abilities ⓘ. Resolved
  // by name + source + version like every other template lookup here.
  function traitsOf(ref) {
    if (!ref || !ref.owner) return null;
    const row = resolveTemplateRow({ name: ref.owner, source: ref.source || null,
      version: ref.version || null });
    if (!row) return null;
    const detail = templateDetail(row.id);
    if (!detail) return null;
    return { name: detail.tpl.name, source: detail.tpl.source,
             version: detail.tpl.version, traits: detail.traits };
  }

  function renderAppliedList() {
    const list = document.getElementById('template-applied-list');
    if (!list) return;
    list.innerHTML = '';
    if (!appliedTemplates.length) return;
    const label = document.createElement('span');
    label.textContent = 'Templates:';
    label.style.cssText = 'font-size:0.85em; opacity:0.7';
    list.appendChild(label);
    for (const t of appliedTemplates) {
      const chip = document.createElement('span');
      chip.className = 'template-chip';
      chip.dataset.template = t.name;
      chip.style.cssText =
        'background:rgba(170,106,106,0.2); padding:0.15rem 0.5rem; ' +
        'border-radius:3px; font-size:0.85em; ' +
        'display:inline-flex; gap:0.35rem; align-items:center;';
      const txt = document.createElement('span');
      txt.textContent = t.name;
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '×';
      x.title = `Remove ${t.name}`;
      x.style.cssText =
        'background:transparent; border:0; color:#c88; cursor:pointer; ' +
        'font-size:1.1em; padding:0; line-height:1;';
      x.addEventListener('click', () => removeTemplate(t.name));
      chip.appendChild(txt);
      chip.appendChild(x);
      list.appendChild(chip);
    }
  }

  function flashPanel(panel, msg, color) {
    if (!panel) return;
    const note = document.createElement('div');
    note.style.cssText = `margin-top:0.3rem;color:${color};font-style:italic`;
    note.textContent = msg;
    panel.appendChild(note);
    panel.style.display = 'block';
    setTimeout(() => note.remove(), 4000);
  }

  // ============================================================
  // Save / Load persistence (monkey-patches Character)
  // ============================================================

  function installPersistenceHooks() {
    if (typeof Character === 'undefined' || Character._tplHooked) return;
    Character._tplHooked = true;
    const origCollect = Character.collectData;
    const origLoad    = Character.loadData;
    Character.collectData = function () {
      const out = origCollect.apply(this, arguments) || {};
      if (appliedTemplates.length) {
        out._templates = appliedTemplates.map(t => ({
          name: t.name,
          templateId: t.templateId,
          source: t.source || null,
          version: t.version,
          abilityMods: t.abilityMods,
          naturalArmorAdded: t.naturalArmorAdded,
          typeChange: t.typeChange || null,
        }));
        // The pre-template base type — not derivable from any template, so it
        // must round-trip for a later full-stack removal to restore it.
        out._templateBaseType = baseCreatureType;
      }
      return out;
    };
    Character.loadData = function (data) {
      const ret = origLoad.apply(this, arguments);
      appliedTemplates = [];
      baseCreatureType = null;
      if (data && Array.isArray(data._templates)) {
        for (const t of data._templates) {
          appliedTemplates.push({
            name: t.name,
            templateId: t.templateId,
            source: t.source || null,
            version: t.version || '3.5',
            abilityMods: t.abilityMods || {},
            naturalArmorAdded: t.naturalArmorAdded || 0,
            // New saves carry typeChange; old saves had per-template
            // creatureTypeBefore (no typeChange) — re-derive the cleaned
            // type from the DB so removal recompute still works.
            typeChange: (t.typeChange != null)
              ? t.typeChange
              : deriveTypeChangeForName(t.name),
          });
        }
        if (appliedTemplates.length) {
          if (typeof data._templateBaseType === 'string') {
            baseCreatureType = data._templateBaseType;
          } else if (data._templates[0]
                     && data._templates[0].creatureTypeBefore != null) {
            // Migration: the first-applied template's "type before me" IS the
            // pre-template base type in the old per-template-snapshot scheme.
            baseCreatureType = data._templates[0].creatureTypeBefore;
          } else {
            baseCreatureType = '';
          }
        }
      }
      // Note: #char-type itself round-trips as a normal Character field, so we
      // do NOT recompute it here — the saved value is already the correct
      // final type. We only restore the stack + base so future removals work.
      renderAppliedList();
      return ret;
    };
  }

  function cssEscape(s) {
    if (window.CSS && typeof window.CSS.escape === 'function') {
      return window.CSS.escape(s);
    }
    return String(s).replace(/[^a-zA-Z0-9_-]/g, ch =>
      '\\' + ch.charCodeAt(0).toString(16) + ' ');
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  DB.ready.then((db) => {
    if (db) init();
  });

  // Resolve an applied template's DB row by human-meaningful identity FIRST.
  // entry.id renumbers on every full DB rebuild (save-stability #7), so a
  // saved `templateId` can silently resolve to a DIFFERENT template. This was
  // the 2026-08-13 bleed: Unseelie Fey was id 3593 when a character was saved;
  // a later rebuild shifted it to 3595 and put Seelie Court Fey (its sibling
  // in the same book) at 3593 — so the id-first lookup returned Seelie Court
  // Fey's bonuses (Diplomacy +4, Listen −4, Spot −4) on a character whose
  // template is Unseelie Fey (Intimidate +4). Because the stale id still hit a
  // valid template row, the old name-fallback never fired. Resolve by name
  // (+ source + version) and treat the stored id as a LAST-resort fallback
  // only. Self-heals the stale id on the entry so the next save persists the
  // current one.
  function resolveTemplateRow(t) {
    if (!t) return null;
    if (typeof DB === 'undefined' || !DB.isLoaded || !DB.isLoaded()) return null;
    let row = null;
    if (t.name) {
      // name + source + version — most specific; disambiguates a template
      // reprinted across books.
      if (t.source) {
        row = DB.queryOne(
          "SELECT id, data FROM entry WHERE type='template' AND name=? "
          + "AND source=? AND version=? LIMIT 1",
          [t.name, t.source, t.version || '3.5']);
      }
      // name + version, deterministically now that books can share a template name
      // (OLDEST_FIRST says why oldest).
      if (!row && t.version) {
        row = DB.queryOne(
          "SELECT id, data FROM entry WHERE type='template' AND name=? "
          + "AND version=? " + OLDEST_FIRST, [t.name, t.version]);
      }
      // name only, preferring 3.5 then whatever remains — matches the old
      // fallback ordering — then oldest.
      if (!row) {
        row = DB.queryOne(
          "SELECT id, data FROM entry WHERE type='template' AND name=? "
          + "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END, "
          + OLDEST_FIRST.replace(/^ORDER BY /, ''), [t.name]);
      }
    }
    // Last resort: the brittle saved id, ONLY when name resolution failed
    // entirely (e.g. an entry renamed between builds). Never preferred — the
    // id-first order is exactly what caused the bleed above.
    if (!row && t.templateId != null) {
      row = DB.queryOne('SELECT id, data FROM entry WHERE id = ?', [t.templateId]);
    }
    // Self-heal: refresh the stored id to the resolved current one so a later
    // save writes a fresh id and the fallback path never mis-fires again.
    if (row && row.id != null) t.templateId = row.id;
    return row;
  }

  // Current template skill bonuses (consumed by skills.js recalc). Runs the
  // SAME generic categorizer (DND35.categorizeSkillBonuses) over each applied
  // template's structured `bonuses` array. Templates carry NO structured
  // skill bonuses in the DB today — they live as free-text inside
  // special_qualities_added — so this is a graceful no-op now and lights up
  // automatically once the DB reshape adds the structured rows. By design
  // there is no prose parser here; see the DB project's TODO
  // "Template singled-out mechanics → structured bonuses".
  function getActiveSkillBonuses() {
    const merged = { direct: {}, global: 0, situational: [] };
    if (typeof DB === 'undefined' || !DB.isLoaded || !DB.isLoaded()) return merged;
    if (typeof DND35 === 'undefined' || !DND35.categorizeSkillBonuses) return merged;
    for (const t of appliedTemplates) {
      const row = resolveTemplateRow(t);
      if (!row) continue;
      let parsed = {};
      try { parsed = JSON.parse(row.data || '{}'); } catch (e) { continue; }
      const cat = DND35.categorizeSkillBonuses(parsed.bonuses);
      // Sum across templates (different templates' bonuses are typically
      // different-typed and DO stack). Refining same-type non-stacking
      // needs the bonus_category, which the categorizer drops — defer that
      // to the DB-reshape session, since no template carries structured
      // skill bonuses yet.
      for (const [k, v] of Object.entries(cat.direct)) merged.direct[k] = (merged.direct[k] || 0) + v;
      merged.global += cat.global;
      cat.situational.forEach(s => { s.source = t.name; });
      merged.situational.push(...cat.situational);
    }
    return merged;
  }

  // Current template SAVE bonuses (consumed by the saves recalc). Mirrors
  // getActiveSkillBonuses: runs DND35.categorizeSaveBonuses over each applied
  // template's structured `bonuses`. {fort, ref, will, situational}.
  // Ability-check bonuses of every applied template (2026-11-27): Kord-Blooded's
  // +4 on Strength and Dexterity checks under Kord's Athleticism.
  // Every applied template's bonus rows, each tagged with its template.
  function activeTemplateRows() {
    const out = [];
    if (typeof DB === 'undefined' || !DB.isLoaded || !DB.isLoaded()) return out;
    for (const t of appliedTemplates) {
      const row = resolveTemplateRow(t);
      if (!row) continue;
      let parsed = {};
      try { parsed = JSON.parse(row.data || '{}'); } catch (e) { continue; }
      for (const b of (Array.isArray(parsed.bonuses) ? parsed.bonuses : [])) {
        out.push(Object.assign({}, b, { source: t.name }));
      }
    }
    return out;
  }
  function getActiveAbilityCheckBonuses() {
    return (typeof DND35 !== 'undefined' && DND35.categorizeAbilityCheckBonuses)
      ? DND35.categorizeAbilityCheckBonuses(activeTemplateRows())
      : { direct: [], situational: [] };
  }
  // Grapple-check bonuses (RQ5 deferral 4): Kord-Blooded under Kord's Athleticism.
  function getActiveGrappleBonuses() {
    return (typeof DND35 !== 'undefined' && DND35.categorizeGrappleBonuses)
      ? DND35.categorizeGrappleBonuses(activeTemplateRows())
      : { direct: [], situational: [] };
  }

  function getActiveSaveBonuses() {
    const merged = { direct: { fort: [], ref: [], will: [] }, situational: [] };
    if (typeof DB === 'undefined' || !DB.isLoaded || !DB.isLoaded()) return merged;
    if (typeof DND35 === 'undefined' || !DND35.categorizeSaveBonuses) return merged;
    for (const t of appliedTemplates) {
      const row = resolveTemplateRow(t);
      if (!row) continue;
      let parsed = {};
      try { parsed = JSON.parse(row.data || '{}'); } catch (e) { continue; }
      const cat = DND35.categorizeSaveBonuses(parsed.bonuses);
      for (const k of ['fort', 'ref', 'will']) merged.direct[k].push(...cat.direct[k]);
      cat.situational.forEach(s => { s.source = t.name; });
      merged.situational.push(...cat.situational);
    }
    return merged;
  }

  // Current template AC bonuses (dodge/deflection/…; natural + size skipped,
  // those route through #ac-natural / #char-size). {items, situational} in
  // the AC-onion protItem shape, consumed by the character-tab AC recalc.
  function getActiveACBonuses() {
    const merged = { items: [], situational: [] };
    if (typeof DB === 'undefined' || !DB.isLoaded || !DB.isLoaded()) return merged;
    if (typeof DND35 === 'undefined' || !DND35.categorizeACBonuses) return merged;
    for (const t of appliedTemplates) {
      const row = resolveTemplateRow(t);
      if (!row) continue;
      let parsed = {};
      try { parsed = JSON.parse(row.data || '{}'); } catch (e) { continue; }
      const cat = DND35.categorizeACBonuses(parsed.bonuses);
      cat.items.forEach(i => { i.source = t.name; });
      cat.situational.forEach(s => { s.source = t.name; });
      merged.items.push(...cat.items);
      merged.situational.push(...cat.situational);
    }
    return merged;
  }

  // True when any applied template strips the base creature's RACIAL-category
  // skill modifiers (Wild / wilderness-dweller and similar). RacePicker reads
  // this to suppress those bonuses at the source (where bonus_category is
  // still available — the skill categorizer drops it).
  function stripsRacialSkillBonuses() {
    if (typeof DB === 'undefined' || !DB.isLoaded || !DB.isLoaded()) return false;
    for (const t of appliedTemplates) {
      const row = resolveTemplateRow(t);
      if (!row) continue;
      try {
        if (JSON.parse(row.data || '{}').strips_racial_skill_bonuses === true) return true;
      } catch (e) { /* skip */ }
    }
    return false;
  }

  // Every applied template's canonical `senses` rows ({sense, range_ft |
  // multiplier, note?}), each tagged with the template's name, for the Senses
  // block (2026-11-26). senses.js resolves them best-of against the race's and
  // everyone else's, which is what the templates print: "gains darkvision with
  // a range of 60 feet", "has darkvision (60-foot range)", Shadow-Walker's "if
  // she does not have darkvision already". None of the 20 templates carrying
  // rows EXTENDS a range; a `plus_ft` row would pass through unchanged if one
  // ever does.
  //
  // DERIVED, never saved: re-read from the DB on every render, so removing or
  // swapping a template drops its rows with the stack, and a DB correction
  // reaches the character. The rows only: a template whose senses are prose
  // alone (MM V's Thoon Thrall, `senses_added`) gets nothing here, because a
  // missing row is a DB fix, not a parser on this side.
  function getActiveSenses() {
    const out = [];
    if (typeof DB === 'undefined' || !DB.isLoaded || !DB.isLoaded()) return out;
    for (const t of appliedTemplates) {
      const row = resolveTemplateRow(t);
      if (!row) continue;
      let parsed = {};
      try { parsed = JSON.parse(row.data || '{}'); } catch (e) { continue; }
      if (!Array.isArray(parsed.senses)) continue;
      for (const s of parsed.senses) {
        if (s && s.sense) out.push(Object.assign({}, s, { source: t.name }));
      }
    }
    return out;
  }

  window.TemplatePicker = {
    getApplied: () => appliedTemplates.slice(),
    apply: applyTemplate,
    remove: removeTemplate,
    getActiveSkillBonuses,
    getActiveSaveBonuses,
    getActiveAbilityCheckBonuses,
    getActiveGrappleBonuses,
    getActiveACBonuses,
    getActiveSenses,
    stripsRacialSkillBonuses,
    traitsOf,
    // The datalist's names, for the suites (same-name templates from two books).
    optionNames: () => templateOptions.slice(),
  };
})();
