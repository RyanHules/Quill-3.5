// D&D 3.5 Character Sheet - Shadowcaster sub-tab (Tome of Magic p.111-113)
// Registered with Spells module via Spells.registerCasterType.

const Shadowcaster = (function () {
  "use strict";

  const int = (v) => parseInt(v) || 0;

  // Bonus-aware ability-mod fn, handed in by Spells.recalc via refreshDCs
  // (the same getModWithBonuses the rest of the Spells tab uses). NOT
  // window.getAbilityMod — app.js never exposes that globally, so the old
  // reliance on it silently computed every mystery DC with mod = 0. Falls
  // back to 0 until the first recalc seeds it.
  let _getMod = null;

  // Default uses/day per group. Fundamentals start at 3/day and become
  // at-will at shadowcaster 14 — user flips the dropdown to "Unlimited"
  // at that point. Apprentice/Initiate/Master default to 1/day.
  const GROUPS = [
    { key: "fund", label: "Fundamentals", sub: "0-level", defaultUses: "3" },
    { key: "app",  label: "Apprentice Mysteries", sub: "1st-3rd", defaultUses: "1" },
    { key: "init", label: "Initiate Mysteries", sub: "4th-6th", defaultUses: "1" },
    { key: "mast", label: "Master Mysteries", sub: "7th-9th", defaultUses: "1" },
  ];

  function usesPerDayOptions(selected) {
    const opts = ["1", "2", "3", "unlimited"];
    return opts.map((v) =>
      `<option value="${v}"${String(selected) === v ? " selected" : ""}>${v === "unlimited" ? "Unlimited" : v}</option>`
    ).join("");
  }

  function abilityOptions(selected) {
    const abs = ["", "INT", "WIS", "CHA"];
    const labels = ["-- None --", "Intelligence", "Wisdom", "Charisma"];
    return abs.map((a, i) => `<option value="${a}"${a === selected ? " selected" : ""}>${labels[i]}</option>`).join("");
  }

  // Per-group mystery-level ranges (used to populate the per-mystery
  // "Level" dropdown). The DC formula is the standard spell DC:
  // 10 + mystery_level + ability_mod.
  const GROUP_LEVELS = {
    fund: [0],
    app:  [1, 2, 3],
    init: [4, 5, 6],
    mast: [7, 8, 9],
  };

  function levelOptions(group, selected) {
    return GROUP_LEVELS[group].map((lv) =>
      `<option value="${lv}"${String(selected) === String(lv) ? " selected" : ""}>${lv}</option>`
    ).join("");
  }

  function buildHTML(idx, data) {
    const groupsHTML = GROUPS.map((g) => {
      const gdata = (data[g.key] || {});
      const usesSel = `<div class="field field-sm"><label>Uses/Day</label><select class="sh-uses" data-group="${g.key}">${usesPerDayOptions(gdata.uses || g.defaultUses)}</select></div>`;
      const mysteries = (gdata.mysteries && gdata.mysteries.length ? gdata.mysteries : [{}]);
      const rows = mysteries.map((m) => mysteryRow(g, m)).join("");
      return `
        <section class="section sh-group" data-group="${g.key}">
          <div class="sh-group-header">
            <h3>${g.label} <small>(${g.sub})</small></h3>
            ${usesSel}
          </div>
          <div class="sh-mystery-list">${rows}</div>
          <button class="btn-add sh-add-mystery" data-group="${g.key}">+ Add Mystery</button>
        </section>
      `;
    }).join("");

    return `
      <section class="section">
        <h2>Shadowcasting</h2>
        <div class="info-grid">
          <div class="field field-sm"><label>Caster Level</label><input type="number" class="sh-caster-level" min="1" value="${data.casterLevel || ""}"></div>
          <div class="field field-sm"><label>Mystery Ability</label><select class="sh-ability">${abilityOptions(data.ability || "CHA")}</select></div>
          <div class="field"><label>Conditional Modifiers</label><input type="text" class="sh-conditional" value="${data.conditional || ""}"></div>
        </div>
        <button class="btn-add sh-reset-all" style="margin-top:0.5rem">Reset All Uses</button>
      </section>
      <div class="shadowcaster-2col">
        ${groupsHTML}
      </div>
    `;
  }

  function mysteryRow(group, m = {}) {
    const usedCount = int(m.used || 0);
    // Each mystery has its own selected level (within the group's
    // allowed range) and a computed DC (10 + level + ability mod).
    const defaultLevel = m.level !== undefined && m.level !== ""
      ? m.level
      : GROUP_LEVELS[group.key][0];
    // A mystery the DB knows collapses to a read-only name chip + ⓘ + ✎,
    // the vestige-row pattern (report rmvtqiluq-430i). The textarea always
    // exists — hidden when collapsed — so collectData and every save are
    // untouched; ✎ brings it back, and an unrecognised name never collapses.
    return `<div class="sh-mystery" data-group="${group.key}">
      <div class="sh-mystery-row">
        <div class="sh-myst-chip" style="display:none">
          <span class="sh-myst-namebox"></span>
          <div class="sh-myst-notes" style="display:none"></div>
        </div>
        <textarea class="sh-myst-name" rows="2" placeholder="Mystery name &amp; description...">${m.name || ""}</textarea>
        <button type="button" class="btn-feat-info sh-myst-info-btn" title="Show mystery rules" aria-expanded="false" style="display:none">ⓘ</button>
        <button type="button" class="btn-small sh-myst-edit-btn" title="Edit the name and notes" style="display:none">✎</button>
        <div class="field field-sm sh-level-wrap"><label>Lvl</label><select class="sh-myst-level">${levelOptions(group.key, defaultLevel)}</select></div>
        <div class="field field-sm sh-dc-wrap"><label>DC</label><span class="sh-myst-dc calc-field">--</span></div>
        <div class="field field-sm sh-extra-wrap"><label>+Extra Uses</label><input type="number" class="sh-myst-extra" min="0" value="${m.extra || ""}"></div>
        <div class="sh-myst-checks" data-used="${usedCount}"></div>
        ${typeof Buffs !== "undefined" ? Buffs.sendButtonHtml("mystery") : ""}
        <button class="btn-remove sh-remove-mystery" title="Remove">X</button>
      </div>
    </div>`;
  }

  // The row's name is the textarea's first line; anything below it is either
  // the description the picker used to copy in, or the player's own notes.
  function splitRowText(entry) {
    const raw = String(entry.querySelector(".sh-myst-name")?.value || "");
    const lines = raw.split(/\r?\n/);
    return { name: lines[0].trim(), body: lines.slice(1).join("\n").trim() };
  }

  // Player notes = the body, UNLESS it is the old picker auto-fill, which
  // always opened with the picker's head line ("Path · Progression · Ln").
  // That copy duplicates the DB, so the chip drops it from view; the ⓘ shows
  // the current rules instead. Anything else is the player's and stays shown.
  function playerNotes(entry, m) {
    const { body } = splitRowText(entry);
    if (!body) return "";
    const head = window.MysteryPicker && MysteryPicker.legacyHeadLine(m);
    if (head && body.split(/\r?\n/, 1)[0].trim() === head) return "";
    return body;
  }

  // Set the row's level to the book's. Called when the NAME changes (picked
  // or typed), never on load, so a deliberately house-ruled level survives
  // a reload. Fundamentals keep level 0: their DC is 10 + Cha mod whatever
  // the level line says (ToM p.112).
  function applyBookLevel(entry) {
    const m = window.MysteryPicker && MysteryPicker.lookup(splitRowText(entry).name);
    if (!m) return;
    const lvl = MysteryPicker.printedLevel(m);
    const allowed = GROUP_LEVELS[entry.dataset.group] || [];
    if (lvl == null || !allowed.includes(lvl)) return;
    const sel = entry.querySelector(".sh-myst-level");
    if (sel && sel.value !== String(lvl)) sel.value = String(lvl);
  }

  // Chip or textarea? Chip when the DB knows the name and the player is not
  // editing. Mirrors syncVestigeStructure.
  function syncMysteryStructure(entry) {
    const { name } = splitRowText(entry);
    const m = name && window.MysteryPicker ? MysteryPicker.lookup(name) : null;
    const structured = !!m && !entry.classList.contains("sh-myst-editing");
    entry.classList.toggle("sh-myst-structured", structured);
    const chip = entry.querySelector(".sh-myst-chip");
    const ta = entry.querySelector(".sh-myst-name");
    if (chip) chip.style.display = structured ? "" : "none";
    if (ta) ta.style.display = structured ? "none" : "";
    const box = entry.querySelector(".sh-myst-namebox");
    if (box) box.textContent = m ? m.name : name;
    const notesEl = entry.querySelector(".sh-myst-notes");
    if (notesEl) {
      const notes = m ? playerNotes(entry, m) : "";
      notesEl.textContent = notes;
      notesEl.style.display = structured && notes ? "" : "none";
    }
    // ⓘ whenever the name resolves — including while editing.
    const info = entry.querySelector(".sh-myst-info-btn");
    if (info) info.style.display = m ? "" : "none";
    const edit = entry.querySelector(".sh-myst-edit-btn");
    if (edit) {
      edit.style.display = m ? "" : "none";
      edit.classList.toggle("active", entry.classList.contains("sh-myst-editing"));
      edit.title = structured ? "Edit the name and notes"
        : "Done — collapse back to the mystery chip";
    }
  }

  function toggleMysteryRules(entry) {
    if (entry.querySelector(".feat-rules")) { collapseMysteryRules(entry); return; }
    const { name } = splitRowText(entry);
    const panel = document.createElement("div");
    panel.className = "feat-rules";
    const html = (window.MysteryPicker && MysteryPicker.renderInfoHtml(name)) || "";
    panel.innerHTML = html ||
      '<i style="opacity:.7">No rules text in the database for this mystery.</i>';
    entry.appendChild(panel);
    if (html && window.Lookup && Lookup.wireSeeAlsoPills) Lookup.wireSeeAlsoPills(panel);
    const id = window.MysteryPicker && MysteryPicker.entryIdFor(name);
    if (html && window.ErrataBadge && id) ErrataBadge.attach(panel, id);
    const btn = entry.querySelector(".sh-myst-info-btn");
    btn.setAttribute("aria-expanded", "true");
    btn.classList.add("active");
  }

  function collapseMysteryRules(entry) {
    entry.querySelector(".feat-rules")?.remove();
    const btn = entry.querySelector(".sh-myst-info-btn");
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      btn.classList.remove("active");
    }
  }

  // The mystery index arrives with the DB, possibly after a character loads.
  document.addEventListener("mystery-index-ready", () => {
    document.querySelectorAll(".sh-mystery").forEach(syncMysteryStructure);
  });

  function rebuildChecks(entry, groupUses) {
    const wrap = entry.querySelector(".sh-myst-checks");
    if (!wrap) return;
    const extra = int(entry.querySelector(".sh-myst-extra")?.value);
    const used = int(wrap.dataset.used) || 0;
    if (groupUses === "unlimited") {
      wrap.innerHTML = `<span class="sh-unlimited">∞</span>`;
      wrap.dataset.used = 0;
      return;
    }
    const total = int(groupUses) + extra;
    let html = "";
    for (let i = 0; i < total; i++) {
      html += `<input type="checkbox" class="sh-use-check"${i < used ? " checked" : ""}>`;
    }
    wrap.innerHTML = html || `<span class="sh-no-uses">—</span>`;
    wrap.querySelectorAll(".sh-use-check").forEach((cb) => {
      cb.addEventListener("change", () => {
        const n = Array.from(wrap.querySelectorAll(".sh-use-check")).filter((c) => c.checked).length;
        wrap.dataset.used = n;
      });
    });
  }

  function groupUsesValue(panel, groupKey) {
    return panel.querySelector(`.sh-uses[data-group="${groupKey}"]`)?.value || "1";
  }

  // Compute and stamp the mystery DC (10 + level + ability mod). The
  // ability mod comes from the bonus-aware mod fn handed in by Spells.recalc
  // via refreshDCs (see _getMod above). We fall back to 0 gracefully until
  // it's seeded.
  function recalcDC(entry, abilityCode) {
    const dcEl = entry.querySelector(".sh-myst-dc");
    if (!dcEl) return;
    const level = int(entry.querySelector(".sh-myst-level")?.value);
    let mod = 0;
    if (abilityCode && typeof _getMod === "function") {
      try { mod = _getMod(abilityCode) || 0; }
      catch (e) { mod = 0; }
    }
    dcEl.textContent = String(10 + level + mod);
  }

  function recalcAllDCs(panel) {
    const ability = panel.querySelector(".sh-ability")?.value || "";
    panel.querySelectorAll(".sh-mystery").forEach((entry) => recalcDC(entry, ability));
  }

  // Re-compute every mystery DC (called from Spells.recalc when ability
  // scores change, so a Cha/Wis/Int bump flows into the DCs). Seeds the
  // module's bonus-aware mod fn that recalcDC reads. Mirrors SLA.refreshDCs.
  function refreshDCs(panel, getMod) {
    if (typeof getMod === "function") _getMod = getMod;
    recalcAllDCs(panel);
  }

  function wire(panel) {
    function wireMystery(entry) {
      const group = entry.dataset.group;
      entry.querySelector(".sh-remove-mystery").addEventListener("click", () => entry.remove());
      const extraEl = entry.querySelector(".sh-myst-extra");
      if (extraEl) extraEl.addEventListener("input", () => rebuildChecks(entry, groupUsesValue(panel, group)));
      const levelEl = entry.querySelector(".sh-myst-level");
      if (levelEl) levelEl.addEventListener("change", () => recalcAllDCs(panel));
      // A new name: the book's level, then chip-or-textarea. On `change`, not
      // `input`, so typing a name by hand is never yanked out from under you.
      const nameTa = entry.querySelector(".sh-myst-name");
      nameTa?.addEventListener("change", () => {
        entry.classList.remove("sh-myst-editing");
        collapseMysteryRules(entry);
        applyBookLevel(entry);
        recalcAllDCs(panel);
        syncMysteryStructure(entry);
      });
      entry.querySelector(".sh-myst-info-btn")
        ?.addEventListener("click", () => toggleMysteryRules(entry));
      entry.querySelector(".sh-myst-edit-btn")?.addEventListener("click", () => {
        entry.classList.toggle("sh-myst-editing");
        syncMysteryStructure(entry);
        if (entry.classList.contains("sh-myst-editing")) nameTa?.focus();
      });
      rebuildChecks(entry, groupUsesValue(panel, group));
      recalcDC(entry, panel.querySelector(".sh-ability")?.value || "");
      syncMysteryStructure(entry);
    }

    panel.querySelectorAll(".sh-mystery").forEach(wireMystery);
    // Re-compute DCs whenever the mystery-ability dropdown changes.
    const abilEl = panel.querySelector(".sh-ability");
    if (abilEl) abilEl.addEventListener("change", () => recalcAllDCs(panel));

    panel.querySelectorAll(".sh-add-mystery").forEach((btn) => {
      btn.addEventListener("click", () => {
        const group = GROUPS.find((g) => g.key === btn.dataset.group);
        const list = btn.previousElementSibling;
        const wrap = document.createElement("div");
        wrap.innerHTML = mysteryRow(group, {});
        const entry = wrap.firstElementChild;
        list.appendChild(entry);
        wireMystery(entry);
      });
    });

    panel.querySelectorAll(".sh-uses").forEach((sel) => {
      sel.addEventListener("change", () => {
        const group = sel.dataset.group;
        panel.querySelectorAll(`.sh-mystery[data-group="${group}"]`).forEach((entry) => {
          const wrap = entry.querySelector(".sh-myst-checks");
          if (wrap) wrap.dataset.used = 0;
          rebuildChecks(entry, sel.value);
        });
      });
    });

    panel.querySelector(".sh-reset-all").addEventListener("click", () => resetUses(panel));
  }

  // Clear every mystery's used marks. ONE implementation, shared by the
  // panel's own Reset All Uses button and the sheet-wide Rest (report
  // rmwg1c0u8-7pm5: mysteries are per-day, so a night's rest restores them
  // the way it restores spell slots and power points).
  function resetUses(panel) {
    panel.querySelectorAll(".sh-myst-checks").forEach((wrap) => {
      wrap.dataset.used = 0;
      wrap.querySelectorAll(".sh-use-check").forEach((cb) => { cb.checked = false; });
    });
  }

  function collect(panel) {
    const caster = {
      casterLevel: panel.querySelector(".sh-caster-level")?.value || "",
      ability: panel.querySelector(".sh-ability")?.value || "",
      conditional: panel.querySelector(".sh-conditional")?.value || "",
    };
    GROUPS.forEach((g) => {
      const g_obj = { uses: panel.querySelector(`.sh-uses[data-group="${g.key}"]`)?.value || g.defaultUses, mysteries: [] };
      panel.querySelectorAll(`.sh-mystery[data-group="${g.key}"]`).forEach((entry) => {
        const wrap = entry.querySelector(".sh-myst-checks");
        g_obj.mysteries.push({
          name: entry.querySelector(".sh-myst-name")?.value || "",
          level: entry.querySelector(".sh-myst-level")?.value || "",
          extra: entry.querySelector(".sh-myst-extra")?.value || "",
          used: wrap ? int(wrap.dataset.used) : 0,
        });
      });
      caster[g.key] = g_obj;
    });
    return caster;
  }

  return { buildHTML, wire, collect, refreshDCs, resetUses };
})();
