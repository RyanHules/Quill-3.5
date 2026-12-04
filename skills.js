// D&D 3.5 Character Sheet - Skills Module

const Skills = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);
  const int = (v) => parseInt(v) || 0;
  const expr = (v) => DND35.evalExpr(v);
  const fmt = (n) => (n >= 0 ? "+" + n : String(n));

  // Frozen snapshot of the PRE-2026-07-01 skill INDEX order. Saves made
  // before skills.js switched to name-keyed load/save carry only a numeric
  // `index` (no `name`), so this table maps that legacy index → display
  // name, letting old saves migrate onto the now-ALPHABETICAL DND35.skills
  // array. DO NOT reorder or edit this — it is a historical key that
  // nameless saves depend on, not the live skill order. New saves store
  // `name`/`baseName` and never consult it.
  const LEGACY_SKILL_ORDER = [
    "Appraise", "Balance", "Bluff", "Climb", "Concentration", "Craft",
    "Decipher Script", "Diplomacy", "Disable Device", "Disguise",
    "Escape Artist", "Forgery", "Gather Information", "Handle Animal",
    "Heal", "Hide", "Intimidate", "Jump", "Knowledge (Arcana)",
    "Knowledge (Arch. & Eng.)", "Knowledge (Dungeoneering)",
    "Knowledge (Geography)", "Knowledge (History)", "Knowledge (Local)",
    "Knowledge (Nature)", "Knowledge (Nobility)", "Knowledge (The Planes)",
    "Knowledge (Religion)", "Listen", "Move Silently", "Open Lock",
    "Perform", "Profession", "Ride", "Search", "Sense Motive",
    "Sleight of Hand", "Speak Language", "Spellcraft", "Spot", "Survival",
    "Swim", "Tumble", "Use Magic Device", "Use Rope", "Autohypnosis",
    "Control Shape", "Iaijutsu Focus", "Knowledge (Psionics)",
    "Lucid Dreaming", "Martial Lore", "Psicraft", "Truespeak",
    "Use Psionic Device",
  ];

  // ============================================================
  // Build the skills table from DND35.skills
  // ============================================================
  function build(getAbilityMod) {
    const tbodyL = $("#skills-body-left");
    const tbodyR = $("#skills-body-right");
    wirePinDelegation();
    tbodyL.innerHTML = "";
    tbodyR.innerHTML = "";

    // Split skills roughly in half
    const midpoint = Math.ceil(DND35.skills.length / 2);
    DND35.skills.forEach((skill, i) => {
      const tbody = i < midpoint ? tbodyL : tbodyR;
      if (skill.editableSubtype) {
        addSubtypeGroup(tbody, skill, i);
      } else {
        addSkillRow(tbody, skill, i, getAbilityMod);
      }
    });

    wireRecalc(tbodyL, getAbilityMod);
    wireRecalc(tbodyR, getAbilityMod);
  }

  // These tbodies live as long as the page and only their rows are rebuilt, so
  // an unguarded listener added one more recalc per keystroke on every load.
  function wireRecalc(tbody, getAbilityMod) {
    if (tbody.dataset.recalcWired) return;
    tbody.dataset.recalcWired = "1";
    tbody.addEventListener("input", () => recalc(getAbilityMod));
  }

  function addSkillRow(tbody, skill, index, getAbilityMod, opts = {}) {
    const tr = document.createElement("tr");
    tr.dataset.ability = skill.ability;
    tr.dataset.acp = skill.armorPenalty;
    tr.dataset.doubleAcp = skill.doubleArmorPenalty || false;
    tr.dataset.skillIndex = index;
    if (opts.subtypeOf) tr.dataset.subtypeOf = opts.subtypeOf;

    let displayName;
    if (skill.hasSubtype && skill.subtypeLabel) {
      displayName = `${skill.name} (${skill.subtypeLabel})`;
    } else {
      displayName = skill.name;
    }

    let markers = "";
    if (skill.untrained) markers += '<span class="skill-untrained-marker" title="Can be used untrained">U</span>';
    if (skill.armorPenalty) markers += '<span class="skill-acp-marker" title="Armor check penalty applies">*</span>';

    tr.innerHTML = `
      <td class="skill-class-col"><input type="checkbox" class="skill-class-check" title="Class Skill?"><button type="button" class="skill-pin" aria-pressed="false" title="Pin as a class skill (stays a class skill regardless of your classes)">📌</button></td>
      <td class="skill-name-col">
        <span class="skill-name">${displayName}</span>${markers}
        <span class="synergy-info"></span>
        <button type="button" class="skill-rules-toggle" title="Skill rules" aria-expanded="false">ⓘ</button>
        <button class="skill-notes-toggle" title="Situational modifiers">&#9776;</button>
      </td>
      <td class="skill-ability-col">${skill.ability}</td>
      <td class="skill-total-col"><span class="skill-total calc-field">+0</span></td>
      <td class="skill-ability-mod-col"><span class="skill-ability-mod">${fmt(0)}</span></td>
      <td class="skill-ranks-col"><input type="number" class="skill-ranks" value="0" min="0" step="0.5"></td>
      <td class="skill-misc-col"><input type="text" class="skill-misc" value="0"></td>
    `;
    tbody.appendChild(tr);

    // Notes toggle
    const toggleBtn = tr.querySelector(".skill-notes-toggle");
    toggleBtn.addEventListener("click", () => toggleNotes(tr, toggleBtn));
    const rulesBtn = tr.querySelector(".skill-rules-toggle");
    rulesBtn.addEventListener("click", () => toggleSkillRules(tr, rulesBtn));

    return tr;
  }

  // ============================================================
  // Class-skill pin (report rmsny857o)
  // ============================================================
  // A 📌 toggle that force-marks a skill as a class skill and keeps it that way
  // regardless of the applied classes. The pin lives as `dataset.pinned` on the
  // .skill-class-check checkbox — the element class-picker's reconciliation
  // already queries — so its untick guards can see it. A pinned box is checked
  // + disabled (toggle it via the pin, not the box); class-picker skips pinned
  // boxes when it unticks/re-points class skills.
  let pinDelegationWired = false;
  function setSkillPin(cb, pinned, opts = {}) {
    if (!cb) return;
    if (pinned) {
      cb.dataset.pinned = "1";
      cb.checked = true;
      cb.disabled = true;
    } else {
      delete cb.dataset.pinned;
      cb.disabled = false;
      // The pin was the only reason a class-less skill was ticked — unticking
      // on unpin reverts it; a class-claimed skill (has sources) stays ticked.
      if (!cb.dataset.classSkillSources) cb.checked = false;
    }
    const btn = cb.parentElement && cb.parentElement.querySelector(".skill-pin");
    if (btn) {
      btn.classList.toggle("pinned", !!pinned);
      btn.setAttribute("aria-pressed", pinned ? "true" : "false");
      btn.title = pinned
        ? "Pinned as a class skill — click to unpin"
        : "Pin as a class skill (stays a class skill regardless of your classes)";
    }
    if (!opts.silent) {
      cb.dispatchEvent(new Event("input", { bubbles: true }));
      cb.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  // One delegated click handler for every 📌 (rows are dynamic). Attached once
  // to the static #tab-skills; covers the main tables AND the custom skills.
  function wirePinDelegation() {
    if (pinDelegationWired) return;
    const tab = document.getElementById("tab-skills");
    if (!tab) return;
    tab.addEventListener("click", (ev) => {
      const btn = ev.target.closest(".skill-pin");
      if (!btn) return;
      const cell = btn.closest(".skill-class-col");
      const cb = cell && cell.querySelector(".skill-class-check");
      if (cb) setSkillPin(cb, cb.dataset.pinned !== "1");
    });
    pinDelegationWired = true;
  }

  // ============================================================
  // Subtype groups (Craft, Perform, Profession)
  // ============================================================
  function addSubtypeGroup(tbody, skill, index) {
    // Create a container row with the base skill name and an "add" button
    const headerTr = document.createElement("tr");
    headerTr.className = "subtype-header-row";
    headerTr.dataset.subtypeBase = skill.name;
    headerTr.dataset.skillIndex = index;
    headerTr.innerHTML = `
      <td colspan="7" style="padding:0.3rem 0.25rem 0.1rem">
        <span style="font-weight:600;font-size:0.8rem;">${skill.name}</span>
        <span class="skill-untrained-marker" title="Can be used untrained">${skill.untrained ? "U" : ""}</span>
        <button class="btn-add-subtype" data-skill-name="${skill.name}" data-skill-index="${index}">+ add subtype</button>
      </td>
    `;
    tbody.appendChild(headerTr);

    // Add one default empty subtype entry
    addSubtypeEntry(tbody, skill, index, "");

    // Wire up the add button
    headerTr.querySelector(".btn-add-subtype").addEventListener("click", () => {
      addSubtypeEntry(tbody, skill, index, "");
      // Move the next non-subtype rows after this group
      reorderAfterSubtype(tbody, index);
    });
  }

  function addSubtypeEntry(tbody, skill, index, subtypeName, data = {}) {
    const tr = document.createElement("tr");
    tr.className = "subtype-skill-group";
    tr.dataset.ability = skill.ability;
    tr.dataset.acp = skill.armorPenalty || false;
    tr.dataset.doubleAcp = false;
    tr.dataset.skillIndex = index;
    tr.dataset.subtypeOf = skill.name;
    tr.dataset.isSubtype = "true";

    const markers = skill.armorPenalty ? '<span class="skill-acp-marker" title="Armor check penalty applies">*</span>' : '';

    tr.innerHTML = `
      <td class="skill-class-col"><input type="checkbox" class="skill-class-check" title="Class Skill?"><button type="button" class="skill-pin" aria-pressed="false" title="Pin as a class skill (stays a class skill regardless of your classes)">📌</button></td>
      <td class="skill-name-col">
        <div class="subtype-skill-name">
          <span class="skill-base-name">${skill.name} (</span>
          <input type="text" class="skill-subtype-input" placeholder="subtype" value="${subtypeName}">
          <span>)</span>${markers}
          <span class="synergy-info"></span>
          <button type="button" class="skill-rules-toggle" title="Skill rules" aria-expanded="false">ⓘ</button>
          <button class="skill-notes-toggle" title="Situational modifiers">&#9776;</button>
          <button class="btn-remove" style="font-size:0.6rem;padding:0 0.3rem;margin-left:auto" onclick="Skills.removeSubtype(this)">X</button>
        </div>
      </td>
      <td class="skill-ability-col">${skill.ability}</td>
      <td class="skill-total-col"><span class="skill-total calc-field">+0</span></td>
      <td class="skill-ability-mod-col"><span class="skill-ability-mod">${fmt(0)}</span></td>
      <td class="skill-ranks-col"><input type="number" class="skill-ranks" value="${data.ranks || 0}" min="0" step="0.5"></td>
      <td class="skill-misc-col"><input type="text" class="skill-misc" value="${data.misc || 0}"></td>
    `;

    if (data.classSkill) tr.querySelector(".skill-class-check").checked = true;
    if (data.pinned) setSkillPin(tr.querySelector(".skill-class-check"), true, { silent: true });

    // Insert after the header or last subtype of this group
    const existing = tbody.querySelectorAll(`tr[data-skill-index="${index}"]`);
    const lastOfGroup = existing[existing.length - 1];
    if (lastOfGroup && lastOfGroup.nextSibling) {
      tbody.insertBefore(tr, lastOfGroup.nextSibling);
    } else {
      tbody.appendChild(tr);
    }

    // Wire notes toggle
    const toggleBtn = tr.querySelector(".skill-notes-toggle");
    toggleBtn.addEventListener("click", () => toggleNotes(tr, toggleBtn));
    const rulesBtn = tr.querySelector(".skill-rules-toggle");
    rulesBtn.addEventListener("click", () => toggleSkillRules(tr, rulesBtn));

    return tr;
  }

  function reorderAfterSubtype(tbody, index) {
    // Ensure subtype entries stay grouped after their header
    // (they already are via insertBefore logic above, this is a safety measure)
  }

  function removeSubtype(btn) {
    const tr = btn.closest("tr");
    // Also remove any notes row following it
    const next = tr.nextElementSibling;
    if (next && next.classList.contains("skill-notes-row-container")) {
      next.remove();
    }
    tr.remove();
  }

  // ── Auto-created subtype rows for structured bonuses ────────────────
  // Races / feats / templates grant bonuses to SPECIFIC Craft / Perform /
  // Profession subtypes (Gnome "+2 Craft (alchemy)"). The bonus only lands
  // if a matching subtype row exists, so we auto-create one on demand
  // (tagged `data-auto-bonus-subtype`) and reconcile it away when the
  // granting source is gone — UNLESS the user has put ranks or notes in it,
  // in which case it's promoted to an ordinary manual subtype row.
  function findSubtypeRow(base, subtype) {
    const bl = base.toLowerCase(), sl = subtype.toLowerCase();
    return [...$$(".subtype-skill-group")].find((tr) =>
      (tr.dataset.subtypeOf || "").toLowerCase() === bl &&
      (tr.querySelector(".skill-subtype-input")?.value || "").trim().toLowerCase() === sl);
  }

  function ensureBonusSubtypeRow(base, subtype) {
    if (findSubtypeRow(base, subtype)) return;   // manual/auto row already present
    const idx = DND35.skills.findIndex((s) => s.name === base && s.editableSubtype);
    if (idx < 0) return;
    const header = [...$$(".subtype-header-row")].find((h) => h.dataset.subtypeBase === base);
    const tbody = header ? header.closest("tbody") : $("#skills-body-left");
    if (!tbody) return;
    // Title-case for display (the bonus key arrives lowercased); matching is
    // always case-insensitive so display casing never affects bonus landing.
    const label = subtype.replace(/\b\w/g, (c) => c.toUpperCase());
    const tr = addSubtypeEntry(tbody, DND35.skills[idx], idx, label);
    tr.dataset.autoBonusSubtype = "1";
  }

  // directKeys: Set of lowercased bonus target names ("craft (alchemy)").
  function syncBonusSubtypes(directKeys) {
    const needed = new Map();   // "craft|alchemy" -> { base, subtype }
    directKeys.forEach((key) => {
      const m = key.match(/^(craft|perform|profession)\s*\((.+)\)\s*$/i);
      if (!m) return;
      const base = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
      needed.set(base.toLowerCase() + "|" + m[2].trim().toLowerCase(),
        { base, subtype: m[2].trim() });
    });
    needed.forEach(({ base, subtype }) => ensureBonusSubtypeRow(base, subtype));
    // Reconcile stale auto rows.
    [...$$(".subtype-skill-group[data-auto-bonus-subtype]")].forEach((tr) => {
      const base = (tr.dataset.subtypeOf || "").toLowerCase();
      const sub = (tr.querySelector(".skill-subtype-input")?.value || "").trim().toLowerCase();
      if (needed.has(base + "|" + sub)) return;   // still granted
      const ranks = tr.querySelector(".skill-ranks")?.value;
      const notes = tr.querySelector(".skill-notes-toggle")?.dataset.notes;
      if ((ranks && ranks !== "0") || notes) { delete tr.dataset.autoBonusSubtype; return; }
      const next = tr.nextElementSibling;
      if (next && next.classList.contains("skill-notes-row-container")) next.remove();
      tr.remove();
    });
  }

  // Highest ranks per skill name (and per subtype base: any Craft counts as
  // "Craft"), standard and custom rows alike — what synergies are tested
  // against. One builder for the recalc and the ☰ panel's synergy list.
  function buildRankMap() {
    const rankMap = {};
    $$("#skills-body-left tr, #skills-body-right tr").forEach((row) => {
      if (row.classList.contains("subtype-header-row") || row.classList.contains("skill-notes-row-container")) return;
      const ranks = parseFloat(row.querySelector(".skill-ranks")?.value) || 0;
      if (ranks <= 0) return;

      const skillName = getRowSkillName(row);
      if (skillName) {
        // Store the highest rank for this base skill name (for synergy checks)
        if (!rankMap[skillName] || ranks > rankMap[skillName]) {
          rankMap[skillName] = ranks;
        }
        // For Craft, also store generic "Craft" key
        const baseName = row.dataset.subtypeOf;
        if (baseName && baseName !== skillName) {
          if (!rankMap[baseName] || ranks > rankMap[baseName]) {
            rankMap[baseName] = ranks;
          }
        }
      }
    });

    // Also check custom skills
    $$("#custom-skills-body tr").forEach((row) => {
      const nameInput = row.querySelector(".custom-skill-name");
      const ranks = parseFloat(row.querySelector(".skill-ranks")?.value) || 0;
      if (nameInput && ranks > 0) {
        const name = nameInput.value.trim();
        if (name && (!rankMap[name] || ranks > rankMap[name])) {
          rankMap[name] = ranks;
        }
      }
    });
    return rankMap;
  }

  // Every PHB Table 4-5 synergy this skill takes part in, both directions,
  // each marked live or not at the current ranks (report rmtuoe3gd-30yb).
  // The badges beside the name only ever showed the ACTIVE ones you receive,
  // so "what would 5 ranks in Bluff get me?" had no answer on the sheet.
  function synergyReferenceHtml(skillRow, rankMap) {
    const name = getRowSkillName(skillRow);
    if (!name || !DND35.synergies) return "";
    const base = skillRow.dataset.subtypeOf || "";
    const ranks = rankMap || buildRankMap();
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const live = (from) => (ranks[from] || 0) >= 5;
    const mark = (on) => on
      ? '<span class="syn-ref-on" title="active: 5+ ranks">✓</span>'
      : '<span class="syn-ref-off" title="needs 5 ranks">○</span>';
    const note = (s) => s.note ? ` <i>(${esc(s.note)})</i>` : "";
    const gets = DND35.synergies.filter(s => s.to === name || (base && s.to === base));
    const own = ranks[name] || (base ? ranks[base] : 0) || 0;
    const gives = DND35.synergies.filter(s => s.from === name || (base && s.from === base));
    if (!gets.length && !gives.length) return "";
    const lines = [];
    if (gets.length) {
      lines.push(`<div><b>Gets +2 from</b> ` + gets.map(s =>
        `${mark(live(s.from))} ${esc(s.from)} 5 ranks${note(s)}`).join(" · ") + `</div>`);
    }
    if (gives.length) {
      lines.push(`<div><b>Gives +2 to</b> ` + gives.map(s =>
        `${mark(own >= 5)} ${esc(s.to)}${note(s)}`).join(" · ") +
        (own >= 5 ? "" : ` <span class="syn-ref-off">— at 5 ranks (you have ${own})</span>`) + `</div>`);
    }
    return lines.join("");
  }

  // ============================================================
  // Skill notes (expandable per-skill)
  // ============================================================
  // One detail row under a skill, holding up to two sections that open and
  // close independently: the skill's rules (ⓘ) and the player's notes (☰).
  // ONE row, not two, because every loop over the skills tables already skips
  // `skill-notes-row-container` (recalc, collect, the live bus, Sha'ir), and a
  // second kind of row would have needed a guard in each of them.
  function detailRowFor(skillRow, create) {
    const next = skillRow.nextElementSibling;
    if (next && next.classList.contains("skill-notes-row-container")) return next;
    if (!create) return null;
    const tr = document.createElement("tr");
    tr.className = "skill-notes-row-container";
    tr.innerHTML = `<td class="skill-notes-row" colspan="7"></td>`;
    skillRow.after(tr);
    return tr;
  }
  function dropDetailRowIfEmpty(tr) {
    if (tr && !tr.querySelector(".skill-rules-section, .skill-notes-section")) tr.remove();
  }

  function toggleNotes(skillRow, toggleBtn) {
    const open = detailRowFor(skillRow, false);
    const section = open && open.querySelector(".skill-notes-section");
    if (section) {
      // Close
      section.remove();
      dropDetailRowIfEmpty(open);
      return;
    }
    // Open
    const synergy = toggleBtn.dataset.synergy || "";
    const ref = synergyReferenceHtml(skillRow);
    const notesTr = detailRowFor(skillRow, true);
    const div = document.createElement("div");
    div.className = "skill-notes-section";
    div.innerHTML = `
      <div class="synergy-ref"${ref ? "" : ' style="display:none"'}>${ref}</div>
      ${synergy ? `<div class="synergy-notes">${synergy}</div>` : ""}
      <textarea class="skill-notes-input" placeholder="Situational modifiers...">${toggleBtn.dataset.notes || ""}</textarea>
    `;
    notesTr.querySelector(".skill-notes-row").appendChild(div);
    const ta = div.querySelector("textarea");
    ta.addEventListener("input", () => {
      toggleBtn.dataset.notes = ta.value;
      toggleBtn.classList.toggle("has-notes", ta.value.trim() !== "" || !!toggleBtn.dataset.synergy);
      // Auto-expand
      ta.style.height = "auto";
      ta.style.height = ta.scrollHeight + "px";
    });
    // Auto-expand on open
    ta.style.height = "auto";
    ta.style.height = ta.scrollHeight + "px";
    ta.focus();
  }

  // ============================================================
  // Skill rules (ⓘ) — report rmwpzzpbu-kk0a
  // ============================================================
  // The skill's own entry — key ability, Check, Action, Try Again, Special,
  // Synergy, Restriction, Untrained, and its tables (30 of the 42 skills
  // carry some: Jump's distances, Diplomacy's attitudes, Climb's DCs) —
  // drawn by the lookup's renderer, so this panel and the lookup can never
  // disagree. A subtype resolves to its base skill ("Knowledge (arcana)" →
  // Knowledge, "Craft (weaponsmithing)" → Craft); a custom skill by its name
  // (Psicraft, Martial Lore, Truespeak…).
  function skillEntryId(name) {
    if (!window.DB || !DB.isLoaded()) return null;
    const BY_NAME =
      "SELECT e.id FROM entry e LEFT JOIN book b ON b.name = e.source " +
      "WHERE e.type = 'skill' AND e.name = ? COLLATE NOCASE " +
      "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
      "  b.publication_date DESC LIMIT 1";
    const full = String(name || "").trim();
    const base = full.replace(/\s*\([^)]*\)\s*$/, "").trim();
    for (const n of [full, base]) {
      if (!n) continue;
      const r = DB.queryOne(BY_NAME, [n]);
      if (r) return r.id;
    }
    return null;
  }

  function rowSkillName(skillRow) {
    const custom = skillRow.querySelector(".custom-skill-name");
    if (custom) return custom.value.trim();
    // A subtype row's rules are its base skill's; the base also carries over
    // an empty subtype box.
    return getRowSkillName(skillRow) || skillRow.dataset.subtypeOf || "";
  }

  function toggleSkillRules(skillRow, btn) {
    const open = detailRowFor(skillRow, false);
    const section = open && open.querySelector(".skill-rules-section");
    if (section) {
      section.remove();
      btn.classList.remove("active");
      btn.setAttribute("aria-expanded", "false");
      dropDetailRowIfEmpty(open);
      return;
    }
    const name = rowSkillName(skillRow);
    const id = skillEntryId(name);
    const html = (id != null && window.Lookup && Lookup.renderEntryRules)
      ? Lookup.renderEntryRules(id, "skill") : null;
    const tr = detailRowFor(skillRow, true);
    const div = document.createElement("div");
    div.className = "skill-rules-section feat-rules";
    div.innerHTML = html ||
      (window.DB && DB.isLoaded()
        ? `<i style="opacity:.7">No rules entry in the database for “${escapeHtml(name || "this skill")}”.</i>`
        : `<i style="opacity:.7">The rules database has not loaded.</i>`);
    // Rules first, notes under them.
    tr.querySelector(".skill-notes-row").prepend(div);
    if (html && window.Lookup && Lookup.wireSeeAlsoPills) Lookup.wireSeeAlsoPills(div);
    if (html && id != null && window.ErrataBadge) ErrataBadge.attach(div, id);
    btn.classList.add("active");
    btn.setAttribute("aria-expanded", "true");
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  }

  // ============================================================
  // Recalculate all skill modifiers + synergies
  // ============================================================
  function recalc(getAbilityMod) {
    const acPenalty = int($("#armor-check-penalty").value);
    const equipSkillBonuses = (typeof Equipment !== "undefined" && Equipment.getSkillBonuses) ? Equipment.getSkillBonuses() : {};
    // Worn items' DB skill rows (RQ5 deferral 5): only for items whose own
    // skill toggle is off, so a hand-typed bonus never counts twice.
    const itemSkill = (typeof Equipment !== "undefined" && Equipment.getActiveSkillBonuses)
      ? Equipment.getActiveSkillBonuses() : { direct: {}, global: 0, situational: [] };
    // Item-familiar bonuses (UA pp.170-171): each invested-skill-rank
    // group grants +1 bonuses that can be applied to any skill,
    // bypassing the max-ranks cap. Returns a {skill_name_lower:
    // bonus_total} map.
    const itemFamiliarSkillBonuses = (typeof ItemFamiliar !== "undefined"
      && ItemFamiliar.getAllSkillBonuses)
      ? ItemFamiliar.getAllSkillBonuses() : {};

    // Bloodline skill bonuses (UA Bloodlines). `direct` is an
    // unconditional {skill_lower: bonus} map that folds into the total
    // (a "Perform" key applies to every Perform subtype via base name).
    // `affinity` is the SITUATIONAL social bonus vs creatures of the
    // bloodline — surfaced as a per-skill note, never added to the total.
    const bloodlineSkill = (typeof Bloodline !== "undefined"
      && Bloodline.getActiveSkillBonuses)
      ? Bloodline.getActiveSkillBonuses() : { direct: {}, affinities: [] };
    // One affinity per bloodline, each vs a DIFFERENT creature type (they
    // never overlap), so a social skill can carry several distinct notes.
    const bloodlineAffinities = Array.isArray(bloodlineSkill.affinities)
      ? bloodlineSkill.affinities : [];

    // Size modifier to Hide checks (PHB p.76 / SRD: a creature's size
    // modifies its Hide checks — Fine +16 … Medium +0 … Colossal −16).
    // Pulled from DND35.sizes[size].hideMod so the whole size table is
    // honored, not just Small. Applied to the Hide row only, below.
    const charSize = $("#char-size")?.value || "Medium";
    const hideSizeMod = (DND35.sizes[charSize] && DND35.sizes[charSize].hideMod) || 0;

    // Jump is modified by SPEED (PHB p.77): no modifier at 30 ft., −6 per
    // full 10 ft. below 30, +4 per full 10 ft. above 30. Read the CURRENT
    // land speed (armor / encumbrance already applied — a plate-armored
    // fighter really is at 20 ft. and really does take the −6), published
    // by Character.recalc, which runs before this pass in recalcAll.
    // Speeds that aren't a multiple of 10 (a reduced 15 ft.) count only
    // COMPLETE 10-ft. increments, per "for every 10 feet".
    const landSpeedNow = parseInt(
      $("#speed-land-current")?.dataset.current || "", 10);
    let jumpSpeedMod = 0;
    if (Number.isFinite(landSpeedNow) && landSpeedNow > 0) {
      if (landSpeedNow < 30) jumpSpeedMod = -6 * Math.floor((30 - landSpeedNow) / 10);
      else if (landSpeedNow > 30) jumpSpeedMod = 4 * Math.floor((landSpeedNow - 30) / 10);
    }

    // Report rmsccknoi-hyvy: a creature WITH a swim or climb speed gets a
    // +8 RACIAL bonus on that skill.
    //   Swim  (PHB p.84): "A creature with a swim speed … gains a +8 racial
    //     bonus on any Swim check to perform a special action or avoid a
    //     hazard." (It also never needs a check just to move — not a bonus.)
    //   Climb (PHB p.69): "A creature with a climb speed has a +8 racial
    //     bonus on all Climb checks."
    // Read the BASE speed input, not the encumbrance-adjusted current value:
    // the bonus is for HAVING the movement mode at all, and a load-reduced
    // swim speed is still a swim speed. Same derived-from-speed shape as
    // jumpSpeedMod above.
    const hasSpeed = (id) => {
      const v = parseInt($(`#${id}`)?.value, 10);
      return Number.isFinite(v) && v > 0;
    };
    const swimSpeedBonus = hasSpeed("speed-swim") ? 8 : 0;
    const climbSpeedBonus = hasSpeed("speed-climb") ? 8 : 0;

    // Racial + template skill bonuses (structured `bonuses` rows, decoded
    // by DND35.categorizeSkillBonuses). `direct` per-skill bonuses fold into
    // the total; `global` applies to every skill (e.g. a Paragon template);
    // `situational` (conditional) bonuses render as per-skill notes, never
    // added — mirroring the bloodline affinity treatment. RacePicker handles
    // variant-base inheritance + negations internally; TemplatePicker
    // contributes nothing until the DB reshape adds templates' structured
    // rows (graceful no-op today).
    const raceSkill = (typeof RacePicker !== "undefined" && RacePicker.getActiveSkillBonuses)
      ? RacePicker.getActiveSkillBonuses() : { direct: {}, global: 0, situational: [] };
    const tmplSkill = (typeof TemplatePicker !== "undefined" && TemplatePicker.getActiveSkillBonuses)
      ? TemplatePicker.getActiveSkillBonuses() : { direct: {}, global: 0, situational: [] };
    // Feat skill bonuses (Alertness, Skill Focus, …) — untyped, summed per
    // skill in Feats.getActiveSkillBonuses; same {direct, global} shape.
    const featSkill = (typeof Feats !== "undefined" && Feats.getActiveSkillBonuses)
      ? Feats.getActiveSkillBonuses() : { direct: {}, global: 0, situational: [] };
    // UA trait/flaw skill bonuses (untyped, summed) — same {direct, global,
    // situational} shape; conditional ones (Slippery "to escape a grapple",
    // Nightsighted "in bright light") route to situational notes.
    const traitSkill = (typeof TraitPicker !== "undefined" && TraitPicker.getActiveSkillBonuses)
      ? TraitPicker.getActiveSkillBonuses() : { direct: {}, global: 0, situational: [] };
    // Class-feature skill bonuses (Druid Nature Sense, …) — same shape.
    const classSkill = (typeof ClassPicker !== "undefined" && ClassPicker.getActiveSkillBonuses)
      ? ClassPicker.getActiveSkillBonuses() : { direct: {}, global: 0, situational: [] };
    // Shaped soulmelds. Same shape again, because the rows are the DB's
    // canonical `bonuses` with the invested essentia already folded into
    // `amount` — Acrobat Boots at 3 essentia is +8 Balance/Escape Artist/
    // Jump/Tumble, and it changes the moment a pip is clicked.
    const meldSkill = (typeof SoulmeldEffects !== "undefined" && SoulmeldEffects.getActiveSkillBonuses)
      ? SoulmeldEffects.getActiveSkillBonuses() : { direct: {}, global: 0, situational: [] };
    // SKILLS A RAGING BARBARIAN CANNOT USE. Rage's own text, verbatim:
    //
    //   "While raging, a barbarian cannot use any Charisma-, Dexterity-, or
    //    Intelligence-based skills (except Balance, Escape Artist, Intimidate,
    //    and Ride), the Concentration skill, or any abilities that require
    //    patience or concentration..."
    //
    // Struck through rather than zeroed, matching how Combat Expertise is
    // handled in combat-options: the number the player worked out stays
    // visible and correct, it is just marked unusable right now. Zeroing would
    // destroy information to communicate a temporary state.
    //
    // Concentration is listed SEPARATELY from the ability clause because it is
    // a Constitution-based skill — the ability rule alone would not catch it.
    const raging = !!($("#rage-active") || {}).checked;
    const RAGE_SKILL_EXEMPT = new Set(["balance", "escape artist", "intimidate", "ride"]);
    const rageBlocks = (skillName, abilityKey) => {
      if (!raging) return false;
      const n = String(skillName || "").toLowerCase();
      if (n === "concentration") return true;
      if (RAGE_SKILL_EXEMPT.has(n)) return false;
      return abilityKey === "CHA" || abilityKey === "DEX" || abilityKey === "INT";
    };

    // ABILITY-CHECK bonuses that the book says also cover that ability's SKILL
    // checks — Sphinx Claws' "+1 on Strength checks and Strength-based skill
    // checks" reaches Climb, Jump and Swim. The DB carries an explicit
    // `includes_ability_skills` flag for this rather than leaving it to be
    // parsed, because the distinction is real and unparseable: Mauling
    // Gauntlets says "but NOT Strength-based skill checks" in the same breath,
    // so a consumer that guessed would overstate one of the two.
    // Keyed by the three-letter ability code the skill rows use.
    const meldAbilitySkill = {};
    if (typeof SoulmeldEffects !== "undefined" && SoulmeldEffects.getAbilitySkillBonuses) {
      for (const b of SoulmeldEffects.getAbilitySkillBonuses()) {
        const key = String(b.ability || "").slice(0, 3).toUpperCase();
        if (!key) continue;
        if (!meldAbilitySkill[key]) meldAbilitySkill[key] = { amount: 0, froms: [] };
        meldAbilitySkill[key].amount += b.amount;
        meldAbilitySkill[key].froms.push(`${b.source}: ${b.amount >= 0 ? "+" : ""}${b.amount}`);
      }
    }
    // The same, from every other source (2026-11-27): a feat's "+2 on all
    // Charisma-related checks" (Nymph's Kiss) reaches Bluff, Diplomacy and the
    // other Charisma skills. Only rows the DB flags `includes_ability_skills`.
    // Always-on ones add to the total (key "ALL" = every skill); conditional
    // ones become a note on each skill of that ability.
    // Kept as typed rows per ability and stacked per skill row by
    // DND35.stackBonuses, so two same-type bonuses take the better one
    // instead of adding (RQ5 deferral 10).
    const checkAbilitySkill = {};
    const checkAbilitySituational = [];
    if (typeof DND35 !== "undefined" && DND35.collectAbilityCheckBonuses) {
      const ac = DND35.collectAbilityCheckBonuses();
      for (const b of ac.direct) {
        if (!b.skills) continue;
        (checkAbilitySkill[b.ability] = checkAbilitySkill[b.ability] || []).push(b);
      }
      for (const b of ac.situational) if (b.skills) checkAbilitySituational.push(b);
    }
    // Conditional bonuses on ALL skills ("-1 on skill checks in bright light",
    // a drow's light blindness) used to be keyed to a skill named "all", which
    // matches no row, so they showed nowhere (RQ5 deferral 1). They are listed
    // once, above the skills table, instead of on forty rows.
    const ALL_SKILLS = new Set(["all", "all skills", "all skill checks", "skills", "*"]);
    // Conditions' skill penalties (shaken, sickened, negative levels), typed
    // and stacked once per row (condBuffFor, below): they apply to every skill
    // (RQ5 deferral 6, Ryan: into the totals). Shaken + frightened is one -2
    // (both morale).
    const condSkill = (typeof Conditions !== "undefined" && Conditions.getActiveBonuses)
      ? (Conditions.getActiveBonuses().skillBonuses || []) : [];
    const condSkillWhy = condSkill.map((b) => `${b.source}: ${b.amount}`
      + (b.bonus_category && b.bonus_category !== "untyped" ? ` ${b.bonus_category}` : "")).join(", ");
    // The Buff Stack's skill rows (Guidance, Heroism, an enemy's Bane) are
    // TYPED and join the conditions' rows in ONE stack per skill row: Heroism's
    // morale +2 against Shaken's morale -2. Keys: a lower-case skill name, or
    // "all". Conditional ones are notes (racialSituational below).
    const buffSkill = (typeof Buffs !== "undefined" && Buffs.getActiveSkillBonuses)
      ? Buffs.getActiveSkillBonuses() : { direct: [], situational: [] };
    const condBuffFor = (keys) => {
      const list = condSkill.concat(buffSkill.direct.filter((b) => keys.includes(b.skill)));
      const st = list.length && typeof DND35 !== "undefined" && DND35.stackBonuses
        ? DND35.stackBonuses(list) : { total: 0, applied: [] };
      const buffs = st.applied.filter((b) => b.origin === "buff");
      const buff = buffs.reduce((s, b) => s + b.amount, 0);
      return { total: st.total, cond: st.total - buff, buff,
        buffWhy: buffs.map((b) => `${b.source}: ${b.amount > 0 ? "+" : ""}${b.amount} ${b.category}`).join(", ") };
    };
    const racialSituational = [].concat(
      Array.isArray(raceSkill.situational) ? raceSkill.situational : [],
      Array.isArray(tmplSkill.situational) ? tmplSkill.situational : [],
      Array.isArray(featSkill.situational) ? featSkill.situational : [],
      Array.isArray(classSkill.situational) ? classSkill.situational : [],
      Array.isArray(meldSkill.situational) ? meldSkill.situational : [],
      Array.isArray(traitSkill.situational) ? traitSkill.situational : [],
      Array.isArray(itemSkill.situational) ? itemSkill.situational : [],
      buffSkill.situational);

    // Ensure a subtype row exists for any Craft/Perform/Profession-specific
    // structured bonus so the bonus has somewhere to land (Gnome "+2 Craft
    // (alchemy)"); reconcile auto-created rows when their source is removed.
    const directBonusKeys = new Set();
    [raceSkill, tmplSkill, featSkill, classSkill, bloodlineSkill, meldSkill, traitSkill].forEach((s) => {
      if (s && s.direct) Object.keys(s.direct).forEach((k) => directBonusKeys.add(k));
    });
    syncBonusSubtypes(directBonusKeys);

    // First pass: gather all skill ranks for synergy calculation
    const rankMap = buildRankMap();

    // Build synergy bonus map: which skills get +2 from which sources
    // Synergies with a note are situational — they go into the skill's notes, not the total
    const synergyBonuses = {}; // { targetSkill: [{from, bonus, note, situational}] }
    DND35.synergies.forEach((syn) => {
      const fromRanks = rankMap[syn.from] || 0;
      if (fromRanks >= 5) {
        if (!synergyBonuses[syn.to]) synergyBonuses[syn.to] = [];
        synergyBonuses[syn.to].push({
          from: syn.from, bonus: 2,
          note: syn.note || "",
          situational: !!syn.note,
        });
      }
    });

    // Second pass: calculate totals
    $$("#skills-body-left tr, #skills-body-right tr").forEach((row) => {
      if (row.classList.contains("subtype-header-row") || row.classList.contains("skill-notes-row-container")) return;

      // The PRINTED key ability is stamped on the row at build time; the
      // EFFECTIVE one can differ by creature type (an undead rolls
      // Concentration on Cha, because it has no Con score to roll on). Resolved
      // here rather than at build time so switching #char-type updates the
      // sheet immediately instead of waiting for a full skill rebuild.
      const printedAbility = row.dataset.ability;
      const abilityRule = (typeof DND35 !== "undefined" && DND35.effectiveSkillAbility)
        ? DND35.effectiveSkillAbility(getRowSkillName(row), printedAbility)
        : { ability: printedAbility, why: null };
      const abilityKey = abilityRule.ability;
      // Show the swap in the ability column, so a Cha-based Concentration
      // reads as a rule rather than as a bug.
      const abilCell = row.querySelector(".skill-ability-col");
      if (abilCell && abilCell.textContent !== abilityKey) {
        abilCell.textContent = abilityKey;
      }
      if (abilCell) {
        abilCell.classList.toggle("skill-ability-swapped", !!abilityRule.why);
        if (abilityRule.why) abilCell.title = abilityRule.why;
        else abilCell.removeAttribute("title");
      }
      if (!abilityKey || abilityKey === "NONE") {
        const ranks = int(row.querySelector(".skill-ranks")?.value);
        const misc = expr(row.querySelector(".skill-misc")?.value);
        const totalEl = row.querySelector(".skill-total");
        if (totalEl) totalEl.textContent = fmt(ranks + misc);
        return;
      }

      const abilityMod = getAbilityMod(abilityKey);
      const ranks = int(row.querySelector(".skill-ranks")?.value);
      const misc = expr(row.querySelector(".skill-misc")?.value);
      const hasACP = row.dataset.acp === "true";
      const doubleACP = row.dataset.doubleAcp === "true";
      let penalty = 0;
      if (hasACP) penalty = doubleACP ? acPenalty * 2 : acPenalty;

      // Synergy bonus
      const skillName = getRowSkillName(row);
      const synergies = synergyBonuses[skillName] || [];
      // Also check base name for partial matches (e.g. "Survival" matches synergy to "Survival")
      const baseName = row.dataset.subtypeOf;
      if (baseName && baseName !== skillName) {
        const baseSyn = synergyBonuses[baseName] || [];
        baseSyn.forEach(s => {
          if (!synergies.find(x => x.from === s.from)) synergies.push(s);
        });
      }
      // Only unconditional synergies add to the total; situational ones become notes
      const unconditional = synergies.filter(s => !s.situational);
      const situational = synergies.filter(s => s.situational);
      const synergyBonus = unconditional.reduce((sum, s) => sum + s.bonus, 0);

      // Item Familiar skill bonuses (lowercased lookup).
      const ifamBonus = itemFamiliarSkillBonuses[(skillName || "").toLowerCase()] || 0;
      // Bloodline DIRECT skill bonus (unconditional). Match the full skill
      // name, and — for subtype rows (Perform) — the base name too, so a
      // "+2 on Perform checks" trait reaches every Perform subtype. The
      // two keys never collide (full vs base), so summing can't double-count.
      const blKey = (skillName || "").toLowerCase();
      const blBaseKey = (baseName && baseName !== skillName)
        ? baseName.toLowerCase() : null;
      // Equipment skill bonuses (worn magic items): the hand-entered ones,
      // plus the DB rows of items whose skill toggle is off (RQ5 deferral 5).
      const equipBonus = (equipSkillBonuses[skillName] || 0)
        + (itemSkill.direct[blKey] || 0)
        + (blBaseKey ? (itemSkill.direct[blBaseKey] || 0) : 0) + (itemSkill.global || 0);
      const bloodlineBonus = (bloodlineSkill.direct[blKey] || 0)
        + (blBaseKey ? (bloodlineSkill.direct[blBaseKey] || 0) : 0);
      // Size modifier — Hide only. Can be negative (Large+ creatures).
      const sizeBonus = (skillName === "Hide") ? hideSizeMod : 0;
      // Speed modifier — Jump only. Negative below 30 ft., positive above.
      const speedBonus = (skillName === "Jump") ? jumpSpeedMod : 0;
      // +8 racial for having the matching movement mode (report rmsccknoi-hyvy).
      const moveSkillBonus = (skillName === "Swim") ? swimSpeedBonus
        : (skillName === "Climb") ? climbSpeedBonus : 0;
      // Racial / template DIRECT skill bonuses. Match the full skill name
      // (blKey) and — like bloodline — the subtype base (blBaseKey), plus the
      // global all-skills bonus. raceBonus can be negative (e.g. a -2 racial).
      const raceBonus = (raceSkill.direct[blKey] || 0)
        + (blBaseKey ? (raceSkill.direct[blBaseKey] || 0) : 0) + (raceSkill.global || 0);
      const tmplBonus = (tmplSkill.direct[blKey] || 0)
        + (blBaseKey ? (tmplSkill.direct[blBaseKey] || 0) : 0) + (tmplSkill.global || 0);
      const featBonus = (featSkill.direct[blKey] || 0)
        + (blBaseKey ? (featSkill.direct[blBaseKey] || 0) : 0);
      // Class-feature skill bonuses (Druid Nature Sense, …), untyped.
      const classBonus = (classSkill.direct[blKey] || 0)
        + (blBaseKey ? (classSkill.direct[blBaseKey] || 0) : 0) + (classSkill.global || 0);
      // Shaped-soulmeld skill bonuses, essentia already folded in. The second
      // term is the ability-check bonus that also covers this skill because it
      // is based on that ability (a Strength-based skill for a Strength check).
      const meldAbil = meldAbilitySkill[row.dataset.ability];
      const meldBonus = (meldSkill.direct[blKey] || 0)
        + (blBaseKey ? (meldSkill.direct[blBaseKey] || 0) : 0) + (meldSkill.global || 0)
        + ((meldAbil && meldAbil.amount) || 0);
      // UA trait/flaw skill bonuses — full name + subtype-base match, untyped.
      const traitBonus = (traitSkill.direct[blKey] || 0)
        + (blBaseKey ? (traitSkill.direct[blBaseKey] || 0) : 0) + (traitSkill.global || 0);
      // Split for LABELLING only — the total above already counts both. A
      // trait's +1 and a flaw's -4 are different sources and must not be
      // chipped as one "-3 trait". Falls back to a single combined chip if
      // the picker predates the byKind split.
      const traitKindBonus = (kind) => {
        const b = traitSkill.byKind && traitSkill.byKind[kind];
        if (!b) return null;
        return (b.direct[blKey] || 0)
          + (blBaseKey ? (b.direct[blBaseKey] || 0) : 0) + (b.global || 0);
      };
      const traitOnly = traitKindBonus("trait");
      const flawOnly  = traitKindBonus("flaw");

      // Ability-check bonuses that cover this skill's ability (non-soulmeld),
      // stacked by type.
      const chkAbil = (checkAbilitySkill[row.dataset.ability] || [])
        .concat(checkAbilitySkill.ALL || []);
      const checkAbilBonus = chkAbil.length && typeof DND35 !== "undefined" && DND35.stackBonuses
        ? DND35.stackBonuses(chkAbil.map((b) => ({ amount: b.amount,
            bonus_category: b.bonus_category || "untyped" }))).total
        : 0;

      // Conditions + the Buff Stack, one typed stack for this row. The
      // Knowledge rows are fixed rows ("Knowledge (Arcana)") with no
      // data-subtype-of, so their base comes from the name: a buff row on
      // "Knowledge (all)" keys to "knowledge" and must reach every one.
      const nameBase = ((/^(craft|knowledge|perform|profession)\s*\(/i.exec(skillName || "") || [])[1] || "")
        .toLowerCase() || null;
      const cb = condBuffFor(["all", blKey, blBaseKey, nameBase].filter(Boolean));
      const total = abilityMod + ranks + misc + penalty + synergyBonus
        + equipBonus + ifamBonus + bloodlineBonus + sizeBonus + speedBonus
        + moveSkillBonus
        + raceBonus + tmplBonus + featBonus + classBonus + meldBonus + traitBonus
        + checkAbilBonus + cb.total;

      // Mark the row unusable if Rage forbids this skill. The number stays —
      // it is still correct, you just cannot make the check right now.
      const blocked = rageBlocks(skillName, abilityKey);
      row.classList.toggle("skill-rage-blocked", blocked);
      if (blocked) {
        row.title = 'Cannot be used while raging — Rage: "a barbarian cannot '
          + 'use any Charisma-, Dexterity-, or Intelligence-based skills '
          + '(except Balance, Escape Artist, Intimidate, and Ride), the '
          + 'Concentration skill, or any abilities that require patience or '
          + 'concentration".';
      } else if (row.title && row.title.indexOf("Cannot be used while raging") === 0) {
        row.removeAttribute("title");
      }

      const abilityModEl = row.querySelector(".skill-ability-mod");
      if (abilityModEl) abilityModEl.textContent = fmt(abilityMod);
      const totalEl = row.querySelector(".skill-total");
      if (totalEl) {
        // Trained-only skills with 0 ranks: show "NR" (Not Ranked /
        // cannot be used) instead of a numeric total. Look up the
        // base skill's `untrained` flag from DND35.skills via the
        // row's skill name (or subtype-base name for subtypes).
        const baseSkillName = row.dataset.subtypeOf || skillName;
        const baseSkill = DND35.skills.find(s => s.name === baseSkillName);
        const trainedOnly = baseSkill && baseSkill.untrained === false;
        totalEl.textContent = (trainedOnly && ranks === 0) ? "NR" : fmt(total);
      }

      // Source chips for every bonus folded into the total that ISN'T one of
      // the three boxes the player can see and edit (ranks / ability mod /
      // misc). Anything else arriving silently means the displayed total
      // can't be reconciled by hand — which is the whole complaint. Every
      // addend in `total` above needs a chip here; if you add a source to
      // that sum, add it to this list too.
      const synInfoEl = row.querySelector(".synergy-info");
      if (synInfoEl) {
        const badges = [];
        // Signed so a PENALTY is as visible as a bonus (traits and flaws,
        // racial -2s, and Large-creature Hide all go negative).
        const chip = (amount, label, rgb, title) => {
          if (!amount) return;
          badges.push(
            `<span class="synergy-badge" style="background:rgba(${rgb},0.16);` +
            `border-color:rgba(${rgb},0.5)" title="${escapeAttrSk(title)}">` +
            `${amount > 0 ? "+" : ""}${amount} ${label}</span>`);
        };
        for (const s of unconditional) {
          badges.push(`<span class="synergy-badge" title="${s.from}: +${s.bonus}">+${s.bonus} ${s.from}</span>`);
        }
        chip(ifamBonus, "item familiar", "180,140,230",
             "Item familiar bonus (UA): bypasses the max-ranks cap");
        chip(bloodlineBonus, "bloodline", "200,140,60",
             "Bloodline skill bonus (UA Bloodlines)");
        chip(sizeBonus, "size", "120,170,210",
             `Size modifier to Hide (${charSize})`);
        chip(speedBonus, "speed", "120,170,210",
             `Jump speed modifier (PHB p.77): ${landSpeedNow} ft. land speed — ` +
             `-6 per full 10 ft. under 30, +4 per full 10 ft. over 30`);
        chip(moveSkillBonus, "racial", "110,180,120",
             skillName === "Swim"
               ? "+8 racial bonus for having a swim speed (PHB p.84) — applies "
                 + "to Swim checks to perform a special action or avoid a hazard"
               : "+8 racial bonus for having a climb speed (PHB p.69) — applies "
                 + "to all Climb checks");
        chip(raceBonus, "race", "110,180,120", "Racial skill bonus");
        chip(tmplBonus, "template", "180,150,210", "Template skill bonus");
        // These four were reaching the total with no chip at all.
        chip(equipBonus, "equipment", "150,170,190",
             "Skill bonus from a worn magic item");
        chip(featBonus, "feat", "200,161,74",
             "Skill bonus granted by a feat");
        chip(classBonus, "class", "160,190,120",
             "Skill bonus from a class feature");
        chip(meldBonus, "soulmeld", "120,160,220",
             "Skill bonus from a shaped soulmeld, scaled by the essentia "
             + "invested in it"
             + (meldAbil
                ? ` — includes a ${row.dataset.ability} ability-check bonus `
                  + `that the book says also covers ${row.dataset.ability}-based `
                  + `skill checks (${meldAbil.froms.join(", ")})`
                : ""));
        chip(cb.cond, "cond", "210,120,120",
             `Condition penalty on all skill checks (${condSkillWhy}); same-type `
             + "penalties do not stack");
        chip(cb.buff, "buff", "120,190,170",
             `Buff Stack (Character tab): ${cb.buffWhy}; same-type bonuses do not stack`);
        chip(checkAbilBonus, "check", "150,150,210",
             `A bonus on ${row.dataset.ability} checks that the book says also covers `
             + `${row.dataset.ability}-based skill checks (`
             + chkAbil.map((b) => `${b.source || "?"}: ${b.amount >= 0 ? "+" : ""}${b.amount}`
               + (b.bonus_category && b.bonus_category !== "untyped" ? ` ${b.bonus_category}` : ""))
               .join(", ") + ")");
        if (traitOnly === null) {
          chip(traitBonus, "trait", "190,130,160",
               "Skill bonus from a UA trait or flaw");
        } else {
          chip(traitOnly, "trait", "110,180,120",
               "Skill modifier from a UA trait");
          chip(flawOnly, "flaw", "190,120,150",
               "Skill modifier from a UA flaw");
        }
        synInfoEl.innerHTML = badges.join("");
      }

      // Auto-populate situational synergies into the skill's notes
      const toggleBtn = row.querySelector(".skill-notes-toggle");
      if (toggleBtn) {
        // Rank-based synergy notes stay in rankSynergy on their own —
        // updateClassFeatureSynergies (Spellcraft specialty-school) reads
        // it and must not pick up the bloodline affinity note.
        const rankSyn = situational.length > 0
          ? situational.map(s => `+${s.bonus} ${s.note} (${s.from} synergy)`).join("; ")
          : "";
        toggleBtn.dataset.rankSynergy = rankSyn;
        // Bloodline AFFINITY: situational social bonus vs creatures of a
        // bloodline — a note on the 5 social skills, NEVER added to the total.
        // One note per bloodline whose affinity covers this skill (each is a
        // separate, non-overlapping condition vs its own creature type).
        const parts = [rankSyn];
        for (const aff of bloodlineAffinities) {
          const affSkills = aff.skills.map(s => s.toLowerCase());
          if (affSkills.includes(blKey)
              || (blBaseKey && affSkills.includes(blBaseKey))) {
            parts.push(`+${aff.value} vs ${aff.vs} (bloodline affinity)`);
          }
        }
        // Racial / template SITUATIONAL (conditional) skill bonuses → notes,
        // never added to the total (same treatment as the bloodline affinity
        // above). Match the full skill name or its subtype base, so a "Craft"
        // restriction note lands on every Craft subtype row.
        for (const sit of racialSituational) {
          const sl = String(sit.skill || "").toLowerCase();
          if (sl === blKey || (blBaseKey && sl === blBaseKey)) {
            const sign = sit.amount > 0 ? "+" : "";
            // Surface the bonus TYPE (what stacks) + the SOURCE (which
            // feat/race/template/trait granted it). Type omitted when
            // untyped; source falls back to "conditional" when unknown.
            const ty = (sit.category && String(sit.category).toLowerCase() !== "untyped")
              ? `${sit.category} ` : "";
            const src = sit.source || "conditional";
            parts.push(`${sign}${sit.amount} ${ty}${sit.condition} (${src})`);
          }
        }
        // Conditional ability-check bonuses that cover this skill's ability
        // (Focused Mind: "+2 when you take 10 or take 20" on Int-based skills).
        for (const sit of checkAbilitySituational) {
          if (sit.ability !== "ALL" && sit.ability !== row.dataset.ability) continue;
          const sign = sit.amount > 0 ? "+" : "";
          const ty = (sit.category && String(sit.category).toLowerCase() !== "untyped")
            ? `${sit.category} ` : "";
          parts.push(`${sign}${sit.amount} ${ty}${sit.condition} (${sit.source || "conditional"})`);
        }
        const synNotes = parts.filter(Boolean).join("; ");
        toggleBtn.dataset.synergy = synNotes;
        toggleBtn.classList.toggle("has-notes", !!synNotes || !!toggleBtn.dataset.notes);
        // If this skill's notes row is already open, refresh the visible
        // situational-note div so the affinity note appears live.
        const nextRow = row.nextElementSibling;
        if (nextRow && nextRow.classList.contains("skill-notes-row-container")) {
          const synDiv = nextRow.querySelector(".synergy-notes");
          if (synDiv) {
            synDiv.textContent = synNotes;
            synDiv.style.display = synNotes ? "" : "none";
          }
          // The synergy list's ✓ marks follow the ranks live too.
          const refDiv = nextRow.querySelector(".synergy-ref");
          if (refDiv) {
            const ref = synergyReferenceHtml(row, rankMap);
            refDiv.innerHTML = ref;
            refDiv.style.display = ref ? "" : "none";
          }
        }
      }
    });

    // The conditional bonuses on every skill, listed once (RQ5 deferral 1).
    const allHost = document.getElementById("skills-situational-all");
    if (allHost) {
      const allSit = racialSituational.filter((s) =>
        ALL_SKILLS.has(String(s.skill || "").trim().toLowerCase()));
      if (allSit.length) {
        const esc = (t) => String(t == null ? "" : t).replace(/&/g, "&amp;")
          .replace(/</g, "&lt;").replace(/"/g, "&quot;");
        allHost.innerHTML = `<div class="ss-head">Situational, all skill checks (auto-derived):</div><ul>`
          + allSit.map((s) => {
            const ty = (s.category && String(s.category).toLowerCase() !== "untyped")
              ? `${s.category} ` : "";
            return `<li>${s.amount > 0 ? "+" : ""}${s.amount} ${esc(ty)}${esc(s.condition)}`
              + ` <span class="ss-src">(${esc(s.source || "conditional")})</span></li>`;
          }).join("") + `</ul>`;
        allHost.style.display = "";
      } else {
        allHost.innerHTML = "";
        allHost.style.display = "none";
      }
    }

    // Custom skills
    $$("#custom-skills-body tr").forEach((row) => {
      const select = row.querySelector(".custom-skill-ability");
      const abilityKey = select?.value;
      const ranks = int(row.querySelector(".skill-ranks")?.value);
      const misc = expr(row.querySelector(".skill-misc")?.value);
      let abilityMod = 0;
      if (abilityKey && abilityKey !== "NONE") {
        abilityMod = getAbilityMod(abilityKey);
      }
      // A condition's penalty is on ALL skill checks, custom ones included;
      // so is a buff on all skills (or one named for this skill).
      const customName = String(row.querySelector(".custom-skill-name")?.value || "").trim().toLowerCase();
      const cb = condBuffFor(["all", customName].filter(Boolean));
      const total = abilityMod + ranks + misc + cb.total;
      const abilityModEl = row.querySelector(".skill-ability-mod");
      if (abilityModEl) abilityModEl.textContent = fmt(abilityMod);
      const totalEl = row.querySelector(".skill-total");
      if (totalEl) {
        totalEl.textContent = fmt(total);
        const why = [cb.cond ? `${cb.cond} from conditions (${condSkillWhy})` : "",
          cb.buff ? `${cb.buff} from the Buff Stack (${cb.buffWhy})` : ""].filter(Boolean);
        if (why.length) totalEl.title = `Includes ${why.join(" and ")}`;
        else totalEl.removeAttribute("title");
      }
    });

    // Class feature synergies (not skills, so handled separately)
    updateClassFeatureSynergies(rankMap);
  }

  // Attribute-safe escape for chip tooltips. The strings are ours today,
  // but charSize comes off a form control, and a title="" is exactly the
  // place an unescaped quote silently breaks the surrounding markup.
  function escapeAttrSk(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // Turning feats that earn a recognition chip in the Turn/Rebuke section.
  // Matched by name via Feats.hasFeat; extensible (add Improved Turning,
  // Extra Turning, Sacred Boost, … here as needed).
  const TURN_FEATS = [
    { name: "Empower Turning", label: "Empower Turning",
      effect: "×1.5 turning damage (after adding level + Cha)" },
  ];

  function renderTurnFeatChips() {
    const host = $("#turn-feat-chips");
    if (!host) return;
    const has = (typeof Feats !== "undefined" && Feats.hasFeat)
      ? Feats.hasFeat : () => false;
    const chips = TURN_FEATS.filter(f => has(f.name));
    // Static, trusted label/effect strings (no user input) — safe to inline.
    host.innerHTML = chips.map(f =>
      `<span class="turn-feat-chip" title="${f.effect}">` +
      `<span class="turn-feat-chip-name">${f.label}</span>` +
      `<span class="turn-feat-chip-eff">${f.effect}</span></span>`
    ).join("");
    host.style.display = chips.length ? "" : "none";
  }

  function updateClassFeatureSynergies(rankMap) {
    // Turn/Rebuke Undead from Knowledge (Religion) 5+ ranks
    const turnEl = $("#turn-synergy-note");
    if (turnEl) {
      if ((rankMap["Knowledge (Religion)"] || 0) >= 5) {
        turnEl.textContent = "+2 turning check (Knowledge: Religion synergy)";
        turnEl.style.display = "";
      } else {
        turnEl.style.display = "none";
      }
    }

    // Turning-feat recognition: render a read-only chip for each turning feat
    // the character has (Empower Turning today; the table is extensible). Runs
    // here because updateClassFeatureSynergies already owns the Turn/Rebuke
    // section and re-runs on recalcAll (which fires on Feats-tab edits).
    renderTurnFeatChips();

    // Spellcraft note from Wizard Specialty School (now per-caster in spells tab)
    const schools = [];
    $$(".sc-specialist-toggle").forEach(toggle => {
      if (!toggle.checked) return;
      const panel = toggle.closest(".inner-tab-content");
      const school = (panel?.querySelector(".sc-specialty-school")?.value || "").trim();
      if (school) schools.push(school);
    });
    const spellcraftRow = findSkillRow("Spellcraft");
    if (spellcraftRow) {
      const toggleBtn = spellcraftRow.querySelector(".skill-notes-toggle");
      if (toggleBtn) {
        const rankSynergy = toggleBtn.dataset.rankSynergy || "";
        const schoolNote = schools.map(s => `+2 on Spellcraft checks for ${s} spells (Wizard Specialty)`).join("; ");
        const parts = [rankSynergy, schoolNote].filter(Boolean);
        toggleBtn.dataset.synergy = parts.join("; ");
        toggleBtn.classList.toggle("has-notes", parts.length > 0 || !!toggleBtn.dataset.notes);

        const nextRow = spellcraftRow.nextElementSibling;
        if (nextRow && nextRow.classList.contains("skill-notes-row-container")) {
          const synDiv = nextRow.querySelector(".synergy-notes");
          if (synDiv) {
            synDiv.textContent = toggleBtn.dataset.synergy;
            synDiv.style.display = toggleBtn.dataset.synergy ? "" : "none";
          } else if (toggleBtn.dataset.synergy) {
            // Into the notes section when it is open, above its textarea, as
            // toggleNotes builds it; the detail row may hold only the ⓘ rules.
            const notesSec = nextRow.querySelector(".skill-notes-section");
            if (notesSec) {
              const div = document.createElement("div");
              div.className = "synergy-notes";
              div.textContent = toggleBtn.dataset.synergy;
              notesSec.insertBefore(div, notesSec.querySelector(".skill-notes-input"));
            }
          }
        }
      }
    }
  }

  function findSkillRow(skillName) {
    let found = null;
    $$("#skills-body-left tr, #skills-body-right tr").forEach((row) => {
      if (found) return;
      if (row.classList.contains("subtype-header-row") || row.classList.contains("skill-notes-row-container")) return;
      if (getRowSkillName(row) === skillName) found = row;
    });
    return found;
  }

  function getRowSkillName(row) {
    // For subtype rows: "Craft (Weaponsmithing)"
    const subtypeInput = row.querySelector(".skill-subtype-input");
    if (subtypeInput) {
      const baseName = row.dataset.subtypeOf || "";
      const sub = subtypeInput.value.trim();
      return sub ? `${baseName} (${sub})` : baseName;
    }
    // For Knowledge rows with fixed subtypes
    const nameSpan = row.querySelector(".skill-name");
    if (nameSpan) return nameSpan.textContent.trim();
    return "";
  }

  // ============================================================
  // Collect / Load skill data for save/load
  // ============================================================
  function collectData() {
    const skills = [];
    $$("#skills-body-left tr, #skills-body-right tr").forEach((row) => {
      if (row.classList.contains("skill-notes-row-container")) return;
      if (row.classList.contains("subtype-header-row")) {
        skills.push({ type: "header", baseName: row.dataset.subtypeBase, index: int(row.dataset.skillIndex) });
        return;
      }
      const isSub = row.dataset.isSubtype === "true";
      const entry = {
        type: isSub ? "subtype" : "skill",
        classSkill: row.querySelector(".skill-class-check")?.checked || false,
        pinned: row.querySelector(".skill-class-check")?.dataset.pinned === "1",
        ranks: row.querySelector(".skill-ranks")?.value || "0",
        misc: row.querySelector(".skill-misc")?.value || "0",
        index: int(row.dataset.skillIndex),
      };
      const subtypeInput = row.querySelector(".skill-subtype-input");
      if (isSub) {
        // Subtype rows key to their editable group by base name (Craft/
        // Perform/Profession) so the group survives an array reorder.
        entry.baseName = row.dataset.subtypeOf || "";
        if (subtypeInput) entry.subtypeName = subtypeInput.value;
      } else {
        // Regular / Knowledge rows key by display name ("Knowledge
        // (Arcana)"), making load order-independent (see LEGACY_SKILL_ORDER).
        entry.name = getRowSkillName(row);
        if (subtypeInput) entry.subtypeName = subtypeInput.value;
      }
      // Notes
      const toggleBtn = row.querySelector(".skill-notes-toggle");
      if (toggleBtn?.dataset.notes) entry.notes = toggleBtn.dataset.notes;
      skills.push(entry);
    });
    return skills;
  }

  function loadData(skillsData, getAbilityMod) {
    if (!skillsData || !Array.isArray(skillsData)) {
      // Legacy format: array of {classSkill, ranks, misc, subtype?}
      if (skillsData && Array.isArray(skillsData)) {
        loadLegacyData(skillsData, getAbilityMod);
      }
      return;
    }

    const tbodyL = $("#skills-body-left");
    const tbodyR = $("#skills-body-right");
    tbodyL.innerHTML = "";
    tbodyR.innerHTML = "";

    const midpoint = Math.ceil(DND35.skills.length / 2);

    // Resolve each saved entry to a target skill BY NAME (order-independent),
    // falling back to LEGACY_SKILL_ORDER[index] for pre-name-keyed saves.
    // This lets DND35.skills be reordered (e.g. alphabetized) without
    // breaking existing saves — see LEGACY_SKILL_ORDER above.
    const targetName = (entry) => {
      if (entry.name != null) return entry.name;          // regular skill (new)
      if (entry.baseName != null) return entry.baseName;  // subtype / header (new)
      return LEGACY_SKILL_ORDER[entry.index];             // legacy index fallback
    };
    const skillByName = {};      // "Knowledge (Arcana)" -> skill entry
    const subtypesByBase = {};   // "Craft" -> [subtype entries]
    skillsData.forEach((entry) => {
      const nm = targetName(entry);
      if (nm == null) return;
      if (entry.type === "subtype") (subtypesByBase[nm] = subtypesByBase[nm] || []).push(entry);
      else if (entry.type === "skill") skillByName[nm] = entry;
      // headers are implicit (always recreated); nothing to store.
    });

    // Walk every DND35.skills entry in order. Use saved data when present,
    // otherwise create the skill with defaults. This prevents partial
    // imports (e.g. from PDF) from deleting skills that weren't in the
    // source, while keeping the correct display order.
    DND35.skills.forEach((skill, i) => {
      const tbody = i < midpoint ? tbodyL : tbodyR;
      const dispName = (skill.hasSubtype && skill.subtypeLabel)
        ? `${skill.name} (${skill.subtypeLabel})` : skill.name;

      if (skill.editableSubtype) {
        // Subtype group (Craft, Perform, Profession)
        const subtypes = subtypesByBase[skill.name] || [];
        // Always create the header row
        const headerTr = document.createElement("tr");
        headerTr.className = "subtype-header-row";
        headerTr.dataset.subtypeBase = skill.name;
        headerTr.dataset.skillIndex = i;
        headerTr.innerHTML = `
          <td colspan="7" style="padding:0.3rem 0.25rem 0.1rem">
            <span style="font-weight:600;font-size:0.8rem;">${skill.name}</span>
            <span class="skill-untrained-marker">${skill.untrained ? "U" : ""}</span>
            <button class="btn-add-subtype" data-skill-name="${skill.name}" data-skill-index="${i}">+ add subtype</button>
          </td>
        `;
        tbody.appendChild(headerTr);
        headerTr.querySelector(".btn-add-subtype").addEventListener("click", () => {
          addSubtypeEntry(tbody, skill, i, "");
        });
        // Add saved subtypes, or one empty default if none saved
        if (subtypes.length > 0) {
          subtypes.forEach((entry) => {
            const tr = addSubtypeEntry(tbody, skill, i, entry.subtypeName || "", entry);
            if (entry.notes) {
              const toggleBtn = tr.querySelector(".skill-notes-toggle");
              toggleBtn.dataset.notes = entry.notes;
              toggleBtn.classList.add("has-notes");
            }
          });
        } else {
          addSubtypeEntry(tbody, skill, i, "");
        }
      } else {
        // Regular skill — matched by display name.
        const entry = skillByName[dispName];
        const tr = addSkillRow(tbody, skill, i, getAbilityMod);
        if (entry) {
          tr.querySelector(".skill-class-check").checked = entry.classSkill;
          if (entry.pinned) setSkillPin(tr.querySelector(".skill-class-check"), true, { silent: true });
          tr.querySelector(".skill-ranks").value = entry.ranks;
          tr.querySelector(".skill-misc").value = entry.misc;
          if (entry.notes) {
            const toggleBtn = tr.querySelector(".skill-notes-toggle");
            toggleBtn.dataset.notes = entry.notes;
            toggleBtn.classList.add("has-notes");
          }
        }
      }
    });

    wireRecalc(tbodyL, getAbilityMod);
    wireRecalc(tbodyR, getAbilityMod);
    recalc(getAbilityMod);
  }

  function loadLegacyData(skillsData, getAbilityMod) {
    // Old format: simple array matching DND35.skills order
    const rows = $$("#skills-body-left tr:not(.subtype-header-row):not(.skill-notes-row-container), #skills-body-right tr:not(.subtype-header-row):not(.skill-notes-row-container)");
    let rowIdx = 0;
    skillsData.forEach((skill, i) => {
      if (rows[rowIdx]) {
        rows[rowIdx].querySelector(".skill-class-check").checked = skill.classSkill;
        rows[rowIdx].querySelector(".skill-ranks").value = skill.ranks;
        rows[rowIdx].querySelector(".skill-misc").value = skill.misc;
        const subtypeInput = rows[rowIdx].querySelector(".skill-subtype-input");
        if (subtypeInput && skill.subtype) subtypeInput.value = skill.subtype;
        rowIdx++;
      }
    });
    recalc(getAbilityMod);
  }

  // ============================================================
  // Custom Skills (unchanged from app.js, just moved here)
  // ============================================================
  let customSkillCount = 0;

  function addCustomSkill(data = {}) {
    const tbody = $("#custom-skills-body");
    const tr = document.createElement("tr");
    tr.dataset.customIndex = customSkillCount++;
    tr.innerHTML = `
      <td class="skill-class-col"><input type="checkbox" class="skill-class-check"><button type="button" class="skill-pin" aria-pressed="false" title="Pin as a class skill (stays a class skill regardless of your classes)">📌</button></td>
      <td class="skill-name-col"><input type="text" class="custom-skill-name" placeholder="Skill name" value="${data.name || ""}"><button type="button" class="skill-rules-toggle" title="Skill rules" aria-expanded="false">ⓘ</button></td>
      <td class="skill-ability-col">
        <select class="custom-skill-ability">
          <option value="NONE">--</option>
          <option value="STR">STR</option>
          <option value="DEX">DEX</option>
          <option value="CON">CON</option>
          <option value="INT">INT</option>
          <option value="WIS">WIS</option>
          <option value="CHA">CHA</option>
        </select>
      </td>
      <td class="skill-total-col"><span class="skill-total calc-field">+0</span></td>
      <td class="skill-ability-mod-col"><span class="skill-ability-mod">+0</span></td>
      <td class="skill-ranks-col"><input type="number" class="skill-ranks" value="${data.ranks || 0}" min="0" step="0.5"></td>
      <td class="skill-misc-col"><input type="text" class="skill-misc" value="${data.misc || 0}"></td>
    `;
    tbody.appendChild(tr);
    if (data.classSkill) tr.querySelector(".skill-class-check").checked = true;
    if (data.pinned) setSkillPin(tr.querySelector(".skill-class-check"), true, { silent: true });
    if (data.ability) tr.querySelector(".custom-skill-ability").value = data.ability;
    const rulesBtn = tr.querySelector(".skill-rules-toggle");
    rulesBtn.addEventListener("click", () => toggleSkillRules(tr, rulesBtn));
    // Renaming the skill closes its rules: they were for the old name.
    tr.querySelector(".custom-skill-name").addEventListener("input", () => {
      const open = detailRowFor(tr, false);
      const section = open && open.querySelector(".skill-rules-section");
      if (!section) return;
      section.remove();
      rulesBtn.classList.remove("active");
      rulesBtn.setAttribute("aria-expanded", "false");
      dropDetailRowIfEmpty(open);
    });
    return tr;
  }

  function collectCustomSkills() {
    const customs = [];
    $$("#custom-skills-body tr").forEach((row) => {
      // A custom skill's open ⓘ panel is a row of this table too.
      if (row.classList.contains("skill-notes-row-container")) return;
      customs.push({
        classSkill: row.querySelector(".skill-class-check").checked,
        pinned: row.querySelector(".skill-class-check").dataset.pinned === "1",
        name: row.querySelector(".custom-skill-name").value,
        ability: row.querySelector(".custom-skill-ability").value,
        ranks: row.querySelector(".skill-ranks").value,
        misc: row.querySelector(".skill-misc").value,
      });
    });
    return customs;
  }

  function loadCustomSkills(data, getAbilityMod) {
    $("#custom-skills-body").innerHTML = "";
    customSkillCount = 0;
    if (data) {
      data.forEach((cs) => {
        const tr = addCustomSkill(cs);
        tr.addEventListener("input", () => recalc(getAbilityMod));
      });
    }
  }

  function resetCustomSkills() {
    $("#custom-skills-body").innerHTML = "";
    customSkillCount = 0;
  }

  // ============================================================
  // Get total ranks for a skill by display name (e.g. "Knowledge (Religion)")
  // ============================================================
  function getRanks(skillName) {
    let max = 0;
    $$("#skills-body-left tr, #skills-body-right tr").forEach((row) => {
      if (row.classList.contains("subtype-header-row") || row.classList.contains("skill-notes-row-container")) return;
      const name = getRowSkillName(row);
      if (name === skillName) {
        const r = parseFloat(row.querySelector(".skill-ranks")?.value) || 0;
        if (r > max) max = r;
      }
    });
    return max;
  }

  // ============================================================
  // Public API
  // ============================================================
  return {
    build,
    recalc,
    collectData,
    loadData,
    addCustomSkill,
    collectCustomSkills,
    loadCustomSkills,
    resetCustomSkills,
    removeSubtype,
    getRanks,
  };
})();
