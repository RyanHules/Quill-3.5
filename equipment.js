// D&D 3.5 Character Sheet - Equipment Tab Module

const Equipment = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  // ============================================================
  // Gear rows
  // ============================================================
  function addGearRow(data = {}) {
    const tbody = $("#gear-body");
    const tr = document.createElement("tr");
    tr.className = "gear-row";
    // The ⓘ button toggles a collapsible panel (an inserted sibling
    // <tr>) showing the item's rules text from the DB — the same
    // affordance the Feats tab gives each feat row. Falls back
    // gracefully for homebrew / custom items with no DB match, and
    // auto-collapses when the item name is edited so stale text never
    // sits under a renamed item.
    tr.innerHTML = `
      <td><input type="text" class="gear-name" value="${data.name || ""}" placeholder="Item name"></td>
      <td><input type="text" class="gear-location" value="${data.location || ""}" placeholder="Location" list="container-options"></td>
      <td><input type="number" class="gear-weight" value="${data.weight || ""}" min="0" step="0.1" style="width:70px"></td>
      <td class="gear-actions">
        <button type="button" class="btn-feat-info gear-info-btn" title="Show item rules" aria-expanded="false">ⓘ</button>
        <button type="button" class="btn-remove gear-remove-btn">X</button>
      </td>
    `;
    tbody.appendChild(tr);
    tr.querySelector(".gear-weight").addEventListener("input", recalcWeight);
    // Stowing an item in a container moves its weight off the character, and
    // renaming a container changes what is stowed in it — both are weight
    // events even though neither touches a weight box.
    tr.querySelector(".gear-location").addEventListener("input", recalcWeightAndCascade);
    tr.querySelector(".gear-name").addEventListener("input", recalcWeightAndCascade);
    tr.querySelector(".gear-info-btn").addEventListener("click", () => toggleGearRules(tr));
    tr.querySelector(".gear-remove-btn").addEventListener("click", () => removeGearRow(tr));
    // Collapse the rules panel whenever the user edits the item name.
    tr.querySelector(".gear-name").addEventListener("input", () => collapseGearRules(tr));
  }

  function removeGearRow(tr) {
    // Drop the attached rules panel (the sibling <tr>) first, then the
    // row itself, then recalc since the dropped weight changes the total.
    collapseGearRules(tr);
    tr.remove();
    recalcWeightAndCascade();
  }

  // Build the .feat-rules panel element for a given item name — shared
  // by the Possessions (gear) ⓘ toggle and the Magic Items ⓘ toggle.
  // Handles the empty-name / DB-not-loaded / lookup paths and attaches
  // the errata + version badges. Reuses the feat panel styling for
  // visual parity with the Feats tab.
  function buildItemRulesPanel(name) {
    const panel = document.createElement("div");
    panel.className = "feat-rules";
    if (!name) {
      panel.innerHTML = '<i style="opacity:.7">Type an item name first.</i>';
    } else if (!(window.DB && DB.isLoaded())) {
      panel.innerHTML = '<i style="opacity:.7">Database not loaded — rules text unavailable.</i>';
    } else {
      const rendered = renderItemRules(name);
      panel.innerHTML = rendered.html;
      if (rendered.entryId && window.ErrataBadge) ErrataBadge.attach(panel, rendered.entryId);
      if (rendered.version && window.VersionBadge) VersionBadge.attach(panel, rendered.version);
    }
    return panel;
  }

  function toggleGearRules(tr) {
    const next = tr.nextElementSibling;
    if (next && next.classList.contains("gear-rules-row")) {
      collapseGearRules(tr);
      return;
    }
    const btn = tr.querySelector(".gear-info-btn");
    const name = (tr.querySelector(".gear-name").value || "").trim();
    const rulesTr = document.createElement("tr");
    rulesTr.className = "gear-rules-row";
    const td = document.createElement("td");
    td.colSpan = 4;
    td.appendChild(buildItemRulesPanel(name));
    rulesTr.appendChild(td);
    tr.after(rulesTr);
    btn.setAttribute("aria-expanded", "true");
    btn.classList.add("active");
  }

  function collapseGearRules(tr) {
    const next = tr.nextElementSibling;
    if (next && next.classList.contains("gear-rules-row")) next.remove();
    const btn = tr.querySelector(".gear-info-btn");
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      btn.classList.remove("active");
    }
  }

  // Magic Items ⓘ panel — same affordance as the Possessions rows, but
  // the panel is inserted as a block-level sibling right after the
  // entry's header row (a .magic-item-entry is a block container, so
  // the .feat-rules div spans full width).
  function toggleMagicItemRules(entry) {
    if (entry.querySelector(":scope > .feat-rules")) {
      collapseMagicItemRules(entry);
      return;
    }
    const header = entry.querySelector(".mi-header-row");
    const btn = entry.querySelector(".mi-info-btn");
    const name = (entry.querySelector(".mi-name")?.value || "").trim();
    header.after(buildItemRulesPanel(name));
    if (btn) {
      btn.setAttribute("aria-expanded", "true");
      btn.classList.add("active");
    }
  }

  function collapseMagicItemRules(entry) {
    const panel = entry.querySelector(":scope > .feat-rules");
    if (panel) panel.remove();
    const btn = entry.querySelector(".mi-info-btn");
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      btn.classList.remove("active");
    }
  }

  // Look up a possessions item by typed name (case-insensitive) and
  // render its rules panel HTML. Mirrors feats.js renderFeatRules:
  // whole-string match first, then strip a trailing "+N" enhancement
  // and/or parenthetical and retry (so "Cloak of Resistance +1" still
  // resolves to the base "Cloak of Resistance"). Field set matches the
  // item-picker info panel so every item / weapon / armor / gear shape
  // renders gracefully — missing fields are simply omitted. Returns
  // { html, entryId, version }.
  function renderItemRules(name) {
    const select =
      "SELECT e.id, e.name, e.version, e.source, e.item_type AS type, " +
      "  e.body_slot, e.aura, e.caster_level, e.price, e.weight, " +
      "  json_extract(e.data, '$.prerequisites')   AS prerequisites, " +
      "  json_extract(e.data, '$.cost')            AS cost, " +
      "  json_extract(e.data, '$.description')      AS description, " +
      "  json_extract(e.data, '$.damage_medium')   AS damage_medium, " +
      "  json_extract(e.data, '$.damage_small')    AS damage_small, " +
      "  json_extract(e.data, '$.critical')        AS critical, " +
      "  json_extract(e.data, '$.range_increment') AS range_increment, " +
      "  json_extract(e.data, '$.tables')          AS tables_json " +
      "FROM entry e LEFT JOIN book b ON b.name = e.source " +
      "WHERE e.type IN ('item','weapon','armor','gear') " +
      "  AND LOWER(e.name) = LOWER(?) " +
      "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
      "  b.publication_date DESC LIMIT 1";
    let row = DB.queryOne(select, [name]);
    if (!row) {
      const stripped = name
        .replace(/\s*\([^)]*\)\s*$/, "")
        .replace(/\s*\+\d+\s*$/, "")
        .trim();
      if (stripped && stripped !== name) row = DB.queryOne(select, [stripped]);
    }
    if (!row) {
      return {
        html: '<i style="opacity:.7">No rules text found in database — ' +
          'this looks like a homebrew or custom item.</i>',
        entryId: null, version: null,
      };
    }
    // Treat bare dash placeholders ("-", "—") as empty so the panel
    // doesn't print noise lines like "Cost: -" — same convention
    // feats.js uses for "-" prerequisites.
    const has = (v) => {
      const s = String(v == null ? "" : v).trim();
      return s !== "" && s !== "-" && s !== "—";
    };
    const bits = [];
    const verBadge = (window.VersionBadge ? VersionBadge.html(row.version) : "");
    bits.push(`<b>${escapeHtml(row.name)}</b>${verBadge}` +
      (has(row.source) ? ` <span style="opacity:.7">(${escapeHtml(row.source)})</span>` : ""));
    if (has(row.type))          bits.push(`<b>Type:</b> ${escapeHtml(row.type)}`);
    if (has(row.body_slot))     bits.push(`<b>Slot:</b> ${escapeHtml(row.body_slot)}`);
    if (has(row.aura))          bits.push(`<b>Aura:</b> ${escapeHtml(row.aura)}`);
    if (has(row.caster_level))  bits.push(`<b>CL:</b> ${escapeHtml(row.caster_level)}`);
    // Weapon stat line — only mundane/magic weapons carry these (no
    // non-weapon item in the DB has damage_medium). Show both damage
    // columns when the Small die differs from the Medium die.
    if (has(row.damage_medium) || has(row.damage_small)) {
      const dm = has(row.damage_medium) ? row.damage_medium : null;
      const ds = has(row.damage_small) ? row.damage_small : null;
      const dmg = (dm && ds && dm !== ds) ? `${dm} (M) / ${ds} (S)` : (dm || ds);
      bits.push(`<b>Damage:</b> ${escapeHtml(dmg)}`);
    }
    if (has(row.critical))        bits.push(`<b>Critical:</b> ${escapeHtml(row.critical)}`);
    if (has(row.range_increment)) bits.push(`<b>Range:</b> ${escapeHtml(row.range_increment)}`);
    if (has(row.prerequisites)) bits.push(`<b>Prereq:</b> ${escapeHtml(row.prerequisites)}`);
    if (has(row.price))         bits.push(`<b>Price:</b> ${escapeHtml(row.price)}`);
    if (has(row.weight))        bits.push(`<b>Weight:</b> ${escapeHtml(row.weight)}`);
    if (has(row.cost))          bits.push(`<b>Cost:</b> ${escapeHtml(row.cost)}`);
    // Paragraphs kept and the item's tables shown: this panel is where a
    // picked item's rules live now that the picker no longer copies a cut of
    // them into the row (report rmwq0462m-fzot).
    if (has(row.description)) {
      const prose = (window.RichText && RichText.formatFeatureText)
        ? RichText.formatFeatureText(row.description, { collapseAt: Infinity })
        : escapeHtml(row.description).replace(/\n/g, "<br>");
      bits.push(`<b>Description:</b> ${prose}`);
    }
    if (row.tables_json && window.RichText) {
      try {
        const t = RichText.renderTables(JSON.parse(row.tables_json));
        if (t) bits.push(t);
      } catch (e) { /* malformed tables JSON: skip */ }
    }
    return { html: bits.join("<br>"), entryId: row.id, version: row.version };
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // ============================================================
  // Magic Items (formerly Protective Items)
  // ============================================================
  // "Natural Armor Enhancement": an enhancement bonus TO natural armor (an
  // amulet of natural armor, DMG; Barkskin), a best-of bucket of its own that
  // adds on top of a race's natural armor, never against touch.
  const BONUS_TYPES = [
    "Untyped", "Deflection", "Dodge", "Natural Armor", "Natural Armor Enhancement", "Sacred", "Profane",
    "Insight", "Luck", "Morale", "Circumstance", "Enhancement", "Shield", "Armor",
  ];
  // Rows saved before that type existed say "Natural Armor" on an amulet (the
  // only choice then): they move to it, unless the player picked the type since
  // (`typeChosen`, saved with the row).
  function migrateAcBonus(itemName, b) {
    return (b && b.type === "Natural Armor" && !b.typeChosen && /\bamulet of natural armor\b/i.test(itemName || ""))
      ? Object.assign({}, b, { type: "Natural Armor Enhancement" }) : b;
  }

  function buildSlotOptions(selected) {
    let html = '<option value="">None</option>';
    DND35.itemSlots.forEach((slot) => {
      html += `<option value="${slot.id}"${slot.id === selected ? " selected" : ""}>${slot.label}</option>`;
    });
    return html;
  }

  // Save-bonus categories a magic item can grant. Resistance (Cloak of
  // Resistance) is the default; the value is the lowercase bonus_category the
  // stacking engine keys on (same category → highest wins; untyped stacks).
  const SAVE_BONUS_TYPES = ["resistance", "luck", "competence", "insight",
                            "morale", "sacred", "profane", "untyped"];
  // Grapple-check bonus categories (report rmwvczl2a-4w47). The DB's items
  // print untyped (8: Gauntlets of the Talon, Scorpion Claws, …), competence
  // (3: Bearskin Armor, …) and enhancement (2: Gloves of the Titan's Grip);
  // untyped is the default because most print no type.
  const GRAPPLE_BONUS_TYPES = ["untyped", "enhancement", "competence", "circumstance",
                               "insight", "luck", "morale", "sacred", "profane"];

  function addMagicItem(data = {}) {
    const container = $("#magic-items-container");
    const div = document.createElement("div");
    div.className = "magic-item-entry";
    div.dataset.miId = "mi-" + (magicItemIdCounter++);

    const worn = data.worn !== false;
    const isProtective = data.isProtective || false;
    const hasAbility = data.hasAbilityBonuses || false;

    div.innerHTML = `
      <div class="mi-row mi-header-row">
        <div class="field" style="flex:2"><label>Item</label><input type="text" class="mi-name" value="${data.name || ""}"></div>
        <div class="field field-sm"><label>Body Slot</label><select class="mi-slot">${buildSlotOptions(data.slot || "")}</select></div>
        <div class="field field-sm"><label>Weight</label><input type="number" class="mi-weight" value="${data.weight || ""}" step="0.1"></div>
        <button type="button" class="btn-feat-info mi-info-btn" title="Show item rules" aria-expanded="false" style="align-self:flex-end">ⓘ</button>
        <button class="btn-remove" style="align-self:flex-end" onclick="Equipment.removeMagicItem(this)">X</button>
      </div>
      <div class="mi-row">
        <div class="field" style="flex:2"><label>Special</label><textarea class="mi-special" rows="1">${data.special || ""}</textarea></div>
        <label class="mi-toggle"><input type="checkbox" class="mi-worn" ${worn ? "checked" : ""}> Worn</label>
        <label class="mi-toggle"><input type="checkbox" class="mi-protective-toggle" ${isProtective ? "checked" : ""}> Protective Item</label>
        <label class="mi-toggle"><input type="checkbox" class="mi-ability-toggle" ${hasAbility ? "checked" : ""}> Ability Bonuses</label>
        <label class="mi-toggle"><input type="checkbox" class="mi-skill-toggle" ${data.hasSkillBonuses ? "checked" : ""}> Skill Bonuses</label>
        <label class="mi-toggle"><input type="checkbox" class="mi-save-toggle" ${data.hasSaveBonuses ? "checked" : ""}> Save Bonuses</label>
        <label class="mi-toggle"><input type="checkbox" class="mi-grapple-toggle" ${data.hasGrappleBonus ? "checked" : ""}> Grapple Bonus</label>
      </div>
      <div class="mi-protective-section" style="${isProtective ? "" : "display:none"}">
        <div class="mi-ac-bonuses"></div>
        <button class="btn-add mi-btn-add-ac" style="margin-top:0.3rem">+ Add AC Bonus</button>
      </div>
      <div class="mi-ability-section" style="${hasAbility ? "" : "display:none"}">
        <div class="mi-row">
          ${DND35.abilities.map(ab => `<div class="field field-sm"><label>${ab}</label><input type="number" class="mi-ability mi-ab-${ab.toLowerCase()}" value="${(data.abilityBonuses && data.abilityBonuses[ab]) || ""}" data-ability="${ab}"></div>`).join("")}
        </div>
      </div>
      <div class="mi-skill-section" style="${data.hasSkillBonuses ? "" : "display:none"}">
        <div class="mi-skill-bonuses"></div>
        <button class="btn-add mi-btn-add-skill" style="margin-top:0.3rem">+ Add Skill Bonus</button>
      </div>
      <div class="mi-save-section" style="${data.hasSaveBonuses ? "" : "display:none"}">
        <div class="mi-row">
          ${["fort", "ref", "will"].map(s => `<div class="field field-sm"><label>${s.charAt(0).toUpperCase() + s.slice(1)}</label><input type="number" class="mi-save mi-save-${s}" value="${(data.saveBonuses && data.saveBonuses[s]) || ""}"></div>`).join("")}
          <div class="field field-sm"><label>Bonus type</label><select class="mi-save-type">${SAVE_BONUS_TYPES.map(t => `<option value="${t}"${t === ((data.saveBonuses && data.saveBonuses.type) || "resistance") ? " selected" : ""}>${t.charAt(0).toUpperCase() + t.slice(1)}</option>`).join("")}</select></div>
        </div>
        <div class="mi-save-hint" style="font-size:0.8em;opacity:0.6;margin-top:0.15rem">Cloak of Resistance: same bonus in all three. Only worn items apply.</div>
      </div>
      <div class="mi-grapple-section" style="${data.hasGrappleBonus ? "" : "display:none"}">
        <div class="mi-row">
          <div class="field field-sm"><label>Grapple</label><input type="number" class="mi-grapple-val" value="${(data.grappleBonus && data.grappleBonus.amount) || ""}"></div>
          <div class="field field-sm"><label>Bonus type</label><select class="mi-grapple-type">${GRAPPLE_BONUS_TYPES.map(t => `<option value="${t}"${t === ((data.grappleBonus && data.grappleBonus.type) || "untyped") ? " selected" : ""}>${t.charAt(0).toUpperCase() + t.slice(1)}</option>`).join("")}</select></div>
        </div>
        <div class="mi-grapple-hint" style="font-size:0.8em;opacity:0.6;margin-top:0.15rem">Feeds the grapple check's Item box while worn. A bonus that applies only sometimes (Brawler's Gauntlets: unarmed attacks) belongs in Misc Mod when it does.</div>
      </div>
    `;
    container.appendChild(div);

    // Wire toggle visibility
    const protToggle = div.querySelector(".mi-protective-toggle");
    const abilToggle = div.querySelector(".mi-ability-toggle");
    const skillToggle = div.querySelector(".mi-skill-toggle");
    const saveToggle = div.querySelector(".mi-save-toggle");
    const protSection = div.querySelector(".mi-protective-section");
    const abilSection = div.querySelector(".mi-ability-section");
    const skillSection = div.querySelector(".mi-skill-section");
    const saveSection = div.querySelector(".mi-save-section");
    protToggle.addEventListener("change", () => protSection.style.display = protToggle.checked ? "" : "none");
    abilToggle.addEventListener("change", () => abilSection.style.display = abilToggle.checked ? "" : "none");
    skillToggle.addEventListener("change", () => skillSection.style.display = skillToggle.checked ? "" : "none");
    saveToggle.addEventListener("change", () => saveSection.style.display = saveToggle.checked ? "" : "none");
    const grappleToggle = div.querySelector(".mi-grapple-toggle");
    const grappleSection = div.querySelector(".mi-grapple-section");
    grappleToggle.addEventListener("change", () => grappleSection.style.display = grappleToggle.checked ? "" : "none");

    // Wire body slot linkage
    const slotSelect = div.querySelector(".mi-slot");
    const nameInput = div.querySelector(".mi-name");
    slotSelect.addEventListener("change", () => syncSlot(div));
    nameInput.addEventListener("input", () => syncSlot(div));
    div.querySelector(".mi-worn")?.addEventListener("change", () => syncSlot(div));
    // Energy resistance follows the name and the Worn tick. `change`, not
    // `input`, so a half-typed name never flashes rows in and out.
    nameInput.addEventListener("change", syncItemResistances);
    div.querySelector(".mi-worn")?.addEventListener("change", syncItemResistances);

    // ⓘ rules panel toggle + auto-collapse when the item name is edited
    // (so stale text never sits under a renamed item).
    div.querySelector(".mi-info-btn")?.addEventListener("click", () => toggleMagicItemRules(div));
    nameInput.addEventListener("input", () => collapseMagicItemRules(div));

    // Read always-on bonuses out of the item's name ("Cloak of Resistance +2"
    // -> +2 resistance on all three saves). Fires on `change` rather than
    // `input` so we act on a finished name, not every keystroke of it.
    nameInput.addEventListener("change", () => autoFillItemBonuses(div));

    // Live weight recalculation when the user edits a magic item's
    // weight. Without this, editing .mi-weight needs a separate
    // recalc trigger (tab switch, save/load, etc.) to update the
    // total — easy to miss.
    div.querySelector(".mi-weight")?.addEventListener("input", recalcWeight);

    // Wire add AC bonus button
    div.querySelector(".mi-btn-add-ac").addEventListener("click", () => addACBonus(div));

    // Wire add skill bonus button
    div.querySelector(".mi-btn-add-skill").addEventListener("click", () => addSkillBonus(div));

    // Load existing AC bonuses
    if (data.acBonuses && data.acBonuses.length > 0) {
      data.acBonuses.forEach(b => addACBonus(div, migrateAcBonus(data.name, b)));
    } else if (data.ac && parseInt(data.ac)) {
      // Backwards compat: old single AC bonus format
      addACBonus(div, { ac: data.ac, type: data.type || "Untyped", touch: data.touch || false, flatfooted: data.flatfooted !== false });
    } else if (isProtective) {
      addACBonus(div); // add one empty row
    }

    // Load existing skill bonuses
    if (data.skillBonuses) data.skillBonuses.forEach(sb => addSkillBonus(div, sb));

    // Re-stamp what the item's NAME filled, so a later rename still updates
    // it (the rows carry their own flag; inputs are listed by class token).
    restoreItemMarks(div, data._fromItem);
    const markLast = (sel, flags) => {
      const rows = [...div.querySelectorAll(sel)];
      (flags || []).forEach((b, i) => { if (b && b.fromItem && rows[i]) rows[i].dataset.fromItem = "1"; });
    };
    if (data.acBonuses && data.acBonuses.length) markLast(".mi-ac-bonus-row", data.acBonuses);
    if (data.skillBonuses) markLast(".mi-skill-bonus-row", data.skillBonuses);

    // Initial slot sync
    if (data.slot) syncSlot(div);
  }

  // ============================================================
  // Auto-fill a magic item's always-on bonuses from its name
  // ============================================================
  //
  // "Cloak of Resistance +2" fills the three save boxes; "Headband of
  // Intellect +4" fills INT; "Pale Green Ioun Stone" fills the competence
  // bonuses off the DMG's structured table. ItemBonuses owns the reading
  // (and deliberately declines anything situational); this owns the filling.
  //
  // Rules of engagement, so this can never cost the player data:
  //   - only ever writes EMPTY fields; a value already there wins
  //   - marks what it wrote with data-from-item, and drops the mark the
  //     moment the player edits that field, so their override sticks
  //   - re-running on a renamed item clears only its own leftovers
  // Mark a field as the item's (so a rename may rewrite it) and wire the
  // player's first edit to take it back. Shared by the auto-fill and by the
  // loader, which re-stamps the marks a save recorded.
  function claimItemField(el) {
    if (!el) return null;
    el.dataset.fromItem = "1";
    if (!el.dataset.fromItemWired) {
      el.dataset.fromItemWired = "1";
      el.addEventListener("input", () => { delete el.dataset.fromItem; });
    }
    return el;
  }

  // The marks must survive a save (save-stability rule #2). Without them a
  // reloaded "Cloak of Resistance +3" renamed to "+5" kept +3 on every save,
  // because the sheet could no longer tell its own 3 from the player's
  // (report rmtk877mb-fysw). Returns the class token of each marked input.
  const ITEM_FIELD_TOKENS = ["mi-save-fort", "mi-save-ref", "mi-save-will",
    ...["str", "dex", "con", "int", "wis", "cha"].map(a => `mi-ab-${a}`)];
  function markedItemFields(entry) {
    return ITEM_FIELD_TOKENS.filter(t => entry.querySelector(`.${t}`)?.dataset.fromItem === "1");
  }
  function restoreItemMarks(entry, tokens) {
    for (const t of (tokens || [])) {
      if (!ITEM_FIELD_TOKENS.includes(t)) continue;
      claimItemField(entry.querySelector(`.${t}`));
    }
  }

  function autoFillItemBonuses(itemDiv) {
    if (typeof ItemBonuses === "undefined") return;
    const nameInput = itemDiv.querySelector(".mi-name");
    const spec = ItemBonuses.forItem(nameInput?.value || "");
    // Clear anything a PREVIOUS name auto-filled — but never the player's
    // own entries, which have had their marker removed.
    itemDiv.querySelectorAll('[data-from-item]').forEach((el) => {
      if (el.classList.contains("mi-ac-bonus-row")) el.remove();
      else el.value = "";
    });
    const hint = ensureAutoHint(itemDiv);
    if (!spec) { hint.style.display = "none"; hint.textContent = ""; return; }

    const claim = claimItemField;
    const fillIfEmpty = (el, value) => {
      if (!el || String(el.value).trim() !== "") return false;
      el.value = value;
      claim(el);
      return true;
    };

    // Track what actually landed in a box vs what this row has nowhere to
    // put. Reporting the latter as "auto-filled" would be the sheet claiming
    // a bonus it never applied.
    const filled = [], notTracked = [];
    let wrote = false;
    // --- Saves ---
    if (spec.saves) {
      const t = itemDiv.querySelector(".mi-save-toggle");
      if (!t.checked) { t.checked = true; t.dispatchEvent(new Event("change", { bubbles: true })); }
      for (const s of ["fort", "ref", "will"]) {
        wrote = fillIfEmpty(itemDiv.querySelector(`.mi-save-${s}`), spec.saves[s]) || wrote;
      }
      const typeSel = itemDiv.querySelector(".mi-save-type");
      if (typeSel && [...typeSel.options].some(o => o.value === spec.saves.type)) {
        typeSel.value = spec.saves.type;
      }
      filled.push(`+${spec.saves.fort} ${spec.saves.type} on all saves`);
    }
    // --- Abilities ---
    if (spec.abilities) {
      const t = itemDiv.querySelector(".mi-ability-toggle");
      if (!t.checked) { t.checked = true; t.dispatchEvent(new Event("change", { bubbles: true })); }
      for (const [ab, v] of Object.entries(spec.abilities)) {
        wrote = fillIfEmpty(itemDiv.querySelector(`.mi-ab-${ab.toLowerCase()}`), v) || wrote;
        filled.push(`+${v} ${ab}`);
      }
    }
    // --- AC ---
    if (spec.ac && spec.ac.length) {
      const t = itemDiv.querySelector(".mi-protective-toggle");
      if (!t.checked) { t.checked = true; t.dispatchEvent(new Event("change", { bubbles: true })); }
      for (const b of spec.ac) {
        // Reuse a blank AC row if one is sitting there, else add one.
        let row = [...itemDiv.querySelectorAll(".mi-ac-bonus-row")]
          .find(r => !parseInt(r.querySelector(".mi-ac-val")?.value, 10));
        if (!row) { addACBonus(itemDiv, b); row = itemDiv.querySelector(".mi-ac-bonus-row:last-child"); }
        else {
          row.querySelector(".mi-ac-val").value = b.ac;
          row.querySelector(".mi-ac-type").value = b.type;
          row.querySelector(".mi-ac-touch").checked = !!b.touch;
          row.querySelector(".mi-ac-ff").checked = b.flatfooted !== false;
        }
        if (row) { row.dataset.fromItem = "1"; wrote = true; }
        filled.push(`+${b.ac} ${b.type} AC`);
      }
    }
    // --- Skills ---
    if (spec.skills && spec.skills.length) {
      const t = itemDiv.querySelector(".mi-skill-toggle");
      if (!t.checked) { t.checked = true; t.dispatchEvent(new Event("change", { bubbles: true })); }
      for (const sb of spec.skills) {
        addSkillBonus(itemDiv, { skill: sb.skill, bonus: sb.amount, type: sb.type });
        const row = itemDiv.querySelector(".mi-skill-bonus-row:last-child");
        if (row) { row.dataset.fromItem = "1"; wrote = true; }
        filled.push(`+${sb.amount} ${sb.type} to ${sb.skill}`);
      }
    }

    // Bonuses a magic-item row has no box for. Named, not silently dropped,
    // and explicitly NOT claimed as applied — the player applies them.
    if (spec.attack) notTracked.push(`+${spec.attack} on attack rolls`);
    if (spec.notes) notTracked.push(spec.notes);

    const parts = [];
    if (filled.length) {
      parts.push(wrote
        ? `Auto-filled from the item name: ${filled.join(', ')}.`
        : `Recognised ${spec.label} (${filled.join(', ')}) — your existing values kept.`);
    }
    if (notTracked.length) {
      parts.push(`Not applied automatically (no box on this row): ` +
                 `${notTracked.join('; ')} — add these yourself.`);
    }
    if (wrote) parts.push('Edit any box to override.');
    hint.textContent = parts.join(' ');
    hint.style.display = "";
    if (wrote && typeof window.recalcAll === "function") window.recalcAll();
  }

  function ensureAutoHint(itemDiv) {
    let hint = itemDiv.querySelector(".mi-auto-hint");
    if (!hint) {
      hint = document.createElement("div");
      hint.className = "mi-auto-hint";
      itemDiv.appendChild(hint);
    }
    return hint;
  }

  function addACBonus(itemDiv, data = {}) {
    const container = itemDiv.querySelector(".mi-ac-bonuses");
    const row = document.createElement("div");
    row.className = "mi-row mi-ac-bonus-row";
    const typeOptions = BONUS_TYPES.map(t =>
      `<option value="${t}"${t === (data.type || "Untyped") ? " selected" : ""}>${t}</option>`
    ).join("");
    row.innerHTML = `
      <div class="field field-sm"><label>AC Bonus</label><input type="number" class="mi-ac-val" value="${data.ac || "0"}"></div>
      <div class="field field-sm"><label>Bonus Type</label><select class="mi-ac-type">${typeOptions}</select></div>
      <label class="mi-toggle"><input type="checkbox" class="mi-ac-touch" ${data.touch ? "checked" : ""}> Touch</label>
      <label class="mi-toggle"><input type="checkbox" class="mi-ac-ff" ${data.flatfooted !== false ? "checked" : ""}> Flat-Footed</label>
      <button class="btn-remove" style="font-size:0.6rem;padding:0.15rem 0.4rem" onclick="this.closest('.mi-ac-bonus-row').remove()">X</button>
    `;
    // A type the player picks is theirs: migrateAcBonus leaves it alone.
    if (data.typeChosen) row.dataset.typeChosen = "1";
    row.querySelector(".mi-ac-type").addEventListener("change", (e) => {
      if (e.isTrusted) row.dataset.typeChosen = "1";
    });
    container.appendChild(row);
  }

  function addSkillBonus(itemDiv, data = {}) {
    const container = itemDiv.querySelector(".mi-skill-bonuses");
    const row = document.createElement("div");
    row.className = "mi-row mi-skill-bonus-row";
    row.innerHTML = `
      <div class="field" style="flex:2"><label>Skill</label><input type="text" class="mi-skill-name" value="${data.skill || ""}" placeholder="e.g. Spot, Hide"></div>
      <div class="field field-sm"><label>Bonus</label><input type="number" class="mi-skill-val" value="${data.bonus || "0"}"></div>
      <button class="btn-remove" style="font-size:0.6rem;padding:0.15rem 0.4rem" onclick="this.closest('.mi-skill-bonus-row').remove()">X</button>
    `;
    container.appendChild(row);
  }

  function syncSlot(itemDiv) {
    const slotId = itemDiv.querySelector(".mi-slot")?.value;
    const name = itemDiv.querySelector(".mi-name")?.value || "";
    const worn = itemDiv.querySelector(".mi-worn")?.checked;
    // Clear any previous slot ownership by this item
    const prevSlot = itemDiv.dataset.prevSlot;
    if (prevSlot) {
      const prevEl = $(`#slot-${prevSlot}`);
      if (prevEl && prevEl.dataset.ownedBy === itemDiv.dataset.miId) {
        prevEl.value = "";
        prevEl.readOnly = false;
        delete prevEl.dataset.ownedBy;
      }
    }
    // Set new slot
    if (slotId && worn) {
      const slotEl = $(`#slot-${slotId}`);
      if (slotEl) {
        slotEl.value = name;
        slotEl.readOnly = true;
        slotEl.dataset.ownedBy = itemDiv.dataset.miId;
      }
    }
    itemDiv.dataset.prevSlot = slotId || "";
  }

  // ---- Energy resistance from worn equipment (report rmtk81o2z-fwl2) ------
  //
  // Each worn magic item whose name ItemBonuses can read (the DB's own
  // `resistances`, or a Ring of Energy Resistance's tier + energy), and the
  // armor / shield's "<Energy> Resistance" special ability, becomes a SOURCE
  // in DefenseRiders — `item:<name>`, `armor:<name>`, `shield:<name>` — the
  // same per-source ownership the race uses, so taking the item off, renaming
  // it or deleting it removes exactly its rows and leaves the player's own.
  //
  // Called from item EVENTS, never from recalc: applyFromSource recalcs, and
  // a recalc that re-applied would loop. Signature-cached so an unchanged
  // source is never cleared and re-added.
  const _resistSig = new Map();
  const RESIST_KEY = /^(item|armor|shield):/;
  function syncItemResistances() {
    if (typeof DefenseRiders === "undefined" || !DefenseRiders.applyFromSource
        || typeof ItemBonuses === "undefined" || !ItemBonuses.resistancesFor) return;
    const want = new Map();
    $$(".magic-item-entry").forEach((entry) => {
      if (!entry.querySelector(".mi-worn")?.checked) return;
      const name = (entry.querySelector(".mi-name")?.value || "").trim();
      const r = name ? ItemBonuses.resistancesFor(name) : null;
      if (r) want.set(`item:${name}`, r);
    });
    for (const [kind, wornSel, nameSel, specialSel] of [
      ["armor", "#armor-worn", "#armor-name", "#armor-special"],
      ["shield", "#shield-worn", "#shield-name", "#shield-special"],
    ]) {
      if (!$(wornSel)?.checked) continue;
      const name = ($(nameSel)?.value || "").trim();
      const r = ItemBonuses.armorResistances(`${name} ${$(specialSel)?.value || ""}`);
      if (r) want.set(`${kind}:${name || kind}`, r);
    }
    const present = new Set(DefenseRiders.sourceKeys());
    for (const key of present) {
      if (RESIST_KEY.test(key) && !want.has(key)) {
        DefenseRiders.applyFromSource(key, null);   // clears + notifies
        _resistSig.delete(key);
      }
    }
    for (const [key, list] of want) {
      const sig = JSON.stringify(list);
      if (present.has(key) && _resistSig.get(key) === sig) continue;
      DefenseRiders.applyFromSource(key, { resistances: list });
      _resistSig.set(key, sig);
    }
  }

  function removeMagicItem(btn) {
    const entry = btn.closest(".magic-item-entry");
    // Clear linked slot
    const slotId = entry.querySelector(".mi-slot")?.value;
    if (slotId) {
      const slotEl = $(`#slot-${slotId}`);
      if (slotEl && slotEl.dataset.ownedBy === entry.dataset.miId) {
        slotEl.value = "";
        slotEl.readOnly = false;
        delete slotEl.dataset.ownedBy;
      }
    }
    entry.remove();
    // Removing a magic item drops its weight from the total — refresh the
    // displayed Total Weight AND cascade so the load category catches up.
    recalcWeightAndCascade();
    // Its energy resistance goes with it.
    syncItemResistances();
  }

  let magicItemIdCounter = 0;

  // ============================================================
  // Magic Item Slots / Soulmelds Worn
  // ============================================================
  function buildMagicItemSlots() {
    const grid = $("#magic-items-grid");
    grid.innerHTML = "";

    // Armor / shield energy-resistance special ability (once, at init).
    ["#armor-name", "#armor-special", "#shield-name", "#shield-special"].forEach((sel) => {
      $(sel)?.addEventListener("change", syncItemResistances);
    });
    ["#armor-worn", "#shield-worn"].forEach((sel) => {
      $(sel)?.addEventListener("change", syncItemResistances);
    });

    // Counters bar
    const countersDiv = document.createElement("div");
    countersDiv.className = "soulmeld-counters";
    // Meldshaper Level is DERIVED by class-picker (refreshAllMeldshaping: base
    // meldshaper levels + advancing PrC levels; one-half for a soulborn), so it
    // is a read-only span and is not saved.
    countersDiv.innerHTML = `
      <div class="field field-sm"><label>Meldshaper Level</label><span id="sm-meldshaper-level" class="calc-field" title="No meldshaping class (incarnate, soulborn or totemist).">—</span></div>
      <div class="field field-sm"><label>Max Soulmelds</label><input type="number" id="sm-max-soulmelds" min="0" value="0"><span id="sm-con-cap-note" class="sm-cap-note" hidden></span></div>
      <div class="field field-sm"><label>Max Essentia</label><input type="number" id="sm-max-essentia" min="0" value="0"></div>
      <div class="field field-sm"><label>Max Binds</label><input type="number" id="sm-max-binds" min="0" value="0"></div>
      <div class="field field-sm"><label>Base Capacity</label><input type="number" id="sm-base-capacity" min="0" value="0"><span id="sm-cap-bonus-note" class="sm-cap-note" hidden></span></div>
      <div class="field field-sm"><label>Shaped</label><span id="sm-count-shaped" class="calc-field">0</span></div>
      <div class="field field-sm"><label>Essentia Used</label><span id="sm-count-essentia" class="calc-field">0</span></div>
      <div class="field field-sm"><label>Binds Used</label><span id="sm-count-binds" class="calc-field">0</span></div>
    `;
    grid.appendChild(countersDiv);

    // Body slots
    DND35.itemSlots.forEach((slot) => {
      const div = document.createElement("div");
      div.className = "magic-item-slot";
      div.dataset.slotId = slot.id;
      div.innerHTML = `
        <div class="slot-header">
          <label>${slot.label}</label>
          <div class="slot-desc">${slot.description}</div>
          <label class="mi-toggle slot-sm-toggle"><input type="checkbox" class="slot-soulmeld-check"> Soulmeld</label>
        </div>
        <input type="text" id="slot-${slot.id}" class="slot-item-name" placeholder="Item name">
        <div class="slot-soulmeld-area" style="display:none">
          <div class="slot-sm-nameline">
            <input type="text" class="slot-sm-name" placeholder="Soulmeld name">
            <button type="button" class="btn-sm-info" title="Show effect details" aria-label="Show effect details">ⓘ</button>
          </div>
          <div class="slot-sm-options">
            <label class="mi-toggle"><input type="checkbox" class="slot-sm-bound"> Bound</label>
            <label class="mi-toggle"><input type="checkbox" class="slot-sm-split"> Split Chakra</label>
            <label class="mi-toggle"><input type="checkbox" class="slot-sm-double"> Double Chakra</label>
          </div>
          <div class="slot-sm-fields">
            <div class="field field-sm"><label>Extra Capacity</label><input type="number" class="slot-sm-extra-cap" min="0" value="0"></div>
          </div>
          <div class="slot-sm-info" hidden>
            <div class="slot-sm-info-view"></div>
            <div class="slot-sm-edit-fields" hidden>
              <div class="field field-sm"><label>Base Effect</label><textarea class="slot-sm-base" rows="1"></textarea></div>
              <div class="field field-sm"><label>Bind Effect</label><textarea class="slot-sm-bind-effect" rows="1"></textarea></div>
            </div>
            <button type="button" class="btn-sm-edit">✎ Edit effects</button>
          </div>
          <div class="essentia-pips">
            <label>Essentia:</label>
          </div>
          <div class="slot-sm-second" style="display:none">
            <div class="slot-sm-nameline">
              <input type="text" class="slot-sm2-name" placeholder="Second soulmeld">
              <button type="button" class="btn-sm-info" title="Show effect details" aria-label="Show effect details">ⓘ</button>
            </div>
            <div class="slot-sm-options">
              <label class="mi-toggle"><input type="checkbox" class="slot-sm2-bound"> Bound</label>
            </div>
            <div class="slot-sm-fields">
              <div class="field field-sm"><label>Extra Capacity</label><input type="number" class="slot-sm2-extra-cap" min="0" value="0"></div>
            </div>
            <div class="slot-sm-info" hidden>
              <div class="slot-sm-info-view"></div>
              <div class="slot-sm-edit-fields" hidden>
                <div class="field field-sm"><label>Base Effect</label><textarea class="slot-sm2-base" rows="1"></textarea></div>
                <div class="field field-sm"><label>Bind Effect</label><textarea class="slot-sm2-bind-effect" rows="1"></textarea></div>
              </div>
              <button type="button" class="btn-sm-edit">✎ Edit effects</button>
            </div>
            <div class="essentia-pips essentia-pips-2">
              <label>Essentia:</label>
            </div>
          </div>
        </div>
      `;
      grid.appendChild(div);

      // Wire soulmeld toggle
      const smCheck = div.querySelector(".slot-soulmeld-check");
      const smArea = div.querySelector(".slot-soulmeld-area");
      const itemInput = div.querySelector(".slot-item-name");
      smCheck.addEventListener("change", () => {
        smArea.style.display = smCheck.checked ? "" : "none";
        updateSlotItemVisibility(div);
        rebuildEssentiaPips(div);
        recalcSoulmelds();
      });

      // Split Chakra feat toggle — lets a BOUND soulmeld share the slot with a
      // magic item (an unbound soulmeld already shares it; see
      // updateSlotItemVisibility).
      div.querySelector(".slot-sm-split").addEventListener("change", () => {
        updateSlotItemVisibility(div);
        recalcSoulmelds();
      });

      // Wire double chakra (shows second soulmeld)
      div.querySelector(".slot-sm-double").addEventListener("change", () => {
        div.querySelector(".slot-sm-second").style.display = div.querySelector(".slot-sm-double").checked ? "" : "none";
        rebuildEssentiaPips(div, true);
        recalcSoulmelds();
      });

      div.querySelector(".slot-sm-bound").addEventListener("change", () => {
        updateSlotItemVisibility(div);   // binding closes the slot; unbinding reopens it
        recalcSoulmelds();
      });
      div.querySelector(".slot-sm2-bound").addEventListener("change", recalcSoulmelds);
      // The necrocarnate bonus is scoped by the soulmeld's NAME, so naming a
      // meld can move its ceiling. A body slot is never the totem chakra, so
      // the bind checkboxes above don't need the same treatment.
      div.querySelector(".slot-sm-name")?.addEventListener("input",
        () => rebuildEssentiaPips(div));
      div.querySelector(".slot-sm2-name")?.addEventListener("input",
        () => rebuildEssentiaPips(div, true));
      div.querySelector(".slot-sm-extra-cap").addEventListener("input", () => rebuildEssentiaPips(div));
      div.querySelector(".slot-sm2-extra-cap").addEventListener("input", () => rebuildEssentiaPips(div, true));
    });

    // Totem entry
    const totemDiv = document.createElement("div");
    totemDiv.className = "magic-item-slot slot-totem";
    totemDiv.innerHTML = `
      <details>
        <summary>Totem (Totemist only)</summary>
        <div class="slot-sm-nameline">
          <input type="text" class="slot-sm-name" id="totem-sm-name" placeholder="Totem soulmeld">
          <button type="button" class="btn-sm-info" title="Show effect details" aria-label="Show effect details">ⓘ</button>
        </div>
        <div class="slot-sm-options">
          <label class="mi-toggle"><input type="checkbox" id="totem-sm-bound"> Bound</label>
          <label class="mi-toggle"><input type="checkbox" id="totem-sm-double"> Double Chakra</label>
        </div>
        <div class="slot-sm-fields">
          <div class="field field-sm"><label>Extra Capacity</label><input type="number" id="totem-sm-extra-cap" min="0" value="0"><span id="totem-cap-bonus-note" class="sm-cap-note" hidden></span></div>
        </div>
        <div class="slot-sm-info" hidden>
          <div class="slot-sm-info-view"></div>
          <div class="slot-sm-edit-fields" hidden>
            <div class="field field-sm"><label>Base Effect</label><input type="text" id="totem-sm-base"></div>
            <div class="field field-sm"><label>Bind Effect</label><input type="text" id="totem-sm-bind-effect"></div>
          </div>
          <button type="button" class="btn-sm-edit">✎ Edit effects</button>
        </div>
        <div class="essentia-pips" id="totem-essentia-pips">
          <label>Essentia:</label>
        </div>
        <div id="totem-sm-second" style="display:none">
          <div class="slot-sm-nameline">
            <input type="text" id="totem-sm2-name" placeholder="Second soulmeld">
            <button type="button" class="btn-sm-info" title="Show effect details" aria-label="Show effect details">ⓘ</button>
          </div>
          <div class="slot-sm-options">
            <label class="mi-toggle"><input type="checkbox" id="totem-sm2-bound"> Bound</label>
          </div>
          <div class="slot-sm-fields">
            <div class="field field-sm"><label>Extra Capacity</label><input type="number" id="totem-sm2-extra-cap" min="0" value="0"><span id="totem-cap-bonus-note-2" class="sm-cap-note" hidden></span></div>
          </div>
          <div class="slot-sm-info" hidden>
            <div class="slot-sm-info-view"></div>
            <div class="slot-sm-edit-fields" hidden>
              <div class="field field-sm"><label>Base Effect</label><input type="text" id="totem-sm2-base"></div>
              <div class="field field-sm"><label>Bind Effect</label><input type="text" id="totem-sm2-bind-effect"></div>
            </div>
            <button type="button" class="btn-sm-edit">✎ Edit effects</button>
          </div>
          <div class="essentia-pips" id="totem-essentia-pips-2">
            <label>Essentia:</label>
          </div>
        </div>
      </details>
    `;
    grid.appendChild(totemDiv);

    // Wire totem
    const totemBound = totemDiv.querySelector("#totem-sm-bound");
    const totemDouble = totemDiv.querySelector("#totem-sm-double");
    // Ticking Bound can CHANGE THE CEILING (totemist's totem chakra bind), so
    // the pips have to be rebuilt, not just recalculated.
    totemBound?.addEventListener("change", () => {
      rebuildTotemPips(totemDouble?.checked); recalcSoulmelds();
    });
    // Likewise the soulmeld's NAME: the necrocarnate bonus is name-scoped.
    totemDiv.querySelector("#totem-sm-name")?.addEventListener("input", () => {
      rebuildTotemPips(totemDouble?.checked);
    });
    totemDiv.querySelector("#totem-sm2-name")?.addEventListener("input", () => {
      rebuildTotemPips(true);
    });
    totemDouble?.addEventListener("change", () => {
      const second = totemDiv.querySelector("#totem-sm-second");
      if (second) second.style.display = totemDouble.checked ? "" : "none";
      rebuildTotemPips(true);
      recalcSoulmelds();
    });
    totemDiv.querySelector("#totem-sm-extra-cap")?.addEventListener("input", () => rebuildTotemPips(false));
    totemDiv.querySelector("#totem-sm2-extra-cap")?.addEventListener("input", () => rebuildTotemPips(true));
    totemDiv.querySelector("#totem-sm2-bound")?.addEventListener("change", () => {
      rebuildTotemPips(true); recalcSoulmelds();
    });

    // Counter inputs trigger recalc
    ["sm-max-soulmelds", "sm-max-essentia", "sm-max-binds", "sm-base-capacity"].forEach(id => {
      const el = $(`#${id}`);
      if (el) el.addEventListener("input", () => { rebuildAllPips(); recalcSoulmelds(); });
    });

    // A class change can add/remove the Incarnate capacity bonus (S3) — re-derive
    // every soulmeld's capacity + refresh the note. This slot builder runs once,
    // so the listener registers once.
    document.addEventListener("classes-changed", () => {
      syncBaseCapacityFromLevel(); rebuildAllPips(); recalcSoulmelds();
    });
    // Base capacity keys off CHARACTER level, which the player can also
    // type directly — so watch the field itself, not just class changes.
    $("#char-level")?.addEventListener("input", syncBaseCapacityFromLevel);
    syncBaseCapacityFromLevel();
    updateCapacityBonusNote();

    // Soulmeld effect ⓘ panels (S4): the Base/Bind effect fields live inside a
    // collapsible per-soulmeld panel (read-only view by default; ✎ Edit reveals
    // the fields), so long canonical prose no longer towers over the layout.
    // One delegated handler covers every body slot + the totem (all under grid).
    grid.addEventListener("click", (ev) => {
      const infoBtn = ev.target.closest(".btn-sm-info");
      if (infoBtn) {
        const panel = smInfoPanelFor(infoBtn);
        if (panel) {
          const show = panel.hidden;
          panel.hidden = !show;
          if (show) renderSmInfoView(panel);
        }
        return;
      }
      const editBtn = ev.target.closest(".btn-sm-edit");
      if (editBtn) {
        const panel = editBtn.closest(".slot-sm-info");
        const fields = panel?.querySelector(".slot-sm-edit-fields");
        if (!fields) return;
        const startEditing = fields.hidden;
        fields.hidden = !startEditing;
        editBtn.textContent = startEditing ? "✓ Done" : "✎ Edit effects";
        if (!startEditing) renderSmInfoView(panel);   // closing edit → refresh view
      }
    });

    // Auto-fill (or live manual edit) of a soulmeld's Base/Bind fields
    // refreshes an already-open ⓘ view. Without this, picking a soulmeld
    // while its info panel is open leaves the panel showing "No effect
    // details yet" until you close + reopen it — reported on the totem
    // (rmse7an9s), but the same shared panel backs every body slot, so the
    // fix is delegated across the whole grid rather than totem-specific.
    grid.addEventListener("input", (ev) => {
      const editFields = ev.target.closest(".slot-sm-edit-fields");
      if (!editFields) return;
      const panel = editFields.closest(".slot-sm-info");
      if (panel && !panel.hidden) renderSmInfoView(panel);
    });
  }

  // Find the .slot-sm-info panel owned by a given ⓘ button. Second-soulmeld
  // blocks are checked first (more specific) so a double-chakra slot's two
  // buttons resolve to their own panels; `:scope > .slot-sm-info` keeps a
  // primary button from grabbing the nested second panel.
  function smInfoPanelFor(btn) {
    const block = btn.closest(".slot-sm-second") || btn.closest("#totem-sm-second")
      || btn.closest(".slot-soulmeld-area") || btn.closest("details");
    return block ? block.querySelector(":scope > .slot-sm-info") : null;
  }

  // Render the read-only Base/Bind view from the panel's own effect fields
  // (textarea for body slots, text input for the totem — grab whichever).
  function renderSmInfoView(panel) {
    const view = panel.querySelector(".slot-sm-info-view");
    if (!view) return;
    const fields = panel.querySelectorAll(
      ".slot-sm-edit-fields textarea, .slot-sm-edit-fields input[type='text']");
    const baseVal = (fields[0]?.value || "").trim();
    const bindVal = (fields[1]?.value || "").trim();
    const rows = [];
    if (baseVal) rows.push(`<div class="sm-info-row"><span class="sm-info-label">Base:</span> ${escapeHtml(baseVal)}</div>`);
    if (bindVal) rows.push(`<div class="sm-info-row"><span class="sm-info-label">Bind:</span> ${escapeHtml(bindVal)}</div>`);
    view.innerHTML = rows.length ? rows.join("")
      : `<div class="sm-info-empty">No effect details yet — pick a soulmeld or use Edit.</div>`;
  }

  // ============================================================
  // Essentia pip management
  // ============================================================
  // Recognized capacity from class features (Incarnate's Expanded Soulmeld
  // Capacity: +1 at 3rd, +2 at 15th). Added on top of the manually-entered
  // Base Capacity for every soulmeld. See ClassPicker.getActiveSoulmeldCapacityBonus.
  function classCapacityBonus() {
    return (typeof ClassPicker !== "undefined" &&
            typeof ClassPicker.getActiveSoulmeldCapacityBonus === "function")
      ? ClassPicker.getActiveSoulmeldCapacityBonus() : 0;
  }

  // Base essentia capacity is a pure function of CHARACTER LEVEL — MoI
  // Table 2-1 (1st-5th: 1, 6th-11th: 2, 12th-17th: 3, 18th-20th: 4) plus
  // the Epic Essentia Capacity table (21st-30th: 4, then +1 per 10 levels).
  // It is NOT a meldshaper-class thing: anyone with an incarnum feat has
  // it, which is why it lives off char level rather than the class table.
  //
  // Table 2-1 is read from the DB (report rmsffyuw5) so the sheet tracks the
  // canonical table rather than a hardcoded copy — it lives on the "Chapter 2
  // …Essentia Pool" rule entry as a structured `tables` block. The epic ramp
  // (21+) isn't in that entry, so it stays a formula, and the whole RAW table
  // is kept inline as a fallback for when the DB blob hasn't loaded.
  let _essentiaBands = null;    // null = not yet attempted; [] = tried, use fallback
  function essentiaCapacityBands() {
    if (_essentiaBands) return _essentiaBands;
    if (typeof DB === "undefined" || !DB.isLoaded || !DB.isLoaded()) return null;
    _essentiaBands = [];
    try {
      const row = DB.queryOne(
        "SELECT json_extract(data,'$.tables') AS t FROM entry "
        + "WHERE type='rule' AND source='Magic of Incarnum' "
        + "AND json_extract(data,'$.tables') LIKE '%Essentia Capacity%' LIMIT 1");
      const tables = row && row.t ? JSON.parse(row.t) : [];
      const tbl = (tables || []).find((t) => /essentia capacity/i.test(t.caption || ""));
      for (const r of (tbl && tbl.rows) || []) {
        const nums = String(r[0]).match(/\d+/g);     // "1st–5th" -> ["1","5"]
        const cap = parseInt(r[1], 10);
        if (!nums || !Number.isFinite(cap)) continue;
        const min = parseInt(nums[0], 10);
        const max = nums[1] != null ? parseInt(nums[1], 10) : min;
        _essentiaBands.push({ min, max, cap });
      }
    } catch (e) { /* leave [] → fall through to the RAW inline table */ }
    return _essentiaBands;
  }

  function baseCapacityForLevel(level) {
    if (!Number.isFinite(level) || level < 1) return null;
    const bands = essentiaCapacityBands();
    if (bands && bands.length) {
      for (const b of bands) if (level >= b.min && level <= b.max) return b.cap;
      // Above the table's top band (20th) → epic ramp, anchored on the epic
      // rules' 21st-level start and the table's own top capacity.
      const top = bands[bands.length - 1];
      if (level > top.max) return top.cap + Math.floor((level - 21) / 10);
    }
    // DB blob not loaded → RAW MoI Table 2-1 + epic, inline.
    if (level <= 5) return 1;
    if (level <= 11) return 2;
    if (level <= 17) return 3;
    if (level <= 30) return 4;          // 18-20 (MoI) runs straight into 21-30 (epic)
    return 4 + Math.floor((level - 21) / 10);
  }

  // Stamp #sm-base-capacity as auto-filled-from-level + wire the clear-on-user-
  // edit listener. Shared by the level sync and by loadData, which re-stamps
  // the marker after a save/load — it isn't part of _fromClassMarkers (that's
  // id + data-from-class only; this field uses data-from-level), so without a
  // re-stamp a saved non-zero capacity froze on the next level-up.
  function markBaseCapFromLevel(el) {
    if (!el) return;
    el.dataset.fromLevel = "1";
    if (!el.dataset.fromLevelWired) {
      el.dataset.fromLevelWired = "1";
      el.addEventListener("input", (ev) => {
        if (ev.isTrusted) delete el.dataset.fromLevel;
      });
    }
  }

  // Fill #sm-base-capacity from character level. Same auto-fill contract as
  // the class-picker's counters: write while the field is untouched (blank,
  // "0", or still carrying our marker) so it tracks level-ups, and stand
  // down permanently once the player types their own value.
  function syncBaseCapacityFromLevel() {
    const el = $("#sm-base-capacity");
    if (!el) return;
    const cap = baseCapacityForLevel(parseInt($("#char-level")?.value, 10));
    if (cap == null) return;
    const cur = (el.value || "").trim();
    const stillAuto = el.dataset.fromLevel === "1";
    if (cur !== "" && cur !== "0" && !stillAuto) return;
    if (cur === String(cap) && stillAuto) return;   // no-op: avoid event churn
    el.value = String(cap);
    markBaseCapFromLevel(el);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // Per-soulmeld base capacity = the manual Base Capacity field + any recognized
  // class-feature bonus. The single source of truth for all three capacity reads
  // (slot primary, slot second, totem).
  function effectiveBaseCapacity() {
    return (parseInt($("#sm-base-capacity")?.value) || 0) + classCapacityBonus();
  }

  // Capacity bonuses that belong to ONE soulmeld rather than to the character.
  // effectiveBaseCapacity is the ceiling for every meld you shape; these two
  // raise it for a particular one, so they are resolved per slot:
  //
  //   Totemist      +1 (+2 at 15th) to a soulmeld BOUND to the totem chakra
  //   Necrocarnate  +1 to each necrocarnum meld shaped (9th), and the book
  //                 says it stacks with the incarnate bonus
  //
  // Passed the values rather than the slot element because the totem's two
  // soulmelds live in ids, not classes, and a caller that had to know which
  // shape it held would be the thing that rots.
  function slotCapacityBonus(soulmeldName, totemBound) {
    if (typeof ClassPicker === "undefined") return 0;
    let bonus = 0;
    if (totemBound && typeof ClassPicker.getTotemChakraCapacityBonus === "function") {
      bonus += ClassPicker.getTotemChakraCapacityBonus();
    }
    if (typeof ClassPicker.getNecrocarnumCapacityBonus === "function"
        && /necrocarnum/i.test(String(soulmeldName || ""))) {
      bonus += ClassPicker.getNecrocarnumCapacityBonus();
    }
    return bonus;
  }

  function getCapacity(slotDiv) {
    const extra = parseInt(slotDiv.querySelector(".slot-sm-extra-cap")?.value) || 0;
    // A body slot is never the totem chakra, so only the name-scoped half can
    // apply here.
    const name = slotDiv.querySelector(".slot-sm-name")?.value;
    return effectiveBaseCapacity() + extra + slotCapacityBonus(name, false);
  }

  function rebuildEssentiaPips(slotDiv, alsoSecond) {
    const cap = getCapacity(slotDiv);
    const pipsContainer = slotDiv.querySelector(".essentia-pips:not(.essentia-pips-2)");
    buildPipButtons(pipsContainer, cap);
    if (alsoSecond || slotDiv.querySelector(".slot-sm-double")?.checked) {
      const base = effectiveBaseCapacity();
      const extra2 = parseInt(slotDiv.querySelector(".slot-sm2-extra-cap")?.value) || 0;
      const name2 = slotDiv.querySelector(".slot-sm2-name")?.value;
      const pips2 = slotDiv.querySelector(".essentia-pips-2");
      if (pips2) buildPipButtons(pips2, base + extra2 + slotCapacityBonus(name2, false));
    }
    recalcSoulmelds();
  }

  function rebuildTotemPips(alsoSecond) {
    const base = effectiveBaseCapacity();
    const extra = parseInt($("#totem-sm-extra-cap")?.value) || 0;
    // The totemist bonus rides the BIND, not the slot: an unbound soulmeld
    // parked in the totem slot gets the ordinary ceiling.
    const bonus = slotCapacityBonus($("#totem-sm-name")?.value,
                                    !!$("#totem-sm-bound")?.checked);
    const pips = $("#totem-essentia-pips");
    if (pips) buildPipButtons(pips, base + extra + bonus);
    updateTotemCapacityNote();
    if (alsoSecond) {
      const extra2 = parseInt($("#totem-sm2-extra-cap")?.value) || 0;
      const bonus2 = slotCapacityBonus($("#totem-sm2-name")?.value,
                                       !!$("#totem-sm2-bound")?.checked);
      const pips2 = $("#totem-essentia-pips-2");
      if (pips2) buildPipButtons(pips2, base + extra2 + bonus2);
    }
    recalcSoulmelds();
  }

  function rebuildAllPips() {
    updateCapacityBonusNote();
    $$(".magic-item-slot[data-slot-id]").forEach(slot => {
      if (slot.querySelector(".slot-soulmeld-check")?.checked) {
        rebuildEssentiaPips(slot);
      }
    });
    // Totem
    if ($("#totem-sm-name")?.value) rebuildTotemPips($("#totem-sm-double")?.checked);
  }

  // Surface the recognized class-feature capacity bonus next to Base Capacity so
  // the player can see the sheet is already counting it (and doesn't double-add
  // it via the manual field).
  function updateCapacityBonusNote() {
    const note = $("#sm-cap-bonus-note");
    if (!note) return;
    const bonus = classCapacityBonus();
    if (bonus > 0) {
      note.textContent = `+${bonus} Incarnate`;
      note.title = "Incarnate: Expanded Soulmeld Capacity (+1 at 3rd, +2 at 15th) — " +
        "added to every soulmeld's capacity automatically.";
      note.hidden = false;
    } else {
      note.textContent = "";
      note.hidden = true;
    }
  }

  // Same job as updateCapacityBonusNote, for the bonus that only the totem
  // slot can earn. Worth showing rather than silently handing out a pip: a
  // capacity that changes when you tick Bound looks like a bug unless the
  // sheet says which class feature did it.
  // Both totem soulmelds get the note: with Double Chakra on the totem, the
  // second one earns the same bonus once it is BOUND (MoI: two soulmelds "can
  // occupy (and be bound to) that chakra"), and it used to earn it silently
  // (report rmtllhmrf-d5ri).
  function updateTotemCapacityNote() {
    renderTotemNote($("#totem-cap-bonus-note"), "#totem-sm-name", "#totem-sm-bound");
    renderTotemNote($("#totem-cap-bonus-note-2"), "#totem-sm2-name", "#totem-sm2-bound",
      !$("#totem-sm-double")?.checked);
  }
  function renderTotemNote(note, nameSel, boundSel, suppress) {
    if (!note) return;
    const parts = [];
    const totem = (!suppress && typeof ClassPicker !== "undefined"
      && typeof ClassPicker.getTotemChakraCapacityBonus === "function"
      && $(boundSel)?.checked)
      ? ClassPicker.getTotemChakraCapacityBonus() : 0;
    if (totem > 0) parts.push(`+${totem} totem chakra`);
    if (!suppress && /necrocarnum/i.test(String($(nameSel)?.value || ""))
        && typeof ClassPicker !== "undefined"
        && typeof ClassPicker.getNecrocarnumCapacityBonus === "function") {
      const necro = ClassPicker.getNecrocarnumCapacityBonus();
      if (necro > 0) parts.push(`+${necro} necrocarnum`);
    }
    if (parts.length) {
      note.textContent = parts.join(", ");
      note.title = "Totemist: a soulmeld bound to your totem chakra has +1 "
        + "essentia capacity (+2 at 15th). Necrocarnate 9th: +1 to each "
        + "necrocarnum meld. Counted automatically — don't re-add it here.";
      note.hidden = false;
    } else {
      note.textContent = "";
      note.hidden = true;
    }
  }

  function buildPipButtons(container, maxPips) {
    // Preserve current filled count
    const currentFilled = container.querySelectorAll(".essentia-pip.filled").length;
    const label = container.querySelector("label");
    container.innerHTML = "";
    if (label) container.appendChild(label);
    else { const l = document.createElement("label"); l.textContent = "Essentia:"; container.appendChild(l); }
    for (let i = 1; i <= Math.max(maxPips, 0); i++) {
      const btn = document.createElement("button");
      btn.className = "essentia-pip" + (i <= currentFilled ? " filled" : "");
      btn.dataset.pip = i;
      btn.addEventListener("click", () => toggleSlotPip(btn));
      container.appendChild(btn);
    }
  }

  function fillPips(container, count) {
    if (!container) return;
    container.querySelectorAll(".essentia-pip").forEach((p, i) => {
      p.classList.toggle("filled", i < count);
    });
  }

  function toggleSlotPip(btn) {
    const pip = parseInt(btn.dataset.pip);
    const pips = btn.parentElement.querySelectorAll(".essentia-pip");
    const currentlyFilled = btn.classList.contains("filled");
    pips.forEach(p => {
      const pVal = parseInt(p.dataset.pip);
      if (currentlyFilled) { if (pVal >= pip) p.classList.remove("filled"); }
      else { if (pVal <= pip) p.classList.add("filled"); }
    });
    recalcSoulmelds();
  }

  // Reset a body-slot's soulmeld sub-fields to their empty defaults. loadData
  // calls this for EVERY slot before repopulating, because a soulmeld is only
  // serialized when its checkbox is on (collectData gates on it) — so loading a
  // character with no soulmeld in a slot would otherwise leave the PREVIOUS
  // character's soulmeld sitting in that slot (the S2 cross-save bleed). Clears
  // both the primary and the double-chakra second soulmeld, and empties the
  // pips (buildPipButtons preserves filled count, so rebuild-then-fill(0)).
  function clearSlotSoulmeld(slotDiv) {
    if (!slotDiv) return;
    const setVal = (sel, v) => { const el = slotDiv.querySelector(sel); if (el) el.value = v; };
    const setChk = (sel) => { const el = slotDiv.querySelector(sel); if (el) el.checked = false; };
    setChk(".slot-soulmeld-check");
    const area = slotDiv.querySelector(".slot-soulmeld-area");
    if (area) area.style.display = "none";
    setVal(".slot-sm-name", ""); setChk(".slot-sm-bound"); setChk(".slot-sm-split");
    setChk(".slot-sm-double"); setVal(".slot-sm-base", ""); setVal(".slot-sm-bind-effect", "");
    setVal(".slot-sm-extra-cap", "0");
    setVal(".slot-sm2-name", ""); setChk(".slot-sm2-bound"); setVal(".slot-sm2-base", "");
    setVal(".slot-sm2-bind-effect", ""); setVal(".slot-sm2-extra-cap", "0");
    const second = slotDiv.querySelector(".slot-sm-second");
    if (second) second.style.display = "none";
    // Soulmeld off => the plain magic-item input for this slot is shown again.
    const itemInput = slotDiv.querySelector(".slot-item-name");
    if (itemInput) itemInput.style.display = "";
    rebuildEssentiaPips(slotDiv, true);
    fillPips(slotDiv.querySelector(".essentia-pips:not(.essentia-pips-2)"), 0);
    fillPips(slotDiv.querySelector(".essentia-pips-2"), 0);
    resetSmInfoPanels(slotDiv);
  }

  // Collapse + de-edit every soulmeld ⓘ panel in a container and clear its
  // rendered view, so a reused slot (load-over-load) never shows a stale-open
  // panel from the previous character.
  function resetSmInfoPanels(container) {
    if (!container) return;
    container.querySelectorAll(".slot-sm-info").forEach(panel => {
      panel.hidden = true;
      const fields = panel.querySelector(".slot-sm-edit-fields");
      if (fields) fields.hidden = true;
      const editBtn = panel.querySelector(".btn-sm-edit");
      if (editBtn) editBtn.textContent = "✎ Edit effects";
      const view = panel.querySelector(".slot-sm-info-view");
      if (view) view.innerHTML = "";
    });
  }

  // Totem equivalent of clearSlotSoulmeld — same S2 bleed applies (data.totem is
  // only present when a totem soulmeld is set).
  function clearTotem() {
    const setVal = (id, v) => { const el = $(`#${id}`); if (el) el.value = v; };
    const setChk = (id) => { const el = $(`#${id}`); if (el) el.checked = false; };
    setVal("totem-sm-name", ""); setChk("totem-sm-bound"); setChk("totem-sm-double");
    setVal("totem-sm-base", ""); setVal("totem-sm-bind-effect", ""); setVal("totem-sm-extra-cap", "0");
    setVal("totem-sm2-name", ""); setChk("totem-sm2-bound"); setVal("totem-sm2-base", "");
    setVal("totem-sm2-bind-effect", ""); setVal("totem-sm2-extra-cap", "0");
    const second = $("#totem-sm-second"); if (second) second.style.display = "none";
    const details = $(".slot-totem details"); if (details) details.open = false;
    rebuildTotemPips(true);
    fillPips($("#totem-essentia-pips"), 0);
    fillPips($("#totem-essentia-pips-2"), 0);
    resetSmInfoPanels($(".slot-totem"));
  }

  // ============================================================
  // Soulmeld counter recalculation
  // ============================================================
  // Show/hide a body-slot's magic-item input per the MoI chakra-bind rule.
  // An UNBOUND soulmeld never closes its body slot — a magic item can share
  // the slot freely (no feat needed). A BOUND soulmeld closes the slot (item
  // unavailable) UNLESS the character has the Split Chakra feat for that
  // chakra (the `.slot-sm-split` toggle), which lets a bound soulmeld and a
  // magic item coexist. So the item input is hidden only when a soulmeld is
  // present AND bound AND Split Chakra is off. (Previously this gated on
  // Split Chakra alone, wrongly hiding the item for unbound soulmelds.)
  function updateSlotItemVisibility(slotDiv) {
    if (!slotDiv) return;
    const itemInput = slotDiv.querySelector(".slot-item-name");
    if (!itemInput) return;
    const smOn  = slotDiv.querySelector(".slot-soulmeld-check")?.checked;
    const bound = slotDiv.querySelector(".slot-sm-bound")?.checked;
    const split = slotDiv.querySelector(".slot-sm-split")?.checked;
    itemInput.style.display = (smOn && bound && !split) ? "none" : "";
  }

  function recalcSoulmelds() {
    let shaped = 0, essentia = 0, binds = 0;
    // Chakra access (lead 5, warn never gate): ClassPicker.openChakras is null when
    // nothing in the build opens a chakra, and then nothing warns.
    const open = (typeof ClassPicker !== "undefined" && ClassPicker.openChakras)
      ? ClassPicker.openChakras() : null;
    const markBound = (cb, slotId) => {
      if (!cb) return;
      const wrap = cb.closest("label") || cb;
      const closed = cb.checked && chakraClosed(slotId, open);
      wrap.classList.toggle("sm-chakra-closed", closed);
      wrap.title = closed
        ? `No class or feat in this build opens the ${slotChakras(slotId).join(" / ")} ` +
          `chakra yet (each class's Special column lists the chakras it opens).`
        : "";
    };

    $$(".magic-item-slot[data-slot-id]").forEach(slot => {
      markBound(slot.querySelector(".slot-sm-bound"), slot.dataset.slotId);
      markBound(slot.querySelector(".slot-sm2-bound"), slot.dataset.slotId);
      if (!slot.querySelector(".slot-soulmeld-check")?.checked) return;
      shaped++;
      binds += slot.querySelector(".slot-sm-bound")?.checked ? 1 : 0;
      essentia += slot.querySelectorAll(".essentia-pips:not(.essentia-pips-2) .essentia-pip.filled").length;
      if (slot.querySelector(".slot-sm-double")?.checked && slot.querySelector(".slot-sm2-name")?.value) {
        shaped++;
        binds += slot.querySelector(".slot-sm2-bound")?.checked ? 1 : 0;
        essentia += slot.querySelectorAll(".essentia-pips-2 .essentia-pip.filled").length;
      }
    });

    markBound($("#totem-sm-bound"), "totem");
    markBound($("#totem-sm2-bound"), "totem");
    // Totem
    if ($("#totem-sm-name")?.value) {
      shaped++;
      binds += $("#totem-sm-bound")?.checked ? 1 : 0;
      essentia += $$("#totem-essentia-pips .essentia-pip.filled").length;
      if ($("#totem-sm-double")?.checked && $("#totem-sm2-name")?.value) {
        shaped++;
        binds += $("#totem-sm2-bound")?.checked ? 1 : 0;
        essentia += $$("#totem-essentia-pips-2 .essentia-pip.filled").length;
      }
    }

    const maxSm = parseInt($("#sm-max-soulmelds")?.value) || 0;
    const maxEss = parseInt($("#sm-max-essentia")?.value) || 0;
    const maxBinds = parseInt($("#sm-max-binds")?.value) || 0;

    // The Constitution cap (magic_of_incarnum_oef.txt L1858-1864): "Your maximum
    // number of simultaneously shaped soulmelds is equal to your Constitution
    // score -10, or the number indicated in your class table, whichever is less."
    // On the TOTAL across classes (the incarnate 6 / totemist 6 example, L1837-1841,
    // needs "at least an 18 Constitution" for 4 + 4). The field keeps the class and
    // feat count; the cap binds the Shaped check and is named in a note.
    const effSm = soulmeldLimit(maxSm, soulmeldCapCon);
    const capNote = $("#sm-con-cap-note");
    if (capNote) {
      const binds = maxSm > 0 && effSm < maxSm;
      capNote.hidden = !binds;
      capNote.textContent = binds ? `Con cap ${effSm}` : "";
      capNote.title = binds
        ? `Constitution ${soulmeldCapCon} − 10 = ${effSm}, less than ${maxSm} ` +
          `(magic_of_incarnum_oef.txt L1858-1864). Persistent Con only: Buff Stack ` +
          `and Temp do not count (Ryan, 2026-12-08).`
        : "";
    }
    setCounterDisplay("sm-count-shaped", shaped, effSm);
    if (maxSm > 0 && effSm === 0) $("#sm-count-shaped")?.classList.toggle("counter-over", shaped > 0);
    setCounterDisplay("sm-count-essentia", essentia, maxEss);
    setCounterDisplay("sm-count-binds", binds, maxBinds);
  }

  // A body slot's chakras: soulmeld-effects' chakrasForSlot (itself read from
  // soulmeld-picker's SLOT_TO_CHAKRAS, never copied; the head slot is crown OR brow).
  // Closed when the build opens chakras (open non-null) and none of the slot's is
  // among them.
  function slotChakras(slotId) {
    if (typeof SoulmeldEffects !== "undefined" && SoulmeldEffects.chakrasForSlot) {
      return SoulmeldEffects.chakrasForSlot(slotId);
    }
    return [];
  }
  function chakraClosed(slotId, open) {
    if (!open) return false;
    const cs = slotChakras(slotId).map(c => String(c).toLowerCase());
    return cs.length > 0 && !cs.some(c => open.has(c));
  }

  // The soulmeld limit: min(the class / feat count, Constitution - 10), never
  // below 0. A null Con (no score, or not yet computed) leaves the count alone.
  let soulmeldCapCon = null;
  function soulmeldLimit(count, con) {
    if (con == null || !Number.isFinite(Number(con))) return count;
    return Math.max(0, Math.min(count, Number(con) - 10));
  }
  // Called by app.js recalcAll on every recalc, so the cap AND the chakra-access
  // warnings follow a Con edit, an item, a level-up or a feat with no soulmeld edit.
  function setSoulmeldCapCon(con) {
    soulmeldCapCon = con;
    recalcSoulmelds();
  }

  function setCounterDisplay(id, current, max) {
    const el = $(`#${id}`);
    if (!el) return;
    el.textContent = current;
    el.classList.toggle("counter-over", max > 0 && current > max);
  }

  // ============================================================
  // Weight recalculation
  // ============================================================
  // Every extradimensional container the character is carrying, as
  // {name, limit, volume, …, contents} — see containers.js. Containers are
  // looked for in BOTH lists: a bag of holding is slotless, so it lands in
  // Possessions for one player and in the Magic Items grid for the next.
  // ⚠ Containers are deduped by the NAME AS WRITTEN, not by what kind of
  // container it is (report rmtd59njx).
  //
  // Two rows both called "Bag of Holding" are one container here, because
  // nothing downstream could tell which of them a stowed row means: the
  // Location field is free text, so "Bag of Holding" matches both equally and
  // the contents would be attributed arbitrarily. Collapsing them keeps the
  // carried-weight total CORRECT (identical either way — a stowed row weighs
  // nothing to the character regardless of which bag it is in) while making
  // the per-container capacity readout honest about what it can and cannot
  // distinguish.
  //
  // The fix for a player carrying two is therefore to NAME them differently
  // ("Bag of Holding (spares)"), which the disambiguation note below tells
  // them. Auto-numbering them here would be worse: it invents a distinction
  // the Location text cannot address, so rows would scatter between bags by
  // whichever happened to be first.
  // ONE ENTRY PER PHYSICAL CONTAINER. Two "Bag of Holding (Type I)" rows are
  // two bags, and they used to be collapsed into one — which pooled their
  // contents against a single capacity and reported a rupture that was not
  // happening. They are kept separate now and the stowed rows are PACKED
  // across them (see packAmbiguousGroups).
  //
  // `instance` numbers the same-named ones so the readout can tell them apart;
  // `groupKey` is what makes them a group for packing.
  function findContainers() {
    if (typeof Containers === "undefined") return [];
    const out = [];
    const seen = new Map();
    const consider = (name) => {
      const d = Containers.describe(name);
      if (!d) return;
      const key = Containers.norm(d.name);
      const n = (seen.get(key) || 0) + 1;
      seen.set(key, n);
      out.push(Object.assign(
        { contents: 0, items: [], instance: n, groupKey: key, overflow: [] }, d));
    };
    $$("#gear-body tr.gear-row").forEach((row) =>
      consider(row.querySelector(".gear-name")?.value));
    $$("#magic-items-container .magic-item-entry").forEach((entry) =>
      consider(entry.querySelector(".mi-name")?.value));
    // How many share each name — the renderer uses it to decide whether to
    // number them at all.
    for (const c of out) c.siblings = seen.get(c.groupKey) || 1;
    return out;
  }

  // Place the rows whose Location cannot pick between identical containers.
  // The packing itself lives in containers.js (Containers.pack) — it is pure
  // container semantics over plain objects, which is also what makes it
  // unit-testable outside a browser.
  function packAmbiguousGroups(pending) {
    for (const [, group] of pending) Containers.pack(group.bags, group.items);
  }

  // THE carried-weight calculation. One implementation, because there used to
  // be two: character.js summed the same rows again to pick the load category,
  // and the two copies had already disagreed twice — once over coin weight
  // (the display counted it, encumbrance did not) and once over magic-item
  // weight (neither did). Both were found as bugs and patched in parallel,
  // which is the tell. Containers would have made it three: the display would
  // have stopped counting a stowed chain shirt while the load category kept
  // counting it, and nothing would have said so.
  //
  // Returns { total, containers } — the containers carry what was excluded, so
  // the caller can show its work.
  function carriedWeight() {
    let totalWeight = 0;
    // A row stowed in an extradimensional container does not weigh anything
    // to the character — "regardless of what is put into the bag, it weighs a
    // fixed amount" — so its weight goes to the container's load instead of
    // the carried total. The container's own row still counts, which is the
    // whole point of the item.
    const containers = findContainers();
    // Coins stored in each container (container-coins.js) weigh against it,
    // not against the character — first, so a bag's coins are counted before
    // any ambiguous rows are packed around them. A row whose container is gone
    // keeps its coins and they count as carried (below).
    const CC = (typeof ContainerCoins !== "undefined") ? ContainerCoins : null;
    if (CC) {
      CC.reconcile(containers);
      for (const c of containers) {
        const w = CC.storedWeight(c);
        if (w > 0) { c.contents += w; c.items.push("coins"); }
      }
    }
    // Rows whose Location cannot pick between identical containers. Collected
    // during the row pass and packed after it — see packAmbiguousGroups.
    const pending = new Map();
    $$("#gear-body tr.gear-row").forEach((row) => {
      const w = parseFloat(row.querySelector(".gear-weight")?.value) || 0;
      const loc = row.querySelector(".gear-location")?.value || "";
      const name = row.querySelector(".gear-name")?.value || "";
      // CLOSEST match, not the first one that matches (report rmtd59njx).
      //
      // A Location of "Bag of Holding Type IV" matches only that bag now that
      // matching is token-wise, but a bare "bag of holding" still matches every
      // typed bag the character owns — and `find` silently returned whichever
      // was earlier in the DOM. Ranking by distance puts an exact name on its
      // own bag; anything still tied afterwards is genuinely undecidable from
      // the text and gets PACKED across the tied bags instead of guessed.
      const candidates = containers
        .filter((c) => Containers.matchDistance(loc, c.name) !== Infinity
          // A container cannot be inside itself; that would zero its own weight.
          && !Containers.sameContainer(name, c.name))
        .map((c) => ({ c, d: Containers.matchDistance(loc, c.name) }))
        .sort((x, y) => x.d - y.d);
      const tied = candidates.filter((x) => x.d === candidates[0]?.d).map((x) => x.c);
      if (tied.length > 1) {
        // Deferred: the row is inside ONE of these, and which one is a choice
        // rather than a fact. Held back so every such row can be placed
        // together once they are all known — packing greedily in row order
        // fills the first bag and reports a false overflow.
        const key = tied.map((c) => c.groupKey + "#" + c.instance).join("|");
        if (!pending.has(key)) pending.set(key, { bags: tied, items: [] });
        pending.get(key).items.push({ name: name || "(unnamed)", w });
        row.classList.add("gear-stowed");
        return;
      }
      const holder = tied.length ? tied[0] : null;
      if (holder) {
        holder.contents += w;
        holder.items.push(name || "(unnamed)");
        row.classList.add("gear-stowed");
        return;
      }
      row.classList.remove("gear-stowed");
      totalWeight += w;
    });
    // Place the undecidable rows now that all of them are known.
    packAmbiguousGroups(pending);
    totalWeight += parseFloat($("#armor-weight").value) || 0;
    totalWeight += parseFloat($("#shield-weight").value) || 0;
    // Magic items: every .magic-item-entry has its own weight input.
    // Pre-2026-05-18, only #gear-body + armor + shield contributed —
    // a +5 plate cloak (5 lb) and other magic items were silently
    // dropped from encumbrance.
    $$("#magic-items-container .magic-item-entry").forEach((entry) => {
      totalWeight += parseFloat(entry.querySelector(".mi-weight")?.value) || 0;
    });
    // Item Familiars: the bonded item is still a physical object that
    // the character has to carry. Aggregates across all item-familiar
    // panels, filtered by carried + not-lost status (a lost item
    // familiar weighs 0 against the master since it's not on them).
    if (typeof ItemFamiliar !== "undefined" && ItemFamiliar.getTotalWeight) {
      totalWeight += ItemFamiliar.getTotalWeight();
    }
    // Coin weight: per PHB, 50 coins of any type weigh 1 lb.
    const coinCount = ["money-cp", "money-sp", "money-gp", "money-pp"]
      .reduce((sum, id) => sum + (parseInt($(`#${id}`)?.value) || 0), 0);
    totalWeight += coinCount / 50;
    // Stored coins whose container is no longer carried are somewhere on you.
    if (CC) totalWeight += CC.orphanWeight();
    return { total: totalWeight, containers };
  }

  // Compute AND display. Returns what it computed, so character.js's recalc
  // can drive the load category off the same call instead of a second one —
  // which is also what keeps the container readout from going stale after a
  // structural change (addGearRow + recalcAll fires no input event, so a
  // display that only refreshed on `input` showed the previous contents).
  function recalcWeight() {
    const result = carriedWeight();
    $("#total-weight").textContent = result.total.toFixed(1);
    renderContainers(result.containers);
    syncContainerDatalist(result.containers);
    return result;
  }

  // One line per container under the Possessions table. It exists because the
  // alternative is a Total Weight that quietly ignores half the inventory: a
  // player who cannot see WHAT stopped counting has no way to tell the
  // feature from a bug.
  function renderContainers(containers) {
    const host = $("#container-summary");
    if (!host) return;
    if (!containers.length) {
      host.innerHTML = "";
      host.style.display = "none";
      return;
    }
    host.innerHTML = containers.map((c) => {
      const over = c.limit != null && c.contents > c.limit;
      const load = c.limit != null
        ? `${c.contents.toFixed(1)} / ${c.limit} lb.`
        : `${c.contents.toFixed(1)} lb. (no weight limit)`;
      const warn = over
        ? ` <b class="container-over">OVER by ${(c.contents - c.limit).toFixed(1)} lb.` +
          (c.rupture ? " — an overloaded bag of holding ruptures and its contents are lost" : "") +
          `</b>`
        : "";
      const assumed = c.assumedType
        ? ` <span class="container-note">(no type given — read as ${escapeHtml(c.typeName)}; ` +
          `write e.g. "Bag of Holding (Type III)")</span>`
        : "";
      const vol = c.volume
        ? ` <span class="container-note">· volume limit ${escapeHtml(c.volume)}, ` +
          `not tracked</span>`
        : "";
      // Carrying more than one container by the SAME name. Their loads are
      // pooled against a single capacity, which will read as over-full sooner
      // than the real bags are — say so rather than let the number quietly
      // mean something other than it appears to (report rmtd59njx).
      const dupes = (c.siblings || 1) > 1
        ? ` <span class="container-note">· one of ${c.siblings} you carry under ` +
          `this name; contents are distributed between them to fit</span>`
        : "";
      // Items that fit in NO bag of the group. Named, because "over by 12 lb."
      // does not tell a player which thing to take out.
      const ambig = (c.overflow && c.overflow.length)
        ? ` <b class="container-over">· won't fit in any of them: ` +
          `${escapeHtml(c.overflow.join(", "))}</b>`
        : "";
      const items = c.items.length
        ? ` <span class="container-note">· holding ${c.items.length} ` +
          `item${c.items.length === 1 ? "" : "s"}</span>`
        : ` <span class="container-note">· empty — put its name in a row's ` +
          `Location to stow it</span>`;
      return `<div class="container-line${over ? " container-line-over" : ""}">` +
        `<b>${escapeHtml(c.name)}${(c.siblings || 1) > 1 ? " #" + c.instance : ""}</b>: ` +
        `${load}${warn}${assumed}${items}${vol}${dupes}${ambig}</div>`;
    }).join("");
    host.style.display = "";
  }

  // Offer the character's own containers as completions in every Location
  // box, so stowing something is discoverable without knowing the convention.
  function syncContainerDatalist(containers) {
    let dl = document.getElementById("container-options");
    if (!dl) {
      dl = document.createElement("datalist");
      dl.id = "container-options";
      document.body.appendChild(dl);
    }
    // Deduped: identical containers are separate bags for PACKING, but
    // offering the same name twice in a completion list is just noise, and
    // picking either one means the same thing to the matcher anyway.
    const uniq = [];
    const seenName = new Set();
    for (const c of containers) {
      const k = Containers.norm(c.name);
      if (seenName.has(k)) continue;
      seenName.add(k);
      uniq.push(c);
    }
    const want = uniq.map((c) => c.name).join(" | ");
    if (dl.dataset.names === want) return;      // no churn while typing
    dl.dataset.names = want;
    dl.innerHTML = "";
    for (const c of uniq) {
      const opt = document.createElement("option");
      opt.value = c.name;      // no `label` — Firefox renders it as the text
      dl.appendChild(opt);
    }
  }

  // A STRUCTURAL change that alters carried weight (removing a gear row or a
  // magic item) has to refresh BOTH the Total Weight display (recalcWeight)
  // AND the downstream load category / max-Dex / check penalty / speed — which
  // are computed inside the global recalcAll (character.js), NOT in
  // recalcWeight. Editing a weight FIELD gets the cascade for free via app.js's
  // global "input" listener; a removal is not an input event, so nothing fired
  // recalcAll and the load tier went stale until the next edit. (Reported:
  // removing an item didn't drop medium->light load until a weight field was
  // directly edited.)
  function recalcWeightAndCascade() {
    recalcWeight();
    if (typeof window.recalcAll === "function") window.recalcAll();
  }

  // ============================================================
  // Collect / Load
  // ============================================================
  function collectData() {
    const data = {};

    // Armor & shield fields
    [
      "armor-name", "armor-type", "armor-ac-bonus", "armor-max-dex",
      "armor-check-pen", "armor-spell-fail", "armor-speed", "armor-weight", "armor-special",
      "shield-name", "shield-ac-bonus", "shield-weight", "shield-check-pen",
      "shield-spell-fail", "shield-special",
    ].forEach((id) => {
      data[id] = $(`#${id}`).value;
    });

    // Worn state
    data["armor-worn"] = $("#armor-worn").checked;
    data["shield-worn"] = $("#shield-worn").checked;
    data["armor-touch-ac"] = $("#armor-touch-ac").checked;
    data["shield-touch-ac"] = $("#shield-touch-ac").checked;

    // Magic items
    data.magicItems = [];
    $$(".magic-item-entry").forEach((entry) => {
      const item = {
        name: entry.querySelector(".mi-name").value,
        weight: entry.querySelector(".mi-weight").value,
        special: entry.querySelector(".mi-special").value,
        slot: entry.querySelector(".mi-slot").value,
        worn: entry.querySelector(".mi-worn").checked,
        isProtective: entry.querySelector(".mi-protective-toggle").checked,
        hasAbilityBonuses: entry.querySelector(".mi-ability-toggle").checked,
      };
      // AC bonuses
      item.acBonuses = [];
      entry.querySelectorAll(".mi-ac-bonus-row").forEach(row => {
        const b = {
          ac: row.querySelector(".mi-ac-val").value,
          type: row.querySelector(".mi-ac-type").value,
          touch: row.querySelector(".mi-ac-touch").checked,
          flatfooted: row.querySelector(".mi-ac-ff").checked,
        };
        if (row.dataset.fromItem === "1") b.fromItem = true;
        if (row.dataset.typeChosen === "1") b.typeChosen = true;
        item.acBonuses.push(b);
      });
      // Which inputs the name filled (and a rename may therefore rewrite).
      const marked = markedItemFields(entry);
      if (marked.length) item._fromItem = marked;
      // Ability bonuses
      if (item.hasAbilityBonuses) {
        item.abilityBonuses = {};
        DND35.abilities.forEach(ab => {
          const val = entry.querySelector(`.mi-ab-${ab.toLowerCase()}`)?.value;
          if (val) item.abilityBonuses[ab] = val;
        });
      }
      // Skill bonuses
      item.hasSkillBonuses = entry.querySelector(".mi-skill-toggle")?.checked || false;
      if (item.hasSkillBonuses) {
        item.skillBonuses = [];
        entry.querySelectorAll(".mi-skill-bonus-row").forEach(row => {
          const skill = row.querySelector(".mi-skill-name")?.value || "";
          const bonus = row.querySelector(".mi-skill-val")?.value || "0";
          if (skill) {
            const sb = { skill, bonus };
            if (row.dataset.fromItem === "1") sb.fromItem = true;
            item.skillBonuses.push(sb);
          }
        });
      }
      // Save bonuses (e.g. Cloak of Resistance): per-save amount + one type.
      item.hasSaveBonuses = entry.querySelector(".mi-save-toggle")?.checked || false;
      if (item.hasSaveBonuses) {
        item.saveBonuses = { type: entry.querySelector(".mi-save-type")?.value || "resistance" };
        ["fort", "ref", "will"].forEach(s => {
          const v = entry.querySelector(`.mi-save-${s}`)?.value;
          if (v) item.saveBonuses[s] = v;
        });
      }
      // Grapple bonus (report rmwvczl2a-4w47): one amount + one type. The
      // template reads data.hasGrappleBonus / data.grappleBonus back.
      item.hasGrappleBonus = entry.querySelector(".mi-grapple-toggle")?.checked || false;
      if (item.hasGrappleBonus) {
        item.grappleBonus = {
          amount: entry.querySelector(".mi-grapple-val")?.value || "",
          type: entry.querySelector(".mi-grapple-type")?.value || "untyped",
        };
      }
      data.magicItems.push(item);
    });

    // Magic item slots + soulmelds
    data.slotSoulmelds = {};
    DND35.itemSlots.forEach((slot) => {
      data[`slot-${slot.id}`] = $(`#slot-${slot.id}`).value;
      const slotDiv = $(`.magic-item-slot[data-slot-id="${slot.id}"]`);
      if (slotDiv?.querySelector(".slot-soulmeld-check")?.checked) {
        const sm = {
          enabled: true,
          name: slotDiv.querySelector(".slot-sm-name")?.value || "",
          bound: slotDiv.querySelector(".slot-sm-bound")?.checked || false,
          split: slotDiv.querySelector(".slot-sm-split")?.checked || false,
          double: slotDiv.querySelector(".slot-sm-double")?.checked || false,
          base: slotDiv.querySelector(".slot-sm-base")?.value || "",
          bindEffect: slotDiv.querySelector(".slot-sm-bind-effect")?.value || "",
          extraCap: slotDiv.querySelector(".slot-sm-extra-cap")?.value || "0",
          essentia: slotDiv.querySelectorAll(".essentia-pips:not(.essentia-pips-2) .essentia-pip.filled").length,
        };
        if (sm.double) {
          sm.name2 = slotDiv.querySelector(".slot-sm2-name")?.value || "";
          sm.bound2 = slotDiv.querySelector(".slot-sm2-bound")?.checked || false;
          sm.base2 = slotDiv.querySelector(".slot-sm2-base")?.value || "";
          sm.bindEffect2 = slotDiv.querySelector(".slot-sm2-bind-effect")?.value || "";
          sm.extraCap2 = slotDiv.querySelector(".slot-sm2-extra-cap")?.value || "0";
          sm.essentia2 = slotDiv.querySelectorAll(".essentia-pips-2 .essentia-pip.filled").length;
        }
        data.slotSoulmelds[slot.id] = sm;
      }
    });

    // Soulmeld counters
    ["sm-max-soulmelds", "sm-max-essentia", "sm-max-binds", "sm-base-capacity"].forEach(id => {
      data[id] = $(`#${id}`)?.value || "0";
    });

    // Totem
    const totemName = $("#totem-sm-name")?.value;
    if (totemName) {
      data.totem = {
        name: totemName,
        bound: $("#totem-sm-bound")?.checked || false,
        double: $("#totem-sm-double")?.checked || false,
        base: $("#totem-sm-base")?.value || "",
        bindEffect: $("#totem-sm-bind-effect")?.value || "",
        extraCap: $("#totem-sm-extra-cap")?.value || "0",
        essentia: $$("#totem-essentia-pips .essentia-pip.filled").length,
      };
      if (data.totem.double) {
        data.totem.name2 = $("#totem-sm2-name")?.value || "";
        data.totem.bound2 = $("#totem-sm2-bound")?.checked || false;
        data.totem.base2 = $("#totem-sm2-base")?.value || "";
        data.totem.bindEffect2 = $("#totem-sm2-bind-effect")?.value || "";
        data.totem.extraCap2 = $("#totem-sm2-extra-cap")?.value || "0";
        data.totem.essentia2 = $$("#totem-essentia-pips-2 .essentia-pip.filled").length;
      }
    }

    // Gear. Scope to `tr.gear-row` so the collapsible item-rules
    // panel rows (`tr.gear-rules-row`, which have no .gear-* inputs)
    // are skipped — an unscoped `#gear-body tr` would match an open
    // panel row and throw on `.gear-name.value` while saving.
    data.gear = [];
    $$("#gear-body tr.gear-row").forEach((row) => {
      data.gear.push({
        name: row.querySelector(".gear-name").value,
        location: row.querySelector(".gear-location").value,
        weight: row.querySelector(".gear-weight").value,
      });
    });
    data["possessions-notes"] = $("#possessions-notes")?.value || "";

    // Money
    ["money-cp", "money-sp", "money-gp", "money-pp"].forEach((id) => {
      data[id] = $(`#${id}`).value;
    });
    // Coins stored in containers (only rows that hold any).
    if (typeof ContainerCoins !== "undefined") {
      const stored = ContainerCoins.collectData();
      if (stored.length) data._containerCoins = stored;
    }

    return data;
  }

  function loadData(data) {
    // Armor & shield fields
    [
      "armor-name", "armor-type", "armor-ac-bonus", "armor-max-dex",
      "armor-check-pen", "armor-spell-fail", "armor-speed", "armor-weight", "armor-special",
      "shield-name", "shield-ac-bonus", "shield-weight", "shield-check-pen",
      "shield-spell-fail", "shield-special",
      "money-cp", "money-sp", "money-gp", "money-pp",
    ].forEach((id) => {
      const el = $(`#${id}`);
      if (el && data[id] !== undefined) el.value = data[id];
    });
    // Always called, so New Character ({}) and an older save clear the rows.
    if (typeof ContainerCoins !== "undefined") ContainerCoins.loadData(data._containerCoins);

    // Worn state (default to true)
    $("#armor-worn").checked = data["armor-worn"] !== undefined ? data["armor-worn"] : true;
    $("#shield-worn").checked = data["shield-worn"] !== undefined ? data["shield-worn"] : true;
    $("#armor-touch-ac").checked = data["armor-touch-ac"] || false;
    $("#shield-touch-ac").checked = data["shield-touch-ac"] || false;

    // Soulmeld counters
    ["sm-max-soulmelds", "sm-max-essentia", "sm-max-binds", "sm-base-capacity"].forEach(id => {
      const el = $(`#${id}`);
      if (el && data[id] !== undefined) el.value = data[id];
    });
    // The data-from-level marker on Base Capacity isn't persisted (it's not a
    // _fromClassMarkers field), so a loaded character stopped auto-tracking
    // level-ups (reports rmsffyuw5 / gorrash). Re-derive the marker: if the
    // saved value already equals the level-derived capacity it was auto-filled
    // (a manual override differs), so re-stamp it. char-level is restored by
    // Character.loadData, which runs before this. Works for old saves too — no
    // persisted flag needed.
    const capEl = $("#sm-base-capacity");
    const capLvl = parseInt($("#char-level")?.value, 10);
    if (capEl) {
      // Set the marker to match the loaded value's auto-status, overwriting any
      // stale marker an intervening sync left (Character.loadData sets char-level
      // first, which can stamp the marker before we restore the real value).
      if (capEl.value !== "" && capEl.value === String(baseCapacityForLevel(capLvl))) {
        markBaseCapFromLevel(capEl);          // matches level → auto-track level-ups
      } else {
        delete capEl.dataset.fromLevel;        // manual override → leave it alone
      }
    }

    // Magic item slots + soulmelds
    DND35.itemSlots.forEach((slot) => {
      const key = `slot-${slot.id}`;
      if (data[key] !== undefined) $(`#${key}`).value = data[key];

      // Always clear the slot's soulmeld first, so a soulmeld from a
      // previously-loaded character can't bleed into this one (S2).
      const slotDiv = $(`.magic-item-slot[data-slot-id="${slot.id}"]`);
      clearSlotSoulmeld(slotDiv);

      const sm = data.slotSoulmelds?.[slot.id];
      if (sm?.enabled) {
        if (!slotDiv) return;
        const check = slotDiv.querySelector(".slot-soulmeld-check");
        check.checked = true;
        slotDiv.querySelector(".slot-soulmeld-area").style.display = "";
        slotDiv.querySelector(".slot-sm-name").value = sm.name || "";
        slotDiv.querySelector(".slot-sm-bound").checked = sm.bound || false;
        slotDiv.querySelector(".slot-sm-split").checked = sm.split || false;
        slotDiv.querySelector(".slot-sm-double").checked = sm.double || false;
        slotDiv.querySelector(".slot-sm-base").value = sm.base || "";
        slotDiv.querySelector(".slot-sm-bind-effect").value = sm.bindEffect || "";
        slotDiv.querySelector(".slot-sm-extra-cap").value = sm.extraCap || "0";
        // Show/hide item per the MoI bound / Split-Chakra rule (bound+split
        // states are set just above, so this reads the loaded values).
        updateSlotItemVisibility(slotDiv);
        // Build pips and fill
        rebuildEssentiaPips(slotDiv);
        fillPips(slotDiv.querySelector(".essentia-pips:not(.essentia-pips-2)"), sm.essentia || 0);
        if (sm.double) {
          slotDiv.querySelector(".slot-sm-second").style.display = "";
          slotDiv.querySelector(".slot-sm2-name").value = sm.name2 || "";
          slotDiv.querySelector(".slot-sm2-bound").checked = sm.bound2 || false;
          slotDiv.querySelector(".slot-sm2-base").value = sm.base2 || "";
          slotDiv.querySelector(".slot-sm2-bind-effect").value = sm.bindEffect2 || "";
          slotDiv.querySelector(".slot-sm2-extra-cap").value = sm.extraCap2 || "0";
          rebuildEssentiaPips(slotDiv, true);
          fillPips(slotDiv.querySelector(".essentia-pips-2"), sm.essentia2 || 0);
        }
      }
    });

    // Totem — clear first so a previous character's totem can't bleed (S2).
    clearTotem();
    if (data.totem) {
      const details = $(".slot-totem details");
      if (details) details.open = true;
      $("#totem-sm-name").value = data.totem.name || "";
      $("#totem-sm-bound").checked = data.totem.bound || false;
      $("#totem-sm-double").checked = data.totem.double || false;
      $("#totem-sm-base").value = data.totem.base || "";
      $("#totem-sm-bind-effect").value = data.totem.bindEffect || "";
      $("#totem-sm-extra-cap").value = data.totem.extraCap || "0";
      rebuildTotemPips(false);
      fillPips($("#totem-essentia-pips"), data.totem.essentia || 0);
      if (data.totem.double) {
        $("#totem-sm-second").style.display = "";
        $("#totem-sm2-name").value = data.totem.name2 || "";
        $("#totem-sm2-bound").checked = data.totem.bound2 || false;
        $("#totem-sm2-base").value = data.totem.base2 || "";
        $("#totem-sm2-bind-effect").value = data.totem.bindEffect2 || "";
        $("#totem-sm2-extra-cap").value = data.totem.extraCap2 || "0";
        rebuildTotemPips(true);
        fillPips($("#totem-essentia-pips-2"), data.totem.essentia2 || 0);
      }
    }

    // Legacy soulmelds from class features
    if (data.soulmelds && data.soulmelds.length > 0 && !data.slotSoulmelds) {
      // Old format: standalone soulmeld entries — can't auto-map to slots, ignore
    }

    recalcSoulmelds();

    // Gear
    $("#gear-body").innerHTML = "";
    if (data.gear) data.gear.forEach((g) => addGearRow(g));
    if (data["possessions-notes"] !== undefined) $("#possessions-notes").value = data["possessions-notes"];

    // Magic items (with backwards compat for old protectiveItems format)
    $("#magic-items-container").innerHTML = "";
    magicItemIdCounter = 0;
    if (data.magicItems) {
      data.magicItems.forEach((m) => addMagicItem(m));
    } else if (data.protectiveItems) {
      // Legacy format: convert protective items to magic items
      data.protectiveItems.forEach((p) => addMagicItem({
        name: p.name, weight: p.weight, special: p.special, worn: true,
        isProtective: true, ac: p.ac, type: p.type, touch: p.touch, flatfooted: p.flatfooted,
      }));
    }
    // Item energy resistance is re-derived from what this character wears.
    // Deferred: DefenseRiders loads its saved rows AFTER this module, and an
    // apply recalcs — mid-load is the wrong moment for either (save rule #9:
    // the cache is also this character's, not the last one's).
    _resistSig.clear();
    setTimeout(syncItemResistances, 0);
  }

  // ============================================================
  // Get AC bonuses from worn magic items (for AC calculation)
  // ============================================================
  function getProtectiveItems() {
    const items = [];
    $$(".magic-item-entry").forEach((entry) => {
      const worn = entry.querySelector(".mi-worn")?.checked;
      const isProt = entry.querySelector(".mi-protective-toggle")?.checked;
      if (!worn || !isProt) return;
      entry.querySelectorAll(".mi-ac-bonus-row").forEach(row => {
        const ac = parseInt(row.querySelector(".mi-ac-val").value) || 0;
        if (ac === 0) return;
        items.push({
          type: row.querySelector(".mi-ac-type").value || "Untyped",
          ac,
          touch: row.querySelector(".mi-ac-touch").checked,
          flatfooted: row.querySelector(".mi-ac-ff").checked,
        });
      });
    });
    return items;
  }

  // ============================================================
  // Get active ability bonuses from worn magic items
  // ============================================================
  // ============================================================
  // DB bonus rows of worn magic items (RQ5 deferral 5, Ryan: "use the DB
  // rows"). A worn item whose name resolves to a DB item / weapon / armor /
  // gear entry contributes that entry's structured `bonuses`:
  //   * ALWAYS-ON rows of a kind (save, skill, grapple) apply only while the
  //     item's own toggle for that kind is OFF. A ticked toggle means the
  //     player typed that kind's numbers, and those govern: this is the
  //     double-count guard (typing "Cloak of Resistance +2" fills the save
  //     boxes from the name, and the DB row must not add a second +2).
  //   * Ability-check rows have no hand-entered box, so they always apply.
  //   * CONDITIONAL rows always appear, as notes: hand entry cannot hold a
  //     condition. Scaling rows (a "+N" that depends on the item's grade) are
  //     dropped by the categorizers' marker guard; the name parser covers those.
  // Resolved by name, "<name> +N" falling back to "<name>"; a 3.5 printing first.
  // AC stays with the Protective Items list, which is the AC onion's item input.
  // ============================================================
  const _itemRowCache = new Map();
  function itemDbRows(name) {
    const key = String(name || "").trim().toLowerCase();
    if (!key) return [];
    if (_itemRowCache.has(key)) return _itemRowCache.get(key);
    let rows = [];
    if (typeof DB !== "undefined" && DB.isLoaded && DB.isLoaded()) {
      const find = (n) => DB.queryOne(
        "SELECT json_extract(data,'$.bonuses') b FROM entry WHERE type IN " +
        "('item','weapon','armor','gear') AND LOWER(name) = ? " +
        "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1", [n]);
      let hit = find(key);
      if (!hit) {
        const bare = key.replace(/\s*\+\d+\s*$/, "");
        if (bare !== key) hit = find(bare);
      }
      try { rows = hit && hit.b ? JSON.parse(hit.b) : []; } catch (e) { rows = []; }
      if (!Array.isArray(rows)) rows = [];
      _itemRowCache.set(key, rows);     // cache only once the DB answered
    }
    return rows;
  }
  // The worn items' DB rows that apply, each tagged with the item's name.
  function wornItemDbRows() {
    const out = [];
    const GATE = { save: ".mi-save-toggle", skill: ".mi-skill-toggle", grapple: ".mi-grapple-toggle" };
    $$(".magic-item-entry").forEach((entry) => {
      if (!entry.querySelector(".mi-worn")?.checked) return;
      const name = (entry.querySelector(".mi-name")?.value || "").trim();
      if (!name) return;
      for (const b of itemDbRows(name)) {
        if (!b || typeof b !== "object") continue;
        const gate = GATE[b.bonus_type];
        const cond = b.condition != null && String(b.condition).trim() !== "";
        if (gate && !cond && entry.querySelector(gate)?.checked) continue;
        out.push(Object.assign({}, b, { source: name }));
      }
    });
    return out;
  }
  // The skill rows, categorized: { direct: {skill_lower: n}, global, situational }.
  function getActiveSkillBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeSkillBonuses)
      ? DND35.categorizeSkillBonuses(wornItemDbRows())
      : { direct: {}, global: 0, situational: [] };
  }
  function getActiveAbilityCheckBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeAbilityCheckBonuses)
      ? DND35.categorizeAbilityCheckBonuses(wornItemDbRows())
      : { direct: [], situational: [] };
  }
  function getActiveGrappleSituational() {
    return (typeof DND35 !== "undefined" && DND35.categorizeGrappleBonuses)
      ? DND35.categorizeGrappleBonuses(wornItemDbRows()).situational : [];
  }

  // The bonus type an item's ability box counts as, for app.js's typed stack.
  // The item's own DB row when it prints one (Helm of the Purple Plume: untyped;
  // the grafts: inherent); a manual or tome is INHERENT (DMG: "he gains an
  // inherent bonus of from +1 to +5"), so it adds to a belt; anything else is
  // ENHANCEMENT (belts, gloves, headbands; PHB p.172).
  function itemAbilityType(name, ab) {
    for (const b of itemDbRows(name)) {
      if (!b || b.bonus_type !== "ability" || !b.bonus_category) continue;
      if (b.condition != null && String(b.condition).trim() !== "") continue;
      const t = String(b.target || "").trim().toLowerCase();
      if (t === "all" || t.slice(0, 3) === ab.toLowerCase()) return String(b.bonus_category).toLowerCase();
    }
    return /\b(manual|tome)\b/i.test(name) ? "inherent" : "enhancement";
  }

  // `abilityRows`: the same numbers one row per item, TYPED (itemAbilityType),
  // for app.js's typed ability stack: two enhancement items on one ability, or
  // a belt and Bull's Strength, do not add; a manual's inherent bonus does.
  function getActiveBonuses() {
    const bonuses = { abilities: {}, abilityRows: [], saves: {}, ac: 0 };
    $$(".magic-item-entry").forEach((entry) => {
      const worn = entry.querySelector(".mi-worn")?.checked;
      const hasAbility = entry.querySelector(".mi-ability-toggle")?.checked;
      if (!worn || !hasAbility) return;
      const name = (entry.querySelector(".mi-name")?.value || "").trim();
      const source = name || "magic item";
      DND35.abilities.forEach(ab => {
        const val = parseInt(entry.querySelector(`.mi-ab-${ab.toLowerCase()}`)?.value) || 0;
        if (val) bonuses.abilities[ab] = (bonuses.abilities[ab] || 0) + val;
        if (val) bonuses.abilityRows.push({ ability: ab, amount: val, bonus_category: itemAbilityType(name, ab), source });
      });
    });
    return bonuses;
  }

  // ============================================================
  // Get active skill bonuses from worn magic items
  // Returns { "Spot": 5, "Hide": 3, ... }
  // ============================================================
  function getSkillBonuses() {
    const bonuses = {};
    $$(".magic-item-entry").forEach((entry) => {
      const worn = entry.querySelector(".mi-worn")?.checked;
      const hasSkill = entry.querySelector(".mi-skill-toggle")?.checked;
      if (!worn || !hasSkill) return;
      entry.querySelectorAll(".mi-skill-bonus-row").forEach(row => {
        const skill = (row.querySelector(".mi-skill-name")?.value || "").trim();
        const val = parseInt(row.querySelector(".mi-skill-val")?.value) || 0;
        if (skill && val) bonuses[skill] = (bonuses[skill] || 0) + val;
      });
    });
    return bonuses;
  }

  // ============================================================
  // Save bonuses from worn magic items (e.g. Cloak of Resistance +2 →
  // resistance +2 to all three saves). Returns the aggregator shape
  // { direct: {fort:[], ref:[], will:[]}, situational: [] } that app.js's
  // collectActiveBonuses merges into saveTyped — same path race / template /
  // trait use, so it stacks correctly (two resistance bonuses don't stack).
  // Only WORN items with the Save Bonuses toggle contribute.
  // ============================================================
  function getActiveSaveBonuses() {
    const out = { direct: { fort: [], ref: [], will: [] }, situational: [] };
    $$(".magic-item-entry").forEach((entry) => {
      const worn = entry.querySelector(".mi-worn")?.checked;
      const hasSave = entry.querySelector(".mi-save-toggle")?.checked;
      if (!worn || !hasSave) return;
      const type = entry.querySelector(".mi-save-type")?.value || "resistance";
      const source = (entry.querySelector(".mi-name")?.value || "").trim() || "magic item";
      ["fort", "ref", "will"].forEach((s) => {
        const amt = parseInt(entry.querySelector(`.mi-save-${s}`)?.value) || 0;
        if (amt) out.direct[s].push({ amount: amt, bonus_category: type, source });
      });
    });
    // The DB rows of worn items whose save toggle is off (RQ5 deferral 5).
    if (typeof DND35 !== "undefined" && DND35.categorizeSaveBonuses) {
      const db = DND35.categorizeSaveBonuses(wornItemDbRows());
      for (const s of ["fort", "ref", "will"]) out.direct[s].push(...db.direct[s]);
      out.situational.push(...db.situational);
    }
    return out;
  }

  // Grapple-check bonuses from worn magic items (report rmwvczl2a-4w47),
  // stacked by the shared engine: two enhancement bonuses do not add, untyped
  // ones do. Returns { amount, sources } for character.js's Item box.
  function getActiveGrappleBonus() {
    const list = [];
    $$(".magic-item-entry").forEach((entry) => {
      if (!entry.querySelector(".mi-worn")?.checked) return;
      if (!entry.querySelector(".mi-grapple-toggle")?.checked) return;
      const amt = parseInt(entry.querySelector(".mi-grapple-val")?.value, 10) || 0;
      if (!amt) return;
      const type = entry.querySelector(".mi-grapple-type")?.value || "untyped";
      const source = (entry.querySelector(".mi-name")?.value || "").trim() || "magic item";
      list.push({ amount: amt, bonus_category: type, source });
    });
    // The DB rows of worn items whose grapple toggle is off (RQ5 deferral 5).
    if (DND35.categorizeGrappleBonuses) {
      list.push(...DND35.categorizeGrappleBonuses(wornItemDbRows()).direct);
    }
    const stacked = DND35.stackBonuses(list);
    return {
      amount: stacked.total,
      sources: stacked.applied.map(b => `${b.source} ${b.amount > 0 ? "+" : ""}${b.amount}`
        + (b.category && b.category !== "untyped" ? ` ${b.category}` : "")),
    };
  }

  // ============================================================
  // Paper Doll
  // ============================================================
  function updatePaperDoll() {
    // Runs on every recalcAll — the cheapest hook for keeping the
    // level-derived base essentia capacity in step with a level change
    // arriving from anywhere (class picker, history rebuild, load).
    syncBaseCapacityFromLevel();
    const doll = $("#paper-doll");
    if (!doll) return;

    // Clear all slot states
    doll.querySelectorAll(".doll-slot").forEach((el) => {
      el.classList.remove("doll-has-item", "doll-has-soulmeld", "doll-has-both");
      if (el.dataset.slot === "armor" || el.dataset.slot === "shield") el.style.display = "none";
    });

    // Check each body slot
    DND35.itemSlots.forEach((slot) => {
      const slotDiv = $(`.magic-item-slot[data-slot-id="${slot.id}"]`);
      if (!slotDiv) return;
      const hasItem = !!slotDiv.querySelector(".slot-item-name")?.value?.trim();
      const hasSoulmeld = slotDiv.querySelector(".slot-soulmeld-check")?.checked || false;
      const cls = (hasItem && hasSoulmeld) ? "doll-has-both" : hasItem ? "doll-has-item" : hasSoulmeld ? "doll-has-soulmeld" : "";
      if (!cls) return;
      doll.querySelectorAll(`[data-slot="${slot.id}"]`).forEach((el) => {
        el.classList.add(cls);
      });
    });

    // Armor and shield
    const armorWorn = $("#armor-worn")?.checked;
    const armorName = $("#armor-name")?.value?.trim();
    if (armorWorn && armorName) {
      const el = doll.querySelector('[data-slot="armor"]');
      if (el) { el.style.display = ""; el.classList.add("doll-has-item"); }
    }

    const shieldWorn = $("#shield-worn")?.checked;
    const shieldName = $("#shield-name")?.value?.trim();
    if (shieldWorn && shieldName) {
      const el = doll.querySelector('[data-slot="shield"]');
      if (el) { el.style.display = ""; el.classList.add("doll-has-item"); }
    }
  }

  // ============================================================
  // Coin / armor / shield inputs — recalc weight on change
  // ============================================================
  ["money-cp", "money-sp", "money-gp", "money-pp", "armor-weight", "shield-weight"]
    .forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("input", recalcWeight);
    });

  // ============================================================
  // Public API
  // ============================================================
  return {
    // Worn items' DB bonus rows (RQ5 deferral 5).
    getActiveSkillBonuses, getActiveAbilityCheckBonuses, getActiveGrappleSituational,
    addGearRow, addMagicItem, buildMagicItemSlots, removeMagicItem,
    recalcWeight,
    // The ONE carried-weight calculation — character.js's load category reads
    // it rather than summing the same rows a second time.
    carriedWeight,
    getProtectiveItems, getActiveBonuses, getSkillBonuses,
    getActiveSaveBonuses,
    getActiveGrappleBonus,
    updatePaperDoll, collectData, loadData,
    // app.js recalcAll passes the soulmeld cap's Constitution (persistent only).
    setSoulmeldCapCon, soulmeldLimit,
    // Exposed so other item surfaces (e.g. the Magic Items list) can
    // reuse the same name→DB rules lookup the Possessions ⓘ panel uses.
    renderItemRules,
  };
})();
