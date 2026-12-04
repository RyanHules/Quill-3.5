// D&D 3.5 Character Sheet — innate-ability sub-tabs (Spells tab): Spell-Like
// Abilities and Psi-Like Abilities. Registered with the Spells module via
// addCaster("sla") / addCaster("psilike").
//
// ONE implementation, two instances (2026-11-19, report rmwle2121-4ij1). A
// psi-like ability is tracked exactly like a spell-like one — uses per day,
// its own level, key ability and save DC — and the DB stores it in exactly
// the same row shape (`psi_likes` beside `spell_likes`), so the tab is the
// same code with a different vocabulary: the level is a MANIFESTER level, the
// rules panel and the DC's level come from the POWER (falling back to a spell
// when the book prints one under the psi-like label), and the panel is its
// own caster type so the two lists never mix. Global names: `SLA`, `PsiLike`.
//
// One sub-tab holds a list of abilities. Each ability carries its OWN level,
// key ability, and save DC, because a character's abilities come from
// heterogeneous sources (race, feat, class, item) that rarely share a level
// or a key ability — so a panel-level value would be wrong.
//
// Usage tracking mirrors the shadowcaster checkbox pattern (.sla-checks
// with data-used). The save DC auto-computes (10 + the spell's or power's
// level + the key-ability modifier) and the player can override it by typing —
// clearing the field re-enables auto. The level defaults to character level
// when blank. A row injected from a source may carry a level FORMULA (a
// race's "1/2 Hit Dice (minimum 1st)"); the level then follows the character
// as it advances, until the player types over it.
//
// Rows of both tabs share the `.sla-*` classes (one stylesheet); every query is
// scoped to the instance's own `[data-caster-type]`, so the tabs stay apart.
//
// DB-additive: with no DB, manual entry still works; only the level lookup
// (for auto-DC) and the name datalist degrade.

const _INNATE = (function () {
  "use strict";

  const int = (v) => parseInt(v) || 0;

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // Frequencies. "at will" → unlimited (∞, no checkboxes); the rest are
  // discrete daily uses. Covers the vast majority; higher counts are rare.
  const FREQS = ["at will", "1", "2", "3", "4", "5", "6", "8", "10"];
  function freqOptions(sel) {
    return FREQS.map((f) =>
      `<option value="${f}"${String(sel) === f ? " selected" : ""}>${f === "at will" ? "At will" : f + "/day"}</option>`
    ).join("");
  }

  function abilityOptions(sel) {
    const abs = ["INT", "WIS", "CHA", "STR", "DEX", "CON"];
    const labels = ["Int", "Wis", "Cha", "Str", "Dex", "Con"];
    return abs.map((a, i) =>
      `<option value="${a}"${a === sel ? " selected" : ""}>${labels[i]}</option>`
    ).join("");
  }

  function dbReady() {
    return typeof DB !== "undefined" && DB.isLoaded && DB.isLoaded();
  }

  // Spell level for the save DC: Sorcerer/Wizard → Cleric → Druid, then the
  // lowest of any remaining list. Returns null when the spell isn't found
  // (homebrew / DB not ready) so the DC is left untouched.
  function lookupSpellLevel(name) {
    if (!name || !dbReady()) return null;
    let rows;
    try {
      rows = DB.query(
        "SELECT scl.class_name AS cls, scl.level AS lvl "
        + "FROM entry e JOIN spell_class_level scl ON scl.entry_id = e.id "
        + "WHERE e.type = 'spell' AND LOWER(e.name) = ?",
        [name.trim().toLowerCase()]);
    } catch (e) { return null; }
    if (!rows || !rows.length) return null;
    const byClass = {};
    for (const r of rows) {
      if (!(r.cls in byClass) || r.lvl < byClass[r.cls]) byClass[r.cls] = r.lvl;
    }
    for (const cls of ["Sorcerer", "Wizard", "Cleric", "Druid"]) {
      if (cls in byClass) return byClass[cls];
    }
    return Math.min.apply(null, rows.map((r) => r.lvl));
  }

  // A psi-like is named the way the stat block prints it ("psionic daze",
  // "greater concealing amorpha", "mass cloud mind"); the DB names the power
  // with its qualifiers trailing ("Daze, Psionic", "Concealing Amorpha,
  // Greater", "Cloud Mind, Mass"). Try the printed name, then every reading
  // that moves a run of leading qualifiers to the end. Same idea as the
  // lookup's xrefNameVariants, extended to multi-word runs ("psionic greater
  // teleport" → "teleport, psionic greater").
  // Every trailing qualifier the DB's power names carry ("Precognition,
  // Defensive"), so a name printed the other way round ("defensive
  // precognition", XPH's phrenic manticore) resolves. Measured over the DB's
  // power names 2026-12-04; round 7 added defensive / offensive / true /
  // forced / specified / thieving / implanted.
  const POWER_QUALIFIERS = new Set(["greater", "lesser", "mass", "psionic",
    "improved", "superior", "personal", "hostile",
    "defensive", "offensive", "true", "forced", "specified", "thieving", "implanted"]);
  function powerNameVariants(raw) {
    const n = String(raw || "").replace(/\*/g, "").trim().toLowerCase();
    const bare = n.replace(/\s*\([^)]*\)\s*$/, "").trim();
    const out = [];
    for (const base of [n, bare]) {
      if (!base || out.includes(base)) continue;
      out.push(base);
      const words = base.split(/\s+/);
      for (let k = 1; k < words.length; k++) {
        if (!words.slice(0, k).every((w) => POWER_QUALIFIERS.has(w))) break;
        out.push(words.slice(k).join(" ") + ", " + words.slice(0, k).join(" "));
      }
    }
    return out;
  }

  // → { name, level } for the DB power a printed name refers to, or null.
  // The level is the Psion/Wilder list's when the power is on it (the
  // psi-like analogue of the SLA's Sorcerer/Wizard-first rule), else the
  // lowest list level.
  function resolvePower(raw) {
    if (!raw || !dbReady()) return null;
    for (const v of powerNameVariants(raw)) {
      let row = null;
      try {
        row = DB.queryOne(
          "SELECT name, data FROM entry WHERE type = 'power' AND LOWER(name) = ? LIMIT 1", [v]);
      } catch (e) { return null; }
      if (!row) continue;
      let lvl = null;
      try {
        const lv = JSON.parse(row.data || "{}").level;
        if (lv && typeof lv === "object") {
          const vals = Object.values(lv).map((x) => parseInt(x)).filter((x) => !isNaN(x));
          if ("Psion/Wilder" in lv && !isNaN(parseInt(lv["Psion/Wilder"]))) lvl = parseInt(lv["Psion/Wilder"]);
          else if (vals.length) lvl = Math.min.apply(null, vals);
        }
      } catch (e) { /* level stays null */ }
      return { name: row.name, level: lvl };
    }
    return null;
  }

  // The level a source's formula gives at `hd` Hit Dice. Handles the shapes
  // the DB carries on racial rows: an integer, "character_level", and the
  // printed manifester-level wording "1/2 Hit Dice (minimum 1st)" / "Hit Dice
  // (minimum 3rd)". Anything else → null (the field is left as-is).
  function evalLevelFormula(formula, hd) {
    if (formula == null || formula === "") return null;
    const f = String(formula).trim();
    if (/^\d+$/.test(f)) return parseInt(f, 10);
    if (f === "character_level") return hd;
    let m = f.match(/^1\/2\s+(?:the\s+\w+['’]s\s+)?Hit Dice\s*\(minimum\s+(\d+)/i);
    if (m) return Math.max(parseInt(m[1], 10), Math.floor(hd / 2));
    m = f.match(/^Hit Dice\s*\(minimum\s+(\d+)/i);
    if (m) return Math.max(parseInt(m[1], 10), hd);
    return null;
  }

  function charHD() {
    const v = parseInt(document.getElementById("char-level")?.value, 10);
    return (isNaN(v) || v < 1) ? 1 : v;
  }

  // ==========================================================================
  // One tab type. cfg: { type, title, note, nameLabel, placeholder, levelLabel,
  // listId, ensureDatalist(), lookupLevel(name), renderRules(name), addLabel,
  // infoTitle, emptyInfo }
  // ==========================================================================
  function makeInnateAbilityTab(cfg) {
    const SEL = `[data-caster-type='${cfg.type}']`;

    // Bonus-aware ability-mod fn, handed in by Spells.recalc (the same
    // getModWithBonuses the rest of the Spells tab uses). NOT
    // window.getAbilityMod — app.js never exposes that globally
    // (shadowcaster's reliance on it was a latent bug). Falls back to 0 until
    // the first recalc seeds it.
    let _getMod = null;

    function buildHTML(idx, data) {
      const slas = (Array.isArray(data.slas) && data.slas.length) ? data.slas : [{}];
      const rows = slas.map(slaRow).join("");
      return `
        <section class="section">
          <h2>${cfg.title}</h2>
          <p class="sla-note">${cfg.note}</p>
          <button class="btn-add sla-reset-all" type="button">Reset All Uses</button>
        </section>
        <div class="sla-list">${rows}</div>
        <button class="btn-add sla-add" type="button">${cfg.addLabel}</button>
      `;
    }

    function slaRow(s = {}) {
      const used = int(s.used || 0);
      const auto = s.dcAuto === false ? "0" : "1";
      // A formula-driven level is auto until the player types over it.
      const clAttrs = s.clFormula
        ? ` data-formula="${esc(s.clFormula)}" data-auto="${s.clAuto === false ? "0" : "1"}"`
          + ` title="${esc(s.clFormula)}"`
        : "";
      const cond = s.condition
        ? `<div class="sla-cond" data-condition="${esc(s.condition)}">${esc(s.condition)}</div>` : "";
      return `<div class="sla-entry" data-from-source="${esc(s.fromSource || "")}">
        <div class="sla-row">
          <div class="field sla-name-wrap"><label>${cfg.nameLabel}</label><input type="text" class="sla-name" list="${cfg.listId}" value="${esc(s.spell || "")}" placeholder="${cfg.placeholder}"></div>
          <div class="field field-sm"><label>Uses/Day</label><select class="sla-freq">${freqOptions(s.freq || "1")}</select></div>
          <div class="sla-checks" data-used="${used}"></div>
          <div class="field field-sm"><label>${cfg.levelLabel}</label><input type="number" class="sla-cl" min="0" value="${esc(s.casterLevel || "")}" placeholder="char"${clAttrs}></div>
          <div class="field field-sm"><label>Ability</label><select class="sla-ability">${abilityOptions(s.ability || "CHA")}</select></div>
          <div class="field field-sm"><label>Save DC</label><input type="number" class="sla-dc" value="${esc(s.dc || "")}" data-auto="${auto}"></div>
          <div class="field sla-src-wrap"><label>Source</label><input type="text" class="sla-source" value="${esc(s.source || "")}" placeholder="race / feat / class"></div>
          <button class="btn-feat-info sla-info" type="button" title="${cfg.infoTitle}" aria-expanded="false">ⓘ</button>
          ${typeof Buffs !== "undefined" ? Buffs.sendButtonHtml(cfg.type === "psilike" ? "psilike" : "sla") : ""}
          <button class="btn-remove sla-remove" type="button" title="Remove">X</button>
        </div>${cond}
      </div>`;
    }

    function rebuildChecks(entry) {
      const wrap = entry.querySelector(".sla-checks");
      if (!wrap) return;
      const freq = entry.querySelector(".sla-freq")?.value || "1";
      const used = int(wrap.dataset.used) || 0;
      if (freq === "at will") {
        wrap.innerHTML = `<span class="sla-unlimited" title="At will">∞</span>`;
        wrap.dataset.used = 0;
        return;
      }
      const total = int(freq);
      let html = "";
      for (let i = 0; i < total; i++) {
        html += `<input type="checkbox" class="sla-use-check"${i < used ? " checked" : ""}>`;
      }
      wrap.innerHTML = html || `<span class="sla-no-uses">—</span>`;
      wrap.querySelectorAll(".sla-use-check").forEach((cb) => {
        cb.addEventListener("change", () => {
          wrap.dataset.used = Array.from(wrap.querySelectorAll(".sla-use-check"))
            .filter((c) => c.checked).length;
        });
      });
    }

    // Compute + stamp the save DC unless the player has overridden it
    // (data-auto="0"). Reads the ability mod from the global recalc system.
    function recalcDC(entry) {
      const dcEl = entry.querySelector(".sla-dc");
      if (!dcEl || dcEl.dataset.auto === "0") return;
      const name = entry.querySelector(".sla-name")?.value || "";
      const lvl = cfg.lookupLevel(name);
      if (lvl == null) return;  // unknown — leave the field as-is
      const abil = entry.querySelector(".sla-ability")?.value || "CHA";
      let mod = 0;
      if (typeof _getMod === "function") {
        try { mod = _getMod(abil) || 0; } catch (e) { mod = 0; }
      }
      dcEl.value = String(10 + lvl + mod);  // programmatic set — no input event
    }

    // A formula-driven level follows the character; a level gate in the
    // printed condition ("at 9th level") greys the row until it is reached.
    function recalcLevel(entry) {
      const hd = charHD();
      const cl = entry.querySelector(".sla-cl");
      if (cl && cl.dataset.formula && cl.dataset.auto !== "0") {
        const v = evalLevelFormula(cl.dataset.formula, hd);
        if (v != null) cl.value = String(v);
      }
      const cond = entry.querySelector(".sla-cond")?.dataset.condition || "";
      const m = cond.match(/\bat\s+(\d+)(?:st|nd|rd|th)\s+level\b/i);
      const gated = !!(m && hd < parseInt(m[1], 10));
      entry.classList.toggle("sla-gated", gated);
      if (gated) entry.title = `Not yet: ${cond} (character level ${hd})`;
      else entry.removeAttribute("title");
    }

    // Per-row ⓘ rules panel: the spell's or power's rules text, rendered by
    // the same formatter the Spells / Psionics known-lists use so they match.
    // Transient (not persisted); auto-collapses when the name is edited so
    // stale text never sits under a renamed ability — mirrors the Feats-tab ⓘ.
    function collapseSlaRules(entry) {
      entry.querySelector(".feat-rules")?.remove();
      entry.querySelector(".sla-info")?.setAttribute("aria-expanded", "false");
    }
    function toggleSlaRules(entry) {
      if (entry.querySelector(".feat-rules")) { collapseSlaRules(entry); return; }
      const name = (entry.querySelector(".sla-name")?.value || "").trim();
      const panel = document.createElement("div");
      panel.className = "feat-rules";
      panel.innerHTML = name ? cfg.renderRules(name) : `<i>${cfg.emptyInfo}</i>`;
      entry.appendChild(panel);
      entry.querySelector(".sla-info")?.setAttribute("aria-expanded", "true");
    }

    function wireEntry(entry) {
      rebuildChecks(entry);
      recalcLevel(entry);
      recalcDC(entry);
      entry.querySelector(".sla-remove")?.addEventListener("click", () => entry.remove());
      entry.querySelector(".sla-info")?.addEventListener("click", () => toggleSlaRules(entry));
      entry.querySelector(".sla-freq")?.addEventListener("change", () => {
        const wrap = entry.querySelector(".sla-checks");
        if (wrap) wrap.dataset.used = 0;
        rebuildChecks(entry);
      });
      const nameEl = entry.querySelector(".sla-name");
      if (nameEl) {
        nameEl.addEventListener("input", () => { recalcDC(entry); collapseSlaRules(entry); });
        nameEl.addEventListener("change", () => recalcDC(entry));
      }
      entry.querySelector(".sla-ability")?.addEventListener("change", () => recalcDC(entry));
      const dc = entry.querySelector(".sla-dc");
      if (dc) {
        dc.addEventListener("input", () => {
          // Typing a value pins it (manual override); clearing re-enables auto.
          dc.dataset.auto = dc.value.trim() === "" ? "1" : "0";
          if (dc.dataset.auto === "1") recalcDC(entry);
        });
      }
      const cl = entry.querySelector(".sla-cl");
      if (cl && cl.dataset.formula) {
        cl.addEventListener("input", () => {
          // Same rule as the DC: a typed level pins it, clearing follows the
          // formula again.
          cl.dataset.auto = cl.value.trim() === "" ? "1" : "0";
          if (cl.dataset.auto === "1") recalcLevel(entry);
        });
      }
    }

    function wire(panel) {
      if (cfg.ensureDatalist) cfg.ensureDatalist();
      panel.querySelectorAll(".sla-entry").forEach((e) => wireEntry(e));
      panel.querySelector(".sla-add")?.addEventListener("click", () => {
        const list = panel.querySelector(".sla-list");
        const wrap = document.createElement("div");
        wrap.innerHTML = slaRow({});
        const entry = wrap.firstElementChild;
        list.appendChild(entry);
        wireEntry(entry);
      });
      panel.querySelector(".sla-reset-all")?.addEventListener("click", () => resetUses(panel));
    }

    // Clear every row's used marks. Shared by the panel's Reset button and
    // the sheet-wide Rest, which used to skip SLAs entirely (found auditing
    // every daily tracker for report rmwg1c0u8-7pm5).
    function resetUses(panel) {
      panel.querySelectorAll(".sla-checks").forEach((wrap) => {
        wrap.dataset.used = 0;
        wrap.querySelectorAll(".sla-use-check").forEach((cb) => { cb.checked = false; });
      });
    }

    // Re-compute every level and DC (called from Spells.recalc when ability
    // scores or the character level change, so a Cha bump or a level-up
    // reaches every row). Seeds the module's bonus-aware mod fn too.
    function refreshDCs(panel, getMod) {
      if (typeof getMod === "function") _getMod = getMod;
      panel.querySelectorAll(".sla-entry").forEach((e) => { recalcLevel(e); recalcDC(e); });
    }

    // ========================================================================
    // Auto-population from sources (race now; templates/classes later)
    // ========================================================================
    // Rows are PUSH-based, not pull-based: each row carries usage state that
    // must persist, so a source (e.g. a race) injects real rows tagged
    // data-from-source and reconciles them on change — mirroring how
    // race-picker manages Special Abilities (data-from-race) and bonus feats.

    function findOrCreatePanel() {
      let panel = document.querySelector(SEL);
      if (!panel && typeof Spells !== "undefined" && Spells.addCaster) {
        Spells.addCaster(cfg.type);
        panel = document.querySelector(SEL);
      }
      return panel;
    }

    // Drop transient fully-blank rows (no name, no source, not source-tagged)
    // so a freshly auto-created tab doesn't show an empty row above injected ones.
    function removeBlankRows(list) {
      list.querySelectorAll(".sla-entry").forEach((e) => {
        const hasName = (e.querySelector(".sla-name")?.value || "").trim();
        const hasSrc = (e.querySelector(".sla-source")?.value || "").trim();
        if (!hasName && !hasSrc && !e.dataset.fromSource) e.remove();
      });
    }

    // Remove auto-rows whose source tag exactly matches / starts with X.
    function clearSource(label) {
      document.querySelectorAll(`${SEL} .sla-entry`).forEach((e) => {
        if (e.dataset.fromSource === label) e.remove();
      });
    }
    function clearSourcePrefix(prefix) {
      document.querySelectorAll(`${SEL} .sla-entry`).forEach((e) => {
        if ((e.dataset.fromSource || "").startsWith(prefix)) e.remove();
      });
    }

    // Inject (replacing any rows already under this exact label) the rows for
    // a source. entries: [{spell, freq, casterLevel, clFormula?, ability,
    // condition?, source?}]. DC is left to auto-compute. No-op (and no tab
    // created) when entries is empty.
    function syncSource(label, entries) {
      clearSource(label);
      if (!entries || !entries.length) return;
      const panel = findOrCreatePanel();
      if (!panel) return;
      const list = panel.querySelector(".sla-list");
      if (!list) return;
      removeBlankRows(list);
      for (const e of entries) {
        const wrap = document.createElement("div");
        wrap.innerHTML = slaRow({
          spell: e.spell || "",
          freq: e.freq || "1",
          casterLevel: e.casterLevel || "",
          clFormula: e.clFormula || "",
          clAuto: true,
          ability: e.ability || "CHA",
          dc: "",
          dcAuto: true,
          source: e.source || label,
          fromSource: label,
          condition: e.condition || "",
          used: 0,
        });
        const entry = wrap.firstElementChild;
        list.appendChild(entry);
        wireEntry(entry);
      }
      refreshDCs(panel, _getMod);
    }

    function collect(panel) {
      const slas = [];
      panel.querySelectorAll(".sla-entry").forEach((entry) => {
        const spell = entry.querySelector(".sla-name")?.value || "";
        const source = entry.querySelector(".sla-source")?.value || "";
        const fromSource = entry.dataset.fromSource || "";
        // Skip rows that are entirely blank (no name, no source label).
        if (!spell.trim() && !source.trim() && !fromSource) return;
        const wrap = entry.querySelector(".sla-checks");
        const dcEl = entry.querySelector(".sla-dc");
        const clEl = entry.querySelector(".sla-cl");
        const row = {
          spell,
          freq: entry.querySelector(".sla-freq")?.value || "1",
          casterLevel: clEl?.value || "",
          ability: entry.querySelector(".sla-ability")?.value || "CHA",
          dc: dcEl ? dcEl.value : "",
          dcAuto: !(dcEl && dcEl.dataset.auto === "0"),
          source,
          fromSource,
          used: wrap ? int(wrap.dataset.used) : 0,
        };
        // Only rows that carry them — an SLA row saves exactly what it did.
        if (clEl && clEl.dataset.formula) {
          row.clFormula = clEl.dataset.formula;
          row.clAuto = clEl.dataset.auto !== "0";
        }
        const cond = entry.querySelector(".sla-cond")?.dataset.condition;
        if (cond) row.condition = cond;
        slas.push(row);
      });
      return { slas };
    }

    return { buildHTML, wire, collect, refreshDCs, syncSource, clearSource, clearSourcePrefix, resetUses };
  }

  // Shared spell-name datalist for the SLA tab, built once off the DB.
  let spellDatalistBuilt = false;
  function ensureSpellDatalist() {
    if (spellDatalistBuilt || !dbReady()) return;
    let dl = document.getElementById("sla-spell-options");
    if (!dl) {
      dl = document.createElement("datalist");
      dl.id = "sla-spell-options";
      document.body.appendChild(dl);
    }
    try {
      const rows = DB.query("SELECT DISTINCT name FROM entry WHERE type='spell' ORDER BY name COLLATE NOCASE");
      // No option.label — Firefox renders it as visible suggestion text
      // (see CLAUDE.md datalist note).
      dl.innerHTML = rows.map((r) => `<option value="${esc(r.name)}"></option>`).join("");
      spellDatalistBuilt = true;
    } catch (e) { /* degrade to free text */ }
  }

  function renderSpellRulesOr(name, missing) {
    if (typeof Spells !== "undefined" && typeof Spells.renderSpellRules === "function") {
      return Spells.renderSpellRules(name);
    }
    return missing;
  }

  const SLA = makeInnateAbilityTab({
    type: "sla",
    title: "Spell-Like Abilities",
    note: "Each ability tracks its own caster level, key ability, and save DC (sources differ). The DC auto-computes from the named spell (Sorcerer/Wizard → Cleric → Druid level) + the key-ability modifier; type a value to override, clear it to re-enable auto. Caster level defaults to character level when blank.",
    nameLabel: "Ability (mimicked spell)",
    placeholder: "e.g. Darkness",
    levelLabel: "CL",
    listId: "sla-spell-options",
    ensureDatalist: ensureSpellDatalist,
    lookupLevel: lookupSpellLevel,
    renderRules: (name) => renderSpellRulesOr(name, "<i>Spell rules unavailable (DB not loaded).</i>"),
    addLabel: "+ Add Spell-Like Ability",
    infoTitle: "Show spell rules",
    emptyInfo: "Enter a spell name above to see its rules text.",
  });

  const PsiLike = makeInnateAbilityTab({
    type: "psilike",
    title: "Psi-Like Abilities",
    note: "Each psi-like ability tracks its own manifester level, key ability, and save DC. The DC auto-computes as 10 + the power's level (the Psion/Wilder list first; a spell's level when the book names a spell) + the key-ability modifier (XPH p.184). Manifesting at the manifester level augments the power, which can raise the DC; type a value to override, clear it to re-enable auto. Manifester level defaults to character level when blank; a racial row follows its printed formula as you level.",
    nameLabel: "Ability (power)",
    placeholder: "e.g. Energy Ray",
    levelLabel: "ML",
    // power-picker builds #power-options for every power in the DB.
    listId: "power-options",
    ensureDatalist: null,
    lookupLevel: (name) => {
      const p = resolvePower(name);
      if (p && p.level != null) return p.level;
      return lookupSpellLevel(String(name || "").replace(/\s*\([^)]*\)\s*$/, ""));
    },
    renderRules: (name) => {
      const p = resolvePower(name);
      if (p && typeof Spells !== "undefined" && typeof Spells.renderPowerRules === "function") {
        return Spells.renderPowerRules(p.name, { psiLike: true });
      }
      if (!p && lookupSpellLevel(name) != null) {
        return renderSpellRulesOr(name, "<i>Rules unavailable (DB not loaded).</i>");
      }
      return p ? "<i>Power rules unavailable (DB not loaded).</i>"
        : `<i>No DB power or spell matches <b>${esc(name)}</b> (as printed; homebrew or another name).</i>`;
    },
    addLabel: "+ Add Psi-Like Ability",
    infoTitle: "Show power rules",
    emptyInfo: "Enter a power name above to see its rules text.",
  });

  return { SLA, PsiLike, resolvePower, powerNameVariants, evalLevelFormula };
})();

const SLA = _INNATE.SLA;
const PsiLike = _INNATE.PsiLike;
