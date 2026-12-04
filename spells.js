// D&D 3.5 Character Sheet - Spells Tab Module (Dynamic Sub-tabs)

const Spells = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);
  const int = (v) => parseInt(v) || 0;
  let casterIndex = 0;
  let _getAbilityMod = null;
  let _getBonusSpellMod = null;   // bonus spells: no Buff Stack rows (recalc)
  const SPELL_LABELS = ["0 (Cantrips)", "1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th"];
  const SPELL_LIST_LABELS = ["0-Level (Cantrips)", "1st Level", "2nd Level", "3rd Level", "4th Level", "5th Level", "6th Level", "7th Level", "8th Level", "9th Level"];
  const SPELL_SHORT = ["0", "1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th"];

  function spellOrd(i) { return i < SPELL_LABELS.length ? SPELL_LABELS[i] : i + "th"; }
  function spellListLabel(i) { return i < SPELL_LIST_LABELS.length ? SPELL_LIST_LABELS[i] : i + "th Level"; }
  function spellShort(i) { return i < SPELL_SHORT.length ? SPELL_SHORT[i] : i + "th"; }
  // --- Add a caster sub-tab (spellcasting or psionics) ---
  // ---- "Follow a class" control (report rms3ljwel-97us) ----------------
  //
  // A sub-tab added by hand with the "+ Spellcasting" / "+ Psionics" / …
  // buttons opens completely blank — every slot and count typed manually.
  // This row lets the player point it at a class + level and have the
  // picker fill the progression, using the same machinery the class picker
  // uses when it creates a panel itself.
  //
  // Rendered on every panel of a followable type, not just hand-made ones:
  // on a class-created panel it shows what the panel already follows and
  // lets the level be corrected, which is useful rather than redundant.
  // Panel types with no per-class progression (epic, spell-like abilities)
  // don't get it — there's nothing to follow.
  const FOLLOWABLE_TYPES = new Set([
    "spellcasting", "psionics", "maneuvers", "invocations",
    "binding", "shadowcaster",
  ]);

  function buildFollowClassHTML(type, data) {
    if (!FOLLOWABLE_TYPES.has(type)) return "";
    if (typeof ClassPicker === "undefined" ||
        typeof ClassPicker.getFollowableClasses !== "function") return "";
    const names = ClassPicker.getFollowableClasses(type) || [];
    if (!names.length) return "";
    const cur = data.followClass || "";
    const lvl = data.followLevel || "";
    const opts = ['<option value="">— none —</option>'].concat(
      names.map(n => `<option value="${escAttr(n)}"${n === cur ? " selected" : ""}>${escHtml(n)}</option>`)
    ).join("");
    // Deliberately NOT wrapped in `.field` — that class is a full-width
    // column flex, which stretched the button across the panel.
    return `
      <div class="caster-follow-row" style="display:flex;align-items:center;
           gap:0.4rem;flex-wrap:wrap;margin:0.35rem 0 0.15rem">
        <label style="opacity:0.75;font-size:0.85em;white-space:nowrap"
               title="Fill this tab's progression from a class's table. Use when the tab isn't tied to an applied class — a creature's innate casting, an NPC block, a borrowed progression.">Follow class</label>
        <select class="caster-follow-class" style="max-width:14rem">${opts}</select>
        <label style="opacity:0.75;font-size:0.85em">Level</label>
        <input type="number" class="caster-follow-level" min="1" max="20"
               value="${escAttr(lvl)}" style="width:4rem">
        <button type="button" class="btn-add caster-follow-apply"
                style="width:auto;flex:0 0 auto;padding:0.15rem 0.6rem">Fill from class</button>
        <span class="caster-follow-note" style="opacity:0.8;font-size:0.85em"></span>
      </div>`;
  }

  function escHtml(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;")
      .replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function escAttr(s) { return escHtml(s).replace(/"/g, "&quot;"); }

  // The panel's TOGGLES row — the `.spell-header` carrying the `.mi-toggle`
  // checkboxes (Specialist / Domain Access / Mantle Access / …), NOT the
  // first `.spell-header`, which on a spellcasting panel is the caster-level
  // field row. Panel types that have no toggles row yet get one.
  function togglesRowFor(panel, before) {
    const rows = panel.querySelectorAll(".spell-header");
    for (const r of rows) if (r.querySelector(".mi-toggle")) return r;
    // No toggles row of its own (invocations / maneuvers / binding /
    // shadowcaster). Create one WHERE SPELLCASTING AND PSIONICS KEEP THEIRS:
    // at the end of the panel's first <section>, under its heading and field
    // rows. Inserting at panel top level instead floated it above the section
    // heading, so those tabs' toggles sat in a different place from the two
    // that already had them.
    const fresh = document.createElement("div");
    fresh.className = "spell-header";
    fresh.style.marginTop = "0.5rem";
    const section = panel.querySelector(".section");
    if (section) {
      // After the section's FIELD rows, not at its very end — Shadowcasting
      // closes with a "Reset All Uses" action button, and appending blindly
      // put the toggles below it instead of with the fields.
      const fieldRows = [...section.children].filter(
        (c) => c.classList.contains("info-grid") || c.classList.contains("spell-header"));
      const anchor = fieldRows[fieldRows.length - 1];
      if (anchor) anchor.insertAdjacentElement("afterend", fresh);
      else section.appendChild(fresh);
    } else {
      before.parentNode.insertBefore(fresh, before);
    }
    return fresh;
  }

  // Hide the follow-class row behind a checkbox in the panel's toggles row,
  // matching Domain Access / Mantle Access (Ryan, 2026-07-31 — the always-on
  // row cluttered the top of every panel). The row also MOVES to sit directly
  // under that toggle, since it's built up with the notes field at the top of
  // the panel but belongs with the section it's controlled by.
  function installFollowClassSection(panel, type, data) {
    if (!FOLLOWABLE_TYPES.has(type)) return;
    const row = panel.querySelector(".caster-follow-row");
    if (!row) return;
    const on = !!data.followOpen;
    row.style.display = on ? "" : "none";
    const header = togglesRowFor(panel, row);
    const label = document.createElement("label");
    label.className = "mi-toggle";
    label.innerHTML = '<input type="checkbox" class="caster-follow-toggle"'
      + (on ? " checked" : "") + "> Follow Class";
    header.appendChild(label);
    header.insertAdjacentElement("afterend", row);
    label.querySelector("input").addEventListener("change", (ev) => {
      row.style.display = ev.target.checked ? "" : "none";
    });
  }

  // Delegated so it covers every panel, including ones built later.
  document.addEventListener("click", (ev) => {
    const btn = ev.target.closest?.(".caster-follow-apply");
    if (!btn) return;
    const panel = btn.closest(".inner-tab-content");
    if (!panel) return;
    const cls = panel.querySelector(".caster-follow-class")?.value || "";
    const lvl = panel.querySelector(".caster-follow-level")?.value || "";
    const note = panel.querySelector(".caster-follow-note");
    const say = (msg, ok) => {
      if (!note) return;
      note.textContent = msg;
      note.style.color = ok ? "#7a9" : "#c88";
      setTimeout(() => { note.textContent = ""; }, 6000);
    };
    if (!cls) return say("Pick a class first.", false);
    if (!lvl) return say("Enter a class level.", false);
    const res = (typeof ClassPicker !== "undefined" && ClassPicker.fillPanelFromClass)
      ? ClassPicker.fillPanelFromClass(panel, cls, lvl) : null;
    // The spellcasting path rebuilds the panel's innards, so re-read the
    // controls from the (possibly replaced) DOM before reporting.
    if (res) {
      const sel = panel.querySelector(".caster-follow-class");
      const lv = panel.querySelector(".caster-follow-level");
      if (sel) sel.value = cls;
      if (lv) lv.value = lvl;
      const n2 = panel.querySelector(".caster-follow-note");
      if (n2) {
        n2.textContent = res; n2.style.color = "#7a9";
        setTimeout(() => { n2.textContent = ""; }, 6000);
      }
      try { Spells.recalc(); } catch (e) { /* non-fatal */ }
      // Let in-panel pickers react (power-picker auto-filters its class
      // list to the followed class — report rmsfgv0x8).
      panel.dispatchEvent(new CustomEvent("caster-follow-applied", {
        bubbles: true,
        detail: { type: panel.dataset.casterType, className: cls, level: lvl },
      }));
    } else {
      say(`${cls} has no progression for this tab at level ${lvl}.`, false);
    }
  });

  function addCaster(type, data = {}) {
    const idx = casterIndex++;
    const DEFAULT_NAMES = { spellcasting: "Spellcasting", psionics: "Psionics", maneuvers: "Maneuvers", epic: "Epic Spellcasting", binding: "Binding", shadowcaster: "Shadowcasting", invocations: "Invocations", sla: "Spell-Like Abilities", psilike: "Psi-Like Abilities" };
    const defaultName = DEFAULT_NAMES[type] || type;
    const name = data.name || defaultName;

    // Create inner-tab button
    const tabBar = $("#spells-tab-bar");
    const btn = document.createElement("button");
    btn.className = "inner-tab";
    btn.dataset.casterIdx = idx;
    btn.textContent = name;
    btn.addEventListener("click", () => switchCaster(idx));
    btn.addEventListener("dblclick", () => renameCaster(btn));
    tabBar.appendChild(btn);

    // Create content panel
    const container = $("#spells-content");
    const panel = document.createElement("div");
    panel.className = "inner-tab-content";
    panel.id = `caster-${idx}`;
    panel.dataset.casterType = type;
    // The tab's class name. Stamped because the cross-class caster-level
    // toggle needs to tell ClassPicker WHICH class entry the ruling is for,
    // and the name otherwise lives only in the tab button's text.
    panel.dataset.casterName = name;
    // The saved RAW/RAI caster-level ruling, stashed where the post-load pass
    // can find it.
    //
    // The toggle's checkbox is only RENDERED when `data.clAltLabel` is
    // supplied, and only class-picker's upsertSpellcastingPanel supplies it —
    // i.e. only when a class is applied. Building this panel from a SAVE
    // therefore produced no checkbox at all, so the persisted `clCountsAlt`
    // had nowhere to land and the ruling silently reverted to RAW on every
    // load. Stamping it here keeps the saved value's ONE home
    // (`casters[].clCountsAlt`) while letting class-picker restore both the
    // control and the model after the panels exist.
    if (data && data.clCountsAlt) panel.dataset.clCountsAlt = "1";

    // Sub-tab notes field (for differentiating multiple tabs of same type).
    // Multi-line textarea — auto-expands to fit content via app.js's
    // autoExpandAll() rebind on load.
    const notesHTML = `<div class="field caster-notes-field"><label>Notes</label><textarea class="caster-notes auto-expand" rows="1" placeholder="e.g. Cleric spells, Arcane Trickster, etc.">${data.notes || ""}</textarea></div>`
      + buildFollowClassHTML(type, data);

    if (type === "spellcasting") {
      panel.innerHTML = notesHTML + buildSpellcastingHTML(idx, data);
      container.appendChild(panel);
      panel._casterData = data;
      buildSpellLists(idx, panel);
      wireLevelTabs(panel);
      wireSpecialistDomainToggles(panel);
      refreshMetamagicReference(panel);
      // Sync ✨ button visibility for any rows created during build.
      refreshAllKnownRowMetamagicVis();
    } else if (type === "psionics") {
      panel.innerHTML = notesHTML + buildPsionicsHTML(idx, data);
      container.appendChild(panel);
      // Stamp the saved power-picker class filter; power-picker's async panel
      // observer reads this dataset when it injects the picker bar (rmsnd87u6).
      if (data.ppClass) panel.dataset.ppClass = data.ppClass;
      buildPsiPowerLists(idx, panel);
      wireLevelTabs(panel);
      wireMantleEntries(panel, data);
      wireMantleToggle(panel);
      // The panel follows the Max Power Level field, both on load (a saved
      // manifester re-opens showing only what it can reach) and whenever the
      // player edits the number.
      const psiMaxEl = panel.querySelector(".psi-max-level");
      if (psiMaxEl) {
        psiMaxEl.addEventListener("input", () => syncPsiMaxLevel(panel));
        syncPsiMaxLevel(panel);
      }
    } else if (type === "maneuvers") {
      panel.innerHTML = notesHTML + buildManeuversHTML(idx, data);
      container.appendChild(panel);
      buildManeuverLists(idx, panel);
      wireReadiedManeuvers(panel, data);
      wireLevelTabs(panel);
    } else if (type === "epic") {
      panel.innerHTML = notesHTML + buildEpicHTML(idx, data);
      container.appendChild(panel);
      wireEpicSpells(panel);
    } else if (type === "binding") {
      panel.innerHTML = notesHTML + buildBindingHTML(idx, data);
      container.appendChild(panel);
      wireBindingVestiges(panel);
    } else if (type === "invocations") {
      panel.innerHTML = notesHTML + buildInvocationsHTML(idx, data);
      container.appendChild(panel);
      panel._casterData = data;
      // Stamp the panel's class so invocation-picker can filter to the
      // invocations this class can take (Warlock vs Dragonfire Adept).
      if (data.invoClass) panel.dataset.invoClass = data.invoClass;
      buildInvocationLists(idx, panel);
      wireLevelTabs(panel);
    } else if (type === "shadowcaster") {
      panel.innerHTML = notesHTML + Shadowcaster.buildHTML(idx, data);
      container.appendChild(panel);
      Shadowcaster.wire(panel);
    } else if (type === "sla") {
      panel.innerHTML = notesHTML + SLA.buildHTML(idx, data);
      container.appendChild(panel);
      SLA.wire(panel);
    } else if (type === "psilike") {
      // Same module as the SLA tab, its own caster type (sla.js).
      panel.innerHTML = notesHTML + PsiLike.buildHTML(idx, data);
      container.appendChild(panel);
      PsiLike.wire(panel);
    }

    // Tuck the follow-class row behind a toggle in the panel's own toggles
    // row, next to Domain Access / Mantle Access / Show Prepared.
    installFollowClassSection(panel, type, data);

    // Restore race-owned racial-initiation markers (saved by collectData) so a
    // loaded racial panel keeps its stacking identity + teardown behavior.
    if (data.fromRace) {
      panel.dataset.fromRace = "1";
      panel.dataset.racialBase = data.racialBase || "";
      panel.dataset.racialAsClass = data.racialAsClass || "";
      panel.dataset.racialStacksWith = data.racialStacksWith || "";
      if (data.racialDiscipline) panel.dataset.racialDiscipline = data.racialDiscipline;
      if (data.raceShared) panel.dataset.raceShared = "1";
    }

    // Add remove button to tab
    const removeBtn = document.createElement("span");
    removeBtn.className = "caster-tab-remove";
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (confirm(`Remove "${btn.textContent.replace("×", "").trim()}"?`)) {
        btn.remove();
        panel.remove();
        // Activate first remaining tab if any
        const first = tabBar.querySelector(".inner-tab");
        if (first) first.click();
      }
    });
    btn.appendChild(removeBtn);

    // Activate this new tab
    switchCaster(idx);
    if (_getAbilityMod) recalc(_getAbilityMod);
    return idx;
  }
  // Programmatic panel removal (no confirm) — for AUTO-spawned panels (e.g.
  // racial casting) that a race switch must tear down. Mirrors the × handler.
  function removeCaster(idx) {
    const panel = document.getElementById(`caster-${idx}`);
    const tab = document.querySelector(`.inner-tab[data-caster-idx="${idx}"]`);
    if (panel) panel.remove();
    if (tab) tab.remove();
    const first = $("#spells-tab-bar") && $("#spells-tab-bar").querySelector(".inner-tab");
    if (first) first.click();
  }
  function switchCaster(idx) {
    $$(".inner-tab[data-caster-idx]").forEach((t) => t.classList.remove("active"));
    $$("#spells-content > .inner-tab-content").forEach((c) => c.classList.remove("active"));
    const btn = $(`.inner-tab[data-caster-idx="${idx}"]`);
    const panel = $(`#caster-${idx}`);
    if (btn) btn.classList.add("active");
    if (panel) panel.classList.add("active");
    setTimeout(() => window.autoExpandAll && window.autoExpandAll(), 10);
  }
  function renameCaster(btn) {
    const removeSpan = btn.querySelector(".caster-tab-remove");
    const currentName = btn.textContent.replace("×", "").trim();
    const newName = prompt("Rename tab:", currentName);
    if (newName && newName.trim()) {
      btn.textContent = newName.trim();
      btn.appendChild(removeSpan);
    }
  }
  function buildAbilityOptions(selected, includePhysical = true) {
    let abilities = ["", "INT", "WIS", "CHA"];
    let labels = ["-- None --", "Intelligence", "Wisdom", "Charisma"];
    if (includePhysical) {
      abilities.push("STR", "DEX", "CON");
      labels.push("Strength", "Dexterity", "Constitution");
    }
    return abilities.map((ab, i) =>
      `<option value="${ab}"${ab === selected ? " selected" : ""}>${labels[i]}</option>`
    ).join("");
  }
  // Classes whose Known list IS literally a spellbook. The column
  // header reads "Spellbook" instead of "Known" so the UI matches
  // the in-fiction object. Detection is by tab name (data.name);
  // user-renamed tabs lose the relabel — acceptable tradeoff vs.
  // cross-module dataset stamping for a cosmetic-only tweak.
  const SPELLBOOK_CLASS_NAMES = new Set([
    'Wizard', 'Wu Jen', 'Archivist',
  ]);
  function isSpellbookCaster(data) {
    return !!(data && SPELLBOOK_CLASS_NAMES.has(data.name));
  }
  function knownLabelFor(data) {
    return isSpellbookCaster(data) ? 'Spellbook' : 'Known';
  }

  // PHB 3.5 schools of magic. Wizard specialty + prohibited fields
  // were free-text before — typos like "Necromany" left bonuses
  // unverifiable. Dropdowns hard-constrain to the canonical eight.
  // Universal is listed but disabled in select rendering because it
  // can't be picked as a specialty (and isn't prohibitable per RAW).
  const SPELL_SCHOOLS = [
    'Abjuration', 'Conjuration', 'Divination', 'Enchantment',
    'Evocation', 'Illusion', 'Necromancy', 'Transmutation',
  ];
  function schoolOptionsHTML(selected) {
    const sel = String(selected || '');
    const opts = ['<option value=""></option>'];
    for (const s of SPELL_SCHOOLS) {
      const isSel = sel.toLowerCase() === s.toLowerCase() ? ' selected' : '';
      opts.push(`<option value="${s}"${isSel}>${s}</option>`);
    }
    return opts.join('');
  }

  // --- Spellcasting HTML builder ---
  function buildSpellcastingHTML(idx, data) {
    const domainVis = data.domainAccess ? "" : "display:none";
    const specVis = data.specialist ? "" : "display:none";
    const maxLevel = data.maxLevel || 9;
    const rows = [];
    for (let i = 0; i <= maxLevel; i++) {
      const hasBonusSlot = i >= 1;
      rows.push(`<tr>
        <td>${spellOrd(i)}</td>
        <td><input type="number" class="sc-known" data-lvl="${i}" min="0" value="${data[`known-${i}`] || ""}"></td>
        <td><span class="sc-dc calc-field" data-lvl="${i}">--</span></td>
        <td><input type="number" class="sc-per-day" data-lvl="${i}" min="0" value="${data[`perDay-${i}`] || ""}"></td>
        <td><input type="number" class="sc-bonus" data-lvl="${i}" min="0" value="${data[`bonus-${i}`] || ""}"></td>
        <td class="sc-domain-col" style="${domainVis}">${hasBonusSlot ? `<input type="number" class="sc-domain-slots" data-lvl="${i}" min="0" value="${data[`domain-${i}`] || ""}">` : ""}</td>
        <td class="sc-specialist-col" style="${specVis}">${hasBonusSlot ? `<input type="number" class="sc-specialist-slots" data-lvl="${i}" min="0" value="${data[`specialist-${i}`] || ""}">` : ""}</td>
        <td><input type="number" class="sc-extra" data-lvl="${i}" min="0" value="${data[`extra-${i}`] || ""}"
                   title="Extra slots from feats, items, irregular PrCs, etc. Survives class re-apply; not auto-overwritten."></td>
        <td><input type="number" class="sc-used" data-lvl="${i}" min="0" value="${data[`used-${i}`] || "0"}"></td>
        <td><span class="sc-remain calc-field" data-lvl="${i}">--</span></td>
      </tr>`);
    }

    const levelTabs = Array.from({ length: maxLevel + 1 }, (_, i) =>
      `<button class="spell-level-tab${i === 0 ? " active" : ""}" data-level="${i}">${spellShort(i)}</button>`
    ).join("");

    // Build prohibited schools list
    const prohibitedSchools = data.prohibitedSchools || [];
    // Legacy migration: pull from old prohibited1/prohibited2 fields
    if (prohibitedSchools.length === 0) {
      if (data.prohibited1) prohibitedSchools.push(data.prohibited1);
      if (data.prohibited2) prohibitedSchools.push(data.prohibited2);
    }
    // Default to one empty entry
    if (prohibitedSchools.length === 0) prohibitedSchools.push("");

    const prohibitedHTML = prohibitedSchools.map((s) =>
      `<div class="prohibited-entry"><select class="sc-prohibited">${schoolOptionsHTML(s)}</select><button class="btn-remove sc-remove-prohibited" title="Remove">X</button></div>`
    ).join("");

    // Show-prepared default: spontaneous casters (Sorcerer, Bard, Beguiler,
    // etc.) typically don't need a separate prepared column, so the
    // checkbox starts unchecked for them. Prepared casters (Wizard,
    // Cleric, Druid, etc.) default to checked. The user can toggle either
    // way per panel; the choice persists via `showPrepared` in the saved
    // data.
    const showPrepared = data.showPrepared !== undefined
      ? !!data.showPrepared
      : true;
    // Spells Known list visibility — defaults on; Cleric / Druid /
    // other prepared-from-list casters (who can prepare any spell on
    // their list) typically turn this off.
    const showKnown = data.showKnown !== undefined
      ? !!data.showKnown
      : true;
    return `
      <section class="section">
        <h2>Spellcasting</h2>
        <div class="sc-spontaneous-mm-warning" style="display:none;
             margin-bottom:0.5rem;padding:0.4rem 0.6rem;
             background:rgba(170,140,80,0.15);
             border-left:3px solid #c98;color:#dba;font-size:0.85em">
          ⚠ <b>Spontaneous metamagic:</b> applying metamagic feats at
          cast time takes one step longer than the spell's normal
          action (standard → full-round; full-round → 1 round).
          Quickened spells still use a swift action.
        </div>
        <details class="sc-metamagic-ref" style="display:none;
                 margin-bottom:0.5rem;padding:0.4rem 0.6rem;
                 background:rgba(var(--overlay-rgb), 0.03);
                 border-left:2px solid var(--steel);border-radius:0 3px 3px 0">
          <summary style="cursor:pointer;font-size:0.9em;color:var(--blue-cce)">
            Metamagic Reference
            <span class="sc-mm-ref-count" style="opacity:0.6"></span>
          </summary>
          <div class="sc-mm-ref-body" style="margin-top:0.4rem;font-size:0.85em;color:var(--slate-ccd)"></div>
          <!-- v2 Phase B: round + day usage trackers. Surfaced inside
               the Reference panel so they share visibility with the
               feat list. The two counters are independent: the round
               counter is a free-form int (player updates each turn),
               and the daily-reset button strips "[Used today]"
               markers from all Sudden* feats. -->
          <div class="sc-mm-trackers" style="display:none;
               margin-top:0.5rem;padding-top:0.4rem;
               border-top:1px solid rgba(var(--overlay-rgb), 0.08);
               font-size:0.85em;color:var(--slate-ccd);
               display:flex;flex-wrap:wrap;gap:1rem;align-items:center">
            <label style="display:flex;align-items:center;gap:0.4rem">
              Quickened this round:
              <input type="number" class="sc-quickened-this-round"
                     min="0" max="9" value="${data.quickenedThisRound || 0}"
                     style="width:3rem">
              <button class="btn-feat-info sc-quickened-reset"
                      title="Reset to 0 (start of next round)">
                ↻
              </button>
            </label>
            <button class="btn-feat-info sc-mm-reset-daily" style="font-size:0.85em"
                    title="Strip [Used today] marker from every Sudden* feat. Use after a long rest.">
              Reset Sudden* daily uses
            </button>
          </div>
        </details>
        <div class="spell-header">
          <div class="field field-sm"><label>Caster Level</label><input type="number" class="sc-caster-level" min="1" value="${data.casterLevel || ""}"${data.clDerivation ? ` title="${escAttr(data.clDerivation)}"` : ""}><span class="sc-cl-bonus derived-note" hidden></span>${data.clDerivation ? `<span class="sc-cl-derivation derived-note">${escHtml(data.clDerivation)}</span>` : ""}${data.clAltLabel ? `<label class="sc-cl-alt-wrap" title="${escAttr(data.clAltLabel + (data.clAltNote ? " — " + data.clAltNote : ""))}"><input type="checkbox" class="sc-cl-alt"${data.clAlt ? " checked" : ""}><span>RAI</span></label>` : ""}</div>
          <div class="field"><label>Spellcasting Ability</label><select class="sc-ability">${buildAbilityOptions(data.ability || "", false)}</select></div>
          <div class="field"
               title="Optional override. Set ONLY for classes whose bonus spells per day use a different ability than DCs (Favored Soul: CHA bonus / WIS DC; Spirit Shaman: WIS bonus / CHA DC). Leave blank for everyone else — bonus spells fall back to Spellcasting Ability.">
            <label>Bonus Spell Ability <span style="opacity:.6;font-weight:normal">(if different)</span></label>
            <select class="sc-bonus-ability">${buildAbilityOptions(data.bonusAbility || "", true)}</select>
          </div>
          <!-- Hand-added panels only (class-picker shows it): which advancers may
               pick this panel. Unset falls back to what the panel's class name
               says; "both" is for casting granted as two lists at once. -->
          <div class="field sc-casting-type-field" hidden
               title="Which prestige classes can advance this tab: an arcane advancer takes an arcane tab, a divine one a divine tab. Left unset, the sheet reads it from the class this tab follows or is named for, and typed advancers skip a tab it cannot read.">
            <label>Casting Type</label>
            <select class="sc-casting-type">${[["", "— not set —"], ["arcane", "Arcane"], ["divine", "Divine"], ["both", "Arcane and divine"]].map(([v, l]) => `<option value="${v}"${(data.castingType || "") === v ? " selected" : ""}>${l}</option>`).join("")}</select>
          </div>
          <div class="field"><label>Arcane Spell Failure %</label><span class="sc-spell-fail calc-field">0%</span></div>
          <!-- Derived, from shaped soulmelds (and later, anything else that
               grants them). Chips rather than fields because the sheet is
               adding to numbers the player owns: a caster level it does not
               know the class breakdown of, and a DC that is per-spell-level. -->
          <div class="field sc-derived-field" hidden><label>Save DC</label><span class="sc-dc-bonus derived-note"></span></div>
          <div class="field sc-derived-field" hidden><label>Spell Damage</label><span class="sc-dmg-bonus derived-note"></span></div>
          <div class="field"><label>Conditional Modifiers</label><textarea class="sc-conditional" rows="1">${data.conditional || ""}</textarea></div>
        </div>
        <div class="spell-header" style="margin-top:0.5rem">
          <label class="mi-toggle"><input type="checkbox" class="sc-specialist-toggle" ${data.specialist ? "checked" : ""}> Specialist</label>
          <label class="mi-toggle"><input type="checkbox" class="sc-domain-toggle" ${data.domainAccess ? "checked" : ""}> Domain Access</label>
          <label class="mi-toggle"><input type="checkbox" class="sc-show-known" ${showKnown ? "checked" : ""}> Show ${isSpellbookCaster(data) ? "Spellbook" : "Spells Known"}</label>
          <label class="mi-toggle"><input type="checkbox" class="sc-show-prepared" ${showPrepared ? "checked" : ""}> Show Prepared</label>
        </div>
        <div class="sc-specialist-section" style="${specVis}">
          <div class="info-grid">
            <div class="field"><label>Specialty School</label><select class="sc-specialty-school" title="+2 on Spellcraft checks for this school">${schoolOptionsHTML(data.specialtySchool)}</select></div>
          </div>
          <div class="sc-prohibited-list">
            <label>Prohibited Schools</label>
            ${prohibitedHTML}
            <button class="btn-add sc-add-prohibited" style="margin-top:0.3rem">+ Add Prohibited School</button>
          </div>
        </div>
        <div class="sc-domain-section" style="${domainVis}">
          <div class="sc-domain-list"></div>
          <button class="btn-add sc-add-domain" style="margin-top:0.3rem">+ Add Domain</button>
        </div>
        <div class="spellcasting-2col">
          <div class="spellcasting-list-col">
            <h3>Spell List &amp; Prepared</h3>
            <div class="spell-list-tabs">${levelTabs}</div>
            <div class="sc-spell-lists"></div>
          </div>
          <div class="spellcasting-slot-col">
            <h3>Slots / DCs</h3>
            <table class="spell-slots-table" data-max-level="${maxLevel}">
              <thead><tr>
                <th>Lvl</th><th>Known</th><th>DC</th><th>/Day</th><th>Bonus</th>
                <th class="sc-domain-col" style="${domainVis}">Dom</th>
                <th class="sc-specialist-col" style="${specVis}">Spec</th>
                <th title="Extra slots from feats / items / irregular PrCs">Extra</th>
                <th>Used</th><th>Left</th>
              </tr></thead>
              <tbody>${rows.join("")}</tbody>
            </table>
            <div style="display:flex;flex-direction:column;gap:0.3rem;margin-top:0.5rem">
              <button class="btn-add sc-add-level">+ Add Spell Level</button>
              <button class="btn-add sc-reset-slots">Reset Expended Slots</button>
            </div>
          </div>
        </div>
      </section>
    `;
  }
  function buildSpellLists(idx, panel) {
    const container = panel.querySelector(".sc-spell-lists");
    const maxLevel = int(panel.querySelector(".spell-slots-table")?.dataset.maxLevel || 9);
    const data = panel._casterData || {};
    for (let i = 0; i <= maxLevel; i++) {
      appendSpellListDiv(container, i, i === 0, data);
    }

    panel.querySelector(".sc-reset-slots").addEventListener("click", () => {
      panel.querySelectorAll(".sc-used").forEach((el) => { el.value = 0; });
      // The per-spell "used" checkmarks track the same daily expenditure
      // the slot counts do — a rest clears both together.
      panel.querySelectorAll(".sc-prep-used:checked").forEach((cb) => {
        cb.checked = false;
        const list = cb.closest(".sc-prepared-list");
        if (list) updatePreparedCount(panel, int(list.dataset.lvl), null);
      });
      recalc();
    });

    panel.querySelector(".sc-add-level").addEventListener("click", () => {
      addSpellcastingLevel(panel);
    });
  }
  function appendSpellListDiv(container, i, active, data) {
    const lbl = spellListLabel(i);
    const knownLbl = knownLabelFor(data || {});
    const div = document.createElement("div");
    div.className = `spell-list-content${active ? " active" : ""}`;
    div.dataset.level = i;
    div.innerHTML = `
      <div class="two-column">
        <div class="column sc-known-col">
          <h3>${lbl} - ${knownLbl}
            <span class="sc-known-count" data-lvl="${i}"></span>
          </h3>
          <div class="sc-known-list" data-lvl="${i}"></div>
          <button class="btn-add sc-add-known" data-lvl="${i}" style="margin-top:0.3rem">+ Add Spell</button>
        </div>
        <div class="column sc-prepared-col">
          <h3>${lbl} - Prepared Spells
            <span class="sc-prepared-count" data-lvl="${i}"
                  title="Prepared spells / total slots — shows when you're under or over-prepared."></span>
          </h3>
          <!-- v2 Phase C structural-restructure (2026-05-19): Prepared
               is a structured row list (mirroring the Known column).
               Legacy textarea saves migrate via loadData. See
               createPreparedRow + addPreparedSpell. -->
          <div class="sc-prepared-list" data-lvl="${i}"></div>
          <button class="btn-add sc-add-prepared" data-lvl="${i}" style="margin-top:0.3rem">+ Add Prepared Spell</button>
        </div>
      </div>
    `;
    container.appendChild(div);
    // Wire + Add Spell button to insert an empty row.
    div.querySelector(".sc-add-known").addEventListener("click", () => {
      const row = createKnownRow(div.querySelector(`.sc-known-list[data-lvl="${i}"]`), i, "");
      row.querySelector(".sc-known-name").focus();
    });
    div.querySelector(".sc-add-prepared").addEventListener("click", () => {
      const panel2 = div.closest("[data-caster-type='spellcasting']");
      const row = createPreparedRow(
        div.querySelector(`.sc-prepared-list[data-lvl="${i}"]`),
        i, { baseName: "", metamagic: [], used: false });
      row.querySelector(".sc-prep-name").focus();
      if (panel2) updatePreparedCount(panel2, i, null);
    });
  }

  // v2 Phase C structural-restructure (2026-05-19): build a single
  // Prepared-spell row. Each row carries its metamagic state in
  // data-* attributes so the ✏ Edit button can reopen the preparer
  // pre-populated without re-parsing the rendered name.
  //
  // Row shape (data-* attributes):
  //   data-base="Fireball"
  //   data-metamagic='["Empower Spell","Maximize Spell"]'  (JSON)
  //   data-heighten-target="5"  (if Heighten in metamagic; else "")
  //   data-sanctum-in="0"|"1"   (if Sanctum in metamagic; else "0")
  //
  // The display name is computed from these via
  // MetamagicPreparer.renderPreparedLine (or just the base name when
  // no metamagic). Auto-updates whenever metamagic state changes.
  //
  // `data`: { baseName, metamagic, heightenTarget?, sanctumIn?, used }
  function createPreparedRow(listEl, lvl, data) {
    data = data || {};
    const baseName = data.baseName || "";
    const metamagic = Array.isArray(data.metamagic) ? data.metamagic : [];
    const heightenTarget = data.heightenTarget ?? null;
    const sanctumIn = !!data.sanctumIn;
    const used = !!data.used;

    const row = document.createElement("div");
    row.className = "sc-prepared-row";
    row.dataset.base = baseName;
    row.dataset.metamagic = JSON.stringify(metamagic);
    row.dataset.heightenTarget = heightenTarget !== null ? String(heightenTarget) : "";
    row.dataset.sanctumIn = sanctumIn ? "1" : "0";

    // Compute the rendered display name (without the [X] used prefix —
    // the checkbox handles that visually).
    const displayName = (typeof MetamagicPreparer !== "undefined")
      ? MetamagicPreparer.renderPreparedLine({
          name: baseName,
          metamagic, heightenTarget, sanctumIn, used: false,
        })
      : baseName;

    const hasMM = metamagic.length > 0;

    row.innerHTML =
      `<input type="checkbox" class="sc-prep-used"${used ? " checked" : ""} ` +
      `title="Mark as used / expended for the day">` +
      `<input type="text" class="sc-prep-name" value="${escapeAttr(displayName)}" ` +
      `placeholder="Spell name" autocomplete="off">` +
      `<button class="btn-feat-info sc-prep-info" title="Show rules">ⓘ</button>` +
      `<button class="btn-feat-info sc-prep-edit-mm" title="Edit metamagic" ` +
      `style="display:${hasMM ? '' : 'none'}">✏</button>` +
      (typeof Buffs !== "undefined" ? Buffs.sendButtonHtml("spell") : "") +
      `<button class="btn-remove sc-prep-remove" title="Remove">X</button>`;
    listEl.appendChild(row);

    const usedCb   = row.querySelector(".sc-prep-used");
    const nameInp  = row.querySelector(".sc-prep-name");
    const infoBtn  = row.querySelector(".sc-prep-info");
    const editBtn  = row.querySelector(".sc-prep-edit-mm");
    const rmBtn    = row.querySelector(".sc-prep-remove");
    const panel    = listEl.closest("[data-caster-type='spellcasting']");

    // Used checkbox: sync the level's expended-slot count as a DELTA
    // (+1 on check, -1 on uncheck, floored at 0) rather than a recount,
    // so manual slot adjustments (spontaneous cure conversions, slots
    // burned on non-prepared casting) survive alongside the checkboxes.
    // Load-time restores set the checked attribute without firing
    // `change`, so saved used-counts stay authoritative on load.
    usedCb.addEventListener("change", () => {
      const usedInp = panel?.querySelector(`.sc-used[data-lvl="${lvl}"]`);
      if (usedInp) {
        usedInp.value = Math.max(0, int(usedInp.value) + (usedCb.checked ? 1 : -1));
        recalc();
      }
      if (panel) updatePreparedCount(panel, lvl, null);
    });

    // Name input: when the user edits manually, treat as freehand —
    // clear the metamagic chips since the name no longer reflects them.
    // (Most users either freehand a plain spell name or use the picker;
    // mixing the two without acknowledgement is the path to confusion.)
    nameInp.addEventListener("input", () => {
      // Only nuke the metamagic state if the user explicitly diverged
      // from the picker-rendered name. Compare against the current
      // expected display.
      const expected = (typeof MetamagicPreparer !== "undefined")
        ? MetamagicPreparer.renderPreparedLine({
            name: row.dataset.base,
            metamagic: JSON.parse(row.dataset.metamagic || "[]"),
            heightenTarget: row.dataset.heightenTarget ? parseInt(row.dataset.heightenTarget, 10) : null,
            sanctumIn: row.dataset.sanctumIn === "1",
            used: false,
          })
        : row.dataset.base;
      if (nameInp.value !== expected) {
        // Best-effort: re-parse the user's freehand into base + metamagic.
        const parsed = (typeof MetamagicPreparer !== "undefined")
          ? MetamagicPreparer.parsePreparedLine(nameInp.value) : null;
        if (parsed) {
          row.dataset.base = parsed.name;
          row.dataset.metamagic = JSON.stringify(parsed.metamagic);
          row.dataset.heightenTarget = parsed.heightenTarget !== null
            ? String(parsed.heightenTarget) : "";
          row.dataset.sanctumIn = parsed.sanctumIn ? "1" : "0";
          // Used state lives on the checkbox, not in the parsed result.
        } else {
          row.dataset.base = nameInp.value;
          row.dataset.metamagic = "[]";
          row.dataset.heightenTarget = "";
          row.dataset.sanctumIn = "0";
        }
        // Update edit-button visibility to reflect new metamagic state.
        const mmList = JSON.parse(row.dataset.metamagic || "[]");
        editBtn.style.display = mmList.length > 0 ? "" : "none";
      }
      if (panel) updatePreparedCount(panel, lvl, null);
    });

    // ⓘ rules toggle: same DB lookup as Known column.
    infoBtn.addEventListener("click", () => {
      togglePreparedRules(row, row.dataset.base);
    });

    // ✏ edit-metamagic: reopen the preparer with the row's current
    // metamagic state. Replace this row in place (or move to a
    // different level if effective level changes).
    editBtn.addEventListener("click", () => {
      openEditMetamagicOnRow(panel, row, lvl);
    });

    rmBtn.addEventListener("click", () => {
      // Removing a still-checked row walks back its expenditure too —
      // un-preparing a used spell shouldn't leave a phantom used slot.
      if (usedCb.checked) {
        const usedInp = panel?.querySelector(`.sc-used[data-lvl="${lvl}"]`);
        if (usedInp) {
          usedInp.value = Math.max(0, int(usedInp.value) - 1);
          recalc();
        }
      }
      row.remove();
      if (panel) updatePreparedCount(panel, lvl, null);
    });

    if (panel) updatePreparedCount(panel, lvl, null);
    return row;
  }

  // Build a synthetic anchor row + open the MetamagicPreparer in edit
  // mode pre-populated from `row`'s data attributes. On save, update
  // the row in place (or relocate to the new effective level).
  //
  // Idempotency: ✏ is a TOGGLE — clicking it again on an already-open
  // edit chip closes the chip + preparer instead of stacking duplicates.
  // The preparer's own toggle-check (in MetamagicPreparer.open) only
  // scans inside the anchor it's given, so it never sees the previous
  // anchor when each call creates a fresh one. Pre-check here against
  // a per-row marker class instead.
  function openEditMetamagicOnRow(panel, row, lvl) {
    if (!panel || !row || typeof MetamagicPreparer === "undefined") return;

    // If an edit-chip for this row is already open, close it + bail.
    // The chip is inserted right after the row and carries
    // sc-known-row-virtual; double-checking the data-edit-row-id
    // attribute we stamp below guards against finding a chip that
    // belongs to a different row's edit session.
    const editBtn = row.querySelector(".sc-prep-edit-mm");
    const rowId = row.dataset.editRowId || row.dataset.base || "";
    let next = row.nextSibling;
    while (next && next.nodeType === 1) {
      if (next.classList.contains("sc-known-row-virtual")
          && next.dataset.editRowId === rowId) {
        next.remove();
        if (editBtn) editBtn.classList.remove("active");
        return;
      }
      // Only look at the immediate next sibling — don't chase past
      // sibling rows that aren't ours.
      break;
    }

    const baseName = row.dataset.base || "";
    const metamagic = JSON.parse(row.dataset.metamagic || "[]");
    const heightenTarget = row.dataset.heightenTarget
      ? parseInt(row.dataset.heightenTarget, 10) : null;
    const sanctumIn = row.dataset.sanctumIn === "1";

    // Resolve the spell's true base level via the Known list (same
    // lookup the old textarea-based picker used).
    let baseLevel = null;
    panel.querySelectorAll(".sc-known-row").forEach((kr) => {
      if (baseLevel !== null) return;
      const knownName = kr.querySelector(".sc-known-name")?.value;
      if (knownName && knownName.toLowerCase() === baseName.toLowerCase()) {
        const list = kr.closest(".sc-known-list");
        if (list?.dataset.lvl != null) baseLevel = parseInt(list.dataset.lvl, 10);
      }
    });
    if (baseLevel === null) {
      // Fallback: subtract raw metamagic costs from this row's level.
      let totalRaw = 0;
      for (const featName of metamagic) {
        if (featName === "Heighten Spell" || featName === "Improved Heighten Spell") continue;
        const meta = Spells.lookupMetamagicFromDB(featName);
        if (meta && typeof meta.levelAdjustment === "number") totalRaw += meta.levelAdjustment;
      }
      baseLevel = Math.max(0, lvl - totalRaw);
    }

    // Synthetic anchor row (the preparer attaches its picker as a
    // child element of this DOM node). Inserted right under the row
    // being edited, removed when the preparer closes.
    //
    // editRowId tags the anchor so a second ✏ click on the same row
    // finds + collapses this chip instead of stacking a duplicate.
    // Mirrors the marker stamped on `row` below.
    if (!row.dataset.editRowId) {
      row.dataset.editRowId = `prep-${lvl}-${baseName}-${Date.now()}`;
    }
    const anchor = document.createElement("div");
    anchor.className = "sc-known-row sc-known-row-virtual";
    anchor.dataset.editRowId = row.dataset.editRowId;
    anchor.style.cssText = "padding:0.3rem;background:rgba(var(--overlay-rgb), 0.02)";
    anchor.innerHTML =
      `<span style="opacity:0.75;font-size:0.9em">Editing: <b>${escapeAttr(baseName)}</b> ` +
      `<span style="opacity:0.6">(base lvl ${baseLevel})</span></span>`;
    row.parentElement.insertBefore(anchor, row.nextSibling);
    if (editBtn) editBtn.classList.add("active");

    MetamagicPreparer.open({
      panel, anchorRow: anchor, baseLevel, spellName: baseName,
      prepopulate: { metamagic, heightenTarget, sanctumIn },
      onPrepare: ({ modName, effLevel }) => {
        // Parse the new modified name back into structured form.
        const parsed = MetamagicPreparer.parsePreparedLine(modName)
          || { name: baseName, metamagic: [], heightenTarget: null, sanctumIn: false };
        const newRowData = {
          baseName: parsed.name,
          metamagic: parsed.metamagic,
          heightenTarget: parsed.heightenTarget,
          sanctumIn: parsed.sanctumIn,
          used: row.querySelector(".sc-prep-used")?.checked || false,
        };
        if (effLevel === lvl) {
          // Update this row in place.
          row.dataset.base = newRowData.baseName;
          row.dataset.metamagic = JSON.stringify(newRowData.metamagic);
          row.dataset.heightenTarget = newRowData.heightenTarget !== null
            ? String(newRowData.heightenTarget) : "";
          row.dataset.sanctumIn = newRowData.sanctumIn ? "1" : "0";
          // renderPreparedLine uses `.name`, not `.baseName` — translate.
          const newDisplay = MetamagicPreparer.renderPreparedLine({
            name: newRowData.baseName,
            metamagic: newRowData.metamagic,
            heightenTarget: newRowData.heightenTarget,
            sanctumIn: newRowData.sanctumIn,
            used: false,
          });
          row.querySelector(".sc-prep-name").value = newDisplay;
          row.querySelector(".sc-prep-edit-mm").style.display =
            newRowData.metamagic.length > 0 ? "" : "none";
        } else {
          // Move to the target level's list.
          const targetList = panel.querySelector(`.sc-prepared-list[data-lvl="${effLevel}"]`);
          row.remove();
          if (targetList) {
            createPreparedRow(targetList, effLevel, newRowData);
          }
          updatePreparedCount(panel, lvl, null);
          updatePreparedCount(panel, effLevel, null);
        }
        anchor.remove();
        if (editBtn) editBtn.classList.remove("active");
      },
    });
  }

  // ⓘ panel for Prepared rows — same shape as the Known column's
  // togglePreparedRules — query DB by spell name, render the rules
  // block under the row.
  function togglePreparedRules(row, spellName) {
    const existing = row.querySelector(".sc-prep-rules");
    const infoBtn = row.querySelector(".sc-prep-info");
    if (existing) {
      existing.remove();
      infoBtn?.classList.remove("active");
      return;
    }
    const name = (spellName || "").trim();
    if (!name) return;
    const rules = document.createElement("div");
    rules.className = "feat-rules sc-prep-rules";
    rules.innerHTML = renderSpellRules(name);
    row.appendChild(rules);
    infoBtn?.classList.add("active");
  }

  // Public-API helper for metamagic-preparer.js's default (non-edit)
  // "Prepare" path — let the picker add a structured prepared row
  // instead of writing to the old textarea.
  function addPreparedSpell(panel, lvl, data) {
    if (!panel) return null;
    const listEl = panel.querySelector(`.sc-prepared-list[data-lvl="${lvl}"]`);
    if (!listEl) return null;
    return createPreparedRow(listEl, lvl, data);
  }

  // Build a single Known-spell row (feat-row-style: name input + ⓘ +
  // →Prep + ×). The ⓘ rules expansion and →Prep handlers attach here;
  // they're scoped per row but read DB / sibling DOM at click time.
  //
  // `opts.freebie`: row is a class-granted spell (Sand Shaper's
  // Desert Insight, etc.) — visually marked + excluded from the
  // per-level count-vs-cap. Source string (`opts.source`) shown in
  // the row's tooltip so the user knows where it came from.
  function createKnownRow(listEl, lvl, spellName, opts) {
    opts = opts || {};
    const row = document.createElement("div");
    row.className = "sc-known-row";
    if (opts.freebie) row.classList.add("sc-known-freebie");
    if (opts.freebie) row.dataset.freebie = "1";
    if (opts.source) row.dataset.source = opts.source;
    const titleAttr = opts.source
      ? ` title="Granted by: ${escapeAttr(opts.source)}"`
      : '';
    // DERIVED rows — added from the spell picker (`locked`) or granted by a
    // class / feat feature (`freebie`) — carry a name that came from the DB,
    // not from the player's keyboard. Render the name as a static chip, with
    // the canonical value kept in a hidden input so collectData / the rules
    // lookup / the dedupe scan all keep reading `.sc-known-name` unchanged.
    //
    // An editable-looking box you can't actually type into is worse than
    // either extreme: it invites a click, shows a caret, then swallows the
    // keystrokes. Free-text rows (the "+ Add" button) remain fully editable
    // — that's what they're for.
    if (opts.locked) {
      row.classList.add("sc-known-locked");
      row.dataset.locked = "1";
    }
    const asChip = !!(opts.locked || opts.freebie);
    if (asChip) row.classList.add("sc-known-chip-row");
    row.innerHTML =
      (asChip
        ? `<input type="hidden" class="sc-known-name" ` +
          `value="${escapeAttr(spellName)}">` +
          `<span class="sc-known-chip"${titleAttr}>${escapeAttr(spellName)}</span>`
        : `<input type="text" class="sc-known-name" list="spell-options" ` +
          `autocomplete="off"${titleAttr} ` +
          `value="${escapeAttr(spellName)}" placeholder="Spell name">`) +
      (opts.freebie
        ? `<span class="sc-known-freebie-badge" title="${escapeAttr(
            opts.source ? 'Granted by: ' + opts.source : 'Class-granted'
          )} — doesn't count toward Known cap">★</span>`
        : '') +
      `<button class="btn-feat-info sc-known-info" title="Show rules">ⓘ</button>` +
      // ✨ Metamagic-preparer button: opens an inline picker that
      // lets the player apply metamagic feats while copying the
      // spell to Prepared. Shown only when the character has at
      // least one metamagic feat (refreshKnownRowMetamagicVis below).
      `<button class="btn-feat-info sc-known-mm" title="Prepare with metamagic" ` +
      `style="display:none">&#10024;</button>` +
      `<button class="btn-feat-info sc-known-to-prep" title="Copy to Prepared">&rarr;</button>` +
      (typeof Buffs !== "undefined" ? Buffs.sendButtonHtml("spell") : "") +
      `<button class="btn-remove sc-known-remove" title="Remove">X</button>`;
    listEl.appendChild(row);
    const nameInput = row.querySelector(".sc-known-name");
    const infoBtn   = row.querySelector(".sc-known-info");
    const mmBtn     = row.querySelector(".sc-known-mm");
    const prepBtn   = row.querySelector(".sc-known-to-prep");
    const rmBtn     = row.querySelector(".sc-known-remove");
    const panel = listEl.closest(".inner-tab-content");

    nameInput.addEventListener("input", () => {
      // Collapse any rules panel — the row's spell identity may have
      // changed, so a stale rules block would be misleading.
      const existing = row.querySelector(".sc-known-rules");
      if (existing) existing.remove();
      infoBtn.classList.remove("active");
      updateKnownCount(panel, lvl);
    });
    infoBtn.addEventListener("click", () => toggleKnownRules(row, nameInput.value));
    mmBtn.addEventListener("click", () => {
      if (!window.MetamagicPreparer) return;
      MetamagicPreparer.open({
        panel,
        anchorRow: row,
        baseLevel: lvl,
        spellName: nameInput.value,
      });
    });
    prepBtn.addEventListener("click", () => copyKnownToPrepared(panel, lvl, nameInput.value));
    // Show/hide ✨ based on current metamagic-feat availability.
    refreshKnownRowMetamagicVis(row);
    rmBtn.addEventListener("click", () => {
      row.remove();
      updateKnownCount(panel, lvl);
    });

    // Re-evaluate the count immediately so the header updates when
    // rows are added from loadData / spell-picker / Sha'ir prefill.
    updateKnownCount(panel, lvl);
    return row;
  }

  function escapeAttr(s) {
    return String(s || "")
      .replace(/&/g, "&amp;").replace(/"/g, "&quot;")
      .replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  // Show / hide the ✨ button on a single Known row based on whether
  // the character currently has any metamagic feats. Idempotent — safe
  // to call repeatedly (e.g. on Feats-tab edits and on row creation).
  function refreshKnownRowMetamagicVis(row) {
    if (!row) return;
    const btn = row.querySelector(".sc-known-mm");
    if (!btn) return;
    const hasMM = window.MetamagicPreparer
      && MetamagicPreparer.characterHasAnyMetamagic();
    btn.style.display = hasMM ? "" : "none";
    // If the character lost all metamagic feats while a picker was
    // open on this row, close the stale picker.
    if (!hasMM) {
      const open = row.querySelector(".sc-mm-prep");
      if (open) {
        open.remove();
        btn.classList.remove("active");
      }
    }
  }

  // Refresh ✨ visibility across every Known row in every spellcasting
  // panel. Called from the existing Feats-tab live-refresh listener
  // (see refreshMetamagicReference, line ~1707).
  function refreshAllKnownRowMetamagicVis() {
    document.querySelectorAll(".sc-known-row")
      .forEach(refreshKnownRowMetamagicVis);
  }

  // Update the "(N / cap)" header counter. Cap comes from the slots
  // table's per-level `.sc-known` input (auto-filled from class data;
  // user-editable). Over-cap turns the counter red.
  function updateKnownCount(panel, lvl) {
    if (!panel) return;
    const list = panel.querySelector(`.sc-known-list[data-lvl="${lvl}"]`);
    const counter = panel.querySelector(`.sc-known-count[data-lvl="${lvl}"]`);
    if (!list || !counter) return;
    // Freebie rows (class-granted spells like Sand Shaper's Desert
    // Insight) are visible in the list but don't count toward the
    // user's spells-known cap. Suffix the counter with "+N free" when
    // any are present so the player sees both numbers.
    const allRows = list.querySelectorAll(".sc-known-row");
    let countable = 0, freebies = 0;
    for (const r of allRows) {
      if (r.dataset.freebie === '1') freebies++;
      else countable++;
    }
    const capEl = panel.querySelector(`.sc-known[data-lvl="${lvl}"]`);
    const cap = capEl && capEl.value !== "" ? parseInt(capEl.value, 10) : null;
    const freeSuffix = freebies ? ` + ${freebies} free` : '';
    if (cap !== null && !isNaN(cap)) {
      counter.textContent = ` (${countable} / ${cap}${freeSuffix})`;
      counter.classList.toggle("sc-known-over", countable > cap);
    } else if (countable + freebies > 0) {
      counter.textContent = ` (${countable}${freeSuffix})`;
      counter.classList.remove("sc-known-over");
    } else {
      counter.textContent = "";
      counter.classList.remove("sc-known-over");
    }
  }

  // Update the "(N / Y)" sub-line under the Prepared header. N is the
  // count of structured prepared rows; rows with an empty name are
  // skipped. Y is the total slot count for this level (perDay + bonus
  // + domain + specialist). Hidden when the Prepared column is hidden
  // (spontaneous casters never set it). Over-prepared (N > Y) turns
  // the counter red. Under-prepared dims it.
  //
  // `totalSlots` is optional — when null we read the current value from
  // the slots row so the counter stays consistent when rows mutate
  // without a full recalc.
  // Item Familiar bonus slots (UA p.171) that reach ONE spellcasting panel,
  // as { spellLevel: count }. Each invested slot of level N grants a bonus
  // slot of level N-2 in the same class, matched liberally: the panel's tab
  // label or notes containing the class name (case-insensitive substring).
  // `all` is the global pool when the caller already has it (recalc reads it
  // once for every panel).
  function ifamSlotsByLevel(panel, all) {
    const pool = all || ((typeof ItemFamiliar !== "undefined"
      && ItemFamiliar.getAllSpellSlotBonuses)
      ? ItemFamiliar.getAllSpellSlotBonuses() : []);
    const out = {};
    if (!pool.length) return out;
    const idx = (panel.id || "").replace(/^caster-/, "");
    const tabBtn = document.querySelector(`.inner-tab[data-caster-idx="${idx}"]`);
    const label = (tabBtn ? tabBtn.textContent.replace("×", "").trim() : "").toLowerCase();
    const notes = (panel.querySelector(".caster-notes")?.value || "").toLowerCase();
    const identity = label + " " + notes;
    for (const b of pool) {
      if (identity.includes(String(b.class || "").toLowerCase())) {
        out[b.bonusLevel] = (out[b.bonusLevel] || 0) + 1;
      }
    }
    return out;
  }

  // The slots a spellcasting panel has at one spell level: THE computation.
  // The slot table's Remaining column, the Prepared counter, the character
  // audit and the live bus all read it, so they cannot disagree (report
  // rmwyfar98-egqo: the audit summed the columns itself, skipped Extra, and
  // so called a full prepared list over-prepared).
  function levelSlots(panel, i, ifamByLevel) {
    // A printed "0" and a printed "—" are DIFFERENT: 0 means the table
    // grants none but the level is reachable (Paladin 4 / Bard 2 → "you
    // can cast one only if your ability score gives you a bonus spell of
    // that level"), "—" means the level is closed entirely. The class
    // picker preserves the distinction — 0 lands as "0", "—" leaves the
    // box empty — so read the RAW value, not just int().
    const perDayRaw =
      (panel.querySelector(`.sc-per-day[data-lvl="${i}"]`)?.value ?? "").trim();
    const perDay = int(perDayRaw);
    const perDayIsPrintedZero = perDayRaw !== "" && perDay === 0;
    const bonus = int(panel.querySelector(`.sc-bonus[data-lvl="${i}"]`)?.value);
    const domain = int(panel.querySelector(`.sc-domain-slots[data-lvl="${i}"]`)?.value);
    const specialist = int(panel.querySelector(`.sc-specialist-slots[data-lvl="${i}"]`)?.value);
    // Extra slots from feats / irregular PrCs / items. Unlike
    // `bonus` (auto-filled from ability mod and gated on base
    // castability), `extra` is purely user-controlled and never
    // overwritten — the rebuild-killer use case is "I have +1
    // L3 slot from Bracers of Wizardry that I want to track."
    // Counted toward the total even when base perDay is 0 (some
    // sources grant access to levels you can't normally cast).
    const extra = int(panel.querySelector(`.sc-extra[data-lvl="${i}"]`)?.value);
    const used = int(panel.querySelector(`.sc-used[data-lvl="${i}"]`)?.value);
    // Item Familiar bonus slots (UA p.171). Stack with the regular
    // pool — the user can use them like any other slot.
    const ifam = (ifamByLevel || ifamSlotsByLevel(panel))[i] || 0;
    // PHB Bonus Spells sidebar: "You can only receive bonus spells
    // of a level you can already cast." If base `perDay` is 0 and
    // there's no domain/specialist slot at this level either, the
    // caster can't cast at level N — so the ability-mod bonus
    // contributes 0. Without this gate, a Wizard 5 with INT 18
    // would show a phantom L4 slot (base 0, bonus +1) even though
    // Wizard L4 access starts at class level 7. (Wizard's unreachable
    // levels are printed "—", so that guard still holds.)
    //
    // …EXCEPT a printed 0, which is exactly the "you can cast one only
    // if you have a bonus spell of that level" case the class tables
    // footnote — Paladin 4, Bard 2, Ranger 4, Assassin 1. Those levels
    // ARE castable, purely on the bonus slot (report rms3rtyu9-ax0a).
    //
    // …AND any slot from the Extra column or an Item Familiar. A slot
    // at a level is the ability to cast at that level, whatever granted
    // it, so the level's bonus spells come with it (report
    // rmwlenw4v-absm: a level holding only bonus + extra slots dropped
    // the bonus from the total).
    const castable =
      (perDay + domain + specialist + extra + ifam) > 0 || perDayIsPrintedZero;
    const effectiveBonus = castable ? bonus : 0;
    return {
      total: perDay + effectiveBonus + domain + specialist + extra + ifam,
      used, perDay, bonus: effectiveBonus, domain, specialist, extra, ifam,
    };
  }

  function updatePreparedCount(panel, lvl, totalSlots) {
    if (!panel) return;
    const counter = panel.querySelector(`.sc-prepared-count[data-lvl="${lvl}"]`);
    const listEl = panel.querySelector(`.sc-prepared-list[data-lvl="${lvl}"]`);
    if (!counter || !listEl) return;
    // If the Prepared column is hidden (spontaneous), suppress the
    // counter — it has nothing to count and the header isn't shown.
    const showPrepared = panel.querySelector('.sc-show-prepared')?.checked;
    if (!showPrepared) { counter.textContent = ''; return; }
    // If caller didn't pass totalSlots, read live from the slots table.
    if (totalSlots == null) {
      // Prefer the total the last recalc computed (it applies the
      // castability gate and counts Extra + Item Familiar slots); the sum
      // below is only for a panel no recalc has reached yet.
      const stashed = panel.querySelector(`.sc-remain[data-lvl="${lvl}"]`)?.dataset.totalSlots;
      if (stashed != null && stashed !== '') totalSlots = int(stashed);
    }
    if (totalSlots == null) totalSlots = levelSlots(panel, lvl).total;
    // No slots at this level — caster can't prepare here, hide.
    if (!totalSlots || totalSlots <= 0) { counter.textContent = ''; return; }
    let n = 0;
    listEl.querySelectorAll('.sc-prepared-row').forEach((r) => {
      const nameInp = r.querySelector('.sc-prep-name');
      if (nameInp && nameInp.value.trim()) n++;
    });
    counter.textContent = ` (${n} / ${totalSlots})`;
    counter.classList.toggle('sc-prepared-over', n > totalSlots);
    counter.classList.toggle('sc-prepared-under', n < totalSlots);
  }

  // Append `spellName` as a new structured row in the level's Prepared
  // list. v2 Phase C structural-restructure (2026-05-19): Prepared is no
  // longer a textarea — each spell is its own row with independent
  // metamagic state. The → button on a Known row goes through here.
  //
  // v2 Phase D (2026-05-21): consult the spell-picker's metamagic
  // tickboxes — if the user has any ticked when they click →, apply
  // them to the new Prepared row at the appropriately-bumped level.
  // Matches the user's mental model: tick metamagic in the picker,
  // then click → on a Known spell to prepare it WITH the ticked
  // metamagic (vs. having to switch to the picker's own +Prepared
  // button after selecting the spell again).
  function copyKnownToPrepared(panel, lvl, spellName) {
    const name = (spellName || "").trim();
    if (!name) return;
    const mm = collectPickerMetamagic(panel, lvl);
    addPreparedSpell(panel, mm.effectiveLevel, {
      baseName: name,
      metamagic: mm.featNames,
      heightenTarget: mm.heightenTarget,
      sanctumIn: false,
      used: false,
    });
  }

  // Pull the current metamagic-tickbox state from the panel's spell
  // picker. Returns `{ effectiveLevel, featNames: [], heightenTarget }`
  // — when no picker / no ticked metamagic, effectiveLevel is the
  // base level and featNames is empty (so the call sites get
  // pre-fix behavior).
  function collectPickerMetamagic(panel, baseLvl) {
    const empty = { effectiveLevel: baseLvl, featNames: [], heightenTarget: null };
    if (!panel) return empty;
    const picker = panel.querySelector('.spell-picker');
    if (!picker) return empty;
    const checks = picker.querySelectorAll('.sp-mm-check:checked');
    if (!checks.length) return empty;
    const featNames = [];
    let sumDelta = 0;
    let heightenTarget = null;
    for (const cb of checks) {
      const featName = cb.dataset.feat;
      if (!featName) continue;
      featNames.push(featName);
      const meta = lookupMetamagicFromDB(featName);
      if (!meta) continue;
      if (meta.levelAdjustment === 'variable') {
        // Heighten Spell pattern — read the per-feat target input.
        const num = picker.querySelector(
          `.sp-mm-target[data-feat="${CSS.escape(featName)}"]`);
        const t = parseInt(num?.value, 10);
        if (Number.isFinite(t)) heightenTarget = t;
      } else if (typeof meta.levelAdjustment === 'number'
                 && !isNaN(meta.levelAdjustment)) {
        sumDelta += meta.levelAdjustment;
      }
    }
    // Heighten replaces total when higher than the additive sum.
    let effectiveLevel = baseLvl + sumDelta;
    if (heightenTarget !== null) {
      effectiveLevel = Math.max(effectiveLevel, heightenTarget);
    }
    // Clamp to valid spell-level range so we don't try to insert a
    // L11 row that doesn't have a list element.
    effectiveLevel = Math.max(0, Math.min(9, effectiveLevel));
    return { effectiveLevel, featNames, heightenTarget };
  }

  // ⓘ rules panel — query the DB for the spell by name and render
  // school / casting time / range / target / save / SR / description.
  // Falls back gracefully when DB isn't loaded or the spell name has
  // no match (homebrew, typo, etc.).
  function toggleKnownRules(row, spellName) {
    const existing = row.querySelector(".sc-known-rules");
    const infoBtn = row.querySelector(".sc-known-info");
    if (existing) {
      existing.remove();
      infoBtn.classList.remove("active");
      return;
    }
    const name = (spellName || "").trim();
    if (!name) return;
    const rules = document.createElement("div");
    rules.className = "feat-rules sc-known-rules";
    rules.innerHTML = renderSpellRules(name);
    row.appendChild(rules);
    infoBtn.classList.add("active");
  }

  // ---- shared by the spell and power ⓘ panels -------------------------------
  //
  // The full rules prose with its paragraphs kept. The .feat-rules panel does
  // not pre-wrap, so a bare escape ran every paragraph of a spell into one
  // block. Never collapsed: a toggle that hides the second half reads as a
  // truncation (report rmwq0462m-fzot).
  function rulesProse(text) {
    if (!text) return "";
    const body = (window.RichText && RichText.formatFeatureText)
      ? RichText.formatFeatureText(text, { collapseAt: Infinity })
      : escapeAttr(text).replace(/\n/g, "<br>");
    return `<div style="margin-top:0.4rem">${body}</div>`;
  }

  // Every printed field the panel does not lay out itself — a material
  // component, focus or XP cost the description does not repeat — through the
  // lookup's own labels and hide lists, then the entry's tables. These panels
  // used to print a fixed handful of fields, so Psychic Reformation's XP cost
  // (flag fmtkadqqb-an7r) and 268 spells' material components never showed.
  const SPELL_PANEL_FIELDS = [
    "name", "school", "subschool", "descriptor", "level", "components",
    "casting_time", "range", "target", "area", "effect", "duration",
    "saving_throw", "spell_resistance", "description", "tables",
  ];
  const POWER_PANEL_FIELDS = [
    "name", "discipline", "level", "display", "manifesting_time", "range",
    "target", "area", "effect", "duration", "saving_throw", "power_resistance",
    "power_points", "power_points_note", "description", "augment", "tables",
  ];
  function rulesExtras(d, type, shown) {
    let html = "";
    if (window.Lookup && Lookup.renderUnshownFields) {
      html += Lookup.renderUnshownFields(d, type, shown);
    }
    if (Array.isArray(d.tables) && d.tables.length && window.RichText) {
      try {
        const t = RichText.renderTables(d.tables);
        if (t) html += `<div style="margin-top:0.4rem">${t}</div>`;
      } catch (e) { /* malformed tables: skip */ }
    }
    return html;
  }

  function renderSpellRules(name) {
    if (!window.DB || !DB.isLoaded()) {
      return `<i>DB not loaded — pickers unavailable.</i>`;
    }
    // Strip a trailing parenthetical (e.g. "Detect Magic (Lesser)" →
    // retry without if the first lookup misses) and try case-insensitive.
    // ORDERED by the sheet's source-recency rule (3.5 first, then the newest
    // book): it used to be `LIMIT 1` with no ORDER BY, so a spell printed in
    // several books showed whichever row SQLite met first — the same bug the
    // feat prereq badge had (report rmvtr04s9-76bx).
    const BY_NAME =
      "SELECT e.id, e.name, e.source, e.data FROM entry e " +
      "LEFT JOIN book b ON b.name = e.source " +
      "WHERE e.type='spell' AND e.name = :n COLLATE NOCASE " +
      "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
      "  b.publication_date DESC LIMIT 1";
    let row = DB.queryOne(BY_NAME, { ":n": name });
    if (!row) {
      const stripped = name.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (stripped && stripped !== name) {
        row = DB.queryOne(BY_NAME, { ":n": stripped });
      }
    }
    if (!row) {
      return `<i>No DB match for <b>${escapeAttr(name)}</b> ` +
             `(homebrew or unknown spell).</i>`;
    }
    let d;
    try { d = JSON.parse(row.data); } catch (e) { return `<i>Parse error.</i>`; }
    const bits = [];
    if (d.school) {
      const subs = [d.school];
      if (d.subschool) subs.push(`(${d.subschool})`);
      if (d.descriptor) subs.push(`[${d.descriptor}]`);
      bits.push(`<b>${escapeAttr(name)}:</b> ${escapeAttr(subs.join(" "))}`);
    } else {
      bits.push(`<b>${escapeAttr(name)}</b>`);
    }
    // Level and Components, as the spell picker's panel prints them (report
    // rmwpxxksp-4415 asked mysteries to mirror spells; this row's own panel
    // did not match the picker's either).
    if (d.level && typeof d.level === "object") {
      const lvls = Object.entries(d.level).map(([c, l]) => `${c} ${l}`).join(", ");
      if (lvls) bits.push(`<b>Level:</b> ${escapeAttr(lvls)}`);
    }
    if (d.components)       bits.push(`<b>Components:</b> ${escapeAttr(d.components)}`);
    if (d.casting_time)     bits.push(`<b>Time:</b> ${escapeAttr(d.casting_time)}`);
    if (d.range)            bits.push(`<b>Range:</b> ${escapeAttr(d.range)}`);
    if (d.target)           bits.push(`<b>Target:</b> ${escapeAttr(d.target)}`);
    if (d.area)             bits.push(`<b>Area:</b> ${escapeAttr(d.area)}`);
    if (d.effect)           bits.push(`<b>Effect:</b> ${escapeAttr(d.effect)}`);
    if (d.duration)         bits.push(`<b>Duration:</b> ${escapeAttr(d.duration)}`);
    if (d.saving_throw)     bits.push(`<b>Save:</b> ${escapeAttr(d.saving_throw)}`);
    if (d.spell_resistance) bits.push(`<b>SR:</b> ${escapeAttr(d.spell_resistance)}`);
    let html = bits.join(" &nbsp;·&nbsp; ");
    html += rulesProse(d.description);
    html += rulesExtras(d, "spell", SPELL_PANEL_FIELDS);
    // "As lesser spirit binding, except…" — the same inline base-spell
    // reference the spell picker offers, now on the Known / Prepared rows'
    // ⓘ too (report rmtkitahu-bgvh). The inherited stat block first, then
    // the collapsed base entry, exactly as the picker builds them.
    if (window.Lookup && Lookup.renderBaseReference) {
      const stub = {
        id: row.id, name: row.name, source: row.source,
        description: d.description,
        casting_time: d.casting_time, range: d.range,
        components: d.components, duration: d.duration,
        saving_throw: d.saving_throw, spell_resistance: d.spell_resistance,
        target: d.target, area: d.area, effect: d.effect, school: d.school,
      };
      if (Lookup.renderInheritedMeta) {
        const inherited = Lookup.renderInheritedMeta(stub, "spell");
        if (inherited) html += inherited;
      }
      const baseRef = Lookup.renderBaseReference(stub, "spell");
      if (baseRef) html += baseRef;
    }
    return html;
  }
  function addSpellcastingLevel(panel) {
    const table = panel.querySelector(".spell-slots-table");
    const maxLevel = int(table?.dataset.maxLevel || 9) + 1;
    if (table) table.dataset.maxLevel = maxLevel;
    const i = maxLevel;

    // Add table row
    const domainVis = panel.querySelector(".sc-domain-toggle")?.checked ? "" : "display:none";
    const specVis = panel.querySelector(".sc-specialist-toggle")?.checked ? "" : "display:none";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${spellOrd(i)}</td>
      <td><input type="number" class="sc-known" data-lvl="${i}" min="0"></td>
      <td><span class="sc-dc calc-field" data-lvl="${i}">--</span></td>
      <td><input type="number" class="sc-per-day" data-lvl="${i}" min="0"></td>
      <td><input type="number" class="sc-bonus" data-lvl="${i}" min="0"></td>
      <td class="sc-domain-col" style="${domainVis}"><input type="number" class="sc-domain-slots" data-lvl="${i}" min="0"></td>
      <td class="sc-specialist-col" style="${specVis}"><input type="number" class="sc-specialist-slots" data-lvl="${i}" min="0"></td>
      <td><input type="number" class="sc-extra" data-lvl="${i}" min="0"
                 title="Extra slots from feats / items / irregular PrCs"></td>
      <td><input type="number" class="sc-used" data-lvl="${i}" min="0" value="0"></td>
      <td><span class="sc-remain calc-field" data-lvl="${i}">--</span></td>`;
    table.querySelector("tbody").appendChild(tr);

    appendDynLevelTab(panel, i);
    appendSpellListDiv(panel.querySelector(".sc-spell-lists"), i, false,
      panel._casterData || {});
  }
  function switchLevelTab(panel, btn, lvl) {
    panel.querySelectorAll(".spell-level-tab").forEach((t) => t.classList.remove("active"));
    panel.querySelectorAll(".spell-list-content").forEach((c) => c.classList.remove("active"));
    btn.classList.add("active");
    panel.querySelectorAll(".spell-list-content").forEach((c) => { if (c.dataset.level === String(lvl)) c.classList.add("active"); });
    setTimeout(() => window.autoExpandAll && window.autoExpandAll(), 10);
  }
  function appendDynLevelTab(panel, i) {
    const btn = document.createElement("button");
    btn.className = "spell-level-tab"; btn.dataset.level = i; btn.textContent = spellShort(i);
    btn.addEventListener("click", () => switchLevelTab(panel, btn, i));
    panel.querySelector(".spell-list-tabs").appendChild(btn);
  }
  function wireLevelTabs(panel) {
    panel.querySelectorAll(".spell-level-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchLevelTab(panel, btn, btn.dataset.level));
    });
  }
  function wireSpecialistDomainToggles(panel) {
    const specToggle = panel.querySelector(".sc-specialist-toggle");
    const domToggle = panel.querySelector(".sc-domain-toggle");
    const specSection = panel.querySelector(".sc-specialist-section");
    const domSection = panel.querySelector(".sc-domain-section");

    function toggleColumns(panel, colClass, show) {
      panel.querySelectorAll(`.${colClass}`).forEach((el) => {
        el.style.display = show ? "" : "none";
      });
    }

    // RAW/RAI caster-level toggle (Ur-Priest). Pushes the ruling onto the
    // character's class entry and asks for a recalc, which re-seeds the
    // caster-level field and its derivation through the normal path rather
    // than writing a number here.
    const clAltToggle = panel.querySelector(".sc-cl-alt");
    if (clAltToggle) {
      clAltToggle.addEventListener("change", () => {
        const name = panel.dataset.casterName || "";
        if (typeof ClassPicker !== "undefined"
            && ClassPicker.setCasterLevelCountsAlt) {
          ClassPicker.setCasterLevelCountsAlt(name, clAltToggle.checked);
        }
        // Recompute explicitly — nothing on the plain recalc path re-derives
        // caster level, so setting the ruling without this left the panel
        // showing the previous number.
        if (typeof ClassPicker !== "undefined"
            && ClassPicker.applyCrossClassCasterLevels) {
          ClassPicker.applyCrossClassCasterLevels();
        }
        if (typeof recalcAll === "function") recalcAll();
      });
    }

    if (specToggle && specSection) {
      specToggle.addEventListener("change", () => {
        specSection.style.display = specToggle.checked ? "" : "none";
        toggleColumns(panel, "sc-specialist-col", specToggle.checked);
      });
    }
    if (domToggle && domSection) {
      domToggle.addEventListener("change", () => {
        domSection.style.display = domToggle.checked ? "" : "none";
        toggleColumns(panel, "sc-domain-col", domToggle.checked);
      });
    }

    // Show Prepared toggle — hides the prepared-spells textarea
    // (alongside its header) when unchecked. Spontaneous casters
    // typically uncheck this since they don't prepare spells daily.
    const prepToggle = panel.querySelector(".sc-show-prepared");
    if (prepToggle) {
      const applyPrep = () => {
        const show = prepToggle.checked;
        panel.classList.toggle("sc-no-prepared", !show);
      };
      prepToggle.addEventListener("change", applyPrep);
      applyPrep();  // apply initial state
    }
    // Show Spells Known toggle — hides the Known list column.
    // Cleric / Druid / other prepared-from-full-list casters (which
    // can prepare any spell on their class list without limit)
    // typically uncheck this.
    const knownToggle = panel.querySelector(".sc-show-known");
    if (knownToggle) {
      const applyKnown = () => {
        panel.classList.toggle("sc-no-known", !knownToggle.checked);
      };
      knownToggle.addEventListener("change", applyKnown);
      applyKnown();
    }

    // v2 Phase B trackers: Quickened-this-round reset + Sudden* daily
    // reset. Both live inside the Metamagic Reference details panel.
    const qReset = panel.querySelector(".sc-quickened-reset");
    if (qReset) {
      qReset.addEventListener("click", (e) => {
        e.preventDefault();
        const counter = panel.querySelector(".sc-quickened-this-round");
        if (counter) {
          counter.value = "0";
          counter.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
    }
    const dailyReset = panel.querySelector(".sc-mm-reset-daily");
    if (dailyReset) {
      dailyReset.addEventListener("click", (e) => {
        e.preventDefault();
        if (!window.MetamagicPreparer) return;
        const n = MetamagicPreparer.resetAllDailyUses();
        // Tiny inline confirmation that fades.
        const orig = dailyReset.textContent;
        dailyReset.textContent = n > 0
          ? `↻ Reset ${n} feat${n === 1 ? "" : "s"}`
          : "↻ No Sudden* uses to reset";
        setTimeout(() => { dailyReset.textContent = orig; }, 2000);
      });
    }

    // Wire prohibited schools add/remove
    wireProhibitedSchools(panel);
    // Wire dynamic domain entries
    wireDomainEntries(panel, panel._casterData || {});
  }
  function wireProhibitedSchools(panel) {
    const list = panel.querySelector(".sc-prohibited-list");
    if (!list) return;

    list.querySelector(".sc-add-prohibited").addEventListener("click", () => {
      addProhibitedEntry(list, "");
    });

    list.querySelectorAll(".sc-remove-prohibited").forEach((btn) => {
      btn.addEventListener("click", () => removeProhibitedEntry(btn));
    });
  }
  function addProhibitedEntry(list, value) {
    const div = document.createElement("div");
    div.className = "prohibited-entry";
    div.innerHTML = `<select class="sc-prohibited">${schoolOptionsHTML(value)}</select><button class="btn-remove sc-remove-prohibited" title="Remove">X</button>`;
    list.insertBefore(div, list.querySelector(".sc-add-prohibited"));
    div.querySelector(".sc-remove-prohibited").addEventListener("click", () => removeProhibitedEntry(div.querySelector(".sc-remove-prohibited")));
  }
  function removeProhibitedEntry(btn) {
    const list = btn.closest(".sc-prohibited-list");
    const entries = list.querySelectorAll(".prohibited-entry");
    if (entries.length <= 1) {
      // Keep at least one entry, just clear it (reset select to blank).
      entries[0].querySelector(".sc-prohibited").value = "";
      return;
    }
    btn.closest(".prohibited-entry").remove();
  }
  function addDomainEntry(container, data = {}) {
    const div = document.createElement("div");
    div.className = "domain-entry";
    div.innerHTML = `
      <div class="field"><label>Domain Name</label><input type="text" class="sc-domain-name" value="${data.name || ""}"></div>
      <div class="field"><label>Granted Power</label><textarea class="sc-domain-power" rows="2">${data.power || ""}</textarea></div>
      <button class="btn-remove sc-remove-domain" title="Remove">X</button>
    `;
    container.appendChild(div);
    div.querySelector(".sc-remove-domain").addEventListener("click", () => {
      const entries = container.querySelectorAll(".domain-entry");
      if (entries.length <= 1) {
        div.querySelector(".sc-domain-name").value = "";
        div.querySelector(".sc-domain-power").value = "";
        return;
      }
      div.remove();
    });
    const ta = div.querySelector(".sc-domain-power");
    if (window.autoExpand) window.autoExpand(ta);
  }
  function wireDomainEntries(panel, data = {}) {
    const container = panel.querySelector(".sc-domain-list");
    const addBtn = panel.querySelector(".sc-add-domain");
    if (!container || !addBtn) return;

    // Load data — support new array format and legacy domain1/domain2 format
    const domains = data.domains || [];
    if (domains.length > 0) {
      domains.forEach(d => addDomainEntry(container, d));
    } else if (data.domain1Name || data.domain2Name) {
      // Backwards compat: legacy hardcoded 2-domain format
      if (data.domain1Name || data.domain1Power) {
        addDomainEntry(container, { name: data.domain1Name || "", power: data.domain1Power || "" });
      }
      if (data.domain2Name || data.domain2Power) {
        addDomainEntry(container, { name: data.domain2Name || "", power: data.domain2Power || "" });
      }
      if (!container.children.length) addDomainEntry(container);
    } else {
      addDomainEntry(container);
      addDomainEntry(container);
    }

    addBtn.addEventListener("click", () => addDomainEntry(container));
  }
  // --- Mantle Access (Complete Psionic) — mirrors Domain Access. A mantle is a
  // domain-analogue (granted ability + a leveled power list) for the Ardent /
  // Divine Mind, and for any psionic character with the Tap Mantle feat. The
  // mantle-picker (mantle-picker.js) autocompletes the name + fills the granted
  // ability + a power-list info line, exactly as domain-picker does for domains.
  function addMantleEntry(container, data = {}) {
    const div = document.createElement("div");
    div.className = "mantle-entry domain-entry";  // reuse domain-entry CSS grid
    div.innerHTML = `
      <div class="field"><label>Mantle</label><input type="text" class="psi-mantle-name" value="${data.name || ""}"></div>
      <div class="field"><label>Granted Ability</label><textarea class="psi-mantle-power" rows="2">${data.power || ""}</textarea></div>
      <button class="btn-remove psi-remove-mantle" title="Remove">X</button>
    `;
    container.appendChild(div);
    div.querySelector(".psi-remove-mantle").addEventListener("click", () => {
      const entries = container.querySelectorAll(".mantle-entry");
      if (entries.length <= 1) {
        div.querySelector(".psi-mantle-name").value = "";
        div.querySelector(".psi-mantle-power").value = "";
        return;
      }
      div.remove();
    });
    const ta = div.querySelector(".psi-mantle-power");
    if (window.autoExpand) window.autoExpand(ta);
  }
  function wireMantleEntries(panel, data = {}) {
    const container = panel.querySelector(".psi-mantle-list");
    const addBtn = panel.querySelector(".psi-add-mantle");
    if (!container || !addBtn) return;
    const mantles = data.mantles || [];
    if (mantles.length) {
      mantles.forEach(m => addMantleEntry(container, m));
    } else {
      addMantleEntry(container);
    }
    addBtn.addEventListener("click", () => addMantleEntry(container));
  }
  function wireMantleToggle(panel) {
    const toggle = panel.querySelector(".psi-mantle-toggle");
    const section = panel.querySelector(".psi-mantle-section");
    if (toggle && section) {
      toggle.addEventListener("change", () => {
        section.style.display = toggle.checked ? "" : "none";
      });
    }
  }
  // --- Psionics HTML builder ---
  // Base PP cost by power level: XPH p.63 Table 4-2, held once in
  // DND35.powerPointCost so the per-level column and every power's PP line
  // (report rmx5yirhw-3dmi) read the same table.
  function psiPPCost(i) { return DND35.powerPointCost(i) ?? 0; }

  function buildPsionicsHTML(idx, data) {
    const maxLevel = data.maxLevel || 9;
    const dcRows = [];
    for (let i = 1; i <= maxLevel; i++) {
      dcRows.push(`<tr>
        <td>${spellOrd(i)}</td>
        <td class="psi-pp-cost">${psiPPCost(i)}</td>
        <td><span class="psi-dc calc-field" data-lvl="${i}">--</span></td>
      </tr>`);
    }

    const levelTabs = Array.from({ length: maxLevel }, (_, i) =>
      `<button class="spell-level-tab${i === 0 ? " active" : ""}" data-level="${i + 1}">${spellShort(i + 1)}</button>`
    ).join("");

    return `
      <section class="section">
        <h2>Psionics</h2>
        <div class="info-grid">
          <div class="field"><label>Primary Discipline</label><input type="text" class="psi-discipline" value="${data.discipline || ""}"></div>
          <div class="field field-sm"><label>Manifesting Ability</label><select class="psi-ability">${buildAbilityOptions(data.ability || "")}</select></div>
          <div class="field field-sm"><label>Manifester Level</label><input type="number" class="psi-manifester-level" min="1" value="${data.manifesterLevel || ""}"></div>
        </div>
        <div class="info-grid" style="margin-top:0.4rem">
          <div class="field field-sm"><label>Base PP</label><input type="number" class="psi-pp-base" min="0" value="${data.ppBase || ""}"></div>
          <div class="field field-sm"><label>Bonus PP</label><span class="psi-pp-bonus calc-field">--</span></div>
          <div class="field field-sm"><label>Extra PP</label><input type="number" class="psi-pp-extra" min="0" value="${data.ppExtra || ""}" placeholder="Items, etc."></div>
          <div class="field field-sm"><label>PP/Day</label><span class="psi-pp-day calc-field">--</span></div>
          <div class="field field-sm"><label>PP Spent</label><input type="number" class="psi-pp-spent" min="0" value="${data.ppSpent || "0"}"></div>
          <div class="field field-sm"><label>PP Remaining</label><span class="psi-pp-remaining calc-field">--</span></div>
          <div class="field field-sm field-known-count"><label>Powers Known <span class="psi-known-count"></span></label><input type="number" class="psi-powers-known" min="0" value="${data.powersKnown || ""}"></div>
          <div class="field field-sm"><label>Max Power Level</label><input type="number" class="psi-max-level" min="1" max="9" value="${data.maxLevel || ""}"></div>
        </div>
        <div class="spell-header" style="margin-top:0.5rem">
          <label class="mi-toggle"><input type="checkbox" class="psi-mantle-toggle" ${data.mantleAccess ? "checked" : ""}> Mantle Access</label>
        </div>
        <div class="psi-mantle-section" style="${data.mantleAccess ? "" : "display:none"}">
          <div class="psi-mantle-list"></div>
          <button class="btn-add psi-add-mantle" style="margin-top:0.3rem">+ Add Mantle</button>
        </div>
        <div class="spellcasting-2col">
          <div class="spellcasting-list-col">
            <h3>Powers List</h3>
            <div class="spell-list-tabs">${levelTabs}</div>
            <div class="psi-power-lists"></div>
          </div>
          <div class="spellcasting-slot-col">
            <h3>PP Costs / DCs</h3>
            <table class="spell-slots-table psi-dc-table" data-max-level="${maxLevel}">
              <thead><tr><th>Lvl</th><th>PP</th><th>DC</th></tr></thead>
              <tbody>${dcRows.join("")}</tbody>
            </table>
            <div style="display:flex;flex-direction:column;gap:0.3rem;margin-top:0.5rem">
              <button class="btn-add psi-add-level">+ Add Power Level</button>
              <button class="btn-add psi-reset-pp">Reset PP</button>
            </div>
          </div>
        </div>
      </section>
    `;
  }
  function buildPsiPowerLists(idx, panel) {
    const container = panel.querySelector(".psi-power-lists");
    const maxLevel = int(panel.querySelector(".psi-dc-table")?.dataset.maxLevel || 9);
    for (let i = 1; i <= maxLevel; i++) {
      appendPsiPowerDiv(container, i, i === 1);
    }
    panel.querySelector(".psi-add-level").addEventListener("click", () => {
      addPsionicsLevel(panel);
    });
    // Report rmsc9xe3o-a8yw: the psionics sub-tab needs the counterpart to the
    // spellcasting panel's "Reset Expended Slots". Power points are a single
    // pool rather than per-level slots, so the daily expenditure is just
    // `psi-pp-spent` — clearing it restores PP Remaining via recalc().
    const resetPP = panel.querySelector(".psi-reset-pp");
    if (resetPP) resetPP.addEventListener("click", () => {
      const spent = panel.querySelector(".psi-pp-spent");
      if (spent) spent.value = 0;
      recalc();
    });
    // Refresh the Powers Known counter when the cap input changes
    // (so the over-cap red flash + "/N" suffix update live).
    const cap = panel.querySelector(".psi-powers-known");
    if (cap) cap.addEventListener("input", () =>
      updatePsionicsKnownCount(panel));
  }
  // Show only the power levels this manifester can actually reach
  // (report rmssl68sl-at73). The panel is BUILT with nine levels — the
  // builder's `data.maxLevel || 9` default — so a Wilder 3, who manifests
  // 1st-level powers only, opened with tabs and DC rows for 1st through 9th.
  // The Max Power Level FIELD was already correct; it was the panel around it
  // that ignored the number.
  //
  // HIDES rather than removes, and that is the whole design. A player who
  // types powers at 5th and then rebuilds a character down to 3rd must not
  // lose them, the rows must come back on the way up, and everything hidden
  // still round-trips through collectData — so nothing is destroyed by a
  // number that is going to change again next level.
  //
  // The "+ Add Power Level" button still works: it raises the field, and this
  // follows.
  function syncPsiMaxLevel(panel) {
    if (!panel) return;
    const max = int(panel.querySelector(".psi-max-level")?.value);
    if (!max || max < 1) return;            // blank field asserts nothing
    const show = (el, on) => { if (el) el.style.display = on ? "" : "none"; };
    panel.querySelectorAll(".spell-list-tabs .spell-level-tab").forEach((b) => {
      show(b, int(b.dataset.level) <= max);
    });
    panel.querySelectorAll(".psi-dc").forEach((dc) => {
      show(dc.closest("tr"), int(dc.dataset.lvl) <= max);
    });
    panel.querySelectorAll(".psi-power-lists .spell-list-content").forEach((d) => {
      if (int(d.dataset.level) > max) d.classList.remove("active");
    });
    // If the level that was showing has just been hidden, fall back to the
    // highest one still reachable rather than leaving the list pane blank.
    const activeTab = panel.querySelector(".spell-level-tab.active");
    if (!activeTab || int(activeTab.dataset.level) > max) {
      const tabs = [...panel.querySelectorAll(".spell-list-tabs .spell-level-tab")]
        .filter((b) => int(b.dataset.level) <= max);
      const last = tabs[tabs.length - 1];
      if (last) switchLevelTab(panel, last, last.dataset.level);
    }
  }

  function appendPsiPowerDiv(container, i, active) {
    const div = document.createElement("div");
    div.className = `spell-list-content${active ? " active" : ""}`;
    div.dataset.level = i;
    // v2 Phase D (2026-05-21): replaced the per-level textarea with
    // a structured Known-powers list mirroring the spellcasting
    // pattern. Each row carries its own name input + ⓘ info toggle
    // + remove button. The power-picker's "+ Known" button appends
    // here via Spells.addKnownPower. Legacy textarea saves
    // (`power-${i}: "name1\nname2"`) migrate to rows on load.
    div.innerHTML = `
      <h3>${spellOrd(i)} Level Powers</h3>
      <div class="psi-known-list" data-lvl="${i}"></div>
      <button type="button" class="btn-add psi-add-known-row"
              data-lvl="${i}" style="margin-top:0.3rem">
        + Add Power
      </button>
    `;
    container.appendChild(div);
    div.querySelector(".psi-add-known-row").addEventListener("click", () => {
      const listEl = div.querySelector(`.psi-known-list[data-lvl="${i}"]`);
      const row = createPsiKnownRow(listEl, i, "");
      row.querySelector(".psi-known-name").focus();
    });
  }

  // Build one structured Known-powers row inside `listEl`. The row
  // mirrors createKnownRow's pattern: name input + ⓘ info button +
  // X remove. The ⓘ button toggles an inline rules panel rendered
  // by renderPowerRules. Called from:
  //   - The per-level "+ Add Power" button (empty row)
  //   - power-picker.js via Spells.addKnownPower (pre-filled)
  //   - loadData migration (one row per legacy text-N line)
  function createPsiKnownRow(listEl, lvl, powerName) {
    const row = document.createElement("div");
    row.className = "psi-known-row sc-known-row"; // share the sc-* styling
    row.innerHTML =
      `<input type="text" class="psi-known-name sc-known-name" ` +
      `list="power-options" autocomplete="off" ` +
      `value="${escapeAttr(powerName || "")}" placeholder="Power name">` +
      `<button class="btn-feat-info psi-known-info sc-known-info" ` +
      `title="Show rules">ⓘ</button>` +
      (typeof Buffs !== "undefined" ? Buffs.sendButtonHtml("power") : "") +
      `<button class="btn-remove psi-known-remove sc-known-remove" ` +
      `title="Remove">X</button>`;
    listEl.appendChild(row);
    const nameInput = row.querySelector(".psi-known-name");
    const infoBtn   = row.querySelector(".psi-known-info");
    const rmBtn     = row.querySelector(".psi-known-remove");
    const panel = listEl.closest(".inner-tab-content");
    nameInput.addEventListener("input", () => {
      // Collapse stale rules panel — the row's power identity may
      // have changed.
      const existing = row.querySelector(".psi-known-rules");
      if (existing) existing.remove();
      infoBtn.classList.remove("active");
      updatePsionicsKnownCount(panel);
    });
    infoBtn.addEventListener("click", () =>
      togglePowerRules(row, nameInput.value));
    rmBtn.addEventListener("click", () => {
      row.remove();
      updatePsionicsKnownCount(panel);
    });
    updatePsionicsKnownCount(panel);
    return row;
  }

  // Total all Known-power rows across every level on the panel and
  // surface the count next to the Powers Known input. Mirrors
  // updateKnownCount's color cue: red when count exceeds the cap.
  function updatePsionicsKnownCount(panel) {
    if (!panel) return;
    const counter = panel.querySelector(".psi-known-count");
    if (!counter) return;
    let count = 0;
    panel.querySelectorAll(".psi-known-row .psi-known-name").forEach((el) => {
      if (el.value && el.value.trim()) count++;
    });
    const capEl = panel.querySelector(".psi-powers-known");
    const cap = capEl && capEl.value !== "" ? parseInt(capEl.value, 10) : null;
    if (cap !== null && !isNaN(cap)) {
      counter.textContent = ` (${count} / ${cap})`;
      counter.classList.toggle("sc-known-over", count > cap);
    } else if (count > 0) {
      counter.textContent = ` (${count})`;
      counter.classList.remove("sc-known-over");
    } else {
      counter.textContent = "";
      counter.classList.remove("sc-known-over");
    }
  }

  // ⓘ rules panel for a Known-power row — query the DB by name and
  // render discipline / display / PP / range / target / save / PR /
  // augment / description. Mirrors toggleKnownRules but for powers.
  function togglePowerRules(row, powerName) {
    const existing = row.querySelector(".psi-known-rules");
    const infoBtn = row.querySelector(".psi-known-info");
    if (existing) {
      existing.remove();
      infoBtn.classList.remove("active");
      return;
    }
    const name = (powerName || "").trim();
    if (!name) return;
    const rules = document.createElement("div");
    rules.className = "feat-rules psi-known-rules sc-known-rules";
    // The level list the row sits in is the level this character knows it at,
    // so its cost is that level's (XPH p.17-18: you pay from the list you know
    // it from), and it agrees with the panel's own PP Costs column.
    const lvl = parseInt(row.closest(".psi-known-list")?.dataset.lvl, 10);
    rules.innerHTML = renderPowerRules(name, { level: Number.isFinite(lvl) ? lvl : null });
    row.appendChild(rules);
    infoBtn.classList.add("active");
  }

  // opts.level: the level the row lists it at; opts.psiLike: the psi-like tab's
  // ⓘ (a psi-like ability pays no power points, XPH p.184).
  function renderPowerRules(name, opts) {
    opts = opts || {};
    if (!window.DB || !DB.isLoaded()) {
      return `<i>DB not loaded — pickers unavailable.</i>`;
    }
    // Strip a trailing parenthetical (e.g. "Energy Bolt (Fire)" →
    // retry without if first lookup misses) and try case-insensitive.
    // Ordered by the sheet's source-recency rule, as renderSpellRules is: a
    // bare LIMIT 1 showed whichever printing SQLite met first, and 20 powers
    // are printed in more than one book (measured 2026-11-21).
    const BY_NAME =
      "SELECT e.id, e.data FROM entry e LEFT JOIN book b ON b.name = e.source " +
      "WHERE e.type='power' AND e.name = :n COLLATE NOCASE " +
      "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
      "  b.publication_date DESC LIMIT 1";
    let row = DB.queryOne(BY_NAME, { ":n": name });
    if (!row) {
      const stripped = name.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (stripped && stripped !== name) {
        row = DB.queryOne(BY_NAME, { ":n": stripped });
      }
    }
    if (!row) {
      return `<i>No DB match for <b>${escapeAttr(name)}</b> ` +
             `(homebrew or unknown power).</i>`;
    }
    let d;
    try { d = JSON.parse(row.data); } catch (e) { return `<i>Parse error.</i>`; }
    const bits = [];
    // Title line: power name + discipline label
    const disc = d.discipline || "";
    bits.push(`<b>${escapeAttr(name)}</b>` +
      (disc ? ` <span style="opacity:.7">[${escapeAttr(disc)}]</span>` : ""));
    // Class/level mapping (e.g. "Psion/Wilder 3, Telepath 3")
    if (d.level && typeof d.level === "object") {
      const lvls = Object.entries(d.level)
        .map(([c, l]) => `${c} ${l}`).join(", ");
      if (lvls) bits.push(`<b>Level:</b> ${escapeAttr(lvls)}`);
    }
    if (d.display)           bits.push(`<b>Display:</b> ${escapeAttr(d.display)}`);
    if (d.manifesting_time)  bits.push(`<b>Manifesting:</b> ${escapeAttr(d.manifesting_time)}`);
    if (d.range)             bits.push(`<b>Range:</b> ${escapeAttr(d.range)}`);
    if (d.target)            bits.push(`<b>Target:</b> ${escapeAttr(d.target)}`);
    if (d.area)              bits.push(`<b>Area:</b> ${escapeAttr(d.area)}`);
    if (d.effect)            bits.push(`<b>Effect:</b> ${escapeAttr(d.effect)}`);
    if (d.duration)          bits.push(`<b>Duration:</b> ${escapeAttr(d.duration)}`);
    if (d.saving_throw)      bits.push(`<b>Save:</b> ${escapeAttr(d.saving_throw)}`);
    if (d.power_resistance)  bits.push(`<b>PR:</b> ${escapeAttr(d.power_resistance)}`);
    // PP per class, derived from the level (report rmx5yirhw-3dmi: a dict
    // power_points printed "[object Object]" here).
    const ppLine = DND35.formatPowerPoints(d, { level: opts.level, psiLike: !!opts.psiLike });
    if (ppLine)              bits.push(`<b>PP:</b> ${escapeAttr(ppLine)}`);
    let html = bits.join(" &nbsp;·&nbsp; ");
    // Base effect FIRST, augmentation after (report rmsts5gu6-2u37). Augment
    // describes what spending extra power points CHANGES about the effect, so
    // printing it above the description read as if it were the whole power.
    //
    // power-picker.js was fixed for this on its own panel (report
    // rms3qhc3r-gedx) and this one — the ⓘ panel on a Powers Known ROW — was
    // left the other way round, which is why the report says "and any other
    // display for powers". Same fix, second surface.
    html += rulesProse(d.description);
    if (d.augment) {
      html += `<div style="margin-top:0.4rem"><b>Augment:</b> ` +
              `${escapeAttr(d.augment)}</div>`;
    }
    html += rulesExtras(d, "power", POWER_PANEL_FIELDS);
    return html;
  }

  // Public-API helper for power-picker.js to append a structured row
  // into the psionics panel's Known list. Returns the row element.
  function addKnownPower(listEl, lvl, powerName) {
    return createPsiKnownRow(listEl, lvl, powerName);
  }
  function addPsionicsLevel(panel) {
    const table = panel.querySelector(".psi-dc-table");
    const maxLevel = int(table?.dataset.maxLevel || 9) + 1;
    if (table) table.dataset.maxLevel = maxLevel;
    const i = maxLevel;
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${spellOrd(i)}</td><td class="psi-pp-cost">${psiPPCost(i)}</td><td><span class="psi-dc calc-field" data-lvl="${i}">--</span></td>`;
    table.querySelector("tbody").appendChild(tr);

    appendDynLevelTab(panel, i);

    appendPsiPowerDiv(panel.querySelector(".psi-power-lists"), i, false);
  }
  // --- Tome of Battle Maneuvers HTML builder ---
  function buildManeuversHTML(idx, data) {
    const levelTabs = SPELL_SHORT.slice(1).map((label, i) =>
      `<button class="spell-level-tab${i === 0 ? " active" : ""}" data-level="${i + 1}">${label}</button>`
    ).join("");

    return `
      <section class="section">
        <h2>Martial Maneuvers</h2>
        <div class="info-grid">
          <div class="field field-sm"><label>Initiator Level</label><input type="number" class="tom-init-level" min="1" value="${data.initLevel || ""}"></div>
          <div class="field field-sm"><label>Maneuvers Known</label><input type="number" class="tom-known-count" min="0" value="${data.knownCount || ""}"></div>
          <div class="field field-sm"><label>Maneuvers Readied</label><input type="number" class="tom-readied-count" min="0" value="${data.readiedCount || ""}"></div>
          <div class="field field-sm"><label>Stances Known</label><input type="number" class="tom-stances-count" min="0" value="${data.stancesCount || ""}"></div>
        </div>
      </section>
      <section class="section">
        <h2>Known Maneuvers & Stances</h2>
        <div class="spell-list-tabs">${levelTabs}</div>
        <div class="tom-maneuver-lists"></div>
      </section>
      <section class="section">
        <h2>Readied Maneuvers</h2>
        <div class="tom-readied-list"></div>
        <div style="display:flex;gap:0.5rem;margin-top:0.3rem">
          <button class="btn-add tom-add-readied">+ Add Readied Maneuver</button>
          <button class="btn-add tom-reset-readied">Reset Expended</button>
        </div>
      </section>
    `;
  }
  function addReadiedManeuver(container, data = {}) {
    const row = document.createElement("div");
    row.className = "tom-readied-row";
    row.innerHTML = `
      <label class="tom-expended-label" title="Expended">
        <input type="checkbox" class="tom-expended"${data.expended ? " checked" : ""}>
      </label>
      <input type="text" class="tom-readied-name" placeholder="Maneuver name" value="${data.name || ""}">
      <textarea class="tom-readied-desc" rows="1" placeholder="Description / notes">${data.desc || ""}</textarea>
      <button class="btn-remove tom-remove-readied" title="Remove">X</button>
    `;
    container.appendChild(row);
    row.querySelector(".tom-remove-readied").addEventListener("click", () => row.remove());
    const cb = row.querySelector(".tom-expended");
    cb.addEventListener("change", () => row.classList.toggle("expended", cb.checked));
    if (data.expended) row.classList.add("expended");
    const ta = row.querySelector(".tom-readied-desc");
    if (window.autoExpand) window.autoExpand(ta);
  }
  function wireReadiedManeuvers(panel, data = {}) {
    const container = panel.querySelector(".tom-readied-list");
    const addBtn = panel.querySelector(".tom-add-readied");
    const resetBtn = panel.querySelector(".tom-reset-readied");

    // Load existing data (backwards compat: old string format → convert)
    const readiedArr = data.readiedManeuvers || [];
    if (readiedArr.length > 0) {
      readiedArr.forEach(m => addReadiedManeuver(container, m));
    } else if (data.readied && typeof data.readied === "string" && data.readied.trim()) {
      // Backwards compat: old single textarea format — split lines into entries
      data.readied.split("\n").filter(l => l.trim()).forEach(line => {
        addReadiedManeuver(container, { name: line.trim() });
      });
    } else {
      addReadiedManeuver(container);
    }

    addBtn.addEventListener("click", () => addReadiedManeuver(container));
    resetBtn.addEventListener("click", () => {
      container.querySelectorAll(".tom-expended").forEach(cb => { cb.checked = false; });
      container.querySelectorAll(".tom-readied-row").forEach(r => r.classList.remove("expended"));
    });
  }
  function buildManeuverLists(idx, panel) {
    const container = panel.querySelector(".tom-maneuver-lists");
    for (let i = 1; i <= 9; i++) {
      const div = document.createElement("div");
      div.className = `spell-list-content${i === 1 ? " active" : ""}`;
      div.dataset.level = i;
      div.innerHTML = `
        <div class="two-column">
          <div class="column">
            <h3>${SPELL_LABELS[i]} Level - Known Maneuvers</h3>
            <textarea class="tom-maneuver-text" data-lvl="${i}" rows="8" placeholder="Enter ${SPELL_LABELS[i]} level maneuvers, one per line..."></textarea>
          </div>
          <div class="column">
            <h3>${SPELL_LABELS[i]} Level - Known Stances</h3>
            <textarea class="tom-stance-text" data-lvl="${i}" rows="8" placeholder="Enter ${SPELL_LABELS[i]} level stances, one per line..."></textarea>
          </div>
        </div>
      `;
      container.appendChild(div);
    }
  }
  // --- Epic Spellcasting HTML builder ---
  function buildEpicHTML(idx, data) {
    const spellRows = (data.epicSpells || [""]).map((s, i) => epicSpellRow(s, i)).join("");
    return `
      <section class="section">
        <h2>Epic Spellcasting</h2>
        <div class="info-grid">
          <div class="field"><label>Slot Skill (ranks ÷ 10)</label><select class="epic-skill">
            <option value="know-arcana"${(data.epicSkill || "know-arcana") === "know-arcana" ? " selected" : ""}>Knowledge (Arcana)</option>
            <option value="know-religion"${data.epicSkill === "know-religion" ? " selected" : ""}>Knowledge (Religion)</option>
            <option value="know-nature"${data.epicSkill === "know-nature" ? " selected" : ""}>Knowledge (Nature)</option>
          </select></div>
          <div class="field field-sm"><label>Skill Ranks</label><input type="number" class="epic-skill-ranks" min="0" value="${data.epicSkillRanks || ""}"></div>
          <div class="field field-sm"><label>Slots/Day</label><span class="epic-slots-day calc-field">--</span></div>
          <div class="field field-sm"><label>Slots Used</label><input type="number" class="epic-slots-used" min="0" value="${data.epicSlotsUsed || "0"}"></div>
          <div class="field field-sm"><label>Remaining</label><span class="epic-slots-remain calc-field">--</span></div>
        </div>
        <div class="info-grid" style="margin-top:0.4rem">
          <div class="field field-sm"><label>Spellcraft Ranks</label><input type="number" class="epic-spellcraft" min="0" value="${data.epicSpellcraft || ""}" placeholder="For seed DCs"></div>
          <div class="field"><label>Conditional Modifiers</label><textarea class="epic-conditional" rows="1">${data.epicConditional || ""}</textarea></div>
        </div>
      </section>
      <section class="section">
        <h2>Epic Spells</h2>
        <div class="epic-spell-list">${spellRows}</div>
        <button class="btn-add epic-add-spell" style="margin-top:0.5rem">+ Add Epic Spell</button>
      </section>
    `;
  }
  function epicSpellRow(data = "", index = 0) {
    const d = typeof data === "object" ? data : { name: data };
    return `<div class="epic-spell-entry">
      <div class="field" style="flex:1"><label>Spell Name</label><input type="text" class="epic-spell-name" value="${d.name || ""}"></div>
      <div class="field field-sm"><label>DC</label><input type="number" class="epic-spell-dc" value="${d.dc || ""}"></div>
      <div class="field" style="flex:2"><label>Effect / Notes</label><textarea class="epic-spell-notes" rows="1">${d.notes || ""}</textarea></div>
      <button class="btn-remove epic-remove-spell" title="Remove">X</button>
    </div>`;
  }
  function wireEpicSpells(panel) {
    panel.querySelector(".epic-add-spell").addEventListener("click", () => {
      const list = panel.querySelector(".epic-spell-list");
      const div = document.createElement("div");
      div.innerHTML = epicSpellRow();
      const entry = div.firstElementChild;
      list.appendChild(entry);
      entry.querySelector(".epic-remove-spell").addEventListener("click", () => entry.remove());
    });
    panel.querySelectorAll(".epic-remove-spell").forEach((btn) => {
      btn.addEventListener("click", () => btn.closest(".epic-spell-entry").remove());
    });
  }
  // --- Vestige Binding HTML builder ---
  function buildBindingHTML(idx, data) {
    const vestigeRows = (data.vestiges || [""]).map((v, i) => vestigeRow(v)).join("");
    return `
      <section class="section">
        <h2>Vestige Binding</h2>
        <div class="info-grid">
          <div class="field field-sm"><label>Effective Binder Level</label><input type="number" class="bind-level" min="1" value="${data.binderLevel || ""}"></div>
          <div class="field field-sm"><label>Max Vestige Level</label><input type="number" class="bind-max-vestige" min="1" max="8" value="${data.maxVestige || ""}"></div>
          <div class="field field-sm"><label>Max Vestiges Bound</label><input type="number" class="bind-max-bound" min="1" value="${data.maxBound || ""}"></div>
          <div class="field field-sm"><label>Binding Check Mod</label><input type="number" class="bind-check-mod" value="${data.bindCheckMod || ""}"></div>
        </div>
        <div class="info-grid" style="margin-top:0.4rem">
          <div class="field field-sm"><label>Currently Bound</label><span class="bind-count calc-field">0</span></div>
          <div class="field"><label>Conditional Modifiers</label><textarea class="bind-conditional" rows="1">${data.bindConditional || ""}</textarea></div>
        </div>
      </section>
      <section class="section">
        <h2>Bound Vestiges</h2>
        <div class="vestige-list">${vestigeRows}</div>
        <button class="btn-add bind-add-vestige" style="margin-top:0.5rem">+ Add Vestige</button>
      </section>
    `;
  }
  function vestigeRow(data = "") {
    const d = typeof data === "object" ? data : { name: data };
    // A vestige the DB knows collapses to a read-only name chip + ⓘ, the way
    // a DB-matched feat row does (report rmszworfj-3ehb, Ryan's call
    // 2026-08-23). The inputs all still exist — hidden — so collectData and
    // every existing save round-trip are untouched; `✎` reveals them again
    // for a house-ruled DC, and an unrecognised name never collapses at all.
    // Good Pact stays live whatever happens: which pact you made is YOUR
    // choice, not something the book fills in.
    return `<div class="vestige-entry">
      <div class="vestige-header">
        <span class="vestige-namebox" style="display:none"></span>
        <div class="field" style="flex:1"><label>Vestige Name</label><input type="text" class="vestige-name" value="${d.name || ""}"></div>
        <div class="field field-sm"><label>Level</label><input type="number" class="vestige-level" min="1" max="8" value="${d.level || ""}"></div>
        <div class="field field-sm"><label>Binding DC</label><input type="number" class="vestige-dc" value="${d.dc || ""}"></div>
        <label class="mi-toggle"><input type="checkbox" class="vestige-good-pact"${d.goodPact ? " checked" : ""}> Good Pact</label>
        <button type="button" class="btn-feat-info vestige-info-btn" title="Show vestige rules" aria-expanded="false" style="display:none">ⓘ</button>
        <button type="button" class="btn-small vestige-edit-btn" title="Edit the printed level / DC / abilities" style="display:none">✎</button>
        <button class="btn-remove bind-remove-vestige" title="Remove">X</button>
      </div>
      <div class="field"><label>Granted Abilities</label><textarea class="vestige-abilities" rows="2">${d.abilities || ""}</textarea></div>
      <div class="vestige-pact-info" style="${d.goodPact ? "display:none" : ""}">
        <div class="field"><label>Sign &amp; Influence</label><input type="text" class="vestige-sign" value="${d.sign || ""}"></div>
      </div>
    </div>`;
  }
  function wireBindingVestiges(panel) {
    panel.querySelector(".bind-add-vestige").addEventListener("click", () => {
      const list = panel.querySelector(".vestige-list");
      const div = document.createElement("div");
      div.innerHTML = vestigeRow();
      const entry = div.firstElementChild;
      list.appendChild(entry);
      wireVestigeEntry(entry);
      recalcBindCount(panel);
    });
    panel.querySelectorAll(".vestige-entry").forEach((entry) => wireVestigeEntry(entry));
  }
  function wireVestigeEntry(entry) {
    entry.querySelector(".bind-remove-vestige").addEventListener("click", () => {
      const panel = entry.closest(".inner-tab-content");
      entry.remove();
      recalcBindCount(panel);
    });
    const goodPact = entry.querySelector(".vestige-good-pact");
    const pactInfo = entry.querySelector(".vestige-pact-info");
    goodPact.addEventListener("change", () => {
      pactInfo.style.display = goodPact.checked ? "none" : "";
      syncVestigeStructure(entry);
    });
    // Collapse on `change`, not `input`: a datalist pick fires both, so
    // choosing a vestige collapses immediately, while someone typing a name
    // by hand keeps their box until they leave it. Collapsing mid-keystroke
    // would yank the field out from under them.
    const nameIn = entry.querySelector(".vestige-name");
    nameIn.addEventListener("change", () => {
      entry.classList.remove("vestige-editing");   // a new name, a new row
      collapseVestigeRules(entry);
      syncVestigeStructure(entry);
    });
    entry.querySelector(".vestige-info-btn")
      .addEventListener("click", () => toggleVestigeRules(entry));
    entry.querySelector(".vestige-edit-btn").addEventListener("click", () => {
      entry.classList.toggle("vestige-editing");
      syncVestigeStructure(entry);
      if (entry.classList.contains("vestige-editing")) nameIn.focus();
    });
    syncVestigeStructure(entry);
  }

  // Chip or form? Chip when the DB knows the name and the player is not
  // editing. The inputs are hidden, never removed — a save collects the same
  // fields it always did.
  function syncVestigeStructure(entry) {
    const nameIn = entry.querySelector(".vestige-name");
    const name = (nameIn?.value || "").trim();
    const known = !!(name && window.VestigePicker && VestigePicker.lookup(name));
    const structured = known && !entry.classList.contains("vestige-editing");
    entry.classList.toggle("vestige-structured", structured);

    const box = entry.querySelector(".vestige-namebox");
    if (box) {
      box.textContent = name;
      box.style.display = structured ? "" : "none";
    }
    // The DB-derived half hides; Good Pact does not.
    for (const sel of [".vestige-name", ".vestige-level", ".vestige-dc"]) {
      const field = entry.querySelector(sel)?.closest(".field");
      if (field) field.style.display = structured ? "none" : "";
    }
    const abil = entry.querySelector(".vestige-abilities")?.closest(".field");
    if (abil) abil.style.display = structured ? "none" : "";
    const pactInfo = entry.querySelector(".vestige-pact-info");
    const goodPact = entry.querySelector(".vestige-good-pact");
    if (pactInfo) {
      pactInfo.style.display =
        (structured || (goodPact && goodPact.checked)) ? "none" : "";
    }
    // ⓘ is offered whenever the name resolves — including while editing, so
    // the rules stay one click away from the box you are correcting.
    const info = entry.querySelector(".vestige-info-btn");
    if (info) info.style.display = known ? "" : "none";
    const edit = entry.querySelector(".vestige-edit-btn");
    if (edit) {
      edit.style.display = known ? "" : "none";
      edit.classList.toggle("active", entry.classList.contains("vestige-editing"));
      edit.title = structured
        ? "Edit the printed level / DC / abilities"
        : "Done — collapse back to the vestige chip";
    }
  }

  // The vestige index arrives with the DB, which can be AFTER a character
  // loads. Re-decide every row when it does (and when the book filter
  // changes what is in scope).
  document.addEventListener("vestige-index-ready", () => {
    document.querySelectorAll(".vestige-entry").forEach(syncVestigeStructure);
  });

  function toggleVestigeRules(entry) {
    if (entry.querySelector(".feat-rules")) { collapseVestigeRules(entry); return; }
    const name = (entry.querySelector(".vestige-name")?.value || "").trim();
    const panel = document.createElement("div");
    panel.className = "feat-rules";
    const html = (window.VestigePicker && VestigePicker.renderInfoHtml(name)) || "";
    panel.innerHTML = html ||
      '<i style="opacity:.7">No rules text in the database for this vestige.</i>';
    if (html && window.ErrataBadge && VestigePicker.entryIdFor(name)) {
      ErrataBadge.attach(panel, VestigePicker.entryIdFor(name));
    }
    entry.appendChild(panel);
    const btn = entry.querySelector(".vestige-info-btn");
    btn.setAttribute("aria-expanded", "true");
    btn.classList.add("active");
  }

  function collapseVestigeRules(entry) {
    entry.querySelector(".feat-rules")?.remove();
    const btn = entry.querySelector(".vestige-info-btn");
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      btn.classList.remove("active");
    }
  }
  function recalcBindCount(panel) {
    const count = panel.querySelectorAll(".vestige-entry").length;
    const el = panel.querySelector(".bind-count");
    const max = int(panel.querySelector(".bind-max-bound")?.value);
    if (el) {
      el.textContent = count;
      el.classList.toggle("counter-over", max > 0 && count > max);
    }
  }

  // --- Invocations (Warlock / Dragonfire Adept / etc.) ----------------
  //
  // Invocations are graded — Least / Lesser / Greater / Dark — and
  // a Warlock-style class knows a fixed number per grade. We render
  // a tabbed list per grade with a Known textarea each, mirroring the
  // maneuver / spell pattern. The invocation-picker (per-panel) wires
  // a picker bar above the tabs so the player can filter + insert.
  //
  // No DCs / per-day tracking because Warlock invocations are at-will;
  // a "Caster Level" field is enough for save-DC calculations the
  // user does manually (10 + spell-level-equivalent + CHA).
  const INVOCATION_GRADES = ['Least', 'Lesser', 'Greater', 'Dark'];

  // Dragonfire Adept panels get an extra "Breath Effects" tab — those DB
  // entries are grade='Breath Effect' with a minimum_level, distinct from
  // the four invocation grades. Warlock panels keep the standard four.
  function invoGradesFor(data) {
    return (data && data.invoClass === 'Dragonfire Adept')
      ? INVOCATION_GRADES.concat(['Breath Effect'])
      : INVOCATION_GRADES;
  }

  function buildInvocationsHTML(idx, data) {
    const gradeTabs = invoGradesFor(data).map((g, i) =>
      `<button class="spell-level-tab${i === 0 ? " active" : ""}" data-level="${i}">${g === 'Breath Effect' ? 'Breath Effects' : g}</button>`
    ).join("");
    return `
      <section class="section">
        <h2>Invocations</h2>
        <div class="info-grid">
          <div class="field field-sm"><label>Caster Level</label><input type="number" class="invo-caster-level" min="1" value="${data.casterLevel || data.invokerLevel || ""}" title="Equals your invocation-using class level, plus any prestige class that advances invocations. Used for save DCs, dispels, and invocation spell-level equivalents."></div>
          <div class="field field-sm"><label>Highest Grade</label><input type="text" class="invo-highest-grade" value="${data.highestGrade || ""}" placeholder="e.g. Greater"></div>
          <div class="field field-sm"><label>Invocations Known</label><input type="number" class="invo-known-count" min="0" value="${data.knownCount || ""}"></div>
          <div class="field"><label>Conditional Modifiers</label><textarea class="invo-conditional" rows="1">${data.conditional || ""}</textarea></div>
        </div>
      </section>
      <section class="section">
        <h2>Known Invocations</h2>
        <div class="spell-list-tabs">${gradeTabs}</div>
        <div class="invo-grade-lists"></div>
      </section>
    `;
  }

  function buildInvocationLists(idx, panel) {
    const container = panel.querySelector(".invo-grade-lists");
    const data = panel._casterData || {};
    invoGradesFor(data).forEach((grade, i) => {
      const gradeKey = grade.toLowerCase();
      const isBreath = grade === 'Breath Effect';
      const div = document.createElement("div");
      div.className = `spell-list-content${i === 0 ? " active" : ""}`;
      div.dataset.level = i;
      const heading = isBreath ? 'Breath Effects' : `${grade} Invocations`;
      const addLbl = isBreath ? '+ Add Breath Effect' : '+ Add Invocation';
      div.innerHTML = `
        <h3>${heading}</h3>
        <div class="invo-known-list" data-grade="${gradeKey}"></div>
        <button class="btn-add invo-add-known" data-grade="${gradeKey}" style="margin-top:0.3rem">${addLbl}</button>
      `;
      container.appendChild(div);
      // Populate rows: prefer the structured invoList-<grade> array;
      // migrate a legacy invo-<grade> textarea string (one name per line).
      const list = div.querySelector(".invo-known-list");
      let names = [];
      const arr = data[`invoList-${gradeKey}`];
      if (Array.isArray(arr)) {
        names = arr.filter(Boolean);
      } else if (typeof data[`invo-${gradeKey}`] === "string") {
        names = data[`invo-${gradeKey}`].split(/\r?\n/)
          .map(s => s.trim()).filter(Boolean);
      }
      names.forEach(n => createInvoRow(list, gradeKey, n));
      div.querySelector(".invo-add-known").addEventListener("click", () => {
        const row = createInvoRow(list, gradeKey, "");
        row.querySelector(".invo-known-name").focus();
      });
    });
  }

  // Build a single Known-invocation row (name input + ⓘ rules + ×),
  // mirroring createKnownRow. The ⓘ panel reads the DB at click time.
  function createInvoRow(listEl, gradeKey, name) {
    const row = document.createElement("div");
    row.className = "sc-known-row invo-known-row";
    row.innerHTML =
      `<input type="text" class="invo-known-name" autocomplete="off" ` +
      `value="${escapeAttr(name)}" placeholder="Invocation name">` +
      `<button class="btn-feat-info invo-known-info" title="Show rules">&#9432;</button>` +
      (typeof Buffs !== "undefined" ? Buffs.sendButtonHtml("invocation") : "") +
      `<button class="btn-remove invo-known-remove" title="Remove">X</button>`;
    listEl.appendChild(row);
    const nameInput = row.querySelector(".invo-known-name");
    const infoBtn   = row.querySelector(".invo-known-info");
    const rmBtn     = row.querySelector(".invo-known-remove");
    nameInput.addEventListener("input", () => {
      const ex = row.querySelector(".invo-known-rules");
      if (ex) ex.remove();
      infoBtn.classList.remove("active");
    });
    infoBtn.addEventListener("click", () => toggleInvoRules(row, nameInput.value));
    rmBtn.addEventListener("click", () => row.remove());
    return row;
  }

  function toggleInvoRules(row, name) {
    const existing = row.querySelector(".invo-known-rules");
    const infoBtn = row.querySelector(".invo-known-info");
    if (existing) { existing.remove(); infoBtn.classList.remove("active"); return; }
    if (!(name || "").trim()) return;
    const rules = document.createElement("div");
    rules.className = "feat-rules invo-known-rules";
    // The panel's class picks the printing when two books print the name
    // (a warlock's Darkness is Complete Arcane's, a dragonfire adept's is
    // Dragon Magic's).
    const panel = row.closest('[data-caster-type="invocations"]');
    rules.innerHTML = renderInvocationRules(
      name.trim(), panel ? (panel.dataset.invoClass || "") : "");
    row.appendChild(rules);
    infoBtn.classList.add("active");
  }

  // ⓘ rules panel for an invocation — grade / class access / minimum
  // level / spell-level-equiv / description. Mirrors renderSpellRules.
  function renderInvocationRules(name, panelClass) {
    if (!window.DB || !DB.isLoaded()) return `<i>DB not loaded.</i>`;
    // Which printing: invocation-picker's rule (this class's list, then 3.5,
    // then newest book), so the ⓘ panel shows the text the picker offered.
    const find = (n) => {
      if (window.InvocationPicker && InvocationPicker.printingIdFor) {
        const id = InvocationPicker.printingIdFor(n, panelClass || "");
        return id == null ? null
          : DB.queryOne("SELECT id, data FROM entry WHERE id = :id", { ":id": id });
      }
      return DB.queryOne(
        "SELECT id, data FROM entry WHERE type='invocation' " +
        "AND name = :n COLLATE NOCASE LIMIT 1", { ":n": n });
    };
    let row = find(name);
    if (!row) {
      const stripped = name.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (stripped && stripped !== name) row = find(stripped);
    }
    if (!row) {
      return `<i>No DB match for <b>${escapeAttr(name)}</b> ` +
             `(homebrew or unknown invocation).</i>`;
    }
    let d;
    try { d = JSON.parse(row.data); } catch (e) { return `<i>Parse error.</i>`; }
    const isBreath = d.grade === 'Breath Effect';
    const bits = [`<b>${escapeAttr(name)}</b>`];
    const meta = [
      d.grade && (isBreath ? 'Breath Effect' : `${d.grade} invocation`),
      d.minimum_level != null ? `min. class level ${d.minimum_level}` : null,
      d.spell_level_equivalent != null ? `lvl-equiv ${d.spell_level_equivalent}` : null,
      (d.subcategory && d.subcategory !== d.grade) ? d.subcategory : null,
    ].filter(Boolean).map(escapeAttr).join(" · ");
    if (meta) bits.push(meta);
    let html = bits.join("<br>");
    if (d.description) {
      html += `<div style="margin-top:0.4rem">${escapeAttr(d.description)}</div>`;
    }
    return html;
  }

  // Public helper for invocation-picker's "+ Known": add a row to the
  // matching grade list, de-duped by name. Returns the row (or null).
  function addInvocationKnown(panel, gradeKey, name) {
    const list = panel && panel.querySelector(
      `.invo-known-list[data-grade="${gradeKey}"]`);
    if (!list || !name) return null;
    const exists = Array.from(list.querySelectorAll(".invo-known-name"))
      .some(inp => inp.value.trim().toLowerCase() === name.trim().toLowerCase());
    if (exists) return null;
    return createInvoRow(list, gradeKey, name);
  }

  // --- Recalculate DCs and slot tracking for all casters ---
  // Build a note like "+1 DC: Enchantment, Evocation · +2 DC: Necromancy"
  // from { schoolLower: bonus }, grouping schools by bonus amount and
  // title-casing each. Returns "" when there are no Spell Focus feats.
  function formatSpellFocusNote(spellFocus) {
    const entries = Object.entries(spellFocus || {}).filter(([, n]) => n > 0);
    if (!entries.length) return "";
    const byBonus = {};
    for (const [school, n] of entries) {
      const nice = String(school).replace(/\b\w/g, (c) => c.toUpperCase());
      (byBonus[n] = byBonus[n] || []).push(nice);
    }
    return Object.keys(byBonus)
      .sort((a, b) => Number(a) - Number(b))
      .map((n) => `+${n} DC: ${byBonus[n].sort().join(", ")}`)
      .join(" · ");
  }

  // Inject / update a `.sc-focus-note` under a spellcasting panel's slot
  // table (idempotent — created once, re-textured each recalc, hidden when
  // the note is empty). Uses text nodes for the dynamic part so user-entered
  // school text can't inject markup.
  // Shadow Weave Magic, as the sheet resolves it (Player's Guide to Faerun,
  // the 3.5 printing): "The saving throw for every spell you cast from the
  // schools of enchantment, illusion, and necromancy increases by +1."
  // FRCS's 3.0 wording also covered spells with the darkness descriptor;
  // the tooltip says so rather than guessing which one a table uses.
  const SHADOW_WEAVE_SCHOOLS = ["enchantment", "illusion", "necromancy"];

  function applySpellFocusNote(panel, info) {
    // `info` is the object recalc builds; a bare string is still accepted.
    const note = typeof info === "string" ? info : (info && info.dc) || "";
    const shadowWeave = !!(info && info.shadowWeave);
    let el = panel.querySelector(".sc-focus-note");
    if (!note && !shadowWeave) { if (el) el.style.display = "none"; return; }
    if (!el) {
      el = document.createElement("div");
      el.className = "sc-focus-note";
      const anchor = panel.querySelector(".spell-slots-table");
      if (anchor && anchor.parentNode) {
        anchor.parentNode.insertBefore(el, anchor.nextSibling);
      } else {
        panel.appendChild(el);
      }
    }
    el.style.display = "";
    el.textContent = "";
    el.title = (info && info.sources) ? `Sources: ${info.sources}` : "";
    if (note) {
      const label = document.createElement("span");
      label.className = "sc-focus-note-label";
      label.textContent = (info && info.label) || "Spell Focus:";
      el.appendChild(label);
      el.appendChild(document.createTextNode(" " + note));
    }
    // The cost half of the feat, which is just as load-bearing at the table.
    if (shadowWeave) {
      const line = document.createElement("div");
      line.className = "sc-shadow-weave-note";
      const label = document.createElement("span");
      label.className = "sc-focus-note-label";
      label.textContent = "Shadow Weave:";
      line.appendChild(label);
      line.appendChild(document.createTextNode(
        " −1 caster level for evocation and transmutation (not darkness spells)" +
        " · light spells fail"));
      line.title = "Shadow Weave Magic (PGtF). The FRCS 3.0 printing also gives " +
        "+1 DC to spells with the darkness descriptor, and costs 2 Wisdom " +
        "unless you take Shar as your patron.";
      el.appendChild(line);
    }
  }

  // ---- raging: spellcasting is off, with two printed exceptions ------------
  //
  // Rage's own text: "...nor can he cast spells or activate magic items that
  // require a command word, spell trigger, or spell completion."
  //
  // Ryan expected there to be an exception, "because of course there has to be
  // one; this is 3.5". There are TWO, and they are shaped differently, which is
  // why this is not a single boolean:
  //
  //   Rage Mage (Complete Warrior), Spell Rage: "A rage mage can cast spells
  //     while in a rage, as long as the spell's casting time is no more than 1
  //     full round." Blanket — any of her spellcasting works, subject to that
  //     casting-time limit and to being in a SPELL rage specifically.
  //   Champion of Gwynharwyf (BoED), Furious Casting (Ex): "a champion of
  //     Gwynharwyf can cast her champion spells even while raging. If she has
  //     another spellcasting class, she cannot cast spells from that class
  //     while raging, only the spells that she gains from her champion levels."
  //     PER CLASS — the champion panel stays live and every other one does not.
  //
  // So the overlay is per-panel, and the exception is looked up per-panel too.
  const RAGE_CASTERS = {
    'rage mage': 'blanket',
    'champion of gwynharwyf': 'own-class-only',
  };

  function appliedClassNames() {
    const out = [];
    try {
      if (typeof ClassPicker === 'undefined') return out;
      const sides = [];
      if (typeof ClassPicker.getState === 'function') sides.push(...ClassPicker.getState());
      if (typeof ClassPicker.isGestalt === 'function' && ClassPicker.isGestalt()
          && typeof ClassPicker.getStateB === 'function') {
        sides.push(...ClassPicker.getStateB());
      }
      for (const c of sides) {
        const n = String((c && (c.className || c.name)) || '').trim().toLowerCase();
        if (n) out.push(n);
      }
    } catch (e) { /* a picker mid-load must not disable the whole tab */ }
    return out;
  }

  function panelTabName(panel) {
    const m = /^caster-(\d+)$/.exec(panel.id || '');
    if (!m) return '';
    const btn = document.querySelector(
      `#spells-tab-bar .inner-tab[data-caster-idx="${m[1]}"]`);
    return btn ? btn.textContent : '';
  }

  // Why THIS panel is or is not shut off while raging.
  function ragePanelState(panel) {
    const raging = !!(document.getElementById('rage-active') || {}).checked;
    if (!raging) return null;
    const classes = appliedClassNames();
    // A caster panel's identity is its TAB NAME — set from the class when the
    // panel is added and renameable by double-click. There is no class field on
    // the panel itself, so match against the tab button's text.
    const panelClass = String(panelTabName(panel) || '').trim().toLowerCase();

    for (const name of classes) {
      const kind = RAGE_CASTERS[name];
      if (!kind) continue;
      if (kind === 'blanket') {
        return { blocked: false,
                 note: 'Rage Mage: you can cast while raging, but only spells '
                     + 'with a casting time of 1 full round or less, and only '
                     + 'during a spell rage.' };
      }
      // own-class-only: this panel survives ONLY if it IS that class.
      if (panelClass && panelClass.indexOf(name) !== -1) {
        return { blocked: false,
                 note: 'Furious Casting: champion of Gwynharwyf spells work '
                     + 'while raging. Spells from your other classes do not.' };
      }
    }
    return { blocked: true,
             note: 'Rage: "nor can he cast spells or activate magic items that '
                 + 'require a command word, spell trigger, or spell completion."' };
  }

  function renderRageOverlay(panel) {
    const state = ragePanelState(panel);
    let veil = panel.querySelector('.sc-rage-veil');
    if (!state || !state.blocked) {
      if (veil) veil.remove();
      panel.classList.remove('sc-raging');
      // A permitted-while-raging panel still says WHY it is permitted.
      let ok = panel.querySelector('.sc-rage-ok');
      if (state && state.note) {
        if (!ok) {
          ok = document.createElement('div');
          ok.className = 'sc-rage-ok';
          panel.insertBefore(ok, panel.firstChild);
        }
        ok.textContent = state.note;
      } else if (ok) { ok.remove(); }
      return;
    }
    const ok = panel.querySelector('.sc-rage-ok');
    if (ok) ok.remove();
    panel.classList.add('sc-raging');
    if (!veil) {
      veil = document.createElement('div');
      veil.className = 'sc-rage-veil';
      panel.insertBefore(veil, panel.firstChild);
    }
    veil.innerHTML = '<span class="sc-rage-veil-title">Disabled — Raging</span>'
      + `<span class="sc-rage-veil-why">${String(state.note).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span>`;
  }

  // Caster level / save DC / spell damage contributed by shaped soulmelds.
  // Each is a chip beside the field it modifies, never written into it — see
  // the call site for why. Conditional sources are shown and labelled rather
  // than either dropped or silently counted, which is the same treatment
  // conditional bonuses get everywhere else on the sheet.
  function renderCasterChips(panel) {
    const SME = (typeof SoulmeldEffects !== "undefined") ? SoulmeldEffects : null;
    const put = (sel, sum, suffix) => {
      const el = panel.querySelector(sel);
      if (!el) return;
      const field = el.closest(".sc-derived-field");
      const total = (sum && sum.amount) || 0;
      const cond = (sum && sum.conditional) || [];
      if (!total && !cond.length) {
        el.hidden = true; el.textContent = "";
        if (field) field.hidden = true;
        return;
      }
      el.hidden = false;
      if (field) field.hidden = false;
      const condAmt = (sum && sum.conditionalAmount) || 0;
      el.textContent = (total ? `${total >= 0 ? "+" : ""}${total}${suffix}` : "")
        + (cond.length
           ? `${total ? " " : ""}${condAmt ? `+${condAmt}${suffix} ` : ""}conditional*`
           : "");
      el.title = (sum.froms || []).concat(cond).join("\n");
    };
    put(".sc-cl-bonus", SME && SME.getCasterLevelBonus ? SME.getCasterLevelBonus() : null, "");
    put(".sc-dc-bonus", SME && SME.getSpellDCBonus ? SME.getSpellDCBonus() : null, "");
    put(".sc-dmg-bonus", SME && SME.getSpellDamageBonus ? SME.getSpellDamageBonus() : null, "");
  }

  function recalc(getAbilityMod, bonuses) {
    if (getAbilityMod) _getAbilityMod = getAbilityMod;
    // Bonus spells use the modifier WITHOUT the Buff Stack (app.js): a buffed
    // ability raises save DCs but grants no bonus spells (PHB, eagle's
    // splendor). Cached like the other, for argument-less calls.
    if (getAbilityMod && bonuses) _getBonusSpellMod = bonuses.bonusSpellAbilityMod || null;
    // Fall back to the cached ability-mod accessor when called without
    // args (e.g. from intra-module live-update handlers).
    const abilityModFn = getAbilityMod || _getAbilityMod;
    const bonusSpellModFn = _getBonusSpellMod || abilityModFn;
    // Get arcane spell failure from character tab
    const spellFail = int($("#arcane-spell-failure")?.value);

    // Spell Focus / Greater Spell Focus. The sheet's DC display is per spell
    // LEVEL (10 + level + ability mod), not per-school/spell — a level tab
    // mixes schools — so we surface the school bonuses as a per-panel note
    // rather than folding a per-school +1 into the blanket per-level DC.
    // `{ schoolLower: bonus }`; fall back to a live read when called without
    // the bonuses arg (intra-module live-update handlers pass none).
    const spellFocus = (bonuses && bonuses.spellFocus)
      || (typeof Feats !== "undefined" && Feats.getSpellFocusBonuses
          ? Feats.getSpellFocusBonuses() : {});
    // Shadow Weave Magic (report rmw5ydwik-17fc) adds its own untyped +1 to
    // three schools, which stacks with Spell Focus, so the note shows the
    // per-school TOTAL — the number you actually use at the table — and
    // names the sources in its tooltip.
    const shadowWeave = typeof Feats !== "undefined" && Feats.hasFeat
      && Feats.hasFeat("Shadow Weave Magic");
    const schoolDc = { ...spellFocus };
    if (shadowWeave) {
      for (const s of SHADOW_WEAVE_SCHOOLS) schoolDc[s] = (schoolDc[s] || 0) + 1;
    }
    const spellFocusNote = {
      dc: formatSpellFocusNote(schoolDc),
      label: shadowWeave ? "School DCs:" : "Spell Focus:",
      sources: [
        Object.keys(spellFocus).length ? "Spell Focus / Greater Spell Focus" : "",
        shadowWeave ? "Shadow Weave Magic (+1 enchantment, illusion, necromancy)" : "",
      ].filter(Boolean).join(" + "),
      shadowWeave,
    };

    // Item Familiar bonus spell slots (UA p.171): collect once per
    // recalc since the same global pool applies to all panels (matched
    // by panel-label substring). Each invested slot of level N grants
    // a bonus slot of level N-2 in the same class.
    const allIfamBonuses = (typeof ItemFamiliar !== "undefined"
      && ItemFamiliar.getAllSpellSlotBonuses)
      ? ItemFamiliar.getAllSpellSlotBonuses() : [];

    // Spellcasting sub-tabs
    $$("[data-caster-type='spellcasting']").forEach((panel) => {
      const ability = panel.querySelector(".sc-ability")?.value || "";
      const abilityMod = ability && abilityModFn ? abilityModFn(ability) : 0;
      const ifamBonusesByLevel = ifamSlotsByLevel(panel, allIfamBonuses);
      // M-dual (2026-05-16): bonus spells per day can come from a
      // DIFFERENT ability than spell DCs for a handful of classes —
      // Favored Soul (CHA bonus / WIS DC) and Spirit Shaman (WIS
      // bonus / CHA DC) are the canonical 3.5 cases. The
      // `.sc-bonus-ability` select is an optional override; when
      // blank, bonus spells fall back to the main spellcasting
      // ability (the common case).
      const bonusAbilityOverride = panel.querySelector(".sc-bonus-ability")?.value || "";
      const bonusAbility = bonusAbilityOverride || ability;
      const bonusAbilityMod = bonusAbility && bonusSpellModFn ? bonusSpellModFn(bonusAbility) : 0;
      const failEl = panel.querySelector(".sc-spell-fail");
      if (failEl) failEl.textContent = spellFail + "%";

      // Derived spellcasting bonuses from shaped soulmelds. Shown as chips
      // beside the fields rather than folded into them: the caster-level box
      // is the player's (the sheet does not know their class breakdown), and
      // the DC is computed per spell LEVEL, so a flat +1 has no single box to
      // live in. Therapeutic Mantle's caster-level bonus is healing-subschool
      // only and Arcane Focus' damage is arcane-only — both conditions ride
      // along in the tooltip rather than being silently generalised.
      renderCasterChips(panel);
      renderRageOverlay(panel);
      const maxLevel = int(panel.querySelector(".spell-slots-table")?.dataset.maxLevel || 9);

      // Classes whose "spells" never allow saving throws (Artificer
      // infusions) get "—" in the DC column instead of the computed
      // 10 + level + key-ability mod. Stamped on the panel by
      // class-picker.js when the class is applied.
      const noSaveDc = panel.dataset.noSaveDc === '1';

      for (let i = 0; i <= maxLevel; i++) {
        const dcEl = panel.querySelector(`.sc-dc[data-lvl="${i}"]`);
        if (dcEl) {
          if (noSaveDc) dcEl.textContent = '—';
          else dcEl.textContent = ability ? 10 + i + abilityMod : "--";
        }

        // Auto-fill bonus spell slots from the BONUS-SPELL ability
        // modifier (PHB Table 1-1). For most classes that's the same
        // as the spellcasting ability, but Favored Soul (CHA bonus,
        // WIS DC) and Spirit Shaman (WIS bonus, CHA DC) split them —
        // use the .sc-bonus-ability override when set.
        // Spell level N gets +1 bonus slot when the relevant mod >=
        // N, plus +1 for every 4 mod points above N. Cantrips never
        // get bonus slots.
        //
        // We track the previously auto-filled value on the element's
        // dataset; if the current input matches the stored auto value
        // (or is empty), the user hasn't manually overridden, and
        // we update. Anything else is a manual edit and we leave it.
        const bonusEl = panel.querySelector(`.sc-bonus[data-lvl="${i}"]`);
        if (bonusEl && bonusAbility) {
          const autoVal = (i >= 1 && bonusAbilityMod >= i)
            ? Math.floor((bonusAbilityMod - i) / 4) + 1
            : 0;
          const displayVal = autoVal > 0 ? String(autoVal) : "";
          const lastAuto = bonusEl.dataset.autoBonus ?? "";
          const current = bonusEl.value;
          if (current === "" || current === lastAuto) {
            bonusEl.value = displayVal;
            bonusEl.dataset.autoBonus = displayVal;
          }
        }
        // The level's total is levelSlots(): ONE computation, which the
        // audit, the live bus and the Prepared counter also call (report
        // rmwyfar98-egqo: the audit re-added the columns itself and left out
        // Extra slots).
        const { total: totalSlots, used } = levelSlots(panel, i, ifamBonusesByLevel);
        const remaining = totalSlots - used;
        const el = panel.querySelector(`.sc-remain[data-lvl="${i}"]`);
        // One computation of the level's total: the Prepared counter's
        // between-recalc refresh reads it from here instead of re-adding
        // the columns itself (it used to skip Extra, Item Familiar slots
        // and the castability gate, so the two figures disagreed).
        if (el) el.dataset.totalSlots = String(totalSlots);
        if (el) {
          const row = el.closest("tr");
          if (totalSlots > 0) {
            el.textContent = remaining;
            el.classList.remove("spell-remain-zero", "spell-remain-low");
            if (row) row.classList.remove("spell-row-exhausted");
            if (remaining <= 0) {
              el.classList.add("spell-remain-zero");
              if (row) row.classList.add("spell-row-exhausted");
            } else if (remaining <= Math.ceil(totalSlots * 0.25)) {
              el.classList.add("spell-remain-low");
            }
          } else {
            el.textContent = "--";
            el.classList.remove("spell-remain-zero", "spell-remain-low");
            if (row) row.classList.remove("spell-row-exhausted");
          }
        }
        // Refresh the Known-list counter — cap can change when the
        // user edits the slot table's Known column or auto-fill runs.
        updateKnownCount(panel, i);
        // L2 (2026-05-17 play-feel pass): "Prepared: X / Y" sub-line
        // under the per-level Prepared Spells header. Lets prepared
        // casters see at a glance whether they're under-prepared
        // (X < Y, common at low levels) or over-prepared (X > Y,
        // usually a user-error). Counts non-blank, non-comment lines
        // in the textarea — `// rest of day` and the like are skipped
        // so freeform notes don't inflate the count.
        updatePreparedCount(panel, i, totalSlots);
        // M6 (2026-05-16 play-feel pass): hide the level tab + list
        // content when the caster has no access at this level. Avoids
        // the dead L5-L9 tabs on a Wizard 5 / L4-L9 on a Sand Shaper 1
        // panel etc. The tab/content are restored automatically when
        // the caster gains access (e.g. levelling, advancer apply).
        // Selector note: spell-level-tab uses `data-level` (camelCase
        // dataset.level), NOT `data-lvl` like the slot-table cells.
        const tabBtn = panel.querySelector(
          `.spell-level-tab[data-level="${i}"]`);
        const contentDiv = panel.querySelector(
          `.spell-list-content[data-level="${i}"]`);
        const showLevel = totalSlots > 0 || i === 0;  // always keep L0
        if (tabBtn) tabBtn.style.display = showLevel ? '' : 'none';
        if (contentDiv && !showLevel) {
          contentDiv.style.display = 'none';
          contentDiv.classList.remove('active');
        } else if (contentDiv && showLevel && contentDiv.style.display === 'none') {
          contentDiv.style.display = '';
        }
      }
      // If the currently-active level tab was hidden by the loop above,
      // switch to the highest still-visible level.
      const activeTab = panel.querySelector('.spell-level-tab.active');
      if (activeTab && activeTab.style.display === 'none') {
        const visible = Array.from(panel.querySelectorAll('.spell-level-tab'))
          .filter(t => t.style.display !== 'none');
        const fallback = visible[visible.length - 1] || visible[0];
        if (fallback) fallback.click();
      }

      // Spell Focus note — a derived reminder anchored under the slot table's
      // DC column. Injected once per panel (idempotent), re-textured each
      // recalc; hidden when the character has no Spell Focus feats.
      applySpellFocusNote(panel, spellFocusNote);
    });

    // Psionics sub-tabs
    $$("[data-caster-type='psionics']").forEach((panel) => {
      const ability = panel.querySelector(".psi-ability")?.value || "";
      const abilityMod = ability && abilityModFn ? abilityModFn(ability) : 0;
      const manifesterLevel = int(panel.querySelector(".psi-manifester-level")?.value);
      const maxLevel = int(panel.querySelector(".psi-dc-table")?.dataset.maxLevel || 9);

      for (let i = 1; i <= maxLevel; i++) {
        const dcEl = panel.querySelector(`.psi-dc[data-lvl="${i}"]`);
        if (dcEl) dcEl.textContent = ability ? 10 + i + abilityMod : "--";
      }

      // Bonus PP = ability modifier × manifester level ÷ 2 (round down), min 0,
      // from the modifier WITHOUT the Buff Stack: a buffed manifesting ability
      // raises the DCs above but grants no bonus power points (XPH animal
      // affinity, the psionic twin of the bonus-spell rule).
      const ppAbilityMod = ability && bonusSpellModFn ? bonusSpellModFn(ability) : 0;
      const bonusPP = (ability && manifesterLevel > 0)
        ? Math.max(0, Math.floor(ppAbilityMod * manifesterLevel / 2))
        : 0;
      const basePP = int(panel.querySelector(".psi-pp-base")?.value);
      const extraPP = int(panel.querySelector(".psi-pp-extra")?.value);
      const ppDay = basePP + bonusPP + extraPP;
      const ppSpent = int(panel.querySelector(".psi-pp-spent")?.value);
      const ppRemaining = ppDay - ppSpent;
      const bonusEl = panel.querySelector(".psi-pp-bonus");
      if (bonusEl) bonusEl.textContent = (ability && manifesterLevel > 0) ? bonusPP : "--";

      const dayEl = panel.querySelector(".psi-pp-day");
      if (dayEl) dayEl.textContent = basePP > 0 ? ppDay : "--";

      const ppRemainEl = panel.querySelector(".psi-pp-remaining");
      if (ppRemainEl) {
        if (ppDay > 0) {
          ppRemainEl.textContent = ppRemaining;
          ppRemainEl.classList.remove("spell-remain-zero", "spell-remain-low");
          if (ppRemaining <= 0) ppRemainEl.classList.add("spell-remain-zero");
          else if (ppRemaining <= Math.ceil(ppDay * 0.25)) ppRemainEl.classList.add("spell-remain-low");
        } else {
          ppRemainEl.textContent = "--";
          ppRemainEl.classList.remove("spell-remain-zero", "spell-remain-low");
        }
      }
    });

    recalcEpicAndBinding();
  }
  function resetSlots() {
    $$(".sc-used").forEach((el) => { el.value = 0; });
  }
  // Clear EVERY daily expenditure across every sub-tab — what a night's rest
  // actually restores. Report rmsca08wf-1mwl (the Rest button); character.js
  // owns the healing half, this owns the spell/spell-adjacent half.
  //
  // Deliberately excludes CAPACITY fields: `.sh-uses` (Shadowcaster Uses/Day)
  // and `.sc-per-day` are how many you GET, not how many you have spent, so
  // resetting them would silently rewrite the character.
  function restAll() {
    $$(".sc-used").forEach((el) => { el.value = 0; });
    $$(".epic-slots-used").forEach((el) => { el.value = 0; });
    $$(".psi-pp-spent").forEach((el) => { el.value = 0; });
    // ToB maneuvers: expended -> readied.
    $$(".tom-expended:checked").forEach((cb) => { cb.checked = false; });
    // Prepared-spell used marks track the same expenditure the slot counts
    // do, so they clear together (mirrors the per-panel reset button).
    $$(".sc-prep-used:checked").forEach((cb) => {
      cb.checked = false;
      const list = cb.closest(".sc-prepared-list");
      const panel = cb.closest("[data-caster-type]");
      if (list && panel) updatePreparedCount(panel, int(list.dataset.lvl), null);
    });
    // Mysteries and spell-like abilities are per-day too (report
    // rmwg1c0u8-7pm5). Each module owns its own reset, which its panel's
    // Reset button also calls, so the two can never disagree.
    if (typeof Shadowcaster !== "undefined" && Shadowcaster.resetUses) {
      $$("[data-caster-type='shadowcaster']").forEach((p) => Shadowcaster.resetUses(p));
    }
    if (typeof SLA !== "undefined" && SLA.resetUses) {
      $$("[data-caster-type='sla']").forEach((p) => SLA.resetUses(p));
    }
    if (typeof PsiLike !== "undefined" && PsiLike.resetUses) {
      $$("[data-caster-type='psilike']").forEach((p) => PsiLike.resetUses(p));
    }
    // A sha'ir's failed-retrieval count is per day.
    if (typeof ShairRetrieval !== "undefined" && ShairRetrieval.rest) ShairRetrieval.rest();
    recalc();
  }
  function recalcEpicAndBinding() {
    // Epic spellcasting: slots/day = floor(ranks / 10) per ELH p.72
    $$("[data-caster-type='epic']").forEach((panel) => {
      const ranks = int(panel.querySelector(".epic-skill-ranks")?.value);
      const slotsDay = Math.floor(ranks / 10);
      const used = int(panel.querySelector(".epic-slots-used")?.value);
      const remaining = slotsDay - used;
      const dayEl = panel.querySelector(".epic-slots-day");
      if (dayEl) dayEl.textContent = ranks > 0 ? slotsDay : "--";
      const remainEl = panel.querySelector(".epic-slots-remain");
      if (remainEl) {
        if (slotsDay > 0) {
          remainEl.textContent = remaining;
          remainEl.classList.remove("spell-remain-zero", "spell-remain-low");
          if (remaining <= 0) remainEl.classList.add("spell-remain-zero");
        } else {
          remainEl.textContent = "--";
          remainEl.classList.remove("spell-remain-zero", "spell-remain-low");
        }
      }
    });

    // Binding: count bound vestiges
    $$("[data-caster-type='binding']").forEach((panel) => {
      recalcBindCount(panel);
    });

    // M6 (2026-05-16 play-feel pass): hide unused maneuver level
    // tabs for martial-adept panels. ToB initiator max maneuver level
    // = ceil(IL / 2). Warblade 5 → 3; show L1-L3, hide L4-L9. When
    // IL is unset, leave all levels visible so the panel remains
    // usable as a manual workspace.
    $$("[data-caster-type='maneuvers']").forEach((panel) => {
      const il = int(panel.querySelector(".tom-init-level")?.value);
      if (!il) return;
      const maxManLevel = Math.ceil(il / 2);
      let visibleCount = 0;
      let lastVisibleTab = null;
      for (let lvl = 1; lvl <= 9; lvl++) {
        const tab = panel.querySelector(
          `.spell-level-tab[data-level="${lvl}"]`);
        const content = panel.querySelector(
          `.spell-list-content[data-level="${lvl}"]`);
        const show = lvl <= maxManLevel;
        if (tab) tab.style.display = show ? '' : 'none';
        if (content && !show) {
          content.style.display = 'none';
          content.classList.remove('active');
        } else if (content && show && content.style.display === 'none') {
          content.style.display = '';
        }
        if (show) { visibleCount++; if (tab) lastVisibleTab = tab; }
      }
      // If the active tab got hidden, fall back to the highest still-visible.
      const activeTab = panel.querySelector('.spell-level-tab.active');
      if (activeTab && activeTab.style.display === 'none' && lastVisibleTab) {
        lastVisibleTab.click();
      }
    });

    // SLA sub-tabs: re-compute each ability's auto save DC so an ability-
    // score change (e.g. a Cha bump) flows into the DCs. Manual overrides
    // are respected inside refreshDCs.
    if (typeof SLA !== "undefined" && SLA.refreshDCs) {
      // _getAbilityMod is the bonus-aware mod fn captured by recalc(); this
      // runs inside recalcEpicAndBinding(), which has no getAbilityMod param.
      $$("[data-caster-type='sla']").forEach((panel) => SLA.refreshDCs(panel, _getAbilityMod));
    }
    // Psi-like sub-tabs: the same, plus each racial row's manifester level
    // follows its printed formula ("1/2 Hit Dice (minimum 1st)") as the
    // character levels.
    if (typeof PsiLike !== "undefined" && PsiLike.refreshDCs) {
      $$("[data-caster-type='psilike']").forEach((panel) => PsiLike.refreshDCs(panel, _getAbilityMod));
    }

    // Shadowcaster sub-tabs: re-compute every mystery DC so an ability-score
    // change (e.g. a Cha bump) flows into the DCs. Same latent-bug fix as SLA
    // — the old recalcDC read window.getAbilityMod, which app.js never sets,
    // so every mystery DC computed with mod = 0. _getAbilityMod is the
    // bonus-aware mod fn captured by recalc().
    if (typeof Shadowcaster !== "undefined" && Shadowcaster.refreshDCs) {
      $$("[data-caster-type='shadowcaster']").forEach((panel) => Shadowcaster.refreshDCs(panel, _getAbilityMod));
    }

    // Sha'ir spell retrieval: Diplomacy modifiers and search times, per level.
    if (typeof ShairRetrieval !== "undefined") ShairRetrieval.refresh();
  }

  // No-op stub for app.js backward compat
  function buildSpellListsLegacy() {}
  // --- Collect / Load ---
  function collectData() {
    const data = { casters: [] };

    $$(".inner-tab[data-caster-idx]").forEach((btn) => {
      const idx = btn.dataset.casterIdx;
      const panel = $(`#caster-${idx}`);
      if (!panel) return;

      const type = panel.dataset.casterType;
      const removeSpan = btn.querySelector(".caster-tab-remove");
      const name = btn.textContent.replace("×", "").trim();
      const caster = { type, name };
      caster.notes = panel.querySelector(".caster-notes")?.value || "";
      // Remember which class a hand-made tab follows, so the control comes
      // back pointed where the player left it (the numbers themselves are
      // already saved field-by-field — this is just the control's state).
      caster.followClass = panel.querySelector(".caster-follow-class")?.value || "";
      caster.followLevel = panel.querySelector(".caster-follow-level")?.value || "";
      caster.followOpen = panel.querySelector(".caster-follow-toggle")?.checked || false;
      // Persist race-owned racial-initiation markers so the panel round-trips
      // with its stacking identity (the class-picker's racial pass + the
      // race-picker's teardown both key off data-from-race + this metadata).
      if (panel.dataset.fromRace) {
        caster.fromRace = true;
        caster.racialBase = panel.dataset.racialBase || "";
        caster.racialAsClass = panel.dataset.racialAsClass || "";
        caster.racialStacksWith = panel.dataset.racialStacksWith || "";
        if (panel.dataset.racialDiscipline) caster.racialDiscipline = panel.dataset.racialDiscipline;
        if (panel.dataset.raceShared) caster.raceShared = true;
      }

      if (type === "spellcasting") {
        caster.casterLevel = panel.querySelector(".sc-caster-level")?.value || "";
        // RAW/RAI caster-level reading (Ur-Priest today). Persisted per
        // character, because it is a table ruling and not a property of
        // the class — two characters in different campaigns can differ.
        caster.clCountsAlt = !!panel.querySelector(".sc-cl-alt")?.checked;
        caster.ability = panel.querySelector(".sc-ability").value;
        // v2 Phase B: quickened-spells-this-round runtime counter.
        // Persisted so it survives a save/reload mid-combat, but
        // it's the player's responsibility to reset each round
        // (or click the ↻ button next to the field).
        caster.quickenedThisRound = panel.querySelector(".sc-quickened-this-round")?.value || "0";
        // Optional bonus-spell ability override (Favored Soul / Spirit
        // Shaman). Empty string means "use the main spellcasting
        // ability" (the common case); see recalc().
        caster.bonusAbility = panel.querySelector(".sc-bonus-ability")?.value || "";
        // Hand-added panels' Casting Type (class-picker's handAddedPanelTypes).
        // Empty = not set; read back by the template as data.castingType.
        caster.castingType = panel.querySelector(".sc-casting-type")?.value || "";
        // Sha'ir retrieval calculator knobs (shair-retrieval.js), read back
        // from panel._casterData when the panel is rebuilt.
        const shr = panel.querySelector(".shair-retrieval");
        if (shr) {
          caster.shairMetamagic = shr.querySelector(".shr-mm")?.value || "0";
          caster.shairFailed = shr.querySelector(".shr-failed")?.value || "0";
        }
        caster.conditional = panel.querySelector(".sc-conditional").value;
        caster.specialist = panel.querySelector(".sc-specialist-toggle")?.checked || false;
        caster.showPrepared = panel.querySelector(".sc-show-prepared")?.checked ?? true;
        caster.showKnown = panel.querySelector(".sc-show-known")?.checked ?? true;
        caster.specialtySchool = panel.querySelector(".sc-specialty-school")?.value || "";
        caster.prohibitedSchools = Array.from(panel.querySelectorAll(".sc-prohibited")).map((el) => el.value).filter((v) => v);
        caster.domainAccess = panel.querySelector(".sc-domain-toggle")?.checked || false;
        caster.domains = Array.from(panel.querySelectorAll(".domain-entry")).map(entry => ({
          name: entry.querySelector(".sc-domain-name")?.value || "",
          power: entry.querySelector(".sc-domain-power")?.value || "",
        }));
        const scMax = int(panel.querySelector(".spell-slots-table")?.dataset.maxLevel || 9);
        caster.maxLevel = scMax;
        for (let i = 0; i <= scMax; i++) {
          caster[`known-${i}`] = panel.querySelector(`.sc-known[data-lvl="${i}"]`)?.value || "";
          caster[`perDay-${i}`] = panel.querySelector(`.sc-per-day[data-lvl="${i}"]`)?.value || "";
          caster[`bonus-${i}`] = panel.querySelector(`.sc-bonus[data-lvl="${i}"]`)?.value || "";
          caster[`extra-${i}`] = panel.querySelector(`.sc-extra[data-lvl="${i}"]`)?.value || "";
          caster[`used-${i}`] = panel.querySelector(`.sc-used[data-lvl="${i}"]`)?.value || "0";
          // Spells Known is now a structured list (per spell name).
          // Save as an array; legacy `text-${i}` is preserved on load
          // for one-shot migration (see loadData). Rows that came from
          // a class spell-addition feature (Sand Shaper's Desert
          // Insight, etc.) carry a freebie + source pair so the
          // round-trip preserves them; legacy string-only saves load
          // back as plain (non-freebie) entries.
          const knownRows = panel.querySelectorAll(
            `.sc-known-list[data-lvl="${i}"] .sc-known-row`);
          caster[`knownList-${i}`] = Array.from(knownRows).map(r => {
            const name = r.querySelector(".sc-known-name")?.value || "";
            if (!name) return null;
            const locked = r.dataset.locked === '1';
            if (r.dataset.freebie === '1') {
              return { name, freebie: true, source: r.dataset.source || '',
                       ...(locked ? { locked: true } : {}) };
            }
            // Picker-added rows persist their read-only state; without this
            // they'd come back editable after a reload and the ✎ affordance
            // would be inconsistent between sessions. Plain typed rows stay
            // bare strings so old saves and hand-entered spells are untouched.
            if (locked) return { name, locked: true };
            return name;
          }).filter(Boolean);
          // v2 Phase C structural-restructure (2026-05-19): Prepared
          // is now a list of structured row objects. Each carries its
          // metamagic state so an "Edit metamagic" reopen reads back
          // the same picker selection that produced it. Legacy strings
          // are still loaded via `prepared-${i}` (textarea form, one
          // spell per line) and migrated through MetamagicPreparer's
          // parsePreparedLine — see loadData.
          const prepRows = panel.querySelectorAll(
            `.sc-prepared-list[data-lvl="${i}"] .sc-prepared-row`);
          caster[`preparedList-${i}`] = Array.from(prepRows).map(r => {
            const baseName = r.dataset.base || "";
            if (!baseName) return null;
            const metamagic = JSON.parse(r.dataset.metamagic || "[]");
            const heightenTarget = r.dataset.heightenTarget
              ? parseInt(r.dataset.heightenTarget, 10) : null;
            const sanctumIn = r.dataset.sanctumIn === "1";
            const used = r.querySelector(".sc-prep-used")?.checked || false;
            const entry = { baseName, metamagic, used };
            if (heightenTarget !== null) entry.heightenTarget = heightenTarget;
            if (sanctumIn) entry.sanctumIn = true;
            return entry;
          }).filter(Boolean);
          if (i >= 1) {
            caster[`domain-${i}`] = panel.querySelector(`.sc-domain-slots[data-lvl="${i}"]`)?.value || "";
            caster[`specialist-${i}`] = panel.querySelector(`.sc-specialist-slots[data-lvl="${i}"]`)?.value || "";
          }
        }
      } else if (type === "psionics") {
        caster.discipline = panel.querySelector(".psi-discipline")?.value || "";
        caster.manifesterLevel = panel.querySelector(".psi-manifester-level")?.value || "";
        caster.ppBase = panel.querySelector(".psi-pp-base")?.value || "";
        caster.ppExtra = panel.querySelector(".psi-pp-extra")?.value || "";
        caster.ppSpent = panel.querySelector(".psi-pp-spent")?.value || "0";
        caster.powersKnown = panel.querySelector(".psi-powers-known")?.value || "";
        caster.ability = panel.querySelector(".psi-ability")?.value || "";
        caster.mantleAccess = panel.querySelector(".psi-mantle-toggle")?.checked || false;
        caster.mantles = Array.from(panel.querySelectorAll(".mantle-entry")).map(entry => ({
          name: entry.querySelector(".psi-mantle-name")?.value || "",
          power: entry.querySelector(".psi-mantle-power")?.value || "",
        }));
        const psiMax = int(panel.querySelector(".psi-dc-table")?.dataset.maxLevel || 9);
        caster.maxLevel = psiMax;
        // v2 Phase D (2026-05-21): Known powers is now a structured
        // list (per-level array of names). Legacy `power-${i}: "n1\nn2"`
        // textarea strings still load via the loadData migration path
        // below for one-shot conversion; new saves emit
        // `knownPowersList-${i}: [names]`.
        for (let i = 1; i <= psiMax; i++) {
          const rows = panel.querySelectorAll(
            `.psi-known-list[data-lvl="${i}"] .psi-known-row`);
          caster[`knownPowersList-${i}`] = Array.from(rows)
            .map(r => (r.querySelector(".psi-known-name")?.value || "").trim())
            .filter(Boolean);
        }
        // Persist the power-picker's chosen class filter (rmsnd87u6). Read live
        // from the injected bar; '' when unset or the bar isn't injected yet.
        caster.ppClass = panel.querySelector(".power-picker .pp-class")?.value || "";
      } else if (type === "maneuvers") {
        caster.initLevel = panel.querySelector(".tom-init-level")?.value || "";
        caster.knownCount = panel.querySelector(".tom-known-count")?.value || "";
        caster.readiedCount = panel.querySelector(".tom-readied-count")?.value || "";
        caster.stancesCount = panel.querySelector(".tom-stances-count")?.value || "";
        caster.readiedManeuvers = Array.from(panel.querySelectorAll(".tom-readied-row")).map(row => ({
          name: row.querySelector(".tom-readied-name")?.value || "",
          desc: row.querySelector(".tom-readied-desc")?.value || "",
          expended: row.querySelector(".tom-expended")?.checked || false,
        }));
        for (let i = 1; i <= 9; i++) {
          caster[`maneuver-${i}`] = panel.querySelector(`.tom-maneuver-text[data-lvl="${i}"]`)?.value || "";
          caster[`stance-${i}`] = panel.querySelector(`.tom-stance-text[data-lvl="${i}"]`)?.value || "";
        }
      } else if (type === "epic") {
        caster.epicSkill = panel.querySelector(".epic-skill")?.value || "spellcraft";
        caster.epicSkillRanks = panel.querySelector(".epic-skill-ranks")?.value || "";
        caster.epicSlotsUsed = panel.querySelector(".epic-slots-used")?.value || "0";
        caster.epicSpellcraft = panel.querySelector(".epic-spellcraft")?.value || "";
        caster.epicConditional = panel.querySelector(".epic-conditional")?.value || "";
        caster.epicSpells = Array.from(panel.querySelectorAll(".epic-spell-entry")).map((entry) => ({
          name: entry.querySelector(".epic-spell-name")?.value || "",
          dc: entry.querySelector(".epic-spell-dc")?.value || "",
          notes: entry.querySelector(".epic-spell-notes")?.value || "",
        }));
      } else if (type === "shadowcaster") {
        Object.assign(caster, Shadowcaster.collect(panel));
      } else if (type === "sla") {
        Object.assign(caster, SLA.collect(panel));
      } else if (type === "psilike") {
        Object.assign(caster, PsiLike.collect(panel));
      } else if (type === "binding") {
        caster.binderLevel = panel.querySelector(".bind-level")?.value || "";
        caster.maxVestige = panel.querySelector(".bind-max-vestige")?.value || "";
        caster.maxBound = panel.querySelector(".bind-max-bound")?.value || "";
        caster.bindCheckMod = panel.querySelector(".bind-check-mod")?.value || "";
        caster.bindConditional = panel.querySelector(".bind-conditional")?.value || "";
        caster.vestiges = Array.from(panel.querySelectorAll(".vestige-entry")).map((entry) => ({
          name: entry.querySelector(".vestige-name")?.value || "",
          level: entry.querySelector(".vestige-level")?.value || "",
          dc: entry.querySelector(".vestige-dc")?.value || "",
          goodPact: entry.querySelector(".vestige-good-pact")?.checked || false,
          abilities: entry.querySelector(".vestige-abilities")?.value || "",
          sign: entry.querySelector(".vestige-sign")?.value || "",
        }));
      } else if (type === "invocations") {
        // "Invoker level" was never a real 3.5 term — the invocation
        // subsystem uses CASTER LEVEL (= class level + any invocation-
        // advancing PrC). The old duplicate `.invo-level` field is gone;
        // legacy saves migrate into casterLevel at build time.
        caster.casterLevel = panel.querySelector(".invo-caster-level")?.value || "";
        caster.highestGrade = panel.querySelector(".invo-highest-grade")?.value || "";
        caster.knownCount = panel.querySelector(".invo-known-count")?.value || "";
        caster.conditional = panel.querySelector(".invo-conditional")?.value || "";
        caster.invoClass = panel.dataset.invoClass || "";
        // Per-grade Known invocations are structured rows (mirroring
        // Spells Known). Saved as invoList-<gradeKey> arrays; legacy
        // invo-<gradeKey> textarea strings migrate at build time
        // (buildInvocationLists). Includes the breath-effect tab.
        panel.querySelectorAll(".invo-known-list").forEach((list) => {
          caster[`invoList-${list.dataset.grade}`] = Array.from(
            list.querySelectorAll(".invo-known-row .invo-known-name"))
            .map(inp => inp.value.trim()).filter(Boolean);
        });
      }

      data.casters.push(caster);
    });

    return data;
  }
  function loadData(data) {
    // Clear existing
    $("#spells-tab-bar").innerHTML = "";
    $("#spells-content").innerHTML = "";
    casterIndex = 0;

    if (data.casters) {
      // Migrate legacy domain/specialty data from class features into first spellcasting caster
      let legacyMigrated = false;
      data.casters.forEach((caster) => {
        if (!legacyMigrated && caster.type === "spellcasting" && !caster.specialist && !caster.domainAccess) {
          if (data["domain1-name"] || data["specialty-school"]) {
            if (data["specialty-school"]) {
              caster.specialist = true;
              caster.specialtySchool = data["specialty-school"];
              caster.prohibited1 = data["prohibited1"] || "";
              caster.prohibited2 = data["prohibited2"] || "";
            }
            if (data["domain1-name"]) {
              caster.domainAccess = true;
              caster.domains = [
                { name: data["domain1-name"], power: data["domain1-power"] || "" },
                { name: data["domain2-name"] || "", power: data["domain2-power"] || "" },
              ];
            }
            legacyMigrated = true;
          }
        }
      });
      data.casters.forEach((caster) => {
        const idx = addCaster(caster.type, caster);
        const panel = $(`#caster-${idx}`);
        if (!panel) return;

        if (caster.type === "spellcasting") {
          const scMax = int(caster.maxLevel || 9);
          for (let i = 0; i <= scMax; i++) {
            // Spells Known: new structured array (`knownList-N`) takes
            // precedence; fall back to legacy textarea string
            // (`text-N`) split by newline for one-shot migration.
            const listEl = panel.querySelector(
              `.sc-known-list[data-lvl="${i}"]`);
            if (listEl) {
              listEl.innerHTML = "";  // clear any default-empty rows
              // Entries may be plain strings (legacy / non-freebie) or
              // `{ name, freebie, source }` objects. Normalize on load.
              let entries = [];
              if (Array.isArray(caster[`knownList-${i}`])) {
                entries = caster[`knownList-${i}`];
              } else if (typeof caster[`text-${i}`] === "string") {
                entries = caster[`text-${i}`]
                  .split(/\r?\n/).map(s => s.trim()).filter(s => s);
              }
              for (const e of entries) {
                if (typeof e === 'string') {
                  createKnownRow(listEl, i, e);
                } else if (e && typeof e === 'object' && e.name) {
                  // `locked` defaults to false so saves written before the
                  // picker marked its rows load exactly as they did before.
                  createKnownRow(listEl, i, e.name,
                    { freebie: !!e.freebie, source: e.source || '',
                      locked: !!e.locked });
                }
              }
            }
            // Prepared list (v2 Phase C structural restructure).
            // New saves carry `preparedList-${i}` as an array of objects.
            // Legacy saves carry `prepared-${i}` as a newline string;
            // migrate by parsing each line via MetamagicPreparer when
            // available, so any "Empowered Fireball [X]" lines from
            // the old format survive with their structured metamagic
            // state intact.
            const prepListEl = panel.querySelector(
              `.sc-prepared-list[data-lvl="${i}"]`);
            if (prepListEl) {
              prepListEl.innerHTML = "";
              let prepEntries = [];
              if (Array.isArray(caster[`preparedList-${i}`])) {
                prepEntries = caster[`preparedList-${i}`];
              } else if (typeof caster[`prepared-${i}`] === "string") {
                // Legacy migration: parse each non-empty / non-comment
                // line. Skip the "// …" comment lines the old format
                // ignored in the counter, since they had no spell.
                const lines = caster[`prepared-${i}`]
                  .split(/\r?\n/).map(s => s.trim())
                  .filter(s => s && !s.startsWith("//"));
                for (const line of lines) {
                  if (typeof MetamagicPreparer !== "undefined"
                      && MetamagicPreparer.parsePreparedLine) {
                    const parsed = MetamagicPreparer.parsePreparedLine(line);
                    if (parsed) {
                      prepEntries.push({
                        baseName: parsed.name,
                        metamagic: parsed.metamagic || [],
                        heightenTarget: parsed.heightenTarget ?? null,
                        sanctumIn: !!parsed.sanctumIn,
                        used: !!parsed.used,
                      });
                      continue;
                    }
                  }
                  // Fallback: take the raw line as the base name. Drop
                  // a trailing "[X]" / "[x]" marker as the used flag.
                  let used = false;
                  let name = line;
                  const m = line.match(/^(.*?)\s*\[\s*[Xx✓]\s*\]\s*$/);
                  if (m) { name = m[1].trim(); used = true; }
                  prepEntries.push({ baseName: name, metamagic: [], used });
                }
              }
              for (const e of prepEntries) {
                createPreparedRow(prepListEl, i, e);
              }
            }
          }
        } else if (caster.type === "psionics") {
          const psiMax = int(caster.maxLevel || 9);
          for (let i = 1; i <= psiMax; i++) {
            const listEl = panel.querySelector(
              `.psi-known-list[data-lvl="${i}"]`);
            if (!listEl) continue;
            // Prefer the v2 structured save (knownPowersList-N: [names]);
            // fall back to the legacy textarea string (power-N: "n1\nn2")
            // split per line for one-shot migration. Both paths feed
            // createPsiKnownRow so the resulting DOM is identical.
            const newList = caster[`knownPowersList-${i}`];
            let names = [];
            if (Array.isArray(newList)) {
              names = newList.filter(n => typeof n === "string" && n.trim());
            } else if (typeof caster[`power-${i}`] === "string"
                       && caster[`power-${i}`].trim()) {
              names = caster[`power-${i}`].split(/\r?\n/)
                .map(s => s.trim()).filter(Boolean);
            }
            for (const name of names) {
              createPsiKnownRow(listEl, i, name);
            }
          }
        } else if (caster.type === "maneuvers") {
          for (let i = 1; i <= 9; i++) {
            const mEl = panel.querySelector(`.tom-maneuver-text[data-lvl="${i}"]`);
            if (mEl && caster[`maneuver-${i}`]) mEl.value = caster[`maneuver-${i}`];
            const sEl = panel.querySelector(`.tom-stance-text[data-lvl="${i}"]`);
            if (sEl && caster[`stance-${i}`]) sEl.value = caster[`stance-${i}`];
          }
        }
      });
    }

    // Rehydrate domain info panels. The .dom-pick-info <div> that
    // shows the 1st–9th domain spell list is created on-demand by
    // domain-picker.js when the user types or selects a domain name —
    // it isn't part of the saved HTML. After load, the .sc-domain-name
    // inputs have their values restored but no info panel sits below
    // them, so fire a `change` event on each populated input to let
    // the domain-picker's event delegation re-render the info line.
    document.querySelectorAll('.sc-domain-name').forEach(input => {
      if (input.value && input.value.trim()) {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    // Recompute IL for any loaded racial-initiation panels — their stacking
    // metadata (data-from-race etc.) was just restored by addCaster, and the
    // class levels are already loaded, so the racial pass can stack correctly.
    if (window.ClassPicker && typeof ClassPicker.refreshManeuverTabs === 'function') {
      ClassPicker.refreshManeuverTabs();
    }

    recalc();
  }
  // Public-API helper for spell-picker.js so it can append into the
  // structured Known list without needing to know how rows are built.
  function addKnownSpell(listEl, lvl, spellName, opts) {
    return createKnownRow(listEl, lvl, spellName, opts);
  }

  // DB-first metamagic lookup; falls back to JS catalog. Mirrors the
  // helper in spell-picker.js so the Reference panel and the picker
  // agree on every entry (all 79 catalogued feats, plus homebrew via
  // the JS catalog). Returns `{ levelAdjustment, effect,
  // actionTypeMod? }` or null.
  const _mmRefCache = new Map();
  function lookupMetamagicFromDB(name) {
    const key = String(name || "").trim();
    if (!key) return null;
    if (_mmRefCache.has(key)) return _mmRefCache.get(key);
    let result = null;
    if (window.DB && DB.isLoaded()) {
      const row = DB.queryOne(
        "SELECT json_extract(data, '$.metamagic.level_adjustment') AS adj, " +
        "       json_extract(data, '$.metamagic.action_type_mod')   AS act, " +
        "       json_extract(data, '$.metamagic.effect_summary')    AS eff " +
        "FROM entry WHERE type='feat' AND name = :n COLLATE NOCASE " +
        "AND types_csv LIKE '%Metamagic%' LIMIT 1", { ":n": key });
      if (row && row.adj !== null) {
        const adj = row.adj;
        result = {
          levelAdjustment: (adj === "variable") ? "variable"
                          : (typeof adj === "number" ? adj : parseInt(adj, 10)),
          effect: row.eff || "",
          actionTypeMod: row.act || undefined,
        };
      }
    }
    if (!result && window.MetamagicCatalog && MetamagicCatalog.has(key)) {
      result = MetamagicCatalog.get(key);
    }
    _mmRefCache.set(key, result);
    return result;
  }

  // --- Metamagic Reference panel + spontaneous-caster warning --------
  // Reads the character's metamagic feats from the Feats tab, filters
  // against the catalog, and populates the per-panel reference. Also
  // surfaces the spontaneous-caster action-type warning when the
  // panel's notes contain a known spontaneous class name. Called on
  // panel build and whenever the Feats tab fires an input/change.
  function refreshMetamagicReference(panel) {
    if (!panel) return;
    const ref = panel.querySelector(".sc-metamagic-ref");
    const refBody = panel.querySelector(".sc-mm-ref-body");
    const refCount = panel.querySelector(".sc-mm-ref-count");
    const warning = panel.querySelector(".sc-spontaneous-mm-warning");
    if (!ref || !refBody) return;

    // Pull metamagic feats from the Feats tab. Feat names live in
    // .feat-entry textareas (first line = feat name; additional
    // lines are notes). Each name is looked up in the DB first
    // (covers all 79 catalogued metamagic feats via build-time
    // _metamagic_metadata.py), with the JS catalog as fallback for
    // homebrew entries that aren't in the DB.
    const featInputs = document.querySelectorAll("#feats-container .feat-entry");
    const mmEntries = [];
    for (const el of featInputs) {
      const raw = String(el.value || "").trim();
      if (!raw) continue;
      const firstLine = raw.split(/\r?\n/)[0].trim();
      const name = firstLine.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (!name) continue;
      const meta = lookupMetamagicFromDB(name);
      if (meta) mmEntries.push({ name, meta });
    }

    // v2 Phase B trackers section: only show when the character has
    // ≥1 metamagic feat (otherwise nothing to track).
    const trackers = panel.querySelector(".sc-mm-trackers");
    if (trackers) {
      trackers.style.display = mmEntries.length ? "flex" : "none";
    }

    if (!mmEntries.length) {
      ref.style.display = "none";
      refBody.innerHTML = "";
      refCount.textContent = "";
    } else {
      ref.style.display = "";
      refCount.textContent = ` (${mmEntries.length} feat${mmEntries.length === 1 ? "" : "s"})`;
      const rows = mmEntries.map(({ name, meta }) => {
        const adj = typeof meta.levelAdjustment === "number"
          ? `+${meta.levelAdjustment}`
          : "±var";
        const action = meta.actionTypeMod
          ? ` <span style="opacity:0.7">[${meta.actionTypeMod}]</span>`
          : "";
        return `<div style="margin-bottom:0.25rem">` +
               `<b>${escapeAttr(name)}</b> ` +
               `<span style="opacity:0.8">${adj}</span>${action} — ` +
               `${escapeAttr(meta.effect)}</div>`;
      });
      refBody.innerHTML = rows.join("");
    }
    const mmFeats = mmEntries.map(e => e.name);

    // Spontaneous-caster warning: only show when this panel's notes
    // contain a known spontaneous class name AND the character has
    // at least one metamagic feat (no warning needed otherwise).
    if (warning) {
      const notes = (panel.querySelector(".caster-notes")?.value || "").toLowerCase();
      const SPONTANEOUS = [
        "sorcerer", "bard", "favored soul", "spirit shaman", "warmage",
        "beguiler", "dread necromancer", "healer", "hexblade",
        "duskblade", "spellthief", "shugenja",
      ];
      // Sha'ir is technically spontaneous-by-stat-block, but spells
      // function as prepared once a gen retrieves them — metamagic is
      // baked in during retrieval, so the increased-casting-time
      // reminder doesn't apply. Deliberately omitted above.
      const isSpontaneous = SPONTANEOUS.some(c => notes.includes(c));
      warning.style.display = (isSpontaneous && mmFeats.length > 0) ? "" : "none";
    }
  }

  // Live-refresh whenever feats change on the Feats tab.
  document.addEventListener("input", (e) => {
    if (e.target?.closest?.("#tab-feats")) {
      document.querySelectorAll("[data-caster-type='spellcasting']")
        .forEach((p) => refreshMetamagicReference(p));
      // Also refresh the per-row ✨ button visibility — gaining or
      // losing a metamagic feat should immediately toggle it.
      refreshAllKnownRowMetamagicVis();
    }
    // v2 Phase C structural-restructure (2026-05-19): the per-row ✏
    // edit button now lives directly on each .sc-prepared-row and is
    // shown when that row has metamagic — no whole-panel sweep needed.
  });
  // Also refresh whenever the panel notes change (since the
  // spontaneous warning depends on the class name in the notes).
  document.addEventListener("input", (e) => {
    if (e.target?.classList?.contains("caster-notes")) {
      const panel = e.target.closest("[data-caster-type='spellcasting']");
      if (panel) refreshMetamagicReference(panel);
    }
  });

  // A panel's caster / manifester level AS IT APPLIES: the typed (or class-
  // derived) value plus any advancer bonus the class picker put on a hand-added
  // panel (data-adv-bonus; report rmwsavxgc-bw67). The one resolver for every
  // reader: the field the player typed is never rewritten with the bonus, so a
  // reload cannot count it twice.
  function effectiveCasterLevel(panel) {
    if (!panel) return 0;
    const input = panel.querySelector(".sc-caster-level, .psi-manifester-level");
    const base = parseInt(input && input.value, 10) || 0;
    return base + (parseInt(panel.dataset.advBonus, 10) || 0);
  }

  // --- Public API ---
  return {
    addCaster,
    removeCaster,
    effectiveCasterLevel,
    // Lets the class picker resize a psionics panel after it fills
    // Max Power Level from the class table (report rmssl68sl-at73).
    syncPsiMaxLevel,
    buildSpellLists: buildSpellListsLegacy,
    // A level's slot total, the one computation (audit + live bus read it).
    levelSlots,
    recalc,
    resetSlots,
    restAll,
    collectData,
    loadData,
    addKnownSpell,
    addKnownPower,
    addInvocationKnown,
    // v2 Phase C structural restructure: the metamagic preparer
    // writes prepared spells as structured rows via this helper
    // (instead of newline-appending to the old textarea).
    addPreparedSpell,
    // Exposed for metamagic-preparer.js (lets the preparer reuse the
    // same DB-first / catalog-fallback lookup that the Reference panel
    // uses, so the two stay in lockstep).
    lookupMetamagicFromDB,
    refreshMetamagicReference,
    // Exposed for sla.js — the Spell-Like Abilities sub-tab's per-row ⓘ
    // panel renders the mimicked spell's rules with the same formatter the
    // Spells-Known list uses, so the two stay visually identical.
    renderSpellRules,
    // And for the Psi-Like Abilities sub-tab's ⓘ, which renders the power a
    // psi-like duplicates with the Psionics known-list's formatter.
    renderPowerRules,
    // For picker-results.js: a picker's panel-level tick (the "follow the
    // level tab" one) belongs in this row, not under a filter field where it
    // made the field taller than its neighbours (report rmwpzpwoi-2dzy).
    togglesRowFor,
  };
})();
