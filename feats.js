// D&D 3.5 Character Sheet - Feats & Abilities Module

const Feats = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  // ---- Structured feat entries -----------------------------------------
  // A feat row whose name resolves to a real DB feat renders as a read-only
  // INFO BOX (name display + a specialization control for choice feats like
  // Skill Focus); homebrew / non-DB names stay editable text. The canonical
  // value still lives in a (hidden, for structured rows) `.feat-entry`
  // textarea — "Skill Focus (Diplomacy)" — so collectData /
  // getResolvedFeatBonuses / the ⓘ + prereq tooling keep reading it
  // unchanged, and the save format is untouched. Auto-detected on add/load.
  let _featInfoMap = null;   // lowername → { specialization|null }
  function featInfoMap() {
    if (_featInfoMap) return _featInfoMap;
    const m = new Map();
    if (window.DB && DB.isLoaded()) {
      for (const r of DB.query(
        "SELECT name, json_extract(data,'$.specialization') AS spec "
        + "FROM entry WHERE type='feat'")) {
        const key = String(r.name).toLowerCase();
        const existing = m.get(key);
        // Multiple printings of a same-named feat collapse to one map slot.
        // Prefer a printing that carries a specialization marker — printings
        // can diverge (e.g. the FRCS Greater Spell Focus lives in the bare
        // `feats/` folder that normalize_schema's by-name stamp skips), and
        // without this the unmarked row could win the slot and suppress the
        // spec control.
        if (existing && existing.specialization) continue;
        m.set(key, { specialization: r.spec || null });
      }
      _featInfoMap = m;   // cache only once the DB is loaded
    }
    return m;
  }
  function parseFeatText(text) {
    const m = String(text || "").trim()
      .match(/^([^(]+?)\s*(?:\(([^)]*)\))?\s*$/);
    return m ? { name: m[1].trim(), spec: (m[2] || "").trim() }
             : { name: String(text || "").trim(), spec: "" };
  }
  function lookupFeatInfo(name) {
    return featInfoMap().get(String(name || "").toLowerCase()) || null;
  }
  // Closed-list options for the specialization control, by kind. `weapon`
  // is intentionally absent — too many weapons to enumerate, so it stays a
  // plain free-text input. `skill` pulls the live skill list from data.js.
  const SPEC_SCHOOLS = ["Abjuration", "Conjuration", "Divination",
    "Enchantment", "Evocation", "Illusion", "Necromancy", "Transmutation"];
  const SPEC_ENERGY = ["Acid", "Cold", "Electricity", "Fire", "Sonic"];
  function specDatalistOptions(kind) {
    if (kind === "skill") {
      return (typeof DND35 !== "undefined" && Array.isArray(DND35.skills))
        ? DND35.skills.map(s => typeof s === "string" ? s : (s && s.name))
            .filter(Boolean)
        : [];
    }
    if (kind === "school") return SPEC_SCHOOLS;
    if (kind === "energy") return SPEC_ENERGY;
    return null;   // weapon / unknown → free text, no datalist
  }
  // Build (once) a datalist for a closed-list spec kind; returns its id, or
  // null for free-text kinds. id is stable per kind so rows share one list.
  function ensureSpecDatalist(kind) {
    const opts = specDatalistOptions(kind);
    if (!opts || !opts.length) return null;
    const id = `feat-spec-list-${kind}`;
    if (document.getElementById(id)) return id;
    const dl = document.createElement("datalist");
    dl.id = id;
    for (const name of opts) {
      const o = document.createElement("option");
      o.value = name;   // NO label attr (Firefox datalist label bug, see CLAUDE.md)
      dl.appendChild(o);
    }
    document.body.appendChild(dl);
    return id;
  }

  // text: the feat string ("Iron Will", "Skill Focus (Diplomacy)").
  // opts.sourceLabel: marks a DERIVED bonus-feat row (bloodline / class
  // grant). The row renders read-only like a picker-added feat, but shows
  // the granting source as a read-only tag instead of an editable spec
  // control (the annotation is a source label, not a specialization), and
  // it stays structured even when the feat isn't a DB match.
  // opts.replaceRow: an existing `.feat-row` to swap out in place instead
  // of appending. The feat-picker uses this when it fills a blank row —
  // writing the name straight into that row's textarea left it as a plain
  // editable box, so a picker-added feat looked and behaved differently
  // depending on whether a blank row happened to exist (report
  // rms23xqqq-c0yf). Rebuilding the row keeps its POSITION in the list.
  function addFeat(text = "", opts = {}) {
    const container = $("#feats-container");
    wireReorder(container);
    const div = document.createElement("div");
    div.className = "feat-row";
    // Granting level for an auto-added BONUS feat (class/bloodline/…). Lets the
    // Build Timeline place it at its real level instead of the generic feat
    // schedule (report rmso7oje3). Absent on player-chosen feats.
    if (opts.featLevel != null) div.dataset.featLevel = String(opts.featLevel);
    const ta = document.createElement("textarea");
    ta.className = "feat-entry";
    ta.placeholder = "Feat name & details";
    ta.rows = 1;
    ta.value = text;

    const sourceLabel = opts.sourceLabel || null;
    const parsed = parseFeatText(text);
    const dbInfo = lookupFeatInfo(parsed.name);

    // ⓘ button — collapsible rules panel from the DB (or graceful fallback).
    const info = document.createElement("button");
    info.type = "button";
    info.className = "btn-feat-info";
    info.title = "Show rules text";
    info.setAttribute("aria-expanded", "false");
    info.textContent = "ⓘ";
    info.addEventListener("click", () => toggleFeatRules(div));
    // Prereq audit badge (·/✓/✗/?), click to expand the breakdown.
    const prereq = document.createElement("button");
    prereq.type = "button";
    prereq.className = "btn-feat-prereq";
    prereq.title = "Prerequisite check (click for breakdown)";
    prereq.textContent = "·";
    prereq.addEventListener("click", () => toggleFeatPrereqDetail(div));
    const btn = document.createElement("button");
    btn.className = "btn-remove";
    btn.textContent = "X";
    btn.addEventListener("click", () => div.remove());
    // Collapse the rules panel + refresh the prereq badge whenever the
    // canonical value changes (a free-text edit, or a structured spec
    // change which writes back to .feat-entry).
    ta.addEventListener("input", () => {
      collapseFeatRules(div);
      refreshFeatPrereqBadge(div);
    });

    if (dbInfo || sourceLabel) {
      // Structured info box: hidden canonical .feat-entry + name display.
      // Either an auto-detected DB feat OR a derived grant (which renders
      // structured even when it isn't a DB match).
      div.classList.add("feat-structured");
      ta.style.display = "none";
      div.appendChild(ta);
      const box = document.createElement("div");
      box.className = "feat-namebox";
      const nameEl = document.createElement("span");
      nameEl.className = "feat-name-display";
      nameEl.textContent = parsed.name;
      box.appendChild(nameEl);
      if (sourceLabel) {
        // Derived row: read-only source tag (the granting bloodline / class),
        // NOT an editable spec control — the annotation isn't a specialization.
        div.classList.add("feat-derived");
        const tag = document.createElement("span");
        tag.className = "feat-source-tag";
        tag.textContent = sourceLabel;
        box.appendChild(tag);
      } else {
        // Render the specialization control when the feat is MARKED as a
        // choice feat (DB `specialization`), OR — safety net — when the
        // canonical text already carries a parenthetical even though the feat
        // isn't marked. Without the latter, a structured feat added as
        // "Foo (Bar)" would hide "(Bar)" with no way to see/edit it (the read-
        // only dead-end Ryan flagged). Unmarked → free-text kind.
        const specKind = dbInfo.specialization || (parsed.spec ? "detail" : null);
        if (specKind) {
          box.appendChild(document.createTextNode(" ("));
          const spec = document.createElement("input");
          spec.className = "feat-spec";
          spec.value = parsed.spec || "";
          spec.placeholder = "choose…";
          spec.size = 14;
          spec.title = `Specialization (${specKind})`;
          const listId = ensureSpecDatalist(specKind);
          if (listId) spec.setAttribute("list", listId);
          if (!parsed.spec) box.classList.add("feat-spec-unset");
          spec.addEventListener("input", () => {
            const s = spec.value.trim();
            ta.value = s ? `${parsed.name} (${s})` : parsed.name;
            box.classList.toggle("feat-spec-unset", !s);
            // Refresh the row's own tooling; recalc fires from this event
            // bubbling to the document-level input listener.
            collapseFeatRules(div);
            refreshFeatPrereqBadge(div);
          });
          box.appendChild(spec);
          box.appendChild(document.createTextNode(")"));
        }
      }
      div.appendChild(box);
    } else {
      div.appendChild(ta);
    }
    div.prepend(makeDragHandle());
    div.appendChild(info);
    div.appendChild(prereq);
    div.appendChild(btn);
    // Derived rows (opts.mark: data-from-bloodline / -class-feat / -soulmeld)
    // are marked on the row and its textarea before placement.
    for (const [attr, val] of Object.entries(opts.mark || {})) {
      if (val == null || val === false) continue;
      div.setAttribute(attr, String(val));
      ta.setAttribute(attr, String(val));
    }
    if (opts.rowClass) div.classList.add(opts.rowClass);
    placeRow(container, div, opts);
    refreshFeatPrereqBadge(div);
    return div;
  }

  // Look up the row's feat name in the DB, parse + check prereqs,
  // and update the prereq badge (·/✓/✗/?) + tooltip. Cheap; called
  // on every input event and on global character-state changes.
  function refreshFeatPrereqBadge(row) {
    const ta = row.querySelector(".feat-entry");
    const badge = row.querySelector(".btn-feat-prereq");
    if (!ta || !badge) return;
    const raw = (ta.value || "").trim();
    const firstLine = raw.split(/\r?\n/)[0].trim();
    badge.dataset.status = "neutral";
    badge.textContent = "·";
    badge.title = "Prerequisite check";
    if (!firstLine || !(window.DB && DB.isLoaded()) ||
        typeof FeatPrereqs === 'undefined') return;
    // One resolver for badge, breakdown, audit and ⓘ — see
    // FeatPrereqs.resolveFeat for why (report rmvtr04s9-76bx).
    const resolved = FeatPrereqs.resolveFeat(firstLine);
    if (!resolved) return;   // homebrew / unknown: stay neutral
    const p = resolved.prereq;
    if (!p || !p.trim() || p === "-" || /^none$/i.test(p)) {
      badge.dataset.status = "none";
      badge.textContent = "—";
      badge.title = "No prerequisites";
      return;
    }
    const ev = FeatPrereqs.evaluate(p, null, resolved);
    badge.dataset.status = ev.summary.status;
    badge.textContent = ev.summary.label;
    badge.title = `Prereq: ${p}\n` +
      ev.atoms.map(a =>
        `  ${a.status === 'satisfied' ? '✓' : a.status === 'unmet' ? '✗' : '?'} ${a.raw}${a.detail ? ` — ${a.detail}` : ''}`
      ).join('\n');
  }

  function toggleFeatPrereqDetail(row) {
    const existing = row.querySelector(".feat-prereq-detail");
    if (existing) { existing.remove(); return; }
    const ta = row.querySelector(".feat-entry");
    const raw = (ta?.value || "").trim();
    const firstLine = raw.split(/\r?\n/)[0].trim();
    if (!firstLine || !(window.DB && DB.isLoaded()) ||
        typeof FeatPrereqs === 'undefined') return;
    const resolved = FeatPrereqs.resolveFeat(firstLine);
    const r = resolved ? { p: resolved.prereq } : null;
    const detail = document.createElement("div");
    detail.className = "feat-prereq-detail";
    if (!r || !r.p || !r.p.trim() || r.p === "-" || /^none$/i.test(r.p)) {
      detail.innerHTML = '<i style="opacity:.7">No prerequisites.</i>';
    } else {
      const ev = FeatPrereqs.evaluate(r.p, null, resolved);
      detail.innerHTML =
        `<b>Prereq:</b> ${r.p.replace(/[<>&]/g, c =>
          ({'<':'&lt;','>':'&gt;','&':'&amp;'})[c])}<br>` +
        `<span class="fp-atoms">${ev.html}</span>`;
    }
    row.appendChild(detail);
  }

  // Refresh every row's prereq badge — called on global state changes
  // (ability scores edited, classes applied, other feats added, etc.).
  function refreshAllPrereqBadges() {
    document.querySelectorAll("#feats-container .feat-row")
      .forEach(refreshFeatPrereqBadge);
  }
  // Wire the global hook on first module evaluation.
  document.addEventListener("audit-refresh", refreshAllPrereqBadges);

  function toggleFeatRules(row) {
    const existing = row.querySelector(".feat-rules");
    if (existing) {
      collapseFeatRules(row);
      return;
    }
    const ta = row.querySelector(".feat-entry");
    const btn = row.querySelector(".btn-feat-info");
    const name = (ta.value || "").trim();
    const panel = document.createElement("div");
    panel.className = "feat-rules";
    if (!name) {
      panel.innerHTML = '<i style="opacity:.7">Type a feat name first.</i>';
    } else if (!(window.DB && DB.isLoaded())) {
      panel.innerHTML = '<i style="opacity:.7">Database not loaded — rules text unavailable.</i>';
    } else {
      const rendered = renderFeatRules(name);
      panel.innerHTML = rendered.html;
      // Tack on the errata badge (advisory + applied) when the lookup
      // resolved to a real entry.
      if (rendered.entryId && window.ErrataBadge) {
        ErrataBadge.attach(panel, rendered.entryId);
      }
    }
    // After the errata badge, which splices itself in after the panel's first
    // <b>: the move bar has none, so it can't capture the badge.
    appendMoveControl(panel, row, collapseFeatRules);
    row.appendChild(panel);
    btn.setAttribute("aria-expanded", "true");
    btn.classList.add("active");
  }

  function collapseFeatRules(row) {
    const panel = row.querySelector(".feat-rules");
    if (panel) panel.remove();
    const btn = row.querySelector(".btn-feat-info");
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      btn.classList.remove("active");
    }
  }

  // Look up a feat by typed name (case-insensitive). Returns rendered
  // HTML for the rules panel. Tries the typed name as a whole-string
  // match first; if that fails (e.g. the user typed "Power Attack
  // (Str 17)"), tries a prefix match on the leading word group.
  function renderFeatRules(name) {
    const TYPES = "('feat','acf','skill_trick')";
    // Whole-string match. Latest version wins (3.5 > 3.0).
    let row = DB.queryOne(
      "SELECT e.id, e.name, e.version, e.source, e.types_csv, " +
      "  json_extract(e.data, '$.prerequisites') AS prerequisites, " +
      "  json_extract(e.data, '$.benefit')       AS benefit, " +
      "  json_extract(e.data, '$.normal')        AS normal, " +
      "  json_extract(e.data, '$.special')       AS special, " +
      "  json_extract(e.data, '$.description')   AS description, " +
      "  json_extract(e.data, '$.tables')        AS tables_json " +
      "FROM entry e LEFT JOIN book b ON b.name = e.source " +
      "WHERE e.type IN " + TYPES + " AND LOWER(e.name) = LOWER(?) " +
      // Same order as FeatPrereqs.resolveFeat, so the ⓘ shows the printing
      // the prereq badge checks.
      "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
      "  b.publication_date DESC LIMIT 1",
      [name]
    );
    if (!row) {
      // Strip trailing parenthetical / annotation and retry.
      const stripped = name.replace(/\s*\(.*\)\s*$/, "").trim();
      if (stripped && stripped !== name) {
        row = DB.queryOne(
          "SELECT e.id, e.name, e.version, e.source, e.types_csv, " +
          "  json_extract(e.data, '$.prerequisites') AS prerequisites, " +
          "  json_extract(e.data, '$.benefit')       AS benefit, " +
          "  json_extract(e.data, '$.normal')        AS normal, " +
          "  json_extract(e.data, '$.special')       AS special, " +
          "  json_extract(e.data, '$.description')   AS description, " +
          "  json_extract(e.data, '$.tables')        AS tables_json " +
          "FROM entry e LEFT JOIN book b ON b.name = e.source " +
          "WHERE e.type IN " + TYPES + " AND LOWER(e.name) = LOWER(?) " +
          "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
          "  b.publication_date DESC LIMIT 1",
          [stripped]
        );
      }
    }
    if (!row) {
      return {
        html: '<i style="opacity:.7">No rules text found in database — ' +
          'this looks like a homebrew or custom entry.</i>',
        entryId: null,
      };
    }
    const bits = [];
    // Title line: bold name, source attribution, VersionBadge for
    // non-3.5 (replaces the old inline "(source, 3.0)" parenthetical).
    const verBadge = (window.VersionBadge ? VersionBadge.html(row.version) : "");
    bits.push(`<b>${escapeHtml(row.name)}</b>${verBadge}` +
      ` <span style="opacity:.7">(${escapeHtml(row.source || "?")})</span>`);
    if (row.types_csv)     bits.push(`<b>Type:</b> ${escapeHtml(row.types_csv)}`);
    if (row.prerequisites) bits.push(`<b>Prereq:</b> ${escapeHtml(row.prerequisites)}`);
    if (row.benefit)       bits.push(`<b>Benefit:</b> ${escapeHtml(row.benefit)}`);
    if (row.normal)        bits.push(`<b>Normal:</b> ${escapeHtml(row.normal)}`);
    if (row.special)       bits.push(`<b>Special:</b> ${escapeHtml(row.special)}`);
    if (row.description && !row.benefit) {
      bits.push(`<b>Description:</b> ${escapeHtml(row.description)}`);
    }
    // Structured data tables (Track's DC-by-surface, Investigate's
    // three modifier tables, Draconic Heritage's kind/energy map, …)
    // — rendered as real HTML tables via the shared RichText module.
    if (row.tables_json && window.RichText) {
      try {
        const tablesHtml = RichText.renderTables(JSON.parse(row.tables_json));
        if (tablesHtml) bits.push(tablesHtml);
      } catch (e) { /* malformed tables JSON — skip silently */ }
    }
    let html = bits.join("<br>");
    // Homebrew add-on: Item Familiar campaign rules (Progressive Bond
    // Track, Augmentation Budget, Jianghu free-feat doctrine). Each
    // sub-rule is independently togglable via the HomebrewFilter UI.
    // The hook returns '' when no rule is enabled, so this is a
    // zero-cost path for the default RAW user.
    if (window.HomebrewItemFamiliar) {
      const hbHtml = HomebrewItemFamiliar.appendRulesHtml(row.name);
      if (hbHtml) html += hbHtml;
    }
    // "This feat works like Cleave, except…" — the base feat, inline. This
    // panel is the one a player reads mid-play off their own feat row, so it
    // is the place the base being a page-turn away hurts most. The whole row
    // goes over because a feat's rules text is in `benefit`, not
    // `description`.
    if (window.Lookup && Lookup.renderBaseReference) {
      const baseRef = Lookup.renderBaseReference({
        id: row.id, name: row.name, source: row.source,
        description: row.description, benefit: row.benefit,
        normal: row.normal, special: row.special,
      }, "feat");
      if (baseRef) html += baseRef;
    }
    return { html, entryId: row.id };
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // ---- Special Abilities rows: owners, pins, locked display ----------------
  //
  // OWNER MARKERS. A sheet module that writes a row stamps the textarea so it
  // can update or remove ITS rows later (a level-up, a race change). Every one
  // is SAVED, as `{text, <key>: value}` (report rmx3ypa7x-j3zs). Until
  // 2026-12-01 only fromClass was, so a race / template / creature-race row
  // lost its owner on reload, and a later race change left the old race's
  // traits behind (reproduced: Elf, reload, Dwarf kept all six Elf traits).
  // Soulmeld rows are derived and rebuilt on load, so they are never saved.
  const SA_MARKS = {
    fromClass: "data-from-class",
    fromRace: "data-from-race",
    fromTemplate: "data-from-template",
    fromCreatureRace: "data-from-creature-race",
  };
  const SA_DERIVED = "data-from-soulmeld";

  // A PIN names the exact printing a picker added: { kind, owner, ownerType,
  // source, name } (kind: creature | feature | trick | template |
  // race-optional). The ⓘ reads that printing first, so "[Neh-Thalggu (Brain
  // Collector)] Extract Brains" can never resolve to the Mind Flayer race's
  // Extract (report rmx3yln5y-n64). Name + source, never an entry id (ids
  // renumber on every DB rebuild, save-stability #7). Saved as `ref`.
  function readRef(ta) {
    if (!ta || !ta.dataset.ref) return null;
    try { const r = JSON.parse(ta.dataset.ref); return r && typeof r === "object" ? r : null; }
    catch (e) { return null; }
  }

  // A row the sheet wrote is READ-ONLY, like a structured feat (Ryan's ruling,
  // 2026-12-01: every sheet-written row): its text shows as a name + source
  // tag, the rules live behind the ⓘ, and the canonical textarea stays in the
  // row, hidden, so every module that reads `.special-ability-entry` keeps
  // working. A row the player typed stays an editable textarea.
  function isLockedAbility(ta) {
    if (!ta) return false;
    if (readRef(ta) || ta.hasAttribute(SA_DERIVED)) return true;
    return Object.values(SA_MARKS).some(a => ta.hasAttribute(a));
  }

  // "[Owner] Name" -> { name, tag: Owner }. A row without a bracket takes its
  // tag from its owner marker.
  function lockedLabel(ta) {
    const first = String(ta.value || "").split(/\r?\n/)[0].trim();
    const m = first.match(/^\[([^\]]+)\]\s*(.+)$/);
    if (m) return { name: m[2].trim(), tag: m[1].trim() };
    const ref = readRef(ta);
    let tag = "";
    if (ref && ref.owner) tag = ref.owner;
    else if (ta.hasAttribute("data-from-template")) tag = ta.getAttribute("data-from-template");
    else if (ta.hasAttribute("data-from-race") || ta.hasAttribute("data-from-creature-race")) {
      tag = (($("#char-race") && $("#char-race").value) || "race").trim();
    }
    return { name: first, tag };
  }

  // Build (or rebuild) a row's locked name box from its textarea. Called when
  // the row is made and whenever its owner rewrites the text in place.
  function renderAbilityLock(row) {
    const ta = row.querySelector(".special-ability-entry");
    if (!ta) return;
    const locked = isLockedAbility(ta);
    row.classList.toggle("feat-structured", locked);
    row.classList.toggle("sa-locked", locked);
    let box = row.querySelector(":scope > .feat-namebox");
    if (!locked) {
      if (box) box.remove();
      ta.style.display = "";
      return;
    }
    ta.style.display = "none";
    if (!box) {
      box = document.createElement("div");
      box.className = "feat-namebox";
      ta.after(box);
    }
    let { name, tag } = lockedLabel(ta);
    const pin = readRef(ta);
    if (pin && pin.kind === "trick" && !tag) tag = "skill trick";
    if (pin && pin.kind === "race-optional" && tag) tag = `${tag}, optional`;
    box.textContent = "";
    const nameEl = document.createElement("span");
    nameEl.className = "feat-name-display";
    nameEl.textContent = name;
    box.appendChild(nameEl);
    if (tag) {
      const t = document.createElement("span");
      t.className = "feat-source-tag";
      t.textContent = tag;
      const ref = readRef(ta);
      if (ref && ref.source) t.title = ref.source;
      box.appendChild(t);
    }
  }

  // The owner of a row rewrites its text (class-picker on a level-up). Keeps
  // the locked box, the ⓘ and the size in step with the new text.
  // Also re-reads the owner markers, so a caller that stamps one on an
  // existing row (class-picker claiming a legacy "[Rogue 3] …" row) calls this
  // after stamping, with the text unchanged.
  function setSpecialAbilityText(row, text) {
    const ta = row && row.querySelector(".special-ability-entry");
    if (!ta) return;
    if (ta.value !== text) {
      ta.value = text;
      collapseAbilityRules(row);
      if (typeof window.autoExpand === "function") window.autoExpand(ta);
    }
    renderAbilityLock(row);
    if (typeof AbilityDC !== "undefined") AbilityDC.refreshRow(row);
  }

  function addSpecialAbility(text = "", fromClass = null, opts = {}) {
    const container = $("#special-abilities-container");
    wireReorder(container);
    const div = document.createElement("div");
    div.className = "feat-row";
    const ta = document.createElement("textarea");
    ta.className = "special-ability-entry";
    ta.placeholder = "Ability name & description";
    ta.rows = 1;
    ta.value = text;
    // Class-picker stamps auto-added class features with their origin class
    // so a later level-up / re-apply can dedupe its own entries. That marker
    // MUST round-trip through save/load — without it, loaded class features
    // lose the tag and the next class apply re-adds the whole cumulative set
    // on top (the "applying a class re-adds all features" duplication bug).
    if (fromClass) ta.dataset.fromClass = String(fromClass);
    // Every other owner marker comes in through opts.mark ({attribute: value}),
    // stamped BEFORE the row is laid out, so it renders locked from the start.
    for (const [attr, val] of Object.entries(opts.mark || {})) {
      if (val == null || val === false) continue;
      ta.setAttribute(attr, String(val));
      // A derived soulmeld row is marked on the row too (isDerivedRow).
      if (attr === SA_DERIVED) div.setAttribute(attr, String(val));
    }
    if (opts.ref) ta.dataset.ref = JSON.stringify(opts.ref);
    if (opts.desc) ta.dataset.desc = String(opts.desc);
    // The player's save-DC override (ability-dc.js): saved only when set, and
    // kept as saved even when this sheet doesn't know the key.
    if (opts.dcAbility) ta.dataset.dcAbility = String(opts.dcAbility);
    if (opts.dcHd) ta.dataset.dcHd = String(opts.dcHd);
    // ⓘ button toggles a collapsible panel below the row showing the
    // class-feature's full rules text from the DB. Class-picker stamps
    // entries as `[ClassName Level] AbilityName` — we parse that prefix
    // to look up the matching class_features entry. Custom-typed
    // abilities (no prefix) get a "no rules text" fallback.
    const info = document.createElement("button");
    info.type = "button";
    info.className = "btn-feat-info";
    info.title = "Show rules text";
    info.setAttribute("aria-expanded", "false");
    info.textContent = "ⓘ";
    info.addEventListener("click", () => toggleAbilityRules(div));
    const btn = document.createElement("button");
    btn.className = "btn-remove";
    btn.textContent = "X";
    btn.addEventListener("click", () => div.remove());
    ta.addEventListener("input", () => collapseAbilityRules(div));
    div.appendChild(makeDragHandle());
    div.appendChild(ta);
    div.appendChild(info);
    // Send to the Buff Stack (buffs.js): after the ⓘ, so `.btn-feat-info`
    // still finds the ⓘ first. Not on a soulmeld's row: SoulmeldEffects
    // already applies it, and a buff of it would count twice.
    if (typeof Buffs !== "undefined" && !div.hasAttribute(SA_DERIVED)) {
      div.insertAdjacentHTML("beforeend", Buffs.sendButtonHtml("special"));
    }
    div.appendChild(btn);
    renderAbilityLock(div);
    refreshDescMark(div);
    // The save-DC chip, beside the name (ability-dc.js).
    if (typeof AbilityDC !== "undefined") AbilityDC.refreshRow(div);
    placeRow(container, div, opts);
    return div;
  }

  // ---- Where a new row goes (sections, report rmx3ywr4n-jgtx) -------------
  //
  // Ryan's ruling (2026-12-01): a row the sheet adds on its own (a class
  // level-up, a race, a derived bonus feat, a picker with no section chosen)
  // lands at the end of the UNSECTIONED block at the top, just before the
  // first section header. `opts.section` puts it at the end of that section.
  // A loaded row and a blank "+ Add" row go to the end of the list
  // (`opts.atEnd`). Callers use the row this returns: "the last .feat-row" is
  // no longer the new one once a list has sections.
  function isSectionHeader(el) {
    return !!el && el.classList && el.classList.contains("list-section");
  }
  function sectionNameOf(h) {
    const i = h && h.querySelector(".list-section-name");
    return i ? String(i.value || "").trim() : "";
  }
  // ---- Named sections (report rmx3ywr4n-jgtx) ------------------------------
  //
  // A section is a HEADER ROW in the list (.list-section: drag handle, name,
  // X); the rows below it, up to the next header, are in it. Rows above the
  // first header are unsectioned. Saved BESIDE the lists, as
  // `featSections` / `specialAbilitySections`: [{name, at}], `at` = how many
  // of the list's saved (non-blank) rows come before the header. So `feats`
  // and `specialAbilities` keep their shapes for every other reader.
  // Dragging a header moves its whole section; removing one keeps its rows
  // (they join the section above). A row that is exactly "~~NAME~~" (Quall's
  // hand-made headers) becomes a section on load (Ryan's ruling, 2026-12-01).
  const SECTION_KEYS = { "feats-container": "featSections",
    "special-abilities-container": "specialAbilitySections" };
  const TILDE_SECTION = /^\s*~~\s*([^\s~][^\n]*?)\s*~~\s*$/;
  function sectionsChanged(container) {
    document.dispatchEvent(new CustomEvent("feat-sections-changed",
      { detail: { list: container && container.id } }));
  }
  function makeSectionHeader(container, name) {
    const h = document.createElement("div");
    h.className = "list-section";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "list-section-name";
    input.value = name || "";
    input.placeholder = "Section name";
    input.setAttribute("aria-label", "Section name");
    input.addEventListener("input", () => sectionsChanged(container));
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "btn-remove";
    rm.textContent = "X";
    rm.title = "Remove this section header (its rows stay, under the section above)";
    rm.addEventListener("click", () => { h.remove(); sectionsChanged(container); });
    h.append(makeDragHandle(), input, rm);
    return h;
  }
  // "+ Add Section": a new header at the end of the list, name ready to type.
  function addSection(listId, name = "", opts = {}) {
    const container = document.getElementById(listId);
    if (!container) return null;
    wireReorder(container);
    const h = makeSectionHeader(container, name);
    container.appendChild(h);
    sectionsChanged(container);
    if (opts.focus) h.querySelector(".list-section-name").focus();
    return h;
  }
  function sectionNames(listId) {
    const container = document.getElementById(listId);
    if (!container) return [];
    return [...container.children].filter(isSectionHeader).map(sectionNameOf).filter(Boolean);
  }
  // A picker's "Section" <select>: (no section) + this list's named sections,
  // keeping the current choice while it still exists.
  function fillSectionSelect(select, listId) {
    if (!select) return;
    const keep = select.value;
    const names = sectionNames(listId);
    select.textContent = "";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = names.length ? "(no section)" : "(no sections yet)";
    select.appendChild(none);
    for (const n of names) {
      const o = document.createElement("option");
      o.value = n;
      o.textContent = n;
      select.appendChild(o);
    }
    select.value = names.includes(keep) ? keep : "";
    select.disabled = !names.length;
  }
  // [{name, at}] for the list, counting only the rows `isSaved` says the
  // collector writes (and loadData rebuilds).
  function collectSections(container, isSaved) {
    const out = [];
    let n = 0;
    for (const el of container.children) {
      if (isSectionHeader(el)) out.push({ name: sectionNameOf(el), at: n });
      else if (el.classList.contains("feat-row") && isSaved(el)) n++;
    }
    return out;
  }
  // Put saved headers back among the loaded rows (all rows are loaded first).
  function restoreSections(container, sections) {
    if (!Array.isArray(sections) || !sections.length) return;
    const rows = [...container.children].filter(el => el.classList.contains("feat-row"));
    const list = sections
      .filter(s => s && typeof s === "object")
      .map((s, i) => ({ name: String(s.name || ""), at: Number.isFinite(+s.at) ? +s.at : rows.length, i }))
      .sort((a, b) => a.at - b.at || a.i - b.i);
    for (const s of list) {
      container.insertBefore(makeSectionHeader(container, s.name), rows[s.at] || null);
    }
  }
  // Pull "~~NAME~~" rows out of a list being loaded, as sections. Only a row
  // whose WHOLE text is that shape; returns the remaining rows and the
  // sections found, `at` counted among the remaining rows.
  function liftTildeSections(entries, textOf) {
    const rows = [];
    const sections = [];
    const lifted = [];     // original positions of the lifted rows
    entries.forEach((e, i) => {
      const m = String(textOf(e) || "").match(TILDE_SECTION);
      if (m && (typeof e === "string" || !e.fromClass)) {
        sections.push({ name: m[1].trim(), at: rows.length });
        lifted.push(i);
      } else rows.push(e);
    });
    return { rows, sections, lifted };
  }
  // Saved sections plus lifted ones. A saved `at` counted the lifted rows as
  // rows, so it moves back by the lifted rows before it.
  function mergedSections(saved, lift) {
    const own = (Array.isArray(saved) ? saved : []).filter(s => s && typeof s === "object")
      .map(s => ({ name: s.name, at: (+s.at || 0) - lift.lifted.filter(p => p < (+s.at || 0)).length }));
    return own.concat(lift.sections);
  }
  // A save from before 2026-12-01 holds a picker's rows as bare strings (only
  // fromClass was saved), so they load unowned: a race change can't remove
  // them and they stay editable. Re-own a bare row on load where it is EXACTLY
  // what that picker writes, the way class-picker re-claims its "[Class N] …"
  // rows: "[Template] …" / "[Template, from …] …" for a template the save
  // still has applied, and a row that is NOTHING BUT a trait name of the race
  // in #char-race (Character loads before Feats). Not the older "Name:
  // description" rows: locking hides a row's own text, and a player may have
  // edited it. Each save heals the next time it is saved; nothing rewrites
  // the files. With the DB not loaded yet the race half finds no names and
  // leaves rows as they were.
  function legacyOwnerFinder(data) {
    const tpls = (data && Array.isArray(data._templates) ? data._templates : [])
      .map(t => t && t.name).filter(Boolean);
    let traits = null;
    const traitNames = () => {
      if (!traits) {
        let names = [];
        try { names = (window.RacePicker && RacePicker.traitRowNames) ? RacePicker.traitRowNames() : []; }
        catch (e) { names = []; }
        traits = new Set(names.map(n => n.trim().toLowerCase()));
      }
      return traits;
    };
    return (text) => {
      const first = String(text || "").split(/\r?\n/)[0];
      for (const n of tpls) {
        if (first.startsWith(`[${n}] `) || first.startsWith(`[${n}, from `)) return { "data-from-template": n };
      }
      if (first.startsWith("[") || /\n/.test(String(text))) return null;
      const name = first.trim().toLowerCase();
      return name && traitNames().has(name) ? { "data-from-race": "1" } : null;
    };
  }

  function isSavedFeatRow(row) {
    const ta = row.querySelector(".feat-entry");
    if (!ta || !String(ta.value || "").trim()) return false;
    return !(ta.dataset.fromBloodline === "1" || ta.dataset.fromClassFeat === "1"
      || ta.dataset.fromSoulmeld === "1");
  }
  function isSavedAbilityRow(row) {
    const ta = row.querySelector(".special-ability-entry");
    return !!ta && ta.dataset.fromSoulmeld !== "1" && !!String(ta.value || "").trim();
  }

  function placeRow(container, row, opts = {}) {
    const target = opts.replaceRow;
    if (target && target.parentNode === container) { target.replaceWith(row); return; }
    if (opts.atEnd) { container.appendChild(row); return; }
    const headers = [...container.children].filter(isSectionHeader);
    if (opts.section) {
      const want = String(opts.section).trim().toLowerCase();
      const h = headers.find(x => sectionNameOf(x).toLowerCase() === want);
      if (h) {
        container.insertBefore(row, headers[headers.indexOf(h) + 1] || null);
        return;
      }
    }
    container.insertBefore(row, headers[0] || null);
  }

  // ---- Reordering (report rmwvb64xt-b2gd; Ryan, 2026-11-26: a drag handle) ----
  //
  // Both lists save in screen order, so moving a row IS its persistence, and
  // class-granted Special Abilities keep their place through a level-up
  // (class-picker updates them where they stand). Bonus-feat rows derived from
  // a class, a bloodline or a soulmeld are rebuilt on every load and appended
  // after the player's, so they get no handle: a place they cannot keep is not
  // offered. Keyboard: focus a handle, Alt+Up / Alt+Down.
  function makeDragHandle() {
    const h = document.createElement("span");
    h.className = "row-drag";
    h.textContent = "⠿";
    h.title = "Drag to reorder (or focus it and press Alt+Up / Alt+Down)";
    h.draggable = true;
    h.tabIndex = 0;
    h.setAttribute("role", "button");
    h.setAttribute("aria-label", "Move this row");
    return h;
  }
  function isDerivedRow(row) {
    return row.dataset.fromSoulmeld === "1" || row.dataset.fromClassFeat === "1"
      || row.dataset.fromBloodline === "1";
  }

  // ---- "Move to…" in a row's ⓘ (report rmx4de6z5-gk30) ----------------------
  //
  // Sends an existing row to a section's end or to the top / bottom of its
  // list, without dragging it through a long list. It lives in the ⓘ panel, so
  // it collapses with it. Sections are named by POSITION, resolved when the
  // choice is made and re-listed every time the select is opened, so two
  // sections with one name, an unnamed one, or one added / dragged / renamed
  // while the panel is open all work. After the move the panel closes and a
  // toast says where the row went: the player stays where they were sorting.
  // Derived rows (rebuilt on load, so a place they can't keep) get no control.
  function appendMoveControl(panel, row, collapse) {
    if (!panel || !row || isDerivedRow(row)) return;
    const container = row.parentNode;
    if (!container || !SECTION_KEYS[container.id]) return;
    const bar = document.createElement("div");
    bar.className = "row-move-bar";
    const sel = document.createElement("select");
    sel.className = "row-move";
    sel.setAttribute("aria-label", "Move this row");
    const fill = () => {
      sel.textContent = "";
      const add = (value, text) => {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = text;
        sel.appendChild(o);
      };
      add("", "Move to…");
      add("top", "Top of list");
      [...container.children].filter(isSectionHeader).forEach((h, i) =>
        add("s" + i, sectionNameOf(h) || `(unnamed section ${i + 1})`));
      add("bottom", "Bottom of list");
      sel.value = "";
    };
    fill();
    // A pointer choice moves at once. From the keyboard, Arrow / type-ahead on a
    // closed select fires `change` with every step in Chromium (round 7
    // review: Down sent the row to the top), so keys only choose and Enter
    // moves.
    let viaKeys = false;
    sel.addEventListener("focus", fill);
    sel.addEventListener("mousedown", () => { viaKeys = false; fill(); });
    sel.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); viaKeys = false; commit(); return; }
      if (e.key !== "Tab") viaKeys = true;
    });
    sel.addEventListener("change", () => { if (!viaKeys) commit(); });
    const commit = () => {
      const v = sel.value;
      if (!v) return;
      const headers = [...container.children].filter(isSectionHeader);
      let where = "";
      if (v === "top") {
        if (container.firstElementChild !== row) container.insertBefore(row, container.firstElementChild);
        where = "the top of the list";
      } else if (v === "bottom") {
        container.appendChild(row);
        where = "the bottom of the list";
      } else {
        const i = parseInt(v.slice(1), 10);
        const h = headers[i];
        if (!h) { fill(); return; }
        // The end of that section: in front of the next header, or the end.
        container.insertBefore(row, headers[i + 1] || null);
        where = sectionNameOf(h) || `unnamed section ${i + 1}`;
      }
      document.dispatchEvent(new CustomEvent("feats-reordered", { detail: { list: container.id } }));
      collapse(row);
      // The panel is gone with the select in it: focus stays on the row.
      row.querySelector(".btn-feat-info")?.focus({ preventScroll: true });
      if (window.App && typeof App.showNotification === "function") App.showNotification(`Moved to ${where}`);
    };
    const label = document.createElement("label");
    label.className = "row-move-label";
    label.append(sel);
    bar.append(label);
    panel.insertBefore(bar, panel.firstChild);
  }
  // Pixels to scroll this frame for a pointer at `y` in a window whose usable
  // area runs from `top` (below the sticky header and tabs) to `bottom`:
  // 0 in the middle; inside a `zone`-px band at either edge, up to `max`
  // px, growing toward the edge (and at full speed over the header itself).
  function edgeScrollStep(y, top, bottom, zone = 60, max = 20) {
    if (y == null || !Number.isFinite(y)) return 0;
    // A window shorter than both bands together: the bands meet in the middle.
    zone = Math.max(1, Math.min(zone, (bottom - top) / 2));
    if (y < top + zone) return -Math.ceil(max * Math.min(1, (top + zone - y) / zone));
    if (y > bottom - zone) return Math.ceil(max * Math.min(1, (y - (bottom - zone)) / zone));
    return 0;
  }
  function wireReorder(container) {
    if (!container || container.dataset.reorderWired) return;
    container.dataset.reorderWired = "1";
    let dragging = null;
    // Rows and section headers both move. A HEADER carries its section: the
    // rows under it, up to the next header, move with it, and it lands only
    // in front of another header or at the end (between two rows it would
    // split someone else's section).
    const rowsOf = () => [...container.children].filter(r =>
      r.classList.contains("feat-row") || isSectionHeader(r));
    const blockOf = (el) => {
      if (!isSectionHeader(el)) return [el];
      const out = [el];
      let n = el.nextElementSibling;
      while (n && !isSectionHeader(n)) { out.push(n); n = n.nextElementSibling; }
      return out;
    };
    const clearMarks = () => container.querySelectorAll(".drop-before, .drop-after")
      .forEach(r => r.classList.remove("drop-before", "drop-after"));
    // The row the dragged one goes in front of: the first whose middle is
    // below the pointer. None means the end of the list.
    const targetFor = (y) => {
      const moving = dragging ? blockOf(dragging) : [];
      const pool = rowsOf().filter(r => !moving.includes(r)
        && (!isSectionHeader(dragging) || isSectionHeader(r)));
      return pool.find(r => y < r.getBoundingClientRect().top
        + r.getBoundingClientRect().height / 2) || null;
    };
    const moveBlock = (el, before) => {
      for (const r of blockOf(el)) container.insertBefore(r, before);
    };
    const moved = () => document.dispatchEvent(
      new CustomEvent("feats-reordered", { detail: { list: container.id } }));
    // Edge autoscroll (report rmx4dgfoe-cfw6): hold a dragged row near the top
    // or bottom of the window and the page scrolls, faster nearer the edge, so
    // a long list can be crossed in one drag. The pointer is read from a
    // DOCUMENT dragover (the container's own fires only over the list, and the
    // sticky header covers the top), passively, so a drop outside the list
    // still cancels as before. The loop stops on drop / dragend anywhere, and
    // whenever the dragged row has left the list (a load rebuilt it mid-drag:
    // its dragend would never reach this container).
    let lastY = null, scrollRaf = 0;
    const onDocDragOver = (e) => { lastY = e.clientY; };
    const stopScroll = () => {
      document.removeEventListener("dragover", onDocDragOver);
      document.removeEventListener("dragleave", onDocDragLeave);
      document.removeEventListener("dragend", stopScroll, true);
      document.removeEventListener("drop", stopScroll, true);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
      lastY = null;
    };
    // Speed is per TIME, not per frame (round 7 review: 2.4x faster on a 144 Hz
    // display): edgeScrollStep's pixels are per 60 Hz frame, scaled by the
    // frame's real length (capped, so a throttled tab doesn't leap).
    let lastT = 0;
    const tick = () => {
      scrollRaf = 0;
      if (!dragging || !container.contains(dragging)) { stopScroll(); return; }
      const now = performance.now();
      const dt = Math.min(50, Math.max(0, now - (lastT || now)));
      lastT = now;
      const top = parseFloat(getComputedStyle(document.documentElement)
        .getPropertyValue("--chrome-h")) || 0;
      const step = edgeScrollStep(lastY, top, window.innerHeight);
      if (step) window.scrollBy(0, Math.round(step * (dt / (1000 / 60))) || Math.sign(step));
      scrollRaf = requestAnimationFrame(tick);
    };
    // The pointer left the window: stop, rather than keep scrolling from the
    // last edge-band position it reported.
    const onDocDragLeave = (e) => { if (!e.relatedTarget) lastY = null; };
    const startScroll = () => {
      stopScroll();
      lastT = 0;
      document.addEventListener("dragleave", onDocDragLeave);
      document.addEventListener("dragover", onDocDragOver);
      document.addEventListener("dragend", stopScroll, true);
      document.addEventListener("drop", stopScroll, true);
      scrollRaf = requestAnimationFrame(tick);
    };
    const finish = () => {
      clearMarks();
      stopScroll();
      if (dragging) dragging.classList.remove("row-dragging");
      dragging = null;
    };
    container.addEventListener("dragstart", (e) => {
      const h = e.target.closest && e.target.closest(".row-drag");
      if (!h) return;
      const row = h.closest(".feat-row, .list-section");
      if (!row || isDerivedRow(row)) { e.preventDefault(); return; }
      dragging = row;
      row.classList.add("row-dragging");
      startScroll();
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", ""); } catch (_) { /* Firefox needs data */ }
        try { e.dataTransfer.setDragImage(row, 12, 12); } catch (_) { /* optional */ }
      }
    });
    container.addEventListener("dragover", (e) => {
      if (!dragging) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      clearMarks();
      const t = targetFor(e.clientY);
      if (t) t.classList.add("drop-before");
      else {
        const rows = rowsOf().filter(r => r !== dragging);
        if (rows.length) rows[rows.length - 1].classList.add("drop-after");
      }
    });
    container.addEventListener("drop", (e) => {
      if (!dragging) return;
      e.preventDefault();
      moveBlock(dragging, targetFor(e.clientY));
      const wasHeader = isSectionHeader(dragging);
      finish();
      moved();
      if (wasHeader) sectionsChanged(container);
    });
    container.addEventListener("dragend", finish);
    container.addEventListener("keydown", (e) => {
      const h = e.target.closest && e.target.closest(".row-drag");
      if (!h || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      const row = h.closest(".feat-row, .list-section");
      if (!row || isDerivedRow(row)) return;
      e.preventDefault();
      if (isSectionHeader(row)) {
        // A section swaps with the section above / below it.
        const headers = [...container.children].filter(isSectionHeader);
        const i = headers.indexOf(row);
        if (e.key === "ArrowUp" && i > 0) moveBlock(row, headers[i - 1]);
        else if (e.key === "ArrowDown" && i < headers.length - 1) {
          moveBlock(row, headers[i + 2] || null);
        }
        h.focus();
        moved();
        sectionsChanged(container);
        return;
      }
      if (e.key === "ArrowUp") {
        const prev = row.previousElementSibling;
        if (prev) container.insertBefore(row, prev);
      } else {
        const next = row.nextElementSibling;
        if (next) container.insertBefore(next, row);
      }
      h.focus();
      moved();
    });
  }

  function toggleAbilityRules(row) {
    const existing = row.querySelector(".feat-rules");
    if (existing) {
      collapseAbilityRules(row);
      return;
    }
    const ta = row.querySelector(".special-ability-entry");
    const btn = row.querySelector(".btn-feat-info");
    const text = (ta.value || "").trim();
    const panel = document.createElement("div");
    panel.className = "feat-rules";
    if (!text) {
      panel.innerHTML = '<i style="opacity:.7">Type an ability first.</i>';
    } else if (!(window.DB && DB.isLoaded())) {
      panel.innerHTML = '<i style="opacity:.7">Database not loaded — rules text unavailable.</i>';
      if (hasDesc(ta)) appendAbilityDesc(panel, row, ta, false);
    } else {
      const rendered = renderAbilityRules(text, readRef(ta));
      const resolved = rendered.resolved !== false;
      // A row the DB doesn't know, with the player's own description: that
      // description IS its rules text, so it takes the not-found note's place.
      panel.innerHTML = (!resolved && hasDesc(ta)) ? "" : rendered.html;
      // Tack on the errata badge when the lookup resolved to a real,
      // self-contained entry (skill tricks). Class features / racial
      // traits live inside their parent class/race blob, whose errata
      // doesn't map cleanly to a single sub-feature — so those return
      // a null entryId and the badge is skipped.
      if (rendered.entryId && window.ErrataBadge) {
        ErrataBadge.attach(panel, rendered.entryId);
      }
      appendAbilityDesc(panel, row, ta, resolved);
    }
    // The save DC's breakdown and the player's override (ability-dc.js).
    if (text && typeof AbilityDC !== "undefined") AbilityDC.appendOverride(panel, row);
    appendMoveControl(panel, row, collapseAbilityRules);
    row.appendChild(panel);
    btn.setAttribute("aria-expanded", "true");
    btn.classList.add("active");
  }

  // ---- The row's own text in its ⓘ (report rmx3yv2im-jcfv) ----------------
  //
  // Ryan's ruling (2026-12-01): ONE editable box per row, kept on the row's
  // textarea as data-desc and saved as `desc`. A row with no DB match shows it
  // as its CUSTOM DESCRIPTION, laid out like rules text and marked custom; a
  // row that resolves shows it as NOTES under the rules. Empty, it is a
  // "+ Add description" / "+ Add note" button. Rows typed with their text
  // inline (27 in 9 saves) are left exactly as they are.
  function hasDesc(ta) {
    return !!(ta && ta.dataset.desc && ta.dataset.desc.trim());
  }
  function refreshDescMark(row) {
    const ta = row.querySelector(".special-ability-entry");
    const btn = row.querySelector(".btn-feat-info");
    if (btn) {
      btn.classList.toggle("has-desc", hasDesc(ta));
      btn.title = hasDesc(ta) ? "Show rules text and your description / notes" : "Show rules text";
    }
  }
  function appendAbilityDesc(panel, row, ta, resolved) {
    const wrap = document.createElement("div");
    wrap.className = "sa-desc-wrap " + (resolved ? "sa-notes" : "sa-custom");
    const open = (focus) => {
      wrap.textContent = "";
      const head = document.createElement("div");
      head.className = "sa-desc-head";
      if (resolved) {
        head.textContent = "Notes";
      } else {
        const b = document.createElement("b");
        b.textContent = lockedLabel(ta).name || String(ta.value || "").split(/\r?\n/)[0];
        const badge = document.createElement("span");
        badge.className = "sa-custom-badge";
        badge.textContent = "custom";
        badge.title = "Your description: saved with the character, not in the database";
        head.append(b, " ", badge);
      }
      const box = document.createElement("textarea");
      box.className = "sa-desc";
      box.rows = 2;
      box.value = ta.dataset.desc || "";
      box.placeholder = resolved
        ? "Your notes on this ability (saved with the character)"
        : "Describe this ability (saved with the character; not in the database)";
      box.setAttribute("aria-label", resolved ? "Notes" : "Custom description");
      box.addEventListener("input", () => {
        if (box.value.trim()) ta.dataset.desc = box.value;
        else delete ta.dataset.desc;
        refreshDescMark(row);
      });
      wrap.append(head, box);
      if (typeof window.autoExpand === "function") requestAnimationFrame(() => window.autoExpand(box));
      if (focus) box.focus();
    };
    if (hasDesc(ta)) open(false);
    else {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "sa-desc-add";
      add.textContent = resolved ? "+ Add note" : "+ Add description";
      add.addEventListener("click", () => open(true));
      wrap.appendChild(add);
    }
    panel.appendChild(wrap);
  }

  function collapseAbilityRules(row) {
    const panel = row.querySelector(".feat-rules");
    if (panel) panel.remove();
    const btn = row.querySelector(".btn-feat-info");
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      btn.classList.remove("active");
    }
  }

  // Parse an entry like `[Wizard 5] Bonus feat` or `[Sha'ir 1] Summon
  // Gen Familiar` into { className, abilityName }. Returns null for
  // unprefixed (user-typed) entries.
  function parseAbilityPrefix(text) {
    const m = text.match(/^\[([^\]]+?)\s+\d+\]\s*(.+)$/);
    if (!m) return null;
    return { className: m[1].trim(), abilityName: m[2].trim() };
  }

  // Stem an ability label — strip trailing scaling notation that
  // changes between class levels (Smite Evil 3/day vs Smite Evil 5/day)
  // so we can match against the canonical class_features.name.
  function stemAbilityName(name) {
    return String(name || "")
      .replace(/\s*\d+\/(?:day|week|round|encounter|hour|hr|minute|min)/gi, "")
      .replace(/\s*[+\-]?\d+d\d+/g, "")
      .replace(/\s*\([^)]*\)\s*$/g, "")
      .replace(/\s+[+\-]?\d+\s*$/g, "")
      .trim()
      .toLowerCase();
  }

  // Resolve a Special Abilities row to its rules text. The list is fed
  // from several sources, each with its own text shape — so we try them
  // in order and return the first that resolves:
  //   1. Class features (class-picker)        → `[Class N] Ability Name`
  //   2. Racial traits (race-picker)          → bare trait name
  //   3. Creature abilities (creature-race-picker) → bare ability name
  //   4. Skill tricks (special-ability-picker) → `Name · category…\nbenefit`
  // Anything else is treated as a custom / homebrew entry. Returns
  // { html, entryId } so the caller can attach an errata badge when the
  // match is a self-contained DB entry (skill tricks only — see below).
  //
  // Both the racial and creature resolvers key off #char-race — the
  // single unified Race field (the separate creature input was removed
  // 2026-06-03; race-unify.js routes a typed name to the right picker).
  // #char-race persists via Character, so this works live AND after a
  // save/reload. Racial runs first because real
  // races are the common case; pure monsters (Hound Archon, Mind Flayer,
  // Troll…) aren't in the `race` table, so racial returns null and the
  // creature resolver takes over. A few names exist as BOTH a race and an
  // as_character creature (Kobold/Orc/Goblin/Lizardfolk); for those the
  // race trait wins on overlapping ability names — acceptable, since the
  // text is near-identical and non-overlapping creature abilities still
  // resolve via the creature resolver.
  //
  // Every renderer returns { html, entryId, resolved }: `resolved: false`
  // marks a "not found" answer, which the ⓘ follows with the row's own custom
  // description box (report rmx3yv2im-jcfv), and which a PINNED lookup treats
  // as a miss so the unpinned chain gets its turn.
  function renderAbilityRules(text, ref) {
    // 0. A pinned printing (special-ability picker, template, optional racial
    //    feature): exactly that printing, never a same-named lookalike.
    if (ref) {
      const pinned = renderPinnedRules(ref);
      if (pinned && pinned.resolved !== false) return pinned;
    }
    const first = String(text || "").split(/\r?\n/)[0];
    // 1. Class-prefixed class feature, of a class the DB has. A creature whose
    //    own name ends in a number ("[Neanderthal Barbarian 1] Rage") is not
    //    one; it goes to the bracket resolver below.
    const parsed = parseAbilityPrefix(text);
    if (parsed && classExists(parsed.className)) return renderClassFeatureRules(parsed);
    // 2. A class feature the special-ability picker added: `[Rogue, class
    //    feature] Evasion (Ex)`. No level, so class-picker's own "[Rogue 3]"
    //    rows never claim it (report rmwvb6vkn-hs0e). Rows from before
    //    2026-12-01 carry their source on the last line ("— Player's
    //    Handbook"); newer ones carry a pin instead.
    const picked = first.match(/^\[([^\]]+?), class feature\]\s*(.+)$/);
    if (picked) {
      const src = (String(text).match(/\n—\s*([^\n]+)\s*$/) || [])[1] || null;
      return renderClassFeatureRules({ className: picked[1].trim(),
        abilityName: picked[2].replace(/\s*\((?:Ex|Su|Sp|Ps|Psi)\)\s*$/i, "").trim(), source: src });
    }
    // 3. `[Owner] Ability`: the bracket names whose ability it is (a creature
    //    or npc, a template, a race). Resolved against THAT owner, and against
    //    the character's race only when the bracket IS the race. Report
    //    rmx3yln5y-n64: with race Mind Flayer, "[Neh-Thalggu (Brain
    //    Collector)] Extract Brains" substring-matched the race's own Extract,
    //    because the race-scoped resolvers ran first on the whole line.
    const br = first.match(/^\[([^\]]+?)\]\s*(.+)$/);
    if (br && br[1].trim() && br[2].trim()) {
      return renderBracketedRules(br[1].trim(), br[2].trim());
    }
    // 4. Racial trait — scoped to the character's current race so a
    //    trait name can't false-match a same-named entry elsewhere.
    const racial = renderRacialTraitRules(text);
    if (racial) return racial;
    // 5. Creature-as-race ability (creature name in #char-race).
    const creature = renderCreatureAbilityRules(text);
    if (creature) return creature;
    // 6. Skill trick (a real, self-contained `entry` row).
    const trick = renderSkillTrickRules(text);
    if (trick) return trick;
    // 7. A named RULE: "Tremorsense 60 ft." is the Tremorsense rule, and a
    //    special quality copied out of a stat block is usually one of the
    //    ~50 MM/DMG glossary rules.
    const rule = renderRuleAbilityRules(text);
    if (rule) return rule;
    // 8. Fallback for custom / homebrew abilities with no DB match.
    return {
      html: '<i style="opacity:.7">No rules text found in database — this ' +
        'looks like a custom or homebrew ability. (Class features, racial ' +
        'traits, creature abilities, skill tricks, glossary rules, and ' +
        '<b>[Creature] Ability</b> all resolve automatically.)</i>',
      entryId: null,
      resolved: false,
    };
  }

  function classExists(name) {
    return !!DB.queryOne(
      "SELECT 1 AS ok FROM entry WHERE type IN ('class','prc') AND name = ? LIMIT 1", [name]);
  }

  // The character's race as typed, less an edition suffix.
  function currentRaceName() {
    const raceInput = document.getElementById("char-race");
    return (raceInput && raceInput.value || "").trim()
      .replace(/\s*\(3\.0\)\s*$/, "")
      .replace(/\s*\(3\.5\)\s*$/, "");
  }

  // `[Owner] Ability` → that owner's own ability. An Illithid Savant's
  // devoured abilities, a polymorph's, a template's trait, a DM's grant.
  // Deliberately NOT the same parse as parseAbilityPrefix: that one requires
  // a level (`[Wizard 5] Bonus feat`) because a class feature is always
  // acquired at one. A template row may say whose parent the trait came from:
  // `[Half-Fiend, from Fiendish] …`.
  function renderBracketedRules(owner, ability) {
    const ownerName = owner.replace(/,\s*from\s+.+$/i, "").trim();
    const race = currentRaceName();
    // a. The character's own race: the race-scoped resolvers, on the ability.
    if (race && race.toLowerCase() === ownerName.toLowerCase()) {
      const own = renderRacialTraitRules(ability) || renderCreatureAbilityRules(ability);
      if (own) return own;
    }
    // b. A template's trait.
    const label = ability.split(/:\s/)[0].trim();
    const tpl = renderTemplateTraitRules({ owner: ownerName, name: label });
    if (tpl) return tpl;
    // c. Another race's trait or optional feature.
    const raceTrait = renderRacialTraitRules(ability, { race: ownerName });
    if (raceTrait) return raceTrait;
    // d. A creature's or npc's ability (says what failed: the player named it).
    return renderCreatureAbilityRules(ability, { creature: ownerName, explicit: true });
  }

  // ---- Pinned printings ----------------------------------------------------
  function renderPinnedRules(ref) {
    if (!ref || !ref.kind || !ref.name) return null;
    switch (ref.kind) {
      case "creature": return renderPinnedCreatureRules(ref);
      case "feature":
        return renderClassFeatureRules({ className: ref.owner, abilityName: ref.name,
          source: ref.source || null, level: ref.level != null ? ref.level : null });
      case "trick": return renderSkillTrickRules(ref.name, { source: ref.source || null });
      case "template": return renderTemplateTraitRules(ref);
      case "race-optional":
        return renderRacialTraitRules(ref.name, { race: ref.owner, source: ref.source || null,
          optionalOnly: true });
      default: return null;
    }
  }

  // One creature's or npc's printing of one ability: the owner by name and
  // type, its book preferred, the ability by its name with the (Ex)/(Su) set
  // aside. That printing's own text, not a longer one from elsewhere.
  function renderPinnedCreatureRules(ref) {
    const type = ref.ownerType === "npc" ? "npc" : "creature";
    const rows = DB.query(
      "SELECT name, type, source, version, json_extract(data, '$.special_abilities') AS sa " +
      "FROM entry WHERE type = ? AND name = ? " +
      "ORDER BY CASE WHEN source = ? THEN 0 ELSE 1 END, " +
      "  CASE version WHEN '3.5' THEN 0 ELSE 1 END", [type, ref.owner, ref.source || ""]) || [];
    const want = normAbility(ref.name);
    const raw = String(ref.name).trim().toLowerCase();
    const leadOf = (x) => String(x.description || "").replace(/\s+/g, " ").trim().toLowerCase();
    for (const row of rows) {
      let list = [];
      try { list = JSON.parse(row.sa || "[]") || []; } catch (e) { list = []; }
      if (!Array.isArray(list)) continue;
      // The printed name exactly (parentheticals count: "Spell-Like Abilities
      // (Belial)" is not "(Fierna)"), else the name with them set aside. Among
      // same-named abilities, the one whose text the pin starts with.
      let cands = list.filter(x => x && x.name && String(x.name).trim().toLowerCase() === raw);
      if (!cands.length) cands = list.filter(x => x && x.name && normAbility(x.name) === want);
      if (!cands.length) continue;
      const a = (ref.lead && cands.find(x => leadOf(x).startsWith(ref.lead))) || cands[0];
      const kind = (a.kind || "").trim();
      const verBadge = (window.VersionBadge ? VersionBadge.html(row.version) : "");
      const bits = [`<b>${escapeHtml(a.name)}</b>` +
        (kind ? ` <span style="opacity:.7">[${escapeHtml(kind)}]</span>` : "") + verBadge +
        ` <span style="opacity:.7">(${escapeHtml(row.name)} ${row.type} ability` +
        (row.source ? ` — ${escapeHtml(row.source)}` : "") + `)</span>`];
      if (a.description && String(a.description).trim()) {
        bits.push(window.RichText
          ? RichText.formatFeatureText(String(a.description), { collapseAt: Infinity })
          : escapeHtml(a.description));
      } else {
        bits.push('<i style="opacity:.6">This printing has no text of its own.</i>');
      }
      return { html: bits.join("<br>"), entryId: null, resolved: true };
    }
    return null;
  }

  // A template's trait, from the template itself (TemplatePicker.traitsOf):
  // the pin's printing when there is one, else the template by name. Null
  // when the owner is no template, so the caller tries the next kind.
  function renderTemplateTraitRules(ref) {
    if (!ref || !ref.owner || !window.TemplatePicker || !TemplatePicker.traitsOf) return null;
    const t = TemplatePicker.traitsOf(ref);
    if (!t) return null;
    const want = normAbility(ref.name);
    const trait = (t.traits || []).find(x => x && normAbility(x.name) === want);
    const verBadge = (window.VersionBadge ? VersionBadge.html(t.version) : "");
    if (!trait) {
      return {
        html: `<i style="opacity:.7">No trait "${escapeHtml(ref.name)}" on the ` +
          `${escapeHtml(t.name)} template.</i>`,
        entryId: null, resolved: false,
      };
    }
    const bits = [`<b>${escapeHtml(trait.name)}</b>${verBadge}` +
      ` <span style="opacity:.7">(${escapeHtml(t.name)} template` +
      (trait.from ? `, from ${escapeHtml(trait.from)}` : "") +
      (t.source ? ` — ${escapeHtml(t.source)}` : "") + `)</span>`];
    if (trait.description && trait.description.trim()) {
      bits.push(window.RichText
        ? RichText.formatFeatureText(trait.description, { collapseAt: Infinity })
        : escapeHtml(trait.description));
    }
    return { html: bits.join("<br>"), entryId: null, resolved: true };
  }

  // A special quality copied out of a stat block ("Tremorsense 60 ft.",
  // "Improved grab", "Scent") against the rules glossary. The DB has ~50 of
  // these as type='rule' entries from the MM + DMG glossary sweep.
  //
  // Matching is EXACT on the stripped name, never a substring: a homebrew
  // ability whose name merely contains a rule word should fall through to
  // the honest "no rules text" fallback rather than being handed someone
  // else's rules.
  function renderRuleAbilityRules(text) {
    const first = String(text || "").split(/\r?\n/)[0];
    // Take the label: up to the first colon or em-dash, minus the (Ex)/(Su)/
    // (Sp) qualifier and any trailing measurement ("60 ft.", "10/evil",
    // "3/day", "5 hp") — the stat block's numbers, not the rule's name.
    let name = first.split(/[:—]/)[0]
      .replace(/\((?:Ex|Su|Sp|Ps)\)/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    // Drop trailing tokens that are the stat block's NUMBERS rather than part
    // of the rule's name — "60 ft.", "1d6+2", "10/evil", "19", "3/day". Only
    // numeric-looking or unit tokens are dropped, never a real word: chopping
    // words back until something matches would hand "Rage of the Ancients"
    // the Rage rule, which is worse than no answer at all.
    const UNIT = /^(?:ft\.?|feet|foot|miles?|hp|hd|rounds?|minutes?|hours?|days?|squares?|per)$/i;
    const words = name.split(" ");
    while (words.length > 1) {
      const last = words[words.length - 1];
      if (/\d/.test(last) || UNIT.test(last.replace(/[.,]/g, ""))) words.pop();
      else break;
    }
    name = words.join(" ").replace(/[\s,]+$/, "").trim();
    if (name.length < 3) return null;
    const row = DB.queryOne(
      "SELECT id, name, source, version, " +
      "  json_extract(data, '$.description') AS description, " +
      "  json_extract(data, '$.body')        AS body, " +
      "  json_extract(data, '$.raw_text')    AS raw_text " +
      "FROM entry WHERE type='rule' AND name = ? COLLATE NOCASE " +
      "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END, length(name) " +
      "LIMIT 1", [name]);
    // The MM prints several of these with their Ex/Su qualifier in the name
    // ("Tremorsense (Ex)", "Paralysis (Ex or Su)"); accept that spelling too.
    // ONLY that spelling: a bare `name LIKE 'X (%'` handed "Spell-like
    // abilities" the 3.0 "Spell-Like Abilities (Divine)" rule from Faiths and
    // Pantheons, which is a different rule about deities.
    let row2 = row;
    if (!row2) {
      const cands = DB.query(
        "SELECT id, name, source, version, " +
        "  json_extract(data, '$.description') AS description, " +
        "  json_extract(data, '$.body')        AS body, " +
        "  json_extract(data, '$.raw_text')    AS raw_text " +
        "FROM entry WHERE type='rule' AND name LIKE ? COLLATE NOCASE " +
        "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END, length(name)",
        [name + " (%"]) || [];
      const qualifier = new RegExp(
        "^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
        "\\s*\\((?:Ex|Su|Sp|Ps)(?:\\s+or\\s+(?:Ex|Su|Sp|Ps))?\\)$", "i");
      row2 = cands.find(r => qualifier.test(r.name || "")) || null;
    }
    if (!row2) return null;
    const verBadge = (window.VersionBadge ? VersionBadge.html(row2.version) : "");
    const bits = [`<b>${escapeHtml(row2.name)}</b>${verBadge}` +
      ` <span style="opacity:.7">(rule${row2.source ? " — " +
        escapeHtml(row2.source) : ""})</span>`];
    const bodyText = row2.raw_text || row2.body || row2.description;
    if (bodyText) {
      bits.push(window.RichText
        ? RichText.formatFeatureText(bodyText) : escapeHtml(bodyText));
    }
    return { html: bits.join("<br>"), entryId: row2.id, resolved: true };
  }

  // Normalize an ability label for fuzzy name matching: lowercase, drop
  // parentheticals (save-DC notes etc.), reduce punctuation to spaces,
  // collapse whitespace. "Aura of menace (Will DC 15…)" and the detail
  // block's "Aura of Menace" both normalize to "aura of menace".
  function normAbility(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/\([^)]*\)/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function renderClassFeatureRules({ className, abilityName, source = null, level = null }) {
    // A row that names its printing's book (the special-ability picker's)
    // reads that printing; otherwise 3.5 first, as before.
    const row = DB.queryOne(
      "SELECT name, source, version, " +
      "  json_extract(data, '$.class_features') AS f " +
      "FROM entry WHERE type IN ('class','prc') AND name = ? " +
      "ORDER BY CASE WHEN source = ? THEN 0 ELSE 1 END, " +
      "  CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1",
      [className, source || '']
    );
    if (!row || !row.f) {
      return {
        html: `<i style="opacity:.7">Class "${escapeHtml(className)}" not ` +
          `found in database.</i>`,
        entryId: null,
        resolved: false,
      };
    }
    let features = [];
    try { features = JSON.parse(row.f) || []; } catch (e) {}
    const targetStem = stemAbilityName(abilityName);
    // Try exact name match first; fall back to stem-against-stem.
    // A pin names the level too: a class can print one name at several
    // (Hexblade's Bonus Feat at 5, 10, 15 and 20), each with its own text.
    const exact = (f) => (f.name || "").toLowerCase() === abilityName.toLowerCase();
    let feat = (level != null && features.find(f => exact(f) && String(f.level_acquired) === String(level)))
      || features.find(exact);
    if (!feat) feat = features.find(f => stemAbilityName(f.name) === targetStem);
    if (!feat) {
      return {
        html: `<i style="opacity:.7">No matching feature ` +
          `"${escapeHtml(abilityName)}" found in ${escapeHtml(className)}'s ` +
          `class_features.</i>`,
        entryId: null,
        resolved: false,
      };
    }
    const verBadge = (window.VersionBadge ? VersionBadge.html(row.version) : "");
    const bits = [];
    bits.push(`<b>${escapeHtml(feat.name || abilityName)}</b>${verBadge}` +
      ` <span style="opacity:.7">(${escapeHtml(row.name)}` +
      (feat.level_acquired ? ` ${feat.level_acquired}` : "") +
      `)</span>`);
    // Prefer raw_text (verbatim corpus) over description (old
    // summary) — same divergence the lookup modal fixed after the
    // Wilder Wild Surge case (2026-05-25): description can be a
    // 200-char summary while the full mechanics sit in raw_text.
    // RichText.formatFeatureText keeps the longer verbatim readable
    // (<br> structure, sub-heading bolding, 3000+ char auto-collapse).
    const body = feat.raw_text || feat.description;
    if (body) {
      bits.push(window.RichText
        ? RichText.formatFeatureText(body) : escapeHtml(body));
    }
    // Class features live inside the class blob — their errata doesn't
    // map to a single feature, so no badge (entryId: null).
    return { html: bits.join("<br>"), entryId: null, resolved: true };
  }

  // Resolve a racial-trait row against the character's CURRENT race
  // (read from #char-race). The race-picker auto-fills rows as
  // `Trait Name: description` (or bare `Trait Name` when the trait has
  // no description), so we recover the name as the text up to the first
  // ": " and match it exactly against the race's `traits` list. Scoping
  // to the chosen race avoids false matches and survives save/reload
  // (the race input persists; since 2026-12-01 so does data-from-race).
  // Returns null when there's no current race or no matching trait, so
  // the dispatcher can fall through to the next resolver.
  // opts.race names the race (a `[Elan] …` row, a pin) instead of #char-race;
  // opts.source prefers that printing; opts.optionalOnly reads only the race's
  // optional features (a pinned "+ Add" row from the race picker). Optional
  // features are searched after the traits, so an older row added with its
  // text inline still resolves by name.
  function renderRacialTraitRules(text, opts) {
    opts = opts || {};
    const raceName = opts.race ? String(opts.race).trim() : currentRaceName();
    if (!raceName) return null;
    const row = DB.queryOne(
      "SELECT name, source, version, " +
      "  json_extract(data, '$.traits') AS t, " +
      "  json_extract(data, '$.optional_features') AS o, " +
      "  json_extract(data, '$.variant_of') AS variant_of " +
      "FROM entry WHERE type='race' AND name = ? COLLATE NOCASE " +
      "ORDER BY CASE WHEN source = ? THEN 0 ELSE 1 END, " +
      "  CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1",
      [raceName, opts.source || ""]
    );
    if (!row) return null;
    const listOf = (s) => {
      try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; }
      catch (e) { return []; }
    };
    let traits = opts.optionalOnly ? [] : listOf(row.t);
    // Recover the trait name: first line, up to the first ": " separator.
    const firstLine = text.split(/\r?\n/)[0];
    const candidate = firstLine.split(/:\s/)[0].trim().toLowerCase();
    if (!candidate) return null;
    const named = (list) => list.find(
      t => (t && t.name || "").trim().toLowerCase() === candidate);
    let trait = named(traits);
    let optional = false;
    if (!trait) {
      // The race's optional features, or its base race's for a variant (the
      // base prints them; race-picker's "+ Add" chips offer the same list).
      let opt = listOf(row.o);
      if (!opt.length) {
        const baseName = (row.variant_of && String(row.variant_of).trim())
          || ((window.RacePicker && RacePicker.variantBaseName)
            ? RacePicker.variantBaseName(listOf(row.t)) : null);
        if (baseName) {
          const b = DB.queryOne(
            "SELECT json_extract(data, '$.optional_features') AS o FROM entry " +
            "WHERE type='race' AND name = ? COLLATE NOCASE " +
            "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1", [baseName]);
          opt = listOf(b && b.o);
        }
      }
      const o = named(opt);
      if (o) { trait = o; optional = true; }
    }
    if (!trait && opts.optionalOnly) return null;
    if (!trait && !traits.length) return null;
    // Label the trait by the race that actually owns it — for an
    // environmental variant (Arctic Kobold, …) the row may be one of the
    // BASE race's traits that race-picker folded in at pick time, which
    // won't be in the variant's own `traits` list.
    let sourceRaceName = row.name;
    if (!trait) {
      // Prefer the explicit `variant_of` link; else reuse race-picker's
      // pointer-trait derivation (single source of truth) so the two can't
      // drift. Skip the base fallback gracefully if neither is present.
      const baseName = (row.variant_of && String(row.variant_of).trim())
        || ((window.RacePicker && RacePicker.variantBaseName)
          ? RacePicker.variantBaseName(traits) : null);
      if (baseName) {
        const brow = DB.queryOne(
          "SELECT name, json_extract(data, '$.traits') AS t " +
          "FROM entry WHERE type='race' AND name = ? COLLATE NOCASE " +
          "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1",
          [baseName]
        );
        let bt = [];
        if (brow && brow.t) { try { bt = JSON.parse(brow.t) || []; } catch (e) {} }
        const bm = bt.find(
          t => (t && t.name || "").trim().toLowerCase() === candidate
        );
        if (bm) { trait = bm; sourceRaceName = brow.name; }
      }
    }
    if (!trait) return null;
    const tag = (trait.tag || "").trim();
    const tagHtml = tag
      ? ` <span style="opacity:.7">[${escapeHtml(tag)}]</span>` : "";
    const verBadge = (window.VersionBadge ? VersionBadge.html(row.version) : "");
    const bits = [];
    bits.push(`<b>${escapeHtml(trait.name)}</b>${tagHtml}${verBadge}` +
      ` <span style="opacity:.7">(${escapeHtml(sourceRaceName)} ` +
      `${optional ? "optional racial feature" : "racial trait"})</span>`);
    let desc = String(trait.description || "").trim();
    // The book leads an optional feature's text with its own "Label: …"; drop
    // it when it repeats the name (moved here from race-picker, which used to
    // put the text in the row).
    const lead = optional && desc.match(/^([^:\n]{1,40}):\s+/);
    if (lead && trait.name.trim().toLowerCase().startsWith(lead[1].trim().toLowerCase())) {
      desc = desc.slice(lead[0].length);
    }
    if (desc) {
      bits.push(escapeHtml(desc));
    } else {
      bits.push('<i style="opacity:.6">Racial trait — see the race info ' +
        'panel on the Character tab for full details.</i>');
    }
    // Racial traits live inside the race blob; race-level errata doesn't
    // map to a single trait, so no badge here (it's surfaced on the
    // Character-tab race info panel instead).
    return { html: bits.join("<br>"), entryId: null, resolved: true };
  }

  // Resolve a creature-as-race ability row. The creature-race-picker
  // auto-fills the creature's special attacks + qualities as bare,
  // name-only rows (e.g. "Aura of menace (Will DC 15…)", "Heat shimmer",
  // "DR 10/evil"), tagged data-from-creature-race, and writes the
  // creature's name into #char-race (the canonical Race field). We scope
  // to that creature — #char-race persists via Character, so this works
  // live AND after a save/reload — and resolve in two tiers:
  //   - Full rules: the creature's structured `special_abilities` block
  //     ({name, kind, description}) — only ~13 pickable creatures carry
  //     it, but it's the high-value case.
  //   - Honest stub: the row IS one of the creature's listed special
  //     attacks/qualities but has no detail block (passive immunities,
  //     DR/SR, or creatures whose mechanical text wasn't extracted).
  //     We say so plainly rather than letting it hit the misleading
  //     "custom or homebrew" fallback.
  // Returns null when #char-race isn't an as_character creature or the
  // row isn't one of its abilities, so the dispatcher can fall through.
  // Parse a "{Subtype} Traits" rule (Archon Traits, Baatezu Traits, …) into
  // {name, kind, description} entries. Format is an intro paragraph followed
  // by em-dash–prefixed lines: "—Aura of Menace (Su): A righteous aura …" or
  // bare descriptive lines ("—Immunity to electricity and petrification.").
  function parseSubtypeTraits(desc) {
    const out = [];
    if (!desc) return out;
    const segs = String(desc).split(/\n\s*—\s*/).slice(1); // drop intro before first entry
    for (const seg of segs) {
      const s = seg.trim();
      if (!s) continue;
      let m = s.match(/^(.+?)\s*\(([^)]+)\)\s*:\s*([\s\S]+)$/);
      if (m) { out.push({ name: m[1].trim(), kind: m[2].trim(), description: m[3].trim() }); continue; }
      m = s.match(/^(.+?)\s*:\s*([\s\S]+)$/);
      if (m) { out.push({ name: m[1].trim(), kind: "", description: m[2].trim() }); continue; }
      out.push({ name: s.split(/[.,]/)[0].trim(), kind: "", description: s }); // bare line
    }
    return out;
  }

  function renderCreatureAbilityRules(text, opts) {
    opts = opts || {};
    // `opts.creature` names the creature explicitly — an ability BORROWED
    // from something that isn't your race (`[Umber Hulk] Confusing Gaze`, an
    // Illithid Savant's devoured knowledge). Without it we resolve against
    // the character's own race, as before.
    const crName = opts.creature || currentRaceName();
    if (!crName) return null;
    // No `as_character IS NOT NULL` gate any more: the v3 WALK migrates a
    // book's "X as Characters" sidebars to standalone type=race entries and
    // drops the creature's as_character block, so monster races (Bugbear,
    // Hound Archon, …) resolve against the creature's TOP-LEVEL
    // special_abilities / special_attacks / special_qualities. Legacy
    // (not-yet-walked) creatures still carry as_character — read both.
    //
    // EVERY printing of the name, creature and npc (report rmx3yln5y-n64,
    // 2026-12-01): 72 names are printed by two or more entries (Amnizu in MM II
    // and Fiendish Codex II), and the special-ability picker offers 2,688 npc
    // abilities; reading one creature printing left those unresolvable. The
    // printing that HAS the ability wins; creature before npc, 3.5 first,
    // breaks ties.
    const rows = DB.query(
      "SELECT name, type, source, version, " +
      "  json_extract(data, '$.special_abilities') AS detail, " +
      "  json_extract(data, '$.as_character.special_attacks') AS ac_sa, " +
      "  json_extract(data, '$.as_character.special_qualities') AS ac_sq, " +
      "  json_extract(data, '$.special_attacks') AS sa, " +
      "  json_extract(data, '$.special_qualities') AS sq, " +
      "  json_extract(data, '$.type') AS ctype " +
      "FROM entry WHERE type IN ('creature', 'npc') AND name = ? COLLATE NOCASE " +
      "ORDER BY CASE type WHEN 'creature' THEN 0 ELSE 1 END, " +
      "  CASE version WHEN '3.5' THEN 0 ELSE 1 END",
      [crName]
    ) || [];
    // Falling through silently is right when we GUESSED the creature from the
    // race field; when the player named it in brackets it is an answer they
    // asked for, so say what failed.
    if (!rows.length) {
      return opts.explicit ? {
        html: `<i style="opacity:.7">Creature "${escapeHtml(crName)}" not ` +
          `found in the database.</i>`,
        entryId: null,
        resolved: false,
      } : null;
    }
    const parseArr = (s) => {
      try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; }
      catch (e) { return []; }
    };
    // special_attacks/qualities come in two shapes: a JSON array (as_character
    // blocks) OR a free-text comma string (creature stat blocks — "Aura of
    // menace, change shape, damage reduction 10/evil, …"). Normalize both.
    const parseList = (s) => {
      if (s == null) return [];
      let v; try { v = JSON.parse(s); } catch (e) { v = s; }
      if (Array.isArray(v)) return v.filter((x) => typeof x === "string");
      if (typeof v === "string") return v.split(",").map((x) => x.trim()).filter(Boolean);
      return [];
    };
    // Subtype traits: a monster's subtype (Archon, Baatezu, Tanar'ri, …)
    // carries full ability prose in a shared "X Traits" rule. The walk's
    // stat block is terse ("Aura of Menace [Su]: Will DC 16 negates."), so
    // merge the fuller per-ability descriptions from the subtype rule(s) into
    // the detailed pool. Subtypes come from the type=race entry's structured
    // list, falling back to the creature's type parenthetical
    // ("Outsider (Archon, Extraplanar, …)").
    const raceRow = DB.queryOne(
      "SELECT json_extract(data, '$.subtypes') AS subs FROM entry " +
      "WHERE type='race' AND name = ? COLLATE NOCASE LIMIT 1", [crName]);
    const subtypeAbilitiesFor = (row) => {
      let subtypes = parseArr(raceRow && raceRow.subs);
      if (!subtypes.length) {
        const m = String(row.ctype || "").match(/\(([^)]+)\)/);
        subtypes = m ? m[1].split(",").map((x) => x.trim()).filter(Boolean) : [];
      }
      const out = [];
      for (const st of subtypes) {
        if (!st) continue;
        const rule = DB.queryOne(
          "SELECT json_extract(data, '$.description') AS d FROM entry " +
          "WHERE type='rule' AND name LIKE ? ORDER BY length(name) LIMIT 1",
          [st + "%Trait%"]);
        if (rule && rule.d) {
          for (const a of parseSubtypeTraits(rule.d)) out.push(a);
        }
      }
      return out;
    };
    const rowNorm = normAbility(text.split(/\r?\n/)[0]);
    if (!rowNorm) return null;
    // How well a name fits the row: 2 = the same name, 1 = one contains the
    // other (length-guarded: "Regeneration 5" -> "Regeneration", "Immunity to
    // sleep and charm effects" -> "Immunity to Sleep and Charm"), 0 = no.
    // An exact name ALWAYS beats a containing one: "Deflection" used to land
    // on "Heavy Deflection", the longer name containing it.
    const fit = (name) => {
      const n = normAbility(name);
      if (!n) return 0;
      if (n === rowNorm) return 2;
      return ((n.length >= 4 && rowNorm.includes(n))
        || (rowNorm.length >= 4 && n.includes(rowNorm))) ? 1 : 0;
    };

    // Tier 1 — structured rules text, across every printing. Best fit first;
    // within a fit, the FULLEST description (the subtype rule's full prose
    // wins over a terse stat-block note when an ability appears in both);
    // then the earlier printing.
    let best = null;
    for (const row of rows) {
      const detailed = parseArr(row.detail).concat(subtypeAbilitiesFor(row));
      for (const d of detailed) {
        if (!d || !d.name) continue;
        const f = fit(d.name);
        if (!f) continue;
        const dl = (d.description || "").length;
        if (!best || f > best.f || (f === best.f && dl > best.dl)) best = { row, block: d, f, dl };
      }
    }
    const attributionOf = (row) => ` <span style="opacity:.7">(${escapeHtml(row.name)} ` +
      `${row.type === "npc" ? "npc" : "creature"} ability` +
      (rows.length > 1 && row.source ? ` — ${escapeHtml(row.source)}` : "") + `)</span>`;
    if (best) {
      const { row, block } = best;
      const verBadge = (window.VersionBadge ? VersionBadge.html(row.version) : "");
      const kind = (block.kind || "").trim();
      const tagHtml = kind
        ? ` <span style="opacity:.7">[${escapeHtml(kind)}]</span>` : "";
      const bits = [];
      bits.push(`<b>${escapeHtml(block.name)}</b>${tagHtml}${verBadge}` +
        attributionOf(row));
      if (block.description && block.description.trim()) {
        bits.push(escapeHtml(block.description));
      }
      return { html: bits.join("<br>"), entryId: null, resolved: true };
    }

    // Tier 2 — a listed ability with no detail block: be honest.
    let listed = null;
    for (const row of rows) {
      const known = parseList(row.ac_sa).concat(parseList(row.ac_sq))
        .concat(parseList(row.sa)).concat(parseList(row.sq));
      for (const s of known) {
        const f = fit(s);
        if (f && (!listed || f > listed.f || (f === listed.f && s.length > listed.s.length))) {
          listed = { row, s, f };
        }
      }
    }
    if (listed) {
      const { row, s } = listed;
      const verBadge = (window.VersionBadge ? VersionBadge.html(row.version) : "");
      const bits = [];
      bits.push(`<b>${escapeHtml(s)}</b>${verBadge}${attributionOf(row)}`);
      bits.push('<i style="opacity:.6">No detailed rules text for this ' +
        'creature ability in the database — see the source book' +
        (row.source ? ` (${escapeHtml(row.source)})` : "") + ".</i>");
      return { html: bits.join("<br>"), entryId: null, resolved: true };
    }

    if (opts.explicit) {
      // The creature resolved and the ability did not. Name both, and list
      // what the creature DOES have — the usual cause is a spelling the stat
      // block words differently.
      const row = rows[0];
      const have = parseArr(row.detail).map(d => d && d.name).filter(Boolean)
        .concat(parseList(row.ac_sa), parseList(row.ac_sq), parseList(row.sa), parseList(row.sq))
        .slice(0, 12);
      return {
        html: `<i style="opacity:.7">No ability matching ` +
          `"${escapeHtml(text.split(/\r?\n/)[0])}" on ` +
          `${escapeHtml(row.name)}.</i>` +
          (have.length
            ? `<br><span style="opacity:.6">It has: ` +
              `${escapeHtml(have.join(", "))}</span>`
            : ""),
        entryId: null,
        resolved: false,
      };
    }
    return null;
  }

  // Resolve a skill-trick row to its DB entry. The special-ability picker
  // writes the bare name (with a pin) since 2026-12-01; before that it wrote
  // `Name · category skill trick\nbenefit`, so we take the first line up to
  // the " · " separator and look it up directly. Skill tricks ARE self-contained
  // `entry` rows, so we return the id and let the caller attach errata.
  function renderSkillTrickRules(text, opts) {
    opts = opts || {};
    const firstLine = text.split(/\r?\n/)[0];
    const name = firstLine.split(" · ")[0].trim();
    if (!name) return null;
    // A pinned row names its book; that printing first.
    const row = DB.queryOne(
      "SELECT id, name, source, version, " +
      "  json_extract(data, '$.category')      AS category, " +
      "  json_extract(data, '$.prerequisites') AS prerequisites, " +
      "  json_extract(data, '$.benefit')       AS benefit, " +
      "  json_extract(data, '$.description')   AS description " +
      "FROM entry WHERE type='skill_trick' AND name = ? COLLATE NOCASE " +
      "ORDER BY CASE WHEN source = ? THEN 0 ELSE 1 END, " +
      "  CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1",
      [name, opts.source || ""]
    );
    if (!row) return null;
    const verBadge = (window.VersionBadge ? VersionBadge.html(row.version) : "");
    const bits = [];
    bits.push(`<b>${escapeHtml(row.name)}</b>${verBadge}` +
      ` <span style="opacity:.7">(${escapeHtml(row.source || "?")})</span>`);
    if (row.category)      bits.push(`<b>Category:</b> ${escapeHtml(row.category)}`);
    if (row.prerequisites) bits.push(`<b>Prereq:</b> ${escapeHtml(row.prerequisites)}`);
    if (row.benefit)       bits.push(`<b>Benefit:</b> ${escapeHtml(row.benefit)}`);
    if (row.description && row.description !== row.benefit) {
      bits.push(escapeHtml(row.description));
    }
    return { html: bits.join("<br>"), entryId: row.id, resolved: true };
  }

  function collectData() {
    const data = {};
    // Scope to #feats-container and #special-abilities-container — a
    // global `.feat-entry` selector accidentally matches placeholder
    // <div>s in the Companion tab (`comp-feats-list`, `comp-tricks-list`
    // share the `feat-entry` styling class), which previously made the
    // saved `feats` array end with stray nulls per companion list.
    const featsRoot = $("#feats-container");
    const specRoot = $("#special-abilities-container");
    data.feats = [];
    if (featsRoot) {
      featsRoot.querySelectorAll(".feat-entry")
        .forEach((input) => {
          // Bloodline-injected bonus-feat rows are DERIVED from the
          // bloodline selection (bloodline.js#syncBonusFeats), not user
          // data — skip them so they don't double-persist (they re-derive
          // on load). Marked via data-from-bloodline on the textarea.
          if (input.dataset.fromBloodline === "1") return;
          // Class-granted bonus feats (Track/Endurance/Scribe Scroll) are
          // likewise DERIVED from the applied classes
          // (class-picker.js#syncClassBonusFeats) — skip so they re-derive
          // on load rather than double-persisting.
          if (input.dataset.fromClassFeat === "1") return;
          // Soulmeld-granted feats (Kruthik Claws' Weapon Finesse, Wormtail
          // Belt's Awesome Blow) are DERIVED from what is shaped and bound
          // right now (soulmeld-effects.js#syncGrantedFeats) — skip so they
          // re-derive on load. Persisting them would freeze a bind the player
          // may since have moved, and would survive unshaping the soulmeld.
          if (input.dataset.fromSoulmeld === "1") return;
          data.feats.push(input.value);
        });
    }
    data.specialAbilities = [];
    if (specRoot) {
      specRoot.querySelectorAll(".special-ability-entry")
        .forEach((input) => {
          // Soulmeld rows are derived: rebuilt on load, never saved.
          if (input.dataset.fromSoulmeld === "1") return;
          // A row with nothing but its text stays a bare string, as every save
          // before 2026-12-01 has it. A row with an owner (see SA_MARKS), a pin,
          // a custom description or a save-DC override is `{text, ...}`; the
          // keys are only present when set. Never the computed DC: a DB fix
          // must reach every row left on auto.
          const o = { text: input.value };
          for (const [key, attr] of Object.entries(SA_MARKS)) {
            if (input.hasAttribute(attr)) o[key] = input.getAttribute(attr);
          }
          const ref = readRef(input);
          if (ref) o.ref = ref;
          if (input.dataset.desc) o.desc = input.dataset.desc;
          if (input.dataset.dcAbility) o.dcAbility = input.dataset.dcAbility;
          if (input.dataset.dcHd) o.dcHd = input.dataset.dcHd;
          data.specialAbilities.push(Object.keys(o).length > 1 ? o : input.value);
        });
    }
    // Section headers, beside the lists (report rmx3ywr4n-jgtx). Written only
    // when a list has one, so a save without sections looks as it always did.
    const fs = featsRoot ? collectSections(featsRoot, isSavedFeatRow) : [];
    const ss = specRoot ? collectSections(specRoot, isSavedAbilityRow) : [];
    if (fs.length) data.featSections = fs;
    if (ss.length) data.specialAbilitySections = ss;
    data.languages = $("#languages").value;
    return data;
  }

  function loadData(data) {
    if (data.languages !== undefined) $("#languages").value = data.languages;
    $("#feats-container").innerHTML = "";
    // Filter out null/empty entries on load. Legacy saved characters
    // (pre-2026-05-15 collector fix) may have accumulated trailing nulls
    // from the unscoped `.feat-entry` selector picking up companion-tab
    // <div>s. Without this filter, each null becomes an empty feat row
    // (the reported "four empty feats keep showing up" bug). New saves
    // are clean, but legacy localStorage entries still need this guard.
    const realFeats = (data.feats || []).filter(
      (f) => f != null && String(f).trim() !== ""
    );
    const featLift = liftTildeSections(realFeats, (f) => f);
    featLift.rows.forEach((f) => addFeat(f, { atEnd: true }));
    restoreSections($("#feats-container"), mergedSections(data.featSections, featLift));
    sectionsChanged($("#feats-container"));
    // NO placeholder row. An empty list is empty — "+ Add Feat" is right
    // there, and a blank row is a row you have to notice is blank, delete,
    // or scroll past (report rms8uiy6j-hvqk).
    $("#special-abilities-container").innerHTML = "";
    // Entries are a bare string (typed / legacy) or `{text, ...}` carrying the
    // row's owner markers, pin and custom description (see collectData).
    const specText = (a) => (typeof a === "string" ? a : (a && a.text) || "");
    const realSpec = (data.specialAbilities || []).filter(
      (a) => a != null && String(specText(a)).trim() !== ""
    );
    const specLift = liftTildeSections(realSpec, specText);
    const legacyOwner = legacyOwnerFinder(data);
    specLift.rows.forEach((a) => {
      if (typeof a === "string") {
        addSpecialAbility(a, null, { atEnd: true, mark: legacyOwner(a) || {} });
        return;
      }
      const mark = {};
      for (const [key, attr] of Object.entries(SA_MARKS)) {
        if (key !== "fromClass" && a[key] != null && a[key] !== false) mark[attr] = a[key];
      }
      addSpecialAbility(a.text || "", a.fromClass || null, {
        atEnd: true, mark,
        ref: a.ref && typeof a.ref === "object" ? a.ref : null,
        desc: typeof a.desc === "string" ? a.desc : null,
        dcAbility: typeof a.dcAbility === "string" ? a.dcAbility : null,
        dcHd: typeof a.dcHd === "string" ? a.dcHd : null,
      });
    });
    restoreSections($("#special-abilities-container"),
      mergedSections(data.specialAbilitySections, specLift));
    sectionsChanged($("#special-abilities-container"));
    // (No placeholder row here either — see the feats note above.)
    // Signal "feats changed" so spells.js can re-sync ✨ button
    // visibility on Known rows and the metamagic-reference panel.
    // Without this, the load-order bug — Spells.loadData runs BEFORE
    // Feats.loadData in app.js's loadData() — leaves the ✨ buttons
    // hidden on every saved character that has metamagic feats: the
    // buttons were created during Spells.loadData when no feats had
    // been restored yet, so characterHasAnyMetamagic() returned 0.
    // A synthetic 'input' event bubbling from a feat row triggers
    // the listener in spells.js, which calls
    // refreshAllKnownRowMetamagicVis() + refreshMetamagicReference().
    // Dispatch from the CONTAINER, not the first row: the list can now
    // legitimately be empty, and firing off a row meant a feat-less
    // character never sent the signal at all. spells.js's listener only
    // cares that the event came from inside #tab-feats.
    const featsHost = $("#feats-container");
    if (featsHost) {
      featsHost.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  // ---- Structured feat bonuses (effects-aggregator phase 3) -------------
  // The ~19 core flat-bonus PHB feats carry a structured `bonuses` array in
  // the DB (Iron Will +2 Will, Alertness +2 Listen/Spot, Skill Focus +3 to a
  // chosen skill, …). The character's feat rows resolve to those bonuses and
  // feed the SAME skill / save / AC aggregator as race/template/bloodline.
  let _featBonusMap = null;
  function featBonusMap() {
    if (_featBonusMap) return _featBonusMap;
    const m = new Map();
    if (window.DB && DB.isLoaded()) {
      const rows = DB.query(
        "SELECT name, json_extract(data,'$.bonuses') AS bonuses FROM entry "
        + "WHERE type='feat' AND json_extract(data,'$.bonuses') IS NOT NULL");
      for (const r of rows) {
        try { m.set(String(r.name).toLowerCase(), JSON.parse(r.bonuses)); }
        catch (e) { /* skip */ }
      }
      _featBonusMap = m;   // cache only once the DB is loaded
    }
    return m;
  }

  // Resolve the character's feat rows → a flat list of structured bonuses,
  // filling a "@choice" target from the feat row's parenthetical
  // ("Skill Focus (Diplomacy)" → Diplomacy). Includes derived bonus-feat
  // rows (a bloodline/class-granted Iron Will still grants +2 Will).
  function getResolvedFeatBonuses() {
    const map = featBonusMap();
    if (!map.size) return [];
    const out = [];
    document.querySelectorAll("#feats-container .feat-entry").forEach((ta) => {
      const text = (ta.value || "").trim();
      if (!text) return;
      const m = text.match(/^([^(]+?)\s*(?:\(([^)]*)\))?\s*$/);
      if (!m) return;
      const bonuses = map.get(m[1].trim().toLowerCase());
      if (!bonuses) return;
      const spec = (m[2] || "").trim();
      const featName = m[1].trim();
      for (const b of bonuses) {
        // Ability-linked rows (Force of Personality Cha-for-Wis, Tactile
        // Trapsmith Dex-for-Int) resolve to a flat row off the live
        // ability mods FIRST; whatever stays non-flat is then guarded.
        let src = b;
        if (typeof DND35 !== "undefined" && DND35.resolveAbilityLinkedBonus) {
          const resolved = DND35.resolveAbilityLinkedBonus(b);
          if (resolved) src = resolved;
        }
        // Marker guard: scaling rows / ally- or enemy-scoped rows are not
        // flat self bonuses — skip them here so the skill path's manual
        // routing (which bypasses the categorizers) can't consume them.
        if (typeof DND35 !== "undefined" && DND35.flatBonusRowOk &&
            !DND35.flatBonusRowOk(src)) continue;
        const bonus = Object.assign({}, src);
        if (bonus.target === "@choice") {
          if (!spec) continue;             // unresolved specialization → skip
          bonus.target = spec;
        }
        // Tag with the granting feat so situational notes can name their
        // source (flows through the save/AC categorizers' source pass-through
        // and the skill path's manual push below).
        bonus.source = featName;
        out.push(bonus);
      }
    });
    return out;
  }

  // Skill bonuses: feat skill bonuses are UNTYPED, so same-skill bonuses SUM
  // (Alertness +2 Listen + Skill Focus (Listen) +3 = +5). {direct, global,
  // situational} to match the other pickers' shape that skills.js consumes.
  function getActiveSkillBonuses() {
    const direct = {};
    const situational = [];
    for (const b of getResolvedFeatBonuses()) {
      if (b.bonus_type !== "skill" || !b.target || typeof b.amount !== "number") continue;
      // Conditional feat skill bonuses (the DEFERRED_CONDITIONAL set —
      // "+4 Jump with a running start", "+2 Balance/Tumble aboard a ship")
      // route to a per-skill situational NOTE, mirroring the trait/flaw path,
      // instead of summing into the always-on total. skills.js concatenates
      // featSkill.situational alongside the race/template/trait ones.
      const cond = (b.condition == null) ? "" : String(b.condition).trim();
      if (cond) {
        situational.push({ skill: String(b.target), amount: b.amount,
          condition: cond, category: b.bonus_category, source: b.source });
        continue;
      }
      const k = String(b.target).toLowerCase();
      direct[k] = (direct[k] || 0) + b.amount;
    }
    return { direct, global: 0, situational };
  }
  function getActiveSaveBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeSaveBonuses)
      ? DND35.categorizeSaveBonuses(getResolvedFeatBonuses())
      : { direct: { fort: [], ref: [], will: [] }, situational: [] };
  }
  function getActiveACBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeACBonuses)
      ? DND35.categorizeACBonuses(getResolvedFeatBonuses())
      : { items: [], situational: [] };
  }
  // Endurance's Constitution checks, Improved Trip's Strength check (2026-11-27).
  // Rows carry `source` (the feat) from getResolvedFeatBonuses.
  function getActiveAbilityCheckBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeAbilityCheckBonuses)
      ? DND35.categorizeAbilityCheckBonuses(getResolvedFeatBonuses())
      : { direct: [], situational: [] };
  }
  function getActiveInitiativeBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeInitiativeBonuses)
      ? DND35.categorizeInitiativeBonuses(getResolvedFeatBonuses())
      : { direct: [], situational: [] };
  }
  // Natural-reach feat bonuses (2026-09-01). Same shape as initiative;
  // Extended Reach (Savage Species, +5 ft) is the case that prompted it.
  function getActiveReachBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeReachBonuses)
      ? DND35.categorizeReachBonuses(getResolvedFeatBonuses())
      : { direct: [], situational: [] };
  }
  // Movement-speed feat bonuses (effects-aggregator P2). Returns the RAW
  // speed-typed entries; app.js concats + categorizes across all sources.
  // Empty until feats carry structured `bonus_type:'speed'` (P4 data pass).
  function getActiveSpeedBonuses() {
    return getResolvedFeatBonuses()
      .filter(b => String(b.bonus_type || "").toLowerCase() === "speed");
  }

  // Weapon Focus / Greater Weapon Focus → +1 (each) to attack rolls with the
  // named weapon. Returns { weaponNameLower: totalBonus }. Consumed by
  // character.js's per-attack calculator, matched case-insensitively against
  // each attack row's weapon name. Greater stacks on top of base per RAW
  // (a character with both Weapon Focus + Greater Weapon Focus for a weapon
  // yields +2). Feats without a parenthetical (no chosen weapon) are skipped —
  // there's nothing to match against. Derived bonus-feat rows are included
  // (they're .feat-entry rows too).
  // Does the character currently have a feat by this name? Case-insensitive
  // and tolerant of a trailing "(...)" qualifier (e.g. "Power Attack (Str 17)").
  // Cross-module effect recognition uses this — e.g. class-picker's Divine Grace
  // checks for the Serenity feat to swap the linked ability Cha → Wis.
  function hasFeat(name) {
    const target = String(name || "").trim().toLowerCase();
    if (!target) return false;
    // The NAME line only: a row can carry the player's notes below it, and
    // every other reader (prereqs, focus bonuses) already keys on line one.
    return Array.from(document.querySelectorAll("#feats-container .feat-entry"))
      .some((ta) => String(ta.value || "").trim().split(/\r?\n/)[0].trim()
        .toLowerCase().replace(/\s*\([^)]*\)\s*$/, "") === target);
  }

  function getWeaponFocusBonuses() {
    const out = {};
    document.querySelectorAll("#feats-container .feat-entry").forEach((ta) => {
      const text = (ta.value || "").trim();
      if (!text) return;
      const m = text.match(/^\s*(?:greater\s+)?weapon\s+focus\s*\(([^)]+)\)/i);
      if (!m) return;
      const weapon = m[1].trim().toLowerCase();
      if (weapon) out[weapon] = (out[weapon] || 0) + 1;
    });
    return out;
  }

  // Weapon Specialization / Greater Weapon Specialization → +2 DAMAGE each with
  // the named weapon (PHB: "You gain a +2 bonus on all damage rolls you make
  // using the selected weapon"). Mirrors getWeaponFocusBonuses, which returns
  // +1 per feat because Focus grants +1; Specialization grants +2, so the value
  // is the bonus rather than a count — the consumer adds what it is given.
  // Returns { weaponLower: totalDamageBonus }.
  // Power Critical (Complete Warrior) → +4 on the roll to CONFIRM a threat with
  // the named weapon. Same weapon-parameterized shape as Weapon Focus.
  //
  // Note on the 3.5 landscape here, because it is easy to reach for the wrong
  // feat: there is no "Critical Focus" in 3.5 (that is Pathfinder). A DB sweep
  // for feats that touch confirmation finds nine, and only Power Critical is an
  // unconditional, weapon-named, always-on bonus — which is why it is the only
  // one auto-filled. Confound the Big Folk (+4 vs larger foes), Vow of
  // Vengeance (+4 profane vs the sworn enemy) and Mark of Avernus (auto-confirm)
  // are all situational, and Cobalt Critical / Cobalt Precision are incarnum
  // feats scaled by essentia invested in the FEAT, which the sheet does not
  // model. Auto-filling any of those would assert a bonus the character only
  // sometimes has.
  // Returns { weaponLower: totalConfirmBonus }.
  function getCritConfirmBonuses() {
    const out = {};
    document.querySelectorAll("#feats-container .feat-entry").forEach((ta) => {
      const text = (ta.value || "").trim();
      if (!text) return;
      const m = text.match(/^\s*power\s+critical\s*\(([^)]+)\)/i);
      if (!m) return;
      const weapon = m[1].trim().toLowerCase();
      if (weapon) out[weapon] = (out[weapon] || 0) + 4;
    });
    return out;
  }

  // Improved Natural Attack: "the damage for this natural weapon increases by
  // one step, as if the creature's size had increased by one category". Per
  // natural weapon, chosen at the time you take it, so it is keyed by weapon
  // name exactly like Weapon Focus and Specialization — and stacks with itself
  // if taken twice for the same attack form, which the MM allows.
  //
  // Returns {weaponname: steps}. The STEP TABLE is not here: it is
  // DND35.stepWeaponDamage, shared with the soulmeld binds that step damage
  // for their own reason ("as if you were one size category larger"). One
  // table, because it is one rule wearing two hats, and the MM prints the same
  // progression this feat and those binds both refer to.
  function getNaturalAttackSteps() {
    const out = {};
    document.querySelectorAll("#feats-container .feat-entry").forEach((ta) => {
      const text = (ta.value || "").trim();
      if (!text) return;
      const m = text.match(/^\s*improved\s+natural\s+attack\s*\(([^)]+)\)/i);
      if (!m) return;
      const weapon = m[1].trim().toLowerCase();
      if (weapon) out[weapon] = (out[weapon] || 0) + 1;
    });
    return out;
  }

  function getWeaponSpecBonuses() {
    const out = {};
    document.querySelectorAll("#feats-container .feat-entry").forEach((ta) => {
      const text = (ta.value || "").trim();
      if (!text) return;
      // "Weapon Specialization (Longsword)" / "Greater Weapon Specialization
      // (Longsword)". Anchored so "Melee Weapon Specialization" or a note
      // mentioning the feat in passing doesn't match.
      const m = text.match(/^\s*(?:greater\s+)?weapon\s+specialization\s*\(([^)]+)\)/i);
      if (!m) return;
      const weapon = m[1].trim().toLowerCase();
      if (weapon) out[weapon] = (out[weapon] || 0) + 2;
    });
    return out;
  }

  // Grapple-check bonuses granted by feats. Improved Grapple is a flat +4 on
  // ALL grapple checks (PHB p.95) — unconditional, so it folds straight into
  // the grapple total. Returns { amount, sources:[{name,amount}] } so the
  // grapple breakdown can show a labelled Feat component. A small table so any
  // future grapple-check feat is one line to add.
  //
  // RQ5 deferral 4: feat grapple bonuses now come from the DB's rows
  // (bonus_type 'grapple': Deepspawn, Prehensile Tail, Kobold Endurance's
  // conditional one...). This table is only a FALLBACK for a feat whose DB
  // entry carries no grapple row yet (Improved Grapple until its row ships),
  // so the row and the table can never both count.
  const FEAT_GRAPPLE_BONUS = { "Improved Grapple": 4 };
  function getActiveGrappleBonuses() {
    const rows = getResolvedFeatBonuses();
    const out = (typeof DND35 !== "undefined" && DND35.categorizeGrappleBonuses)
      ? DND35.categorizeGrappleBonuses(rows) : { direct: [], situational: [] };
    const withRow = new Set(rows.filter((b) => b.bonus_type === "grapple")
      .map((b) => String(b.source || "").toLowerCase()));
    for (const [feat, bonus] of Object.entries(FEAT_GRAPPLE_BONUS)) {
      if (hasFeat(feat) && !withRow.has(feat.toLowerCase())) {
        out.direct.push({ amount: bonus, bonus_category: "untyped", source: feat });
      }
    }
    return out;
  }
  // The feats' always-on share, as { amount, sources } (the older shape).
  function getGrappleBonus() {
    const d = getActiveGrappleBonuses().direct;
    const amount = (typeof DND35 !== "undefined" && DND35.stackBonuses)
      ? DND35.stackBonuses(d).total : d.reduce((a, b) => a + b.amount, 0);
    return { amount, sources: d.map((b) => ({ name: b.source, amount: b.amount })) };
  }

  // Spell Focus / Greater Spell Focus → +1 (each) to save DCs for spells of the
  // named school. Returns { schoolLower: totalBonus }. Surfaced as a note by
  // spells.js — the sheet's DC display is per spell-LEVEL, not per-school/spell,
  // so we annotate the caster panel rather than fold into the blanket per-level
  // DC. Greater stacks on base (both feats for one school → +2).
  function getSpellFocusBonuses() {
    const out = {};
    document.querySelectorAll("#feats-container .feat-entry").forEach((ta) => {
      const text = (ta.value || "").trim();
      if (!text) return;
      const m = text.match(/^\s*(?:greater\s+)?spell\s+focus\s*\(([^)]+)\)/i);
      if (!m) return;
      const school = m[1].trim().toLowerCase();
      if (school) out[school] = (out[school] || 0) + 1;
    });
    return out;
  }

  return {
    addFeat, addSpecialAbility, collectData, loadData,
    // Special Abilities row model (report round 6): an owner rewriting its
    // row in place; named sections and the pickers' Section choice.
    setSpecialAbilityText,
    addSection, sectionNames, fillSectionSelect,
    // Exposed for the Companion tab's feat list — same lookup logic
    // (DB query by feat name + parenthetical-stripping fallback) used
    // by the per-row ⓘ toggle on the main Feats tab.
    renderFeatRules,
    // A special-ability row's rules (its pinned printing first), for the Buff
    // Stack's ⓘ on a sent ability.
    renderAbilityRules,
    // Effects-aggregator phase 3.
    getResolvedFeatBonuses, getActiveSkillBonuses,
    getActiveSaveBonuses, getActiveACBonuses, getActiveSpeedBonuses,
    getActiveAbilityCheckBonuses,
    getActiveGrappleBonuses,
    getActiveInitiativeBonuses,
    getActiveReachBonuses,
    getWeaponFocusBonuses, getWeaponSpecBonuses, getNaturalAttackSteps,
    getSpellFocusBonuses,
    getCritConfirmBonuses, getGrappleBonus,
    // Feat presence check for cross-module effect recognition (e.g. Serenity).
    hasFeat,
    // Structured-feat-entry helpers (exposed for tests).
    parseFeatText, lookupFeatInfo,
    // Drag edge-autoscroll's speed (report rmx4dgfoe-cfw6; exposed for tests).
    edgeScrollStep,
    // The ability-name matching the ⓘ uses, shared with ability-dc.js so a row's
    // DC and its rules text find abilities the same way.
    normAbility, stemAbilityName,
  };
})();
