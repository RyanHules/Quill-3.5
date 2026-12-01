// feat-picker.js — Autocomplete feat search + info panel + add button,
// injected into the Feats & Abilities tab above "+ Add Feat".
//
// Data quirks handled:
//   * All feat `name` values in the DB are stored UPPER CASE
//     ("POWER ATTACK"). We Title-Case for display + autocomplete; lookup
//     is case-insensitive so manually-typed "power attack" still finds
//     the row.
//   * Both 3.5 and 3.0 versions exist for many feats (separate rows).
//     Deduped case-insensitively, with 3.5 preferred (as in spell-picker).
//   * `types_csv` is comma-separated and case-fragmented (GENERAL vs
//     General). Normalized to Title Case for the type filter; the filter
//     matches if ANY of the row's types matches the selected one.
//
// UI inserted into #tab-feats (between the Feats section header and
// the "+ Add Feat" button):
//   #feat-lookup           (input)   — feat name autocomplete
//   #feat-lookup-type      (select)  — filter by type (Any / General / Metamagic / …)
//   #feat-lookup-add       (button)  — append to Feats list
//   #feat-info             (div)     — feat detail panel
//   <datalist id="feat-options">     — autocomplete options

(function () {
  if (!window.DB) {
    console.warn('[feat-picker] DB module not loaded');
    return;
  }

  // Title-case "POWER ATTACK" → "Power Attack"; preserve apostrophes,
  // hyphens, and parenthesized clauses ("Mounted Combat (Special)").
  // Lowercase short connectives.
  const SMALL_WORDS = new Set([
    'of', 'the', 'and', 'or', 'a', 'an', 'in', 'on', 'to',
    'for', 'with', 'by', 'at', 'from', 'as', 'is',
  ]);
  function titleCase(s) {
    if (!s) return '';
    const lower = String(s).toLowerCase();
    return lower.replace(/\b([a-z])([a-z'-]*)/gi, (m, first, rest, idx) => {
      const word = first.toLowerCase() + rest.toLowerCase();
      if (idx > 0 && SMALL_WORDS.has(word)) return word;
      return first.toUpperCase() + rest.toLowerCase();
    });
  }

  // canonicalNameLower → { displayName, primary: row, allRows: [...] }
  let featIndex = new Map();
  // canonical type (Title Case) → { count, raw: [original strings...] }
  let typeIndex = new Map();
  // sorted display names for the datalist
  let displayNames = [];

  function normalizeType(raw) {
    if (!raw) return null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;
    return titleCase(trimmed);
  }

  // Tag → Set<feat_id> for fast filtering, plus per-tag counts.
  const tagIndex = new Map();
  const tagCounts = new Map();

  function buildTagIndex() {
    const rows = DB.query(
      "SELECT t.tag, t.entry_id FROM tag t "
      + "JOIN entry e ON e.id = t.entry_id "
      + "WHERE e.type = 'feat' "
      + "AND (e.types_csv IS NULL OR e.types_csv NOT LIKE '%Monstrous Variant%')"
    );
    for (const r of rows) {
      if (!tagIndex.has(r.tag)) tagIndex.set(r.tag, new Set());
      tagIndex.get(r.tag).add(r.entry_id);
      tagCounts.set(r.tag, (tagCounts.get(r.tag) || 0) + 1);
    }
  }

  function buildIndex() {
    // Query the unified `entry` table for PLAYER-SELECTABLE feats only.
    //   * Skill tricks moved to the Special Abilities picker (2026-05-17).
    //   * ACFs (type='acf') are NOT feats — they're class-feature swaps,
    //     surfaced in their proper home (class-variants.js → class-picker
    //     info panel). Excluded here 2026-06-16 (Ryan) so they stop
    //     masquerading as feats in this list.
    //   * Dungeonscape "Alternative Feats: <monster>" sidebars carry
    //     types_csv='Monstrous Variant' — they're monster-customization
    //     feat SETS, not selectable feats. Filtered out (same change).
    //     NB: this is deliberately narrow — real monster feats
    //     (types_csv 'Monstrous' / 'Monster' / 'Monstrous, Dragon') stay,
    //     since monster PCs take them.
    // Ties between same-named feats resolve to 3.5 first, then newest
    // publication date.
    const rows = DB.query(
      "SELECT e.id AS feat_id, e.name, e.version, e.types_csv, e.source " +
      "FROM entry e " +
      "LEFT JOIN book b ON b.name = e.source " +
      "WHERE e.type = 'feat' " +
      "AND (e.types_csv IS NULL OR e.types_csv NOT LIKE '%Monstrous Variant%') " +
      "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
      "         b.publication_date DESC, " +
      "         e.name COLLATE NOCASE"
    );
    featIndex = new Map();
    typeIndex = new Map();
    for (const r of rows) {
      if (!r.name) continue;
      if (window.BookFilter && !window.BookFilter.allowsEntry({...r, type: 'feat'})) continue;
      const key = r.name.toLowerCase();
      const display = titleCase(r.name);
      if (!featIndex.has(key)) {
        featIndex.set(key, { displayName: display, primary: r, allRows: [r] });
      } else {
        featIndex.get(key).allRows.push(r);
      }
      if (r.types_csv) {
        for (const t of String(r.types_csv).split(/\s*,\s*/)) {
          const norm = normalizeType(t);
          if (!norm) continue;
          if (!typeIndex.has(norm)) typeIndex.set(norm, 0);
          typeIndex.set(norm, typeIndex.get(norm) + 1);
        }
      }
    }
    displayNames = [...featIndex.values()]
      .map(v => v.displayName)
      .sort((a, b) => a.localeCompare(b));
    console.log(`[feat-picker] indexed ${rows.length} feat rows → ` +
      `${featIndex.size} distinct feats, ${typeIndex.size} types`);
  }

  // Returns true iff `entry`'s types include the chosen type (case-
  // insensitive). "" = no filter (Any).
  function matchesType(entry, chosenType) {
    if (!chosenType) return true;
    const raw = entry.primary.types_csv || '';
    return String(raw)
      .split(/\s*,\s*/)
      .map(t => normalizeType(t))
      .some(t => t && t.toLowerCase() === chosenType.toLowerCase());
  }

  // Match a feat entry against a set of positive tags + negative
  // (excluded) tags + combine mode.
  //   positives: array of tag names (matches required per mode)
  //   negatives: array of tag names (matches are EXCLUDED)
  //   mode: 'and' (all positives must match) | 'or' (any positive matches)
  // A feat matches a tag if ANY of its versioned rows (3.5 or 3.0)
  // carries that tag. With only negatives selected, all feats pass
  // the positive check trivially — exclusions then thin the list.
  function matchesTags(entry, positives, negatives, mode) {
    const hasTag = (t) => {
      const set = tagIndex.get(t);
      return set && entry.allRows.some(r => set.has(r.feat_id));
    };
    if (positives && positives.length) {
      const ok = mode === 'or'
        ? positives.some(hasTag)
        : positives.every(hasTag);
      if (!ok) return false;
    }
    if (negatives && negatives.length) {
      if (negatives.some(hasTag)) return false;
    }
    return true;
  }

  function refreshDatalist(datalist, chosenType, positives, negatives, tagMode) {
    datalist.innerHTML = '';
    const matchedNames = [];
    for (const display of displayNames) {
      const entry = featIndex.get(display.toLowerCase());
      if (!entry) continue;
      if (!matchesType(entry, chosenType)) continue;
      if (!matchesTags(entry, positives, negatives, tagMode)) continue;
      const opt = document.createElement('option');
      opt.value = display;
      // Don't set opt.label — Firefox renders it as visible suggestion
      // text alongside the value, so a label like "General, Fighter"
      // looks like the completion text rather than metadata. (Same
      // bug we hit on soulmeld-picker.) Feat-type info is already
      // shown in the info panel below.
      datalist.appendChild(opt);
      matchedNames.push(display);
    }
    return matchedNames;
  }

  function fullFeatRow(featId) {
    // The picker uses {prerequisites, benefit, normal, special,
    // description} — all live inside entry.data as JSON. tables is
    // the structured data-table list (Track, Investigate, …) that
    // RichText renders below the prose.
    const row = DB.queryOne(
      "SELECT id AS feat_id, name, source, version, types_csv, "
      + "json_extract(data, '$.prerequisites') AS prerequisites, "
      + "json_extract(data, '$.benefit')       AS benefit, "
      + "json_extract(data, '$.normal')        AS normal, "
      + "json_extract(data, '$.special')       AS special, "
      + "json_extract(data, '$.description')   AS description, "
      + "json_extract(data, '$.tables')        AS tables_json "
      + "FROM entry WHERE id = ?", [featId]);
    return row;
  }

  // ---- Repeatable feats ---------------------------------------------
  // Some feats are explicitly takeable more than once — Toughness, Skill
  // Focus, Weapon Focus, Extra Turning, 266 of them. The picker used to
  // refuse any name already in the Feats list, so the SECOND copy was
  // unreachable from the picker and had to be hand-typed.
  //
  // The DB carries no `repeatable` flag: the fact lives in the book's own
  // prose ("You can gain this feat multiple times"). So we read the prose,
  // with a deliberately narrow rule — a take-VERB whose OBJECT is the feat
  // itself. That object test is what separates "you can take this feat
  // twice" from Twin Spell's "the spell takes effect twice"; the negation
  // test keeps "you may NOT select this feat more than once" (Dauntless,
  // Greater Resiliency, Primary Contact) out; and the rate-limit test
  // keeps "no more than once per round" (Stunning Fist, Combat Reflexes)
  // out. Checked against all 2,316 feat rows, both directions — the
  // known-answer set lives in tests/test_pickers.js.
  const REPEAT_PHRASE =
    /\b(?:multiple times|more than once|twice|up to (?:two|three|four|five|six|\d+) times)\b/i;
  const TAKE_VERB =
    /\b(?:gain|gains|gained|take|takes|taken|select|selects|selected|choose|chooses|chosen|acquire|acquires)\b/gi;
  const NEGATION = /\b(?:not|never|cannot|can't)\b/i;
  // "more than once per round" / "twice as long" are rate limits on USING
  // the feat, not permission to take it again.
  const RATE_LIMIT =
    /^(?:more than once|twice)\s+(?:per|in|on|against|a\b|each|as)/i;

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function isRepeatableText(text, name) {
    // The verb's object must be the feat: nothing, "it", "this/the feat",
    // or the feat's own name ("You can gain Extra Turning multiple times").
    const objRe = new RegExp(
      '^(?:it|(?:this|the|a|an)?\\s*(?:' + escapeRe(name || '') +
      ')?\\s*(?:bonus\\s+)?(?:feat)?s?)$', 'i');
    for (const sent of String(text || '').split(/(?<=[.!?])\s+/)) {
      const m = REPEAT_PHRASE.exec(sent);
      if (!m) continue;
      const head = sent.slice(0, m.index);
      // Last take-verb before the phrase.
      TAKE_VERB.lastIndex = 0;
      let v = null, mm;
      while ((mm = TAKE_VERB.exec(head))) v = mm;
      if (!v) continue;
      const gap = head.slice(v.index + v[0].length).trim()
        .replace(/,+$/, '').trim();
      if (!objRe.test(gap)) continue;
      if (RATE_LIMIT.test(sent.slice(m.index))) continue;
      if (NEGATION.test(head.slice(Math.max(0, v.index - 30), v.index))) continue;
      return true;
    }
    return false;
  }

  // `full` is a fullFeatRow() result (or null for a homebrew / unmatched
  // name, which is treated as NOT repeatable — we have no text to read).
  function isRepeatableFeat(full, name) {
    if (!full) return false;
    return ['special', 'benefit', 'description'].some(
      k => isRepeatableText(full[k], name || full.name));
  }

  function init() {
    const feats = document.querySelector('#tab-feats .section');
    const addBtn = document.getElementById('btn-add-feat');
    if (!feats || !addBtn) {
      console.warn('[feat-picker] feats UI not found');
      return;
    }
    buildIndex();
    buildTagIndex();

    // Build type-filter options from index. Alphabetical order so the
    // user can scan to a specific type (Fighter / Metamagic / etc.)
    // without scrubbing past whatever happens to be most common. The
    // `(N)` count suffix on each option still surfaces relative size.
    const sortedTypes = [...typeIndex.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]));
    // Every tag — see the note in spell-picker.js. The old `>= 5` floor hid
    // 46 of the 185 feat tags (dragonmark, tattoo, action-point, the four
    // tob-* discipline tags), which is exactly the set a player would think
    // to type.
    const sortedTags = [...tagCounts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]));

    // Collapsible: the lookup is mostly used at level-up, so default it
    // folded so the feats list + anything stacked below stays visible.
    // `picker-section` gives it the same disclosure styling as the
    // Template / Class / Bloodline lookups.
    const wrap = document.createElement('details');
    wrap.className = 'feat-picker picker-section';
    wrap.style.cssText = 'margin-bottom:0.5rem;';
    wrap.innerHTML = `
      <summary>Feat Lookup</summary>
      <div style="display:flex;gap:0.4rem;align-items:flex-end;flex-wrap:wrap">
        <div class="field" style="flex:2 1 14rem;min-width:12rem">
          <label>Feat name</label>
          <input type="text" id="feat-lookup" list="feat-options"
                 placeholder="e.g. Power Attack" autocomplete="off">
          <datalist id="feat-options"></datalist>
        </div>
        <div class="field" style="flex:1 1 8rem;min-width:7rem">
          <label>Type Filter</label>
          <select id="feat-lookup-type">
            <option value="">Any type</option>
            ${sortedTypes.map(([t, c]) =>
              `<option value="${t}">${t} (${c})</option>`
            ).join('')}
          </select>
        </div>
        <div class="field" style="flex:1 1 14rem;min-width:11rem">
          <label>Tags</label>
          <div id="feat-lookup-tag-host"></div>
        </div>
        <div class="field" style="flex:1 1 8rem;min-width:7rem">
          <label>Section</label>
          <select id="feat-lookup-section" title="Add into one of the Feats list's named sections"></select>
        </div>
        <button type="button" id="feat-lookup-add" class="btn-add"
                style="height:2rem">+ Add to Feats</button>
      </div>
      <div id="feat-info"
           style="display:none;font-size:0.85em;color:var(--gray-ccc);margin-top:0.4rem">
      </div>
    `;
    addBtn.parentElement.insertBefore(wrap, addBtn);

    const featInput = document.getElementById('feat-lookup');
    const typeSelect = document.getElementById('feat-lookup-type');
    // Multi-tag chip-input filter (replaces the old single-tag select).
    const tagHost   = document.getElementById('feat-lookup-tag-host');
    const tagFilter = (typeof TagFilter !== 'undefined' && tagHost)
      ? TagFilter.attach(tagHost, {
          tags: sortedTags,
          placeholder: 'Filter by tag(s)…',
          onChange: () => applyFilters(),
        })
      : null;
    const addLookupBtn = document.getElementById('feat-lookup-add');
    const info = document.getElementById('feat-info');
    const datalist = document.getElementById('feat-options');
    // Named sections (report rmx3ywr4n-jgtx): the Feats list's headers.
    const sectionSelect = document.getElementById('feat-lookup-section');
    const fillSections = () => {
      if (typeof Feats !== 'undefined' && Feats.fillSectionSelect) {
        Feats.fillSectionSelect(sectionSelect, 'feats-container');
      }
    };
    fillSections();
    sectionSelect.addEventListener('focus', fillSections);
    document.addEventListener('feat-sections-changed', (e) => {
      if (!e.detail || e.detail.list === 'feats-container') fillSections();
    });

    // Shared browsing-chip helper — surfaces the current filter's
    // matches as a click-to-pick chip wall below the picker bar.
    // See picker-results.js for the rendering contract.
    //
    // Chip click: set value + show info DIRECTLY, but don't dispatch
    // 'input' — the input event would re-narrow the chip wall to the
    // picked entry. Matches spell-picker's behavior (chip wall stays
    // open after a pick, so the user can scan / re-pick).
    const results = (typeof PickerResults !== 'undefined')
      ? PickerResults.attach(wrap, {
          itemNoun: 'feat',
          onPick: (name) => {
            featInput.value = name;
            updateInfo();
            featInput.focus();
          },
        })
      : null;

    function refreshPlaceholder(n) {
      const parts = [];
      if (typeSelect.value) parts.push(typeSelect.value);
      if (tagFilter && tagFilter.hasFilter()) {
        const positives = tagFilter.getSelected();
        const negatives = tagFilter.getExcluded();
        const joiner = tagFilter.getMode() === 'or' ? ' | ' : ' + ';
        const sub = [];
        if (positives.length) sub.push(positives.join(joiner));
        for (const n of negatives) sub.push('−' + n);
        parts.push('tag:' + sub.join(' '));
      }
      featInput.placeholder = parts.length
        ? `${n} ${parts.join(' + ')} feat${n === 1 ? '' : 's'}`
        : 'e.g. Power Attack';
    }
    function applyFilters() {
      const positives = tagFilter ? tagFilter.getSelected() : [];
      const negatives = tagFilter ? tagFilter.getExcluded() : [];
      const tagMode   = tagFilter ? tagFilter.getMode()     : 'and';
      const names = refreshDatalist(
        datalist, typeSelect.value, positives, negatives, tagMode);
      refreshPlaceholder(names.length);
      if (results) results.render(names, { typedFilter: featInput.value.trim() });
    }

    // Contextual tag counts — refresh per-tag counts in the dropdown
    // to reflect ONLY entries that pass the type + name filters
    // (deliberately ignoring the tag filter itself). Mirrors the
    // spell-picker pattern; without this, the autocomplete shows
    // global counts and the user can't see how many fighter-bonus
    // feats exist in the current type-restricted view.
    function refreshTagCounts() {
      if (!tagFilter || typeof tagFilter.setCounts !== 'function') return;
      const chosenType = typeSelect.value;
      const typedRaw = (featInput.value || '').trim().toLowerCase();
      // Skip when neither type nor name narrows — globals are correct.
      if (!chosenType && !typedRaw) return;
      const tally = new Map();
      for (const display of displayNames) {
        const entry = featIndex.get(display.toLowerCase());
        if (!entry) continue;
        if (!matchesType(entry, chosenType)) continue;
        if (typedRaw && !display.toLowerCase().includes(typedRaw)) continue;
        for (const tag of (entry.tags || [])) {
          tally.set(tag, (tally.get(tag) || 0) + 1);
        }
      }
      tagFilter.setCounts(tally);
    }

    applyFilters();

    typeSelect.addEventListener('change', applyFilters);
    typeSelect.addEventListener('change', refreshTagCounts);
    // (Tag changes are wired via TagFilter's onChange callback above.)
    // Re-render chips when the user types — substring filter on names
    // so the chip wall tracks what they're looking for.
    featInput.addEventListener('input', applyFilters);
    featInput.addEventListener('input', refreshTagCounts);

    // Rebuild the index when the active book set changes so the
    // datalist reflects only in-scope sources.
    document.addEventListener('book-filter-changed', () => {
      buildIndex();
      applyFilters();
    });

    function updateInfo() {
      const typed = featInput.value.trim();
      if (!typed) { info.style.display = 'none'; info.innerHTML = ''; return; }
      const entry = featIndex.get(typed.toLowerCase());
      if (!entry) { info.style.display = 'none'; info.innerHTML = ''; return; }
      const full = fullFeatRow(entry.primary.feat_id);
      if (!full) { info.style.display = 'none'; info.innerHTML = ''; return; }

      const bits = [];
      // Title line: bold name + source attribution. Edition pill
      // (3.0 / non-3.5) attaches at the panel root via attach() below.
      const srcSuffix = full.source ? ` <span style="opacity:.7; font-size:0.9em">— ${escapeHtml(full.source)}</span>` : '';
      bits.push(`<b>${escapeHtml(entry.displayName)}</b>${srcSuffix}`);
      if (full.types_csv) {
        const types = String(full.types_csv).split(/\s*,\s*/)
          .map(t => normalizeType(t)).filter(Boolean).join(', ');
        if (types) bits.push(`<b>Type:</b> ${escapeHtml(types)}`);
      }
      if (full.prerequisites && full.prerequisites.trim()) {
        // Live ✓/✗/? check against the current character state.
        // Warn-only — never blocks. See feat-prereqs.js for parser
        // coverage and known limitations.
        //
        // The pill-enriched prereq text uses Lookup's renderer when
        // available (2026-05-24): feat-name chunks become clickable
        // pills that expand the linked feat inline in the .lookup-
        // see-also-expansions container we tack on below. The atom
        // chips from FeatPrereqs (with ✓/✗ status) stay; pills are
        // for navigation, atoms are for status.
        const pillText = (window.Lookup && Lookup.renderPrereqWithPills)
          ? Lookup.renderPrereqWithPills(full.prerequisites,
              { selfId: full.feat_id, source: full.source })
          : escapeHtml(full.prerequisites);
        if (typeof FeatPrereqs !== 'undefined') {
          const ev = FeatPrereqs.evaluate(full.prerequisites);
          const sumSym = ev.summary.label;
          const sumCls = `fp-summary fp-summary-${ev.summary.status}`;
          // M8 (2026-05-16 play-feel pass): for single-atom prereqs the
          // summary line repeats verbatim what the per-atom chip says
          // ("Prereq: ✓ Str 13" + "✓ Str 13 — have 16"). Drop the
          // summary in that case and surface only the chip — its value-
          // hint suffix is more informative anyway. For multi-atom
          // prereqs (Cleave: Str 13 + Power Attack) the summary's raw
          // text helps readability, so keep both.
          //
          // For multi-atom prereqs, the previously plain-text line
          // becomes pillText so feat names in the prereq are clickable.
          if (ev.atoms && ev.atoms.length === 1) {
            // Render ONLY the chip — its value-hint suffix already shows
            // the prereq verbatim, so appending pillText would repeat it
            // (the "Str 13" twice bug, fixed 2026-05-29).
            bits.push(
              `<div class="lookup-rule-see-also" style="margin:0">` +
              `<b>Prereq:</b> <span class="fp-atoms">${ev.html}</span>` +
              `</div>`
            );
          } else {
            bits.push(
              `<div class="lookup-rule-see-also" style="margin:0">` +
              `<b>Prereq:</b> <span class="${sumCls}">${sumSym}</span> ` +
              pillText + `<br>` +
              `<span class="fp-atoms">${ev.html}</span>` +
              `</div>`
            );
          }
        } else {
          bits.push(
            `<div class="lookup-rule-see-also" style="margin:0">` +
            `<b>Prereq:</b> ` + pillText +
            `</div>`
          );
        }
      }
      if (full.benefit && full.benefit.trim()) {
        bits.push(`<b>Benefit:</b> ${escapeHtml(full.benefit)}`);
      }
      if (full.normal && full.normal.trim()) {
        bits.push(`<b>Normal:</b> ${escapeHtml(full.normal)}`);
      }
      if (full.special && full.special.trim()) {
        bits.push(`<b>Special:</b> ${escapeHtml(full.special)}`);
      }
      // Structured data tables (Track DCs, Investigate modifiers, …).
      if (full.tables_json && window.RichText) {
        try {
          const tablesHtml = RichText.renderTables(JSON.parse(full.tables_json));
          if (tablesHtml) bits.push(tablesHtml);
        } catch (e) { /* malformed tables JSON — skip */ }
      }
      // Required by — feats whose prereq chain includes this one.
      // Same pill UX as the prereq feats above; they share the
      // wireSeeAlsoPills click handler attached below.
      if (window.Lookup && Lookup.findFeatsRequiring && Lookup.renderSeeAlsoRow) {
        const deps = Lookup.findFeatsRequiring(full.name);
        if (deps.length) {
          bits.push(Lookup.renderSeeAlsoRow('Required by', deps,
            { id: full.feat_id, source: full.source, preferTypes: ['feat'] }));
        }
      }
      // "This feat works like Cleave, except…" — the base feat, inline. The
      // picker is a primary way of FINDING things, so it should surface as
      // much as the lookup does (Ryan, 2026-08-23). NB a feat's rules text is
      // in `benefit`, which is why the whole row is handed over rather than
      // just a description.
      if (window.Lookup && Lookup.renderBaseReference) {
        const baseRef = Lookup.renderBaseReference({
          id: entry.primary.feat_id, name: full.name, source: full.source,
          description: full.description, benefit: full.benefit,
        }, 'feat');
        if (baseRef) bits.push(baseRef);
      }
      info.innerHTML = bits.join('<br>');
      // Activate pill click handler — toggles inline-expanded views
      // of linked feats below their pill row.
      if (window.Lookup && Lookup.wireSeeAlsoPills) {
        Lookup.wireSeeAlsoPills(info);
      }
      if (window.ErrataBadge) ErrataBadge.attach(info, entry.primary.feat_id);
      if (window.VersionBadge) VersionBadge.attach(info, full.version);
      info.style.display = 'block';
    }
    featInput.addEventListener('input', updateInfo);
    featInput.addEventListener('change', updateInfo);

    function flash(msg, color) {
      const note = document.createElement('div');
      note.style.cssText = `margin-top:0.3rem;color:${color};font-style:italic`;
      note.textContent = msg;
      info.appendChild(note);
      info.style.display = 'block';
      setTimeout(() => note.remove(), 3500);
    }

    addLookupBtn.addEventListener('click', () => {
      const typed = featInput.value.trim();
      if (!typed) { flash('Pick a feat first.', '#a66'); return; }
      // Use the canonical Title-Case display name if found in the index
      // so the entered text is consistent across DB-known feats; allow
      // fully custom ("homebrew") entries through unchanged.
      const entry = featIndex.get(typed.toLowerCase());
      const text = entry ? entry.displayName : typed;
      // Dedup vs existing feat-entries (case-insensitive whole-text match)
      // — UNLESS the book says the feat may be taken more than once, in
      // which case a second copy is exactly what the player wants.
      const existing = Array.from(
        document.querySelectorAll('#feats-container .feat-entry')
      ).map(t => (t.value || '').trim().toLowerCase());
      const copies = existing.filter(v => v === text.toLowerCase()).length;
      if (copies) {
        const full = entry ? fullFeatRow(entry.primary.feat_id) : null;
        if (!isRepeatableFeat(full, text)) {
          flash(`"${text}" already in Feats list.`, '#aa8');
          return;
        }
      }
      // Reuse the first empty row if there is one (so an initial blank
      // row added by app.js doesn't get left behind). Rebuild it through
      // addFeat rather than typing into its textarea — otherwise the row
      // stays a plain editable box while an appended one renders as the
      // structured read-only name + ⓘ + prereq badge, so the same pick
      // looked different depending on whether a blank row existed.
      // A chosen Section takes the row to the end of that section instead.
      const section = sectionSelect && sectionSelect.value ? sectionSelect.value : null;
      const blanks = Array.from(
        document.querySelectorAll('#feats-container .feat-entry')
      ).filter(t => !(t.value || '').trim());
      const row = Feats.addFeat(text, section ? { section }
        : (blanks.length ? { replaceRow: blanks[0].closest('.feat-row') } : {}));
      // Keep the recalc/audit chain firing the way the old in-place write
      // did — downstream listeners are delegated off `input`.
      row?.querySelector('.feat-entry')
        ?.dispatchEvent(new Event('input', { bubbles: true }));
      flash(copies
        ? `Added "${text}" again (copy ${copies + 1} — this feat may be ` +
          `taken more than once).`
        : `Added "${text}" to Feats.`, '#7a9');
    });
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Exposed so the repeatability rule can be exercised headlessly against
  // the real feat corpus (tests/test_pickers.js) rather than only through
  // the button that consumes it.
  window.FeatPicker = { isRepeatableFeat, isRepeatableText };

  DB.ready.then((db) => {
    if (db) init();
  });
})();
