// item-picker.js — Autocomplete item search + info panel + add buttons
// for Possessions or Magic Items. Injected into the Equipment tab
// above the existing "+ Add Item" button.
//
// Two destinations:
//   + Gear         → Equipment.addGearRow({ name, weight })  for ordinary
//                    possessions (weapons, mundane gear, consumables)
//   + Magic Item   → Equipment.addMagicItem({ name, weight, special })
//                    for items with a body slot or persistent properties
//
// Data quirks:
//   * Item `name` is stored UPPER CASE — Title-Case for display.
//   * Both 3.5 and 3.0 versions of many items exist — dedup with 3.5 win.
//   * `weight` is a free-form string ("1 lb", "—", "1/2 lb"); parsed to a
//      decimal pound value.
//   * `body_slot` is mostly NULL (parser data quality); we don't try to
//      auto-pick a slot for magic items — user picks via the existing
//      slot dropdown.
//
// UI inserted into the Possessions section (before #btn-add-gear):
//   #item-lookup           (input)   — name autocomplete
//   #item-lookup-type      (select)  — filter by item.type
//   #item-add-gear         (button)  — append to gear table
//   #item-add-magic        (button)  — append to magic items list
//   #item-info             (div)     — info panel
//   <datalist id="item-options">     — autocomplete options

(function () {
  if (!window.DB) {
    console.warn('[item-picker] DB module not loaded');
    return;
  }

  // canonical name (lowercase) → { displayName, primaryRow }
  let itemIndex = new Map();
  // Title-cased names for the datalist, sorted.
  let displayNames = [];
  // type → count
  let typeIndex = new Map();

  const SMALL_WORDS = new Set([
    'of','the','and','or','a','an','in','on','to','for','with','by','at','from','as','is',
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

  // "1 lb", "1.5 lb", "—", "1/2 lb", "" → number (pounds, 0 if unknown).
  function parseWeight(s) {
    if (!s) return 0;
    const t = String(s).trim().toLowerCase();
    if (!t || t === '—' || t === '-' || t === 'negligible') return 0;
    // "1/2 lb" or "1/4 lb"
    const frac = t.match(/^(\d+)\s*\/\s*(\d+)/);
    if (frac) return parseInt(frac[1], 10) / parseInt(frac[2], 10);
    // "1 lb", "10 lb.", "1.5 lb"
    const num = t.match(/(\d+(?:\.\d+)?)/);
    if (num) return parseFloat(num[1]) || 0;
    return 0;
  }

  // Parse the headline gp cost of an item from its price/cost string.
  // Returns a number (gp) or null if the value can't be resolved — null
  // means "unknown", and excludes the item from any cost-filter query
  // so the user doesn't have to wade through "—" / "varies" rows.
  //
  // Shape catalog (from sweep across all 4,258 item rows):
  //   simple   3,432 — "2,500 gp", "+50 gp"
  //   compound   102 — "500 gp (least) / 2,000 gp (lesser) / 6,000 gp (greater)"
  //   no-gp      416 — "—", "varies", "2 sp", or other rare units
  //   plus        32 — "+1,000 gp per upgrade"
  //   none       110 — no price/cost at all
  //
  // Strategy: take the FIRST "N gp" match (handles compound tiers
  // and "+N gp" prefixes uniformly). For sp/cp/pp-only entries
  // (mundane sub-gp gear) convert to fractional gp. Everything else
  // returns null so the filter ignores it.
  function parseGpCost(s) {
    if (s == null) return null;
    const t = String(s).trim().toLowerCase();
    if (!t || t === '—' || t === '-' || t.startsWith('varies')) return null;
    // Strip commas so 2,500 parses as 2500. Keep the "+" sign for
    // bonus-only prices like "+50 gp" — treat as the additive amount.
    const cleaned = t.replace(/,/g, '');
    // First "N gp" or "N.N gp" match wins. The leading "+?" matches
    // bonus-only prices uniformly.
    const gp = cleaned.match(/\+?(\d+(?:\.\d+)?)\s*gp\b/);
    if (gp) return parseFloat(gp[1]);
    // Fall back to sp / cp / pp for mundane sub-gp gear.
    //   1 gp = 10 sp = 100 cp; 1 pp = 10 gp.
    const pp = cleaned.match(/\+?(\d+(?:\.\d+)?)\s*pp\b/);
    if (pp) return parseFloat(pp[1]) * 10;
    const sp = cleaned.match(/\+?(\d+(?:\.\d+)?)\s*sp\b/);
    if (sp) return parseFloat(sp[1]) / 10;
    const cp = cleaned.match(/\+?(\d+(?:\.\d+)?)\s*cp\b/);
    if (cp) return parseFloat(cp[1]) / 100;
    return null;
  }

  // Parse the cost-filter input — same syntax as spell-picker's level
  // filter. Returns {min, max} (both inclusive, in gp), or null for
  // no constraint. Commas in the number are allowed (mirrors how
  // prices are naturally written) — "<=1,500" === "<=1500".
  function parseCostFilter(raw) {
    const s = String(raw || '').trim().replace(/,/g, '').replace(/\s+/g, '');
    if (!s) return null;
    const m = s.match(/^(<=|>=|<|>|≤|≥|=)?\s*(\d+(?:\.\d+)?)$/);
    if (!m) return null;
    const op = m[1] || '=';
    const n = parseFloat(m[2]);
    if (isNaN(n)) return null;
    switch (op) {
      case '<':  return { min: 0, max: n - 0.001 };
      case '<=': case '≤': return { min: 0, max: n };
      case '>':  return { min: n + 0.001, max: Infinity };
      case '>=': case '≥': return { min: n, max: Infinity };
      case '=':  default:  return { min: n, max: n };
    }
  }

  function buildIndex() {
    // Query the unified `entry` table. Tiebreak: 3.5 > 3.0, then by
    // newest publication date (so the most recent printing wins for
    // duplicate-named items). Pulls price + cost so we can index a
    // per-item gp value for the cost filter (parsed once at build
    // time so per-keystroke filter refreshes don't re-parse strings).
    const rows = DB.query(
      "SELECT e.id AS item_id, e.name, e.version, e.source, " +
      "       e.item_type AS type, e.type AS entry_type, " +
      "       e.price AS price_str, " +
      "       json_extract(e.data, '$.cost') AS cost_str " +
      "FROM entry e " +
      "LEFT JOIN book b ON b.name = e.source " +
      "WHERE e.type IN ('item', 'weapon', 'armor', 'gear') " +
      "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
      "         b.publication_date DESC, " +
      "         e.name COLLATE NOCASE"
    );
    itemIndex = new Map();
    typeIndex = new Map();
    for (const r of rows) {
      if (!r.name) continue;
      // r.type in this query is the user-facing item subtype
      // ("Wondrous", "Slot: Head", etc.) aliased from e.item_type;
      // the entry-table type lives in r.entry_type ('item' / 'weapon'
      // / 'armor' / 'gear'). Pass entry_type to allowsEntry so the
      // counterpart match keys correctly.
      if (window.BookFilter && !window.BookFilter.allowsEntry(
        { source: r.source, version: r.version, name: r.name,
          type: r.entry_type })) continue;
      const key = r.name.toLowerCase();
      if (!itemIndex.has(key)) {
        // Parse the gp cost ONCE at index time. price wins over cost
        // (price = retail/market for magic items; cost = craft cost
        // for mundane gear). Either falls back to null for "—" /
        // "varies" / unparseable shapes.
        const costGp = parseGpCost(r.price_str) ?? parseGpCost(r.cost_str);
        itemIndex.set(key, {
          displayName: titleCase(r.name),
          primaryRow: r,
          costGp,
        });
      }
      if (r.type) {
        typeIndex.set(r.type, (typeIndex.get(r.type) || 0) + 1);
      }
    }
    displayNames = [...itemIndex.values()]
      .map(v => v.displayName)
      .sort((a, b) => a.localeCompare(b));
    console.log(`[item-picker] indexed ${rows.length} item rows → ` +
      `${itemIndex.size} distinct items, ${typeIndex.size} types`);
  }

  // Body-slot inference for the "+ Magic Item" path (report rmsnu5814). The
  // DB's body_slot is mostly NULL (parser data quality), so resolve the worn
  // slot from body_slot text when present, else from the item NAME using the
  // DMG slot item-types (these mirror the DND35.itemSlots descriptions). Held /
  // unworn items (rods, wands, weapons, figurines) match nothing → '' (None),
  // which is the correct answer — the user can still pick a slot manually.
  const SLOT_TEXT_TO_ID = {
    head: "head", headband: "head", helm: "head", helmet: "head", hat: "head",
    circlet: "head", crown: "head", mask: "head", phylactery: "head",
    eye: "eyes", eyes: "eyes", goggles: "eyes", lenses: "eyes",
    neck: "neck", throat: "neck", amulet: "neck", necklace: "neck",
    periapt: "neck", medallion: "neck", brooch: "neck", scarab: "neck",
    shoulder: "shoulders", shoulders: "shoulders", back: "shoulders",
    cloak: "shoulders", cape: "shoulders", mantle: "shoulders",
    ring: "ring1", finger: "ring1",
    hand: "hands", hands: "hands", glove: "hands", gloves: "hands",
    gauntlet: "hands", gauntlets: "hands",
    arm: "arms", arms: "arms", wrist: "arms", wrists: "arms",
    bracers: "arms", bracer: "arms", bracelet: "arms",
    body: "body", robe: "body",
    torso: "torso", chest: "torso", vest: "torso", vestment: "torso", shirt: "torso",
    waist: "waist", belt: "waist", girdle: "waist",
    feet: "feet", foot: "feet", boots: "feet", shoes: "feet", slippers: "feet",
  };
  const NAME_SLOT_RULES = [
    [/\b(headband|helm|helmet|circlet|crown|diadem|mask|phylactery)\b/i, "head"],
    [/\bhat\b/i, "head"],
    [/\b(goggles|lenses|spectacles|monocle|eyepatch)\b/i, "eyes"],
    [/\b(amulet|necklace|periapt|medallion|brooch|torc|scarab|pendant|choker)\b/i, "neck"],
    [/\b(cloak|cape|mantle)\b/i, "shoulders"],
    [/\bring\b/i, "ring1"],
    [/\b(gauntlets?|gloves?)\b/i, "hands"],
    [/\b(bracers?|bracelets?|armbands?|vambraces)\b/i, "arms"],
    [/\brobe\b/i, "body"],
    [/\b(vestment|vest|shirt|tunic|jerkin)\b/i, "torso"],
    [/\b(belt|girdle|sash)\b/i, "waist"],
    [/\b(boots|shoes|slippers|sandals|anklets?)\b/i, "feet"],
  ];
  // Body slots that come in PAIRS. Rings are the only one in 3.5 — a character
  // wears two, and every rule above resolves a ring to "ring1" because the
  // inference works off the item's NAME and both slots are named the same
  // thing. So picking a second ring targeted the occupied slot and silently
  // replaced the first (report rmt7gwnx1).
  const PAIRED_SLOTS = { ring1: "ring2" };

  // Is a slot already holding something?
  //
  // ⚠ Must check BOTH places a worn item can live, because the sheet has two:
  // the paper-doll slot inputs (`#slot-ring1`), and the Magic Items list,
  // where each entry carries its OWN `.mi-slot` dropdown. The "+ Magic Item"
  // path this function serves writes to the SECOND one, so checking only the
  // first would have made this guard look right and never fire.
  function slotOccupied(id) {
    const el = document.getElementById(`slot-${id}`);
    if (el && String(el.value || "").trim()) return true;
    return [...document.querySelectorAll("#magic-items-container .magic-item-entry")]
      .some((entry) => {
        const sel = entry.querySelector(".mi-slot");
        if (!sel || sel.value !== id) return false;
        // An empty row that merely has a slot selected is not wearing anything.
        return !!String(entry.querySelector(".mi-name")?.value || "").trim();
      });
  }

  // Move to the free half of a paired slot when the inferred one is taken.
  // Only ever steps SIDEWAYS within a pair, and only when the first is full
  // and the second is empty — with both full it returns the original, so the
  // player still gets the normal "this slot is occupied" behaviour rather than
  // a silent no-op or a third ring appearing from nowhere.
  function resolvePairedSlot(id) {
    const partner = PAIRED_SLOTS[id];
    if (!partner) return id;
    if (slotOccupied(id) && !slotOccupied(partner)) return partner;
    return id;
  }

  function inferItemSlot(full, name) {
    const bs = String((full && full.body_slot) || "").toLowerCase().trim();
    if (bs) {
      if (SLOT_TEXT_TO_ID[bs]) return resolvePairedSlot(SLOT_TEXT_TO_ID[bs]);
      // body_slot may be a phrase ("throat (amulet)"); scan its word tokens.
      for (const tok of bs.split(/[^a-z]+/)) {
        if (tok && SLOT_TEXT_TO_ID[tok]) return resolvePairedSlot(SLOT_TEXT_TO_ID[tok]);
      }
    }
    for (const [re, id] of NAME_SLOT_RULES) {
      if (re.test(name || "")) return resolvePairedSlot(id);
    }
    return "";
  }

  function fullItemRow(itemId) {
    // Per-field columns aliased from entry + JSON sub-fields. The
    // armor_* / damage_* / category / entry_kind fields drive the H3
    // worn-armor / weapon routing buttons (added 2026-05-16).
    return DB.queryOne(
      "SELECT id AS item_id, name, source, version, "
      + "item_type AS type, body_slot, aura, caster_level, price, weight, "
      + "json_extract(data, '$.prerequisites')         AS prerequisites, "
      + "json_extract(data, '$.cost')                  AS cost, "
      + "json_extract(data, '$.description')           AS description, "
      + "json_extract(data, '$.category')              AS category, "
      + "type                                          AS entry_kind, "
      + "json_extract(data, '$.armor_bonus')           AS armor_bonus, "
      + "json_extract(data, '$.armor_check_penalty')   AS armor_check_penalty, "
      + "json_extract(data, '$.arcane_spell_failure')  AS arcane_spell_failure, "
      + "json_extract(data, '$.max_dex')               AS max_dex, "
      + "json_extract(data, '$.damage_medium')         AS damage_medium, "
      + "json_extract(data, '$.damage_small')          AS damage_small, "
      + "json_extract(data, '$.critical')              AS critical, "
      + "json_extract(data, '$.range_increment')       AS range_increment, "
      // `type` above is the entry.item_type COLUMN — the item CATEGORY
      // ("Weapon", "Wondrous Item"), which is what the affix routing and the
      // info panel's Type line want. A weapon's DAMAGE type
      // (Piercing/Slashing/Bludgeoning) is a different thing and lives in the
      // JSON blob. Aliasing them both to `type` is why the attack row's Type
      // field read "Weapon" instead of "Piercing" (report fms3gefge-2qzn).
      //
      // ⚠ READ `damage_type`, NOT `type` (2026-09-16). That earlier fix aliased
      // the RIGHT column to the WRONG field: `$.type` on a weapon holds the
      // damage type in only 79 entries and the item CATEGORY in others, so the
      // attack row went on reading "Weapon" for any weapon whose extraction
      // filed the category there (XPH's Gythka, Chatkcha, Silver Sword — and
      // XPH wins the recency tiebreak over Savage Species, which has the same
      // weapons correct). The DB now coerces `weapon.type` -> `damage_type` by
      // value (normalize_schema._resolve_weapon_type), so the canonical name is
      // the one to read. `$.type` stays as a FALLBACK so an older deployed
      // dnd35.db still resolves.
      + "COALESCE(json_extract(data, '$.damage_type'), "
      +          "json_extract(data, '$.type'))        AS damage_type, "
      // Weapon special qualities ("Reach, Trip, Disarm, Finesse", "Double").
      + "json_extract(data, '$.special')               AS special, "
      + "json_extract(data, '$.tables')                AS tables_json "
      + "FROM entry WHERE id = ?", [itemId]);
  }

  // Tag → Set<item_id> and per-tag counts for fast filtering.
  const tagIndex = new Map();
  const tagCounts = new Map();

  function buildTagIndex() {
    const rows = DB.query(
      "SELECT t.tag, t.entry_id FROM tag t "
      + "JOIN entry e ON e.id = t.entry_id "
      + "WHERE e.type IN ('item','weapon','armor','gear')"
    );
    for (const r of rows) {
      if (!tagIndex.has(r.tag)) tagIndex.set(r.tag, new Set());
      tagIndex.get(r.tag).add(r.entry_id);
      tagCounts.set(r.tag, (tagCounts.get(r.tag) || 0) + 1);
    }
  }

  // Build the tag-filter test from positive + negative selections.
  // Returns { include, exclude } where:
  //   include — Set of item_ids that MUST contain this id, or null
  //             if there are no positive filters (any id passes).
  //   exclude — Set of item_ids that MUST NOT contain this id (the
  //             union of every negated tag's id set), or null when
  //             no negatives.
  // Returns null when no filter at all. Letting the caller check
  // both sides explicitly correctly handles untagged items in the
  // all-negative case (they pass because they're in neither set).
  function buildTagFilter(positives, negatives, mode) {
    const havePos = positives && positives.length;
    const haveNeg = negatives && negatives.length;
    if (!havePos && !haveNeg) return null;

    let include = null;
    if (havePos) {
      const sets = positives.map(t => tagIndex.get(t)).filter(Boolean);
      if (!sets.length) {
        // All positives unknown → no item can satisfy them.
        include = new Set();
      } else if (mode === 'or') {
        include = new Set();
        for (const s of sets) for (const id of s) include.add(id);
      } else {
        sets.sort((a, b) => a.size - b.size);
        include = new Set();
        for (const id of sets[0]) {
          let inAll = true;
          for (let i = 1; i < sets.length; i++) {
            if (!sets[i].has(id)) { inAll = false; break; }
          }
          if (inAll) include.add(id);
        }
      }
    }

    let exclude = null;
    if (haveNeg) {
      const sets = negatives.map(t => tagIndex.get(t)).filter(Boolean);
      if (sets.length) {
        exclude = new Set();
        for (const s of sets) for (const id of s) exclude.add(id);
      }
    }
    return { include, exclude };
  }

  // Armor/Shield property APPLICABILITY overlap (Ryan 2026-06-23): a property usable on
  // BOTH armor and shields carries BOTH the `armor-property` and `shield-property` tags,
  // so filtering the Type dropdown by "Armor Property" / "Shield Property" matches the
  // corresponding applicability TAG (= that-slot-only + both-applicable) rather than the
  // exact category. Every other type matches exactly as before.
  const PROPERTY_TYPE_TAG = {
    'Armor Property': 'armor-property',
    'Shield Property': 'shield-property',
  };
  function typeMatches(entry, chosenType) {
    if (!chosenType) return true;
    const tag = PROPERTY_TYPE_TAG[chosenType];
    if (tag) {
      const ids = tagIndex.get(tag);
      return !!ids && ids.has(entry.primaryRow.item_id);
    }
    return entry.primaryRow.type === chosenType;
  }

  function refreshDatalist(datalist, chosenType, positives, negatives,
                           tagMode, costFilter) {
    datalist.innerHTML = '';
    const tagF = buildTagFilter(positives, negatives, tagMode);
    const matchedNames = [];
    for (const display of displayNames) {
      const entry = itemIndex.get(display.toLowerCase());
      if (!entry) continue;
      if (!typeMatches(entry, chosenType)) continue;
      // Tag filter (positives + negatives + mode). Untagged items
      // pass the negatives check trivially because they're not in
      // any tag's id set.
      if (tagF) {
        const id = entry.primaryRow.item_id;
        if (tagF.include && !tagF.include.has(id)) continue;
        if (tagF.exclude && tagF.exclude.has(id)) continue;
      }
      // Cost filter: excludes items with no parseable price (treat
      // null as "out of range" rather than "matches anything", so
      // "<=1000 gp" doesn't sweep in every "—"-priced row).
      if (costFilter) {
        const c = entry.costGp;
        if (c == null) continue;
        if (c < costFilter.min || c > costFilter.max) continue;
      }
      const opt = document.createElement('option');
      opt.value = display;
      // No opt.label — Firefox renders it as visible suggestion text.
      datalist.appendChild(opt);
      matchedNames.push(display);
    }
    return matchedNames;
  }

  function init() {
    const addBtn = document.getElementById('btn-add-gear');
    if (!addBtn) {
      console.warn('[item-picker] #btn-add-gear not found');
      return;
    }
    buildIndex();
    buildTagIndex();

    // Alphabetical filter options so the user can scan to a specific
    // type / tag rather than scrubbing past the most-common ones.
    // Counts stay in the option label as `(N)` for relative-size cues.
    const sortedTypes = [...typeIndex.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]));
    // Every tag — see the note in spell-picker.js. The old `>= 5` floor hid
    // 36 of the 141 item tags (trip, sunder, slot-legs, martial-weapon).
    const sortedTags = [...tagCounts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]));

    const wrap = document.createElement('div');
    wrap.className = 'item-picker';
    wrap.style.cssText =
      'padding:0.5rem; margin-bottom:0.5rem; ' +
      'background:rgba(var(--overlay-rgb), 0.04); border-left:3px solid #6aaa8a; ' +
      'border-radius:3px;';
    wrap.innerHTML = `
      <div style="display:flex;gap:0.4rem;align-items:flex-end;flex-wrap:wrap">
        <div class="field" style="flex:2 1 14rem;min-width:12rem">
          <label>Item Lookup</label>
          <input type="text" id="item-lookup" list="item-options"
                 placeholder="e.g. Cloak of Resistance" autocomplete="off">
          <datalist id="item-options"></datalist>
        </div>
        <div class="field" style="flex:1 1 8rem;min-width:7rem">
          <label>Type Filter</label>
          <select id="item-lookup-type">
            <option value="">Any type</option>
            ${sortedTypes.map(([t, c]) =>
              `<option value="${escapeHtml(t)}">${escapeHtml(t)} (${c})</option>`
            ).join('')}
          </select>
        </div>
        <div class="field" style="flex:1 1 14rem;min-width:11rem">
          <label>Tags</label>
          <div id="item-lookup-tag-host"></div>
        </div>
        <div class="field field-sm" style="width:6.5rem"
             title="Cost in gp. Plain number = exact match; &lt;N / &lt;=N / &gt;N / &gt;=N to filter by range (commas ok). Items with no listed price are excluded by any cost filter.">
          <label>Cost (gp)</label>
          <input type="text" id="item-lookup-cost" value=""
                 placeholder="&le;5000"
                 autocomplete="off">
        </div>
        <button type="button" id="item-add-gear" class="btn-add"
                title="Add to Possessions list (mundane gear / weapons / consumables)"
                style="height:2rem">+ Gear</button>
        <button type="button" id="item-add-magic" class="btn-add"
                title="Add to Magic Items list (items with body slot or persistent effect)"
                style="height:2rem">+ Magic Item</button>
        <button type="button" id="item-add-armor-affix" class="btn-add"
                title="Append this affix to the Armor's Special Properties"
                style="height:2rem; display:none">+ Armor Affix</button>
        <button type="button" id="item-add-shield-affix" class="btn-add"
                title="Append this affix to the Shield's Special Properties"
                style="height:2rem; display:none">+ Shield Affix</button>
        <button type="button" id="item-equip-armor" class="btn-add"
                title="Equip as worn armor — fills Armor name/bonus/max DEX/check/spell-fail/weight"
                style="height:2rem; display:none">+ Equip Armor</button>
        <button type="button" id="item-equip-shield" class="btn-add"
                title="Equip as worn shield — fills Shield name/bonus/check/spell-fail/weight"
                style="height:2rem; display:none">+ Equip Shield</button>
        <button type="button" id="item-add-weapon" class="btn-add"
                title="Add a new attack row pre-filled with this weapon's damage / crit / type"
                style="height:2rem; display:none">+ Add as Weapon</button>
      </div>
      <div id="item-info"
           style="display:none;font-size:0.85em;color:var(--gray-ccc);margin-top:0.4rem">
      </div>
    `;
    addBtn.parentElement.insertBefore(wrap, addBtn);

    const itemInput     = document.getElementById('item-lookup');
    const typeSel       = document.getElementById('item-lookup-type');
    // Multi-tag chip-input filter (replaces the old single-tag select).
    const tagHost   = document.getElementById('item-lookup-tag-host');
    const tagFilter = (typeof TagFilter !== 'undefined' && tagHost)
      ? TagFilter.attach(tagHost, {
          tags: sortedTags,
          placeholder: 'Filter by tag(s)…',
          onChange: () => applyFilters(),
        })
      : null;
    const addGear       = document.getElementById('item-add-gear');
    const addMagic      = document.getElementById('item-add-magic');
    const addArmorAffix = document.getElementById('item-add-armor-affix');
    const addShieldAffix= document.getElementById('item-add-shield-affix');
    const equipArmor    = document.getElementById('item-equip-armor');
    const equipShield   = document.getElementById('item-equip-shield');
    const addWeapon     = document.getElementById('item-add-weapon');
    const info          = document.getElementById('item-info');
    const datalist      = document.getElementById('item-options');
    const costInput     = document.getElementById('item-lookup-cost');

    // Shared browsing-chip helper — same pattern as spell-picker.
    // Chip click: set value + show info DIRECTLY without dispatching
    // 'input' (which would narrow the chip wall to the picked entry).
    const results = (typeof PickerResults !== 'undefined')
      ? PickerResults.attach(wrap, {
          itemNoun: 'item',
          onPick: (name) => {
            itemInput.value = name;
            updateInfo();
            itemInput.focus();
          },
        })
      : null;

    // Contextual tag counts — refresh per-tag counts in the dropdown
    // to reflect ONLY items that pass the type + cost + name filters
    // (deliberately ignoring the tag filter itself). Matches the
    // spell-picker / feat-picker pattern. Items don't carry a
    // per-entry tag list; we compute candidate-ids from the filter
    // pass then intersect each tag's id-set against it.
    function refreshTagCounts() {
      if (!tagFilter || typeof tagFilter.setCounts !== 'function') return;
      const chosenType = typeSel.value;
      const costFilter = parseCostFilter(costInput.value);
      const typedRaw = (itemInput.value || '').trim().toLowerCase();
      // Skip when nothing narrows — globals are correct.
      if (!chosenType && !costFilter && !typedRaw) return;
      const candidateIds = new Set();
      for (const display of displayNames) {
        const entry = itemIndex.get(display.toLowerCase());
        if (!entry) continue;
        if (chosenType && entry.primaryRow.type !== chosenType) continue;
        if (costFilter) {
          const c = entry.costGp;
          if (c == null) continue;
          if (c < costFilter.min || c > costFilter.max) continue;
        }
        if (typedRaw && !display.toLowerCase().includes(typedRaw)) continue;
        candidateIds.add(entry.primaryRow.item_id);
      }
      const tally = new Map();
      for (const [tag, ids] of tagIndex.entries()) {
        let n = 0;
        const [small, big] = ids.size < candidateIds.size
          ? [ids, candidateIds] : [candidateIds, ids];
        for (const id of small) if (big.has(id)) n++;
        tally.set(tag, n);
      }
      tagFilter.setCounts(tally);
    }

    function applyFilters() {
      const costFilter = parseCostFilter(costInput.value);
      const positives = tagFilter ? tagFilter.getSelected() : [];
      const negatives = tagFilter ? tagFilter.getExcluded() : [];
      const tagMode   = tagFilter ? tagFilter.getMode() : 'and';
      const names = refreshDatalist(datalist, typeSel.value,
                                    positives, negatives, tagMode,
                                    costFilter);
      const n = names.length;
      const parts = [];
      if (typeSel.value) parts.push(typeSel.value);
      if (tagFilter && tagFilter.hasFilter()) {
        const joiner = tagMode === 'or' ? ' | ' : ' + ';
        const sub = [];
        if (positives.length) sub.push(positives.join(joiner));
        for (const t of negatives) sub.push('−' + t);
        parts.push('tag:' + sub.join(' '));
      }
      if (costFilter) {
        // Compact label: "≤5,000 gp", "≥1 gp", "100-500 gp", "500 gp".
        const fmt = (v) => v === Infinity ? '∞'
          : Math.abs(v - Math.round(v)) < 0.01
            ? Math.round(v).toLocaleString()
            : v.toFixed(2).replace(/\.?0+$/, '');
        let label;
        if (costFilter.min === 0 && costFilter.max !== Infinity) {
          label = `≤${fmt(costFilter.max)} gp`;
        } else if (costFilter.max === Infinity) {
          label = `≥${fmt(costFilter.min)} gp`;
        } else if (Math.abs(costFilter.min - costFilter.max) < 0.001) {
          label = `${fmt(costFilter.min)} gp`;
        } else {
          label = `${fmt(costFilter.min)}-${fmt(costFilter.max)} gp`;
        }
        parts.push(label);
      }
      itemInput.placeholder = parts.length
        ? `${n} ${parts.join(' + ')} item${n === 1 ? '' : 's'}`
        : 'e.g. Cloak of Resistance';
      if (results) results.render(names, { typedFilter: itemInput.value.trim() });
    }
    applyFilters();
    typeSel.addEventListener('change', applyFilters);
    typeSel.addEventListener('change', refreshTagCounts);
    // (Tag changes are wired via TagFilter's onChange callback above.)
    costInput.addEventListener('input', applyFilters);
    costInput.addEventListener('input', refreshTagCounts);
    // Re-render chips as the user types — substring filter on names.
    itemInput.addEventListener('input', applyFilters);
    itemInput.addEventListener('input', refreshTagCounts);

    document.addEventListener('book-filter-changed', () => {
      buildIndex();
      applyFilters();
    });

    // Detect whether `item_type` is an armor- or shield-affix. The DB
    // uses several near-synonyms ("Armor Special Ability", "Magic
    // Armor Property", "Armor Property" etc.) — match any of them.
    // Returns 'armor' / 'shield' / null.
    function affixCategory(itemType) {
      if (!itemType) return null;
      const t = String(itemType).toLowerCase();
      if (/(^|\b)(magic\s+)?armor\s+(property|special ability)\b/.test(t)) return 'armor';
      if (/(^|\b)(magic\s+)?shield\s+(property|special ability)\b/.test(t)) return 'shield';
      return null;
    }

    // H3 (2026-05-16 play-feel pass): classify the selected item to
    // pick which button(s) to surface. Returns one of:
    //   'affix-armor'   → "+ Armor Affix" (append to armor-special)
    //   'affix-shield'  → "+ Shield Affix" (append to shield-special)
    //   'armor'         → "+ Equip Armor" (populate worn-armor fields)
    //   'shield'        → "+ Equip Shield" (populate worn-shield fields)
    //   'weapon'        → "+ Add as Weapon" (new attack row)
    //   null            → fall back to default "+ Gear" / "+ Magic Item"
    // Driven by `entry_kind` (armor/weapon) + `category` (Shield vs
    // Light/Medium/Heavy Armor) when available, with the existing
    // item_type-based affix detection as the higher-precedence rule.
    function classifyItem(full) {
      if (!full) return null;
      const affix = affixCategory(full.type);
      if (affix === 'armor')  return 'affix-armor';
      if (affix === 'shield') return 'affix-shield';
      if (full.entry_kind === 'weapon') return 'weapon';
      if (full.entry_kind === 'armor') {
        const cat = String(full.category || '').toLowerCase();
        if (cat === 'shield') return 'shield';
        // Canonical category (2026-06-23 normalization) is plain "Armor" —
        // the weight class moved to tags (light-armor/medium-armor/…). The
        // legacy "Light/Medium/Heavy Armor" spellings are kept for older
        // blobs. (Regression found 2026-07-05: H3 playfeel red — every base
        // armor lost its + Equip Armor button after the canon deploy.)
        if (cat === 'armor' || /light armor|medium armor|heavy armor/.test(cat)) return 'armor';
        // "Armor Extra" → Masterwork upgrade, shield spikes, etc. —
        // not a base equip; fall through to Gear/Magic Item.
        return null;
      }
      return null;
    }

    // Show the right button(s) for the selected item and hide the rest.
    function updateActionButtons(full) {
      const kind = classifyItem(full);
      addArmorAffix.style.display  = kind === 'affix-armor'  ? '' : 'none';
      addShieldAffix.style.display = kind === 'affix-shield' ? '' : 'none';
      equipArmor.style.display     = kind === 'armor'        ? '' : 'none';
      equipShield.style.display    = kind === 'shield'       ? '' : 'none';
      addWeapon.style.display      = kind === 'weapon'       ? '' : 'none';
      // Hide generic destinations when we have a more specific routing.
      const hideDefaults = kind !== null;
      addGear.style.display  = hideDefaults ? 'none' : '';
      addMagic.style.display = hideDefaults ? 'none' : '';
    }
    // Legacy alias for the prior implementation. Routes through the new
    // classify path so the affix-only call sites keep working.
    function updateAffixButtons(itemType) {
      updateActionButtons(itemType ? { type: itemType } : null);
    }

    function updateInfo() {
      const typed = itemInput.value.trim();
      if (!typed) {
        info.style.display = 'none'; info.innerHTML = '';
        updateAffixButtons(null);
        return;
      }
      const entry = itemIndex.get(typed.toLowerCase());
      if (!entry) {
        info.style.display = 'none'; info.innerHTML = '';
        updateAffixButtons(null);
        return;
      }
      const full = fullItemRow(entry.primaryRow.item_id);
      if (!full) return;
      const bits = [];
      // Title line: bold name + source attribution. The VersionBadge
      // (3.0 pill) is attached at the panel root via attach() below
      // — replaces the old low-opacity "(3.5)" suffix.
      const srcSuffix = full.source ? ` <span style="opacity:.7; font-size:0.9em">— ${escapeHtml(full.source)}</span>` : '';
      bits.push(`<b>${escapeHtml(entry.displayName)}</b>${srcSuffix}`);
      if (full.type)         bits.push(`<b>Type:</b> ${escapeHtml(full.type)}`);
      if (full.body_slot)    bits.push(`<b>Slot:</b> ${escapeHtml(full.body_slot)}`);
      if (full.aura)         bits.push(`<b>Aura:</b> ${escapeHtml(full.aura)}`);
      if (full.caster_level) bits.push(`<b>CL:</b> ${escapeHtml(full.caster_level)}`);
      if (full.prerequisites) {
        // Item creation prereqs commonly mix feat names (Craft
        // Wondrous Item) and spell names (haste, resistance, fireball).
        // Use Lookup pills to make both clickable; non-matching chunks
        // ("creator must be good") render as plain text. Wrap in
        // .lookup-rule-see-also so the pill-click handler can find
        // the expansions container we attach inside renderPrereqWithPills.
        const pillText = (window.Lookup && Lookup.renderPrereqWithPills)
          ? Lookup.renderPrereqWithPills(full.prerequisites,
              { allowedTypes: ['feat', 'spell'], selfId: full.item_id, source: full.source })
          : escapeHtml(full.prerequisites);
        bits.push(
          `<div class="lookup-rule-see-also" style="margin:0">` +
          `<b>Prereq:</b> ${pillText}` +
          `</div>`
        );
      }
      if (full.price)        bits.push(`<b>Price:</b> ${escapeHtml(full.price)}`);
      if (full.weight)       bits.push(`<b>Weight:</b> ${escapeHtml(full.weight)}`);
      if (full.cost)         bits.push(`<b>Cost:</b> ${escapeHtml(full.cost)}`);
      // The whole description, paragraphs kept. It was cut at 400 characters
      // (report rmwq0462m-fzot), and never collapsed: a toggle hiding the rest
      // reads as the same truncation.
      if (full.description) {
        const prose = (window.RichText && RichText.formatFeatureText)
          ? RichText.formatFeatureText(full.description, { collapseAt: Infinity })
          : escapeHtml(full.description).replace(/\n/g, '<br>');
        bits.push(`<b>Description:</b> ${prose}`);
      }
      // Structured data tables (Bag of Holding types, Ioun Stones,
      // Rod of Wonder effects, material cost-modifier tables, …).
      if (full.tables_json && window.RichText) {
        try {
          const tablesHtml = RichText.renderTables(JSON.parse(full.tables_json));
          if (tablesHtml) bits.push(tablesHtml);
        } catch (e) { /* malformed tables JSON — skip */ }
      }
      // "As shadow, except…" — the base item or spell this one is a delta
      // against, inline. Thirteen magic items and one weapon do this, mostly
      // the DMG's armor/weapon special-ability ladders (Greater Acid
      // Resistance, Improved Ring of Jumping) and the staffs that reproduce
      // a spell.
      if (window.Lookup && Lookup.renderBaseReference) {
        const baseRef = Lookup.renderBaseReference({
          id: full.item_id, name: full.name, source: full.source,
          description: full.description,
        }, full.type || 'item');
        if (baseRef) bits.push(baseRef);
      }
      info.innerHTML = bits.join('<br>');
      // Activate see-also pill clicks (Craft feats + spell names in
      // the Prereq line).
      if (window.Lookup && Lookup.wireSeeAlsoPills) {
        Lookup.wireSeeAlsoPills(info);
      }
      if (window.ErrataBadge) ErrataBadge.attach(info, entry.primaryRow.item_id);
      if (window.VersionBadge) VersionBadge.attach(info, full.version);
      info.style.display = 'block';
      // Pass the full row (not just item_type) so classifyItem can use
      // entry_kind + category for the new armor/shield/weapon routing.
      updateActionButtons(full);
    }
    itemInput.addEventListener('input', updateInfo);
    itemInput.addEventListener('change', updateInfo);

    function flash(msg, color) {
      const note = document.createElement('div');
      note.style.cssText = `margin-top:0.3rem;color:${color};font-style:italic`;
      note.textContent = msg;
      info.appendChild(note);
      info.style.display = 'block';
      setTimeout(() => note.remove(), 3500);
    }

    function resolveTyped() {
      const typed = itemInput.value.trim();
      if (!typed) { flash('Pick an item first.', '#a66'); return null; }
      const entry = itemIndex.get(typed.toLowerCase());
      if (entry) {
        const full = fullItemRow(entry.primaryRow.item_id);
        // No copy of the description into the row: it was the first 200
        // characters and an ellipsis (report rmwq0462m-fzot), and the Magic
        // Items row has its own ⓘ that shows the whole rules text from the DB
        // — the name-plus-ⓘ pattern the mystery and vestige rows use (report
        // rmvtqiluq-430i). The Special box is left for the player's notes.
        return {
          name: entry.displayName,
          weight: parseWeight(full?.weight),
          special: '',
          slot: inferItemSlot(full, entry.displayName),
        };
      }
      // Custom / not-in-DB item — pass through with no detail (infer slot from name).
      return { name: typed, weight: 0, special: '', slot: inferItemSlot(null, typed) };
    }

    addGear.addEventListener('click', () => {
      const it = resolveTyped();
      if (!it) return;
      if (typeof Equipment?.addGearRow !== 'function') {
        flash('Equipment module unavailable.', '#a66');
        return;
      }
      Equipment.addGearRow({ name: it.name, weight: it.weight || '' });
      if (typeof Equipment.recalcWeight === 'function') Equipment.recalcWeight();
      flash(`Added "${it.name}" to Possessions.`, '#7a9');
    });

    addMagic.addEventListener('click', () => {
      const it = resolveTyped();
      if (!it) return;
      if (typeof Equipment?.addMagicItem !== 'function') {
        flash('Equipment module unavailable.', '#a66');
        return;
      }
      Equipment.addMagicItem({
        name: it.name,
        weight: it.weight || '',
        special: it.special,
        slot: it.slot || '',
      });
      flash(`Added "${it.name}" to Magic Items.`
        + (it.slot ? ` (slot: ${it.slot.replace(/\d+$/, '')})` : ''), '#7a9');
    });

    // Append affix name to the relevant Special Properties textarea
    // (`#armor-special` / `#shield-special`). Duplicates are allowed
    // — a +1 keen flaming holy weapon really does carry three lines.
    function appendAffix(targetId, label) {
      const it = resolveTyped();
      if (!it) return;
      const ta = document.getElementById(targetId);
      if (!ta) {
        flash(`No ${label} field on this sheet.`, '#a66');
        return;
      }
      const cur = String(ta.value || '').replace(/\s+$/, '');
      ta.value = cur ? `${cur}\n${it.name}` : it.name;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      // Equipment.recalc / Character.recalcAC pick up new special-
      // property text through the existing input listener delegation;
      // no explicit recalc call needed.
      flash(`Added "${it.name}" to ${label} Special Properties.`, '#7a9');
    }

    addArmorAffix.addEventListener('click',
      () => appendAffix('armor-special', 'Armor'));
    addShieldAffix.addEventListener('click',
      () => appendAffix('shield-special', 'Shield'));

    // ---- H3: worn-armor / worn-shield / weapon routing -----------------
    //
    // Helper to set a worn-equipment field, dispatch input/change so the
    // dependent calc fields (AC, ACP, ASF, weight) recompute.
    function setField(id, val) {
      const el = document.getElementById(id);
      if (!el) return false;
      el.value = val == null ? '' : String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    // Strip "30%" → 30, "-5" stays "-5", "4 lb." → 4.
    function numFromText(raw, fallback) {
      if (raw === null || raw === undefined) return fallback;
      const m = String(raw).match(/-?\d+(?:\.\d+)?/);
      return m ? Number(m[0]) : fallback;
    }

    equipArmor.addEventListener('click', () => {
      const typed = itemInput.value.trim();
      if (!typed) { flash('Pick an armor first.', '#a66'); return; }
      const entry = itemIndex.get(typed.toLowerCase());
      if (!entry) { flash('Unknown armor — fill the worn-armor fields manually.', '#a66'); return; }
      const full = fullItemRow(entry.primaryRow.item_id);
      if (!full) return;
      // Confirm before overwriting an already-equipped armor.
      const cur = document.getElementById('armor-name');
      if (cur && cur.value.trim() &&
          !confirm(`Replace currently-equipped "${cur.value}" with "${entry.displayName}"?`)) {
        return;
      }
      setField('armor-name', entry.displayName);
      setField('armor-type', full.category || '');
      setField('armor-ac-bonus', numFromText(full.armor_bonus, 0));
      if (full.max_dex !== null && full.max_dex !== undefined) {
        setField('armor-max-dex', full.max_dex);
      }
      setField('armor-check-pen', numFromText(full.armor_check_penalty, 0));
      setField('armor-spell-fail', numFromText(full.arcane_spell_failure, ''));
      setField('armor-weight', numFromText(full.weight, ''));
      // Ensure the "worn" checkbox is on so AC picks it up.
      const worn = document.getElementById('armor-worn');
      if (worn && !worn.checked) {
        worn.checked = true;
        worn.dispatchEvent(new Event('change', { bubbles: true }));
      }
      flash(`Equipped "${entry.displayName}".`, '#7a9');
    });

    equipShield.addEventListener('click', () => {
      const typed = itemInput.value.trim();
      if (!typed) { flash('Pick a shield first.', '#a66'); return; }
      const entry = itemIndex.get(typed.toLowerCase());
      if (!entry) { flash('Unknown shield — fill the worn-shield fields manually.', '#a66'); return; }
      const full = fullItemRow(entry.primaryRow.item_id);
      if (!full) return;
      const cur = document.getElementById('shield-name');
      if (cur && cur.value.trim() &&
          !confirm(`Replace currently-equipped "${cur.value}" with "${entry.displayName}"?`)) {
        return;
      }
      setField('shield-name', entry.displayName);
      setField('shield-ac-bonus', numFromText(full.armor_bonus, 0));
      setField('shield-check-pen', numFromText(full.armor_check_penalty, 0));
      setField('shield-spell-fail', numFromText(full.arcane_spell_failure, ''));
      setField('shield-weight', numFromText(full.weight, ''));
      const worn = document.getElementById('shield-worn');
      if (worn && !worn.checked) {
        worn.checked = true;
        worn.dispatchEvent(new Event('change', { bubbles: true }));
      }
      flash(`Equipped "${entry.displayName}".`, '#7a9');
    });

    // The damage-calculator die box wants ONE die expression. 128 of the DB's
    // 145 weapon damage values are exactly that; the other 17 are not, and
    // guessing at them is how a wrong number reaches a player:
    //
    //   '1d6/1d6'  double weapon, both ends alike  -> '1d6'  (unambiguous)
    //   '1d8/1d6'  double weapon, ends differ      -> null   (which end?)
    //   '1'        blowgun, flat damage            -> null   (not a die)
    //   '2d6 (single stick; +1d6 per additional…)' -> null   (prose)
    //   'Smoke (see text)'                         -> null
    //
    // Returning null leaves the box empty for the player to fill. The verbatim
    // damage string still lands in `.atk-damage` either way, so refusing here
    // loses nothing — it only declines to assert something we do not know.
    function calcDieFor(damage) {
      const d = String(damage == null ? '' : damage).trim();
      if (/^\d*d\d+$/i.test(d)) return d;
      const halves = d.split('/').map(s => s.trim());
      if (halves.length === 2 && halves[0] &&
          halves[0].toLowerCase() === halves[1].toLowerCase() &&
          /^\d*d\d+$/i.test(halves[0])) {
        return halves[0];
      }
      return null;
    }

    addWeapon.addEventListener('click', () => {
      const typed = itemInput.value.trim();
      if (!typed) { flash('Pick a weapon first.', '#a66'); return; }
      const entry = itemIndex.get(typed.toLowerCase());
      if (!entry) { flash('Unknown weapon — use "+ Gear" then add an attack manually.', '#a66'); return; }
      const full = fullItemRow(entry.primaryRow.item_id);
      if (!full) return;
      if (typeof Character?.addAttack !== 'function') {
        flash('Character module unavailable.', '#a66'); return;
      }
      // Pick damage column based on character size. Most builds are
      // Medium; Small characters (halflings, gnomes) get the smaller
      // damage die. Other sizes (Large+) need DM adjustment anyway.
      const sizeRaw = document.getElementById('char-size')?.value || 'Medium';
      const useSmall = String(sizeRaw).toLowerCase() === 'small';
      const damage = (useSmall ? full.damage_small : full.damage_medium)
        || full.damage_medium || full.damage_small || '';
      Character.addAttack({
        name: entry.displayName,
        damage: damage,
        // Seed the damage CALCULATOR's die box too, not just the free-text
        // Damage field (report rmt4j1oxc-a89y). Safe to do unasked because the
        // calculator is opt-in: it only drives `.atk-damage` while "fill
        // damage" is ticked, so an untouched row keeps the verbatim string
        // above and the player gains a pre-filled die when they tick it.
        damageCalc: { dice: calcDieFor(damage) },
        crit: full.critical || '',
        range: full.range_increment || '',
        // DAMAGE type, not the item category — see fullItemRow. This read
        // `full.type` (= entry.item_type) and so filled every attack row's
        // Type with the literal word "Weapon".
        type: full.damage_type || '',
        // The weapon's SPECIAL qualities ("Reach, Trip, Disarm, Finesse",
        // "Double", "Nonlethal") — the part that actually matters on an
        // attack row. This used to be `full.category`, which was informative
        // back when it held the raw proficiency group ("Simple Ranged"), but
        // the 2026-06-23 item-category canonization collapsed it to a
        // controlled vocabulary, so every weapon started auto-filling Notes
        // with the literal word "Weapon" (report fms3gefge-2qzn). `special`
        // is the string "None" for most weapons — that is not a note either.
        notes: (full.special && !/^none$/i.test(String(full.special).trim()))
          ? String(full.special).trim() : '',
      });
      // Also drop the weapon into the Possessions list so the weight
      // and inventory line are tracked. Player can remove if they're
      // not actually carrying it.
      if (typeof Equipment?.addGearRow === 'function') {
        Equipment.addGearRow({
          name: entry.displayName,
          weight: numFromText(full.weight, ''),
        });
        if (typeof Equipment.recalcWeight === 'function') Equipment.recalcWeight();
      }
      flash(`Added "${entry.displayName}" attack row + gear entry.`, '#7a9');
    });
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  DB.ready.then((db) => {
    if (db) init();
  });
})();
