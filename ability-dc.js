// ============================================================
// ability-dc.js: the save DC beside a Special Abilities row (report
// rmx5fmaq7-fz41, round 7). Ryan's ruling (2026-12-03): "the DB carries the
// formula". A creature's, template's or monster class's ability row in the DB
// says which Hit Dice its half comes from (`save_dc_hd`), which ability governs
// it (`save_ability_basis`), and any fixed adjustment the printed DC includes
// (`save_dc_adjust`); ROUND7-DB-CONTRACT.md T1 has the canon. This module finds
// the DB row a Special Abilities entry stands for and does the arithmetic for
// THIS character:
//
//   DC = 10 + floor(HD / 2) + ability modifier + save_dc_adjust
//        (+2 when the character has Ability Focus naming it)
//
// That is MM p.6's "10 + 1/2 attacker's racial HD + attacker's ability
// modifier", and the MM's as-character lines print the same sum ("aura of
// menace (Will DC 15 + character's Cha modifier)" for a hound archon: 10 + 3
// for its 6 HD + the Archon Traits' +2). A DC based on a score the character
// does not have uses Charisma (MM p.300).
//
// The row is found from the entry's OWNER (its pin, its owner marker, its
// "[Owner]" bracket), never through the ⓘ renderers in feats.js. Their order
// (a race trait before the creature's own ability) and their choice of the
// fullest prose (the Archon Traits rule over the Hound Archon's own row) are
// display decisions, and both lose the save fields.
//
// Saved: only the player's override (feats.js collectData, `dcAbility` and
// `dcHd`, present only when set). Never the computed DC or the DB's default, so
// a DB fix reaches every row left on auto.
// ============================================================

const AbilityDC = (function () {
  "use strict";

  const NAMES = { str: "Strength", dex: "Dexterity", con: "Constitution",
    int: "Intelligence", wis: "Wisdom", cha: "Charisma" };
  const CODES = Object.keys(NAMES);
  const SHORT = { str: "Str", dex: "Dex", con: "Con", int: "Int", wis: "Wis", cha: "Cha" };
  // The values an override is saved as: an <option>'s value, never its text
  // (save-stability #1). An absent key means auto.
  const ABILITY_KEYS = CODES.concat(["none"]);
  const HD_KEYS = ["racial", "total", "class"];
  const HD_LABEL = { racial: "racial HD", total: "total HD", class: "class HD" };
  // Every save_dc_hd the DB canon allows (canonical_fields.ABILITY_SAVE_CANON).
  const PRINTED_HD = new Set(["racial", "total", "class", "spell_level", "fixed"]);

  // The DB canon is the FULL ability name ("Charisma"); the abbreviations were
  // coerced at build (contract T1).
  function basisCode(name) {
    const s = String(name || "").trim().toLowerCase();
    return CODES.find(c => NAMES[c].toLowerCase() === s) || null;
  }

  // Feats owns the name normalization the ⓘ matches with, so the two can't drift.
  const norm = (s) => Feats.normAbility(s);
  function listOf(s) {
    try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; }
    catch (e) { return []; }
  }
  function dbReady() {
    return typeof DB !== "undefined" && !!DB && typeof DB.isLoaded === "function" && DB.isLoaded();
  }
  function readRef(ta) {
    if (!ta || !ta.dataset || !ta.dataset.ref) return null;
    try { const r = JSON.parse(ta.dataset.ref); return r && typeof r === "object" ? r : null; }
    catch (e) { return null; }
  }
  // The character's race as typed, less an edition suffix (as feats.js reads it).
  function raceName() {
    const el = document.getElementById("char-race");
    return (el && el.value || "").trim().replace(/\s*\(3\.[05]\)\s*$/, "");
  }

  // "[Owner] Name" -> { owner, name }; a typed row's first line, up to a ": ".
  function labelOf(text) {
    const first = String(text || "").split(/\r?\n/)[0].trim();
    const m = first.match(/^\[([^\]]+)\]\s*(.+)$/);
    return { owner: m ? m[1].trim() : null, name: (m ? m[2] : first).split(/:\s/)[0].trim() };
  }

  // The dict in `list` that is this ability: the printed name, else the name
  // with parentheticals and punctuation set aside, else the longest one whose
  // words the row's contain or that contains the row's ("Breath weapon (60-ft.
  // cone)" -> "Breath Weapon"; 4+ characters, whole words). Among same-named
  // dicts, the one whose text the pin's `lead` starts.
  function matchAbility(list, name, lead) {
    const raw = String(name || "").trim().toLowerCase();
    const want = norm(name);
    if (!want) return null;
    const dicts = (list || []).filter(x => x && typeof x === "object" && x.name);
    let c = dicts.filter(x => String(x.name).trim().toLowerCase() === raw);
    if (!c.length) c = dicts.filter(x => norm(x.name) === want);
    if (!c.length) {
      const pad = ` ${want} `;
      c = dicts.filter(x => {
        const n = norm(x.name);
        return (n.length >= 4 && pad.includes(` ${n} `)) || (want.length >= 4 && ` ${n} `.includes(pad));
      }).sort((a, b) => norm(b.name).length - norm(a.name).length);
    }
    if (!c.length) return null;
    if (lead) {
      const leadOf = (x) => String(x.description || "").replace(/\s+/g, " ").trim().toLowerCase();
      const hit = c.find(x => leadOf(x).startsWith(lead));
      if (hit) return hit;
    }
    return c[0];
  }

  // ---- Owners: where each kind of row keeps its save fields ----------------

  // One creature's or npc's printing (a special-ability picker pin): the owner
  // by name and type, its book first, the same match renderPinnedCreatureRules
  // makes.
  function pinnedCreature(ref) {
    const type = ref.ownerType === "npc" ? "npc" : "creature";
    const rows = DB.query(
      "SELECT name, source, json_extract(data, '$.special_abilities') AS sa FROM entry " +
      "WHERE type = ? AND name = ? " +
      "ORDER BY CASE WHEN source = ? THEN 0 ELSE 1 END, CASE version WHEN '3.5' THEN 0 ELSE 1 END",
      [type, ref.owner, ref.source || ""]) || [];
    for (const r of rows) {
      const a = matchAbility(listOf(r.sa), ref.name, ref.lead);
      if (a) return { save: a, owner: { kind: type, name: r.name, source: r.source } };
    }
    return null;
  }

  // A creature or npc named in a typed "[Owner] Ability" row: the printing that
  // has the ability, creature before npc, 3.5 first.
  function namedCreature(owner, ability) {
    const rows = DB.query(
      "SELECT name, type, source, json_extract(data, '$.special_abilities') AS sa FROM entry " +
      "WHERE type IN ('creature', 'npc') AND name = ? COLLATE NOCASE " +
      "ORDER BY CASE type WHEN 'creature' THEN 0 ELSE 1 END, CASE version WHEN '3.5' THEN 0 ELSE 1 END",
      [owner]) || [];
    for (const r of rows) {
      const a = matchAbility(listOf(r.sa), ability);
      if (a) return { save: a, owner: { kind: r.type, name: r.name, source: r.source } };
    }
    return null;
  }

  // A monster race's row. race-picker writes a race with racial Hit Dice as its
  // type='creature' printing's special attacks and qualities (creatureAbilityRows:
  // by name, 3.5 first), so the save fields are that printing's. A variant stub
  // that does not restate an ability takes its base creature's: XPH's psionic
  // mind flayer is "adjusted from the version appearing in the Monster Manual"
  // and never reprints mind blast (expanded_psionics_handbook L26530-26537).
  function raceCreature(race, ability) {
    if (!race) return null;
    const rhd = DB.queryOne(
      "SELECT 1 AS ok FROM entry WHERE type = 'race' AND name = ? COLLATE NOCASE " +
      "AND CAST(json_extract(data, '$.racial_hd') AS REAL) > 0 LIMIT 1", [race]);
    if (!rhd) return null;
    const printing = (name) => DB.queryOne(
      "SELECT name, source, json_extract(data, '$.special_abilities') AS sa, " +
      "  json_extract(data, '$.variant_of') AS variant_of " +
      "FROM entry WHERE type = 'creature' AND name = ? COLLATE NOCASE " +
      "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1", [name]);
    let cre = printing(race);
    for (let hop = 0; cre && hop < 3; hop++) {
      const a = matchAbility(listOf(cre.sa), ability);
      if (a) return { save: a, owner: { kind: "creature", name: cre.name, source: cre.source } };
      const base = cre.variant_of && String(cre.variant_of).trim();
      cre = base && base.toLowerCase() !== String(cre.name).toLowerCase() ? printing(base) : null;
    }
    return null;
  }

  // A template's own `special_abilities` (not TemplatePicker.traitsOf, whose
  // traits carry only name and text). The pin's printing first. A trait the
  // template inherited ("[Half-Fiend, from Fiendish] …") falls back to its parent.
  function templateAbility(owner, ability, source, version, from) {
    const look = (name, src, ver) => {
      const rows = DB.query(
        "SELECT name, source, json_extract(data, '$.special_abilities') AS sa FROM entry " +
        "WHERE type = 'template' AND name = ? COLLATE NOCASE " +
        "ORDER BY CASE WHEN source = ? THEN 0 ELSE 1 END, CASE WHEN version = ? THEN 0 ELSE 1 END, " +
        "  CASE version WHEN '3.5' THEN 0 ELSE 1 END", [name, src || "", ver || ""]) || [];
      for (const r of rows) {
        const a = matchAbility(listOf(r.sa), ability);
        if (a) return { save: a, owner: { kind: "template", name: r.name, source: r.source } };
      }
      return null;
    };
    return look(owner, source, version) || (from ? look(from, null, null) : null);
  }

  // A class feature: the class's printing the character has applied first.
  // Exact name (at the pin's level when it names one), else the stem, else the
  // normalized name.
  function classFeature(className, ability, source, level) {
    if (!source && typeof ClassPicker !== "undefined" && ClassPicker.getClasses) {
      const k = String(className).toLowerCase();
      const e = (ClassPicker.getClasses() || []).find(x => String(x.className || "").toLowerCase() === k);
      if (e && e.source) source = e.source;
    }
    const row = DB.queryOne(
      "SELECT name, source, json_extract(data, '$.class_features') AS f FROM entry " +
      "WHERE type IN ('class', 'prc') AND name = ? " +
      "ORDER BY CASE WHEN source = ? THEN 0 ELSE 1 END, CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1",
      [className, source || ""]);
    if (!row) return null;
    const feats = listOf(row.f).filter(f => f && typeof f === "object" && f.name);
    const want = String(ability || "").trim().toLowerCase();
    const exact = (f) => String(f.name).trim().toLowerCase() === want;
    const stem = Feats.stemAbilityName(ability);
    // A racial class's table names a psi-like ability inside its parenthetical,
    // after the frequency: "psi-like ability (3/day—psionic daze)" is the class's
    // Psionic Daze (Ps) feature (Complete Psionic's githyanki, githzerai, half-giant).
    const named = () => {
      const inner = (String(ability || "").match(/\(([^)]*)\)/) || [])[1] || "";
      const after = inner.includes("—") ? inner.slice(inner.lastIndexOf("—") + 1) : "";
      for (const part of after.split(",")) {
        const want = norm(part);
        const hit = want && feats.find(x => norm(x.name) === want);
        if (hit) return hit;
      }
      return null;
    };
    const f = (level != null && feats.find(x => exact(x) && String(x.level_acquired) === String(level)))
      || feats.find(exact)
      || feats.find(x => Feats.stemAbilityName(x.name) === stem)
      || named()
      || matchAbility(feats, ability);
    return f ? { save: f, owner: { kind: "class", name: row.name, source: row.source } } : null;
  }

  // The DB row a Special Abilities entry stands for, from its owner, or null.
  // { save: the ability dict, owner: { kind, name, source }, name: the row's label }
  function saveOf(ta) {
    if (!ta || !dbReady()) return null;
    const text = String(ta.value || "");
    const label = labelOf(text);
    if (!label.name) return null;
    const ref = readRef(ta);
    const out = (hit) => (hit ? Object.assign({ name: label.name }, hit) : null);
    if (ref && ref.kind && ref.name) {
      if (ref.kind === "creature") return out(pinnedCreature(ref));
      if (ref.kind === "template") {
        const from = label.owner && (label.owner.match(/,\s*from\s+(.+)$/i) || [])[1];
        return out(templateAbility(ref.owner, ref.name, ref.source, ref.version, from));
      }
      if (ref.kind === "feature") return out(classFeature(ref.owner, ref.name, ref.source, ref.level));
      return null;    // skill tricks, optional racial features: no saves
    }
    const fromClass = ta.getAttribute("data-from-class");
    if (fromClass) {
      const m = text.match(/^\[[^\]]+?\s+\d+\]\s*([^\n]+)/);
      return out(classFeature(fromClass, (m ? m[1] : label.name).trim(), null, null));
    }
    const fromTemplate = ta.getAttribute("data-from-template");
    if (fromTemplate) {
      const from = label.owner && (label.owner.match(/,\s*from\s+(.+)$/i) || [])[1];
      return out(templateAbility(fromTemplate, label.name, null, null, from));
    }
    if (ta.hasAttribute("data-from-race")) return out(raceCreature(raceName(), label.name));
    if (ta.hasAttribute("data-from-creature-race")) return out(namedCreature(raceName(), label.name));
    // A typed "[Owner] Ability": that owner's own row.
    if (label.owner) {
      const owner = label.owner.replace(/,\s*from\s+.+$/i, "").trim();
      const race = raceName();
      if (race && race.toLowerCase() === owner.toLowerCase()) {
        const own = raceCreature(race, label.name);
        if (own) return out(own);
      }
      return out(namedCreature(owner, label.name) || templateAbility(owner, label.name, null, null, null));
    }
    return null;
  }

  // ---- The arithmetic (pure) ------------------------------------------------

  function signed(n) { return (n < 0 ? "− " : "+ ") + Math.abs(n); }
  function typeLabel(save) {
    const st = save && save.save_type;
    if (st === "varies") return "Save varies by effect";
    if (st) return `${st} save`;
    if (save && save.check_type) return `${save.check_type} check`;
    return "DC";
  }

  // The DC a row's printing gives this character, after the player's override.
  //   save: the DB dict (or null for a typed row); ov: { ability, hd } override
  //   keys (or null); ctx: { hd(key, ownerClass), mod(code), nonability(code),
  //   focus(abilityName), doubleCount }.
  // Returns { dc, title, warn, own } when there is a DC to show, else
  // { dc: null, reason } ('off' | 'none' | 'no-basis' | 'no-hd').
  function compute(save, ov, ctx, opts) {
    opts = opts || {};
    ov = ov || {};
    const s = save || {};
    if (ov.ability === "none") return { dc: null, reason: "off" };
    const ovAbility = CODES.includes(ov.ability) ? ov.ability : null;
    const ovHd = HD_KEYS.includes(ov.hd) && (ov.hd !== "class" || opts.ownerClass) ? ov.hd : null;
    const printed = PRINTED_HD.has(s.save_dc_hd) ? s.save_dc_hd : null;
    if (!save && !ovAbility) return { dc: null, reason: "none" };
    const own = !!(ovAbility || ovHd);
    const type = typeLabel(save);
    const head = type === "DC" ? "" : `${type} · `;
    // A DC that does not scale (Poison Use's poison, the curse of lycanthropy).
    if (printed === "fixed" && !own) {
      return Number.isInteger(s.save_dc)
        ? { dc: s.save_dc, title: `${head}DC ${s.save_dc} as printed (it does not scale)`, own: false }
        : { dc: null, reason: "none" };
    }
    const basis = ovAbility || basisCode(s.save_ability_basis);
    if (!basis) return { dc: null, reason: printed ? "no-basis" : "none" };
    // MM p.300: no score of that ability, so Charisma.
    const code = ctx.nonability(basis) && basis !== "cha" ? "cha" : basis;
    const mod = Number(ctx.mod(code)) || 0;
    const parts = ["10"];
    let dc = 10;
    const spellLevel = printed === "spell_level" && !ovHd && Number.isInteger(s.save_dc_spell_level);
    let hdKey = null;
    if (spellLevel) {
      dc += s.save_dc_spell_level;
      parts.push(`${signed(s.save_dc_spell_level)} (spell level)`);
    } else {
      hdKey = ovHd || (["racial", "total", "class"].includes(printed) ? printed : null)
        || (ovAbility ? "racial" : null);
      if (!hdKey) return { dc: null, reason: "no-hd" };
      const hd = Math.max(0, Number(ctx.hd(hdKey, opts.ownerClass)) || 0);
      dc += Math.floor(hd / 2);
      const of = hdKey === "class" ? `${opts.ownerClass} HD from class levels` : HD_LABEL[hdKey];
      parts.push(`${signed(Math.floor(hd / 2))} (½ of ${hd} ${of})`);
    }
    dc += mod;
    let modText = `${signed(mod)} ${SHORT[code]}`;
    if (code !== basis) modText += ` (no ${NAMES[basis]} score: Charisma, MM p.300)`;
    else if (!ovAbility && s.save_ability_basis_derived) modText += " (the rule's default ability)";
    parts.push(modText);
    const adjust = Number.isInteger(s.save_dc_adjust) ? s.save_dc_adjust : 0;
    if (adjust) { dc += adjust; parts.push(`${signed(adjust)} printed adjustment`); }
    if (ctx.focus(opts.abilityName || s.name)) { dc += 2; parts.push("+ 2 Ability Focus"); }
    let title = `${head}${parts.join(" ")}`;
    if (ovAbility) title += " · ability: your choice";
    if (ovHd) title += " · Hit Dice: your choice";
    let warn = false;
    if (hdKey === "racial" && ctx.doubleCount) {
      warn = true;
      title += `\n⚠ These racial HD count both the ${ctx.doubleCount.race} race and the ` +
        `${ctx.doubleCount.className} class, as BAB and Hit Dice do; the class picker warns about it.`;
    }
    return { dc, title, warn, own };
  }

  // ---- The character the arithmetic reads -----------------------------------

  function isNonability(code) {
    const box = document.getElementById(`${code}-nonability`);
    if (box && box.checked) return true;
    const score = document.getElementById(`${code}-score`);
    const v = score ? String(score.value || "").trim() : "";
    return v === "—" || v === "–" || v === "-";
  }
  // Ability Focus (<special attack>): whole-name containment either way, the
  // rule the DB's formula check uses (apply_ability_saves.ability_focus). A
  // shared first word is not the same ability: Ember Guard's Ability Focus
  // (fire breath) does not name its fire aura.
  function focusSet() {
    const out = [];
    document.querySelectorAll("#feats-container .feat-entry").forEach((el) => {
      const first = String(el.value || "").split(/\r?\n/)[0];
      const m = first.match(/^\s*Ability Focus\s*\(([^)]*)\)/i);
      if (m && norm(m[1])) out.push(norm(m[1]));
    });
    return out;
  }
  function focuses(targets, name) {
    const nm = norm(name);
    if (!nm) return false;
    return targets.some(t => t === nm || ` ${nm} `.includes(` ${t} `) || ` ${t} `.includes(` ${nm} `));
  }
  function totalHitDice() {
    let n = 0;
    try {
      if (typeof ClassPicker !== "undefined" && ClassPicker.totalCharacterLevel) n = ClassPicker.totalCharacterLevel();
    } catch (e) { n = 0; }
    if (n > 0) return n;
    // A sheet built without the class picker: the typed character level.
    const lvl = document.getElementById("char-level");
    return Math.max(0, parseInt(lvl && lvl.value, 10) || 0);
  }
  function context(getMod) {
    const memo = new Map();
    const cp = typeof ClassPicker !== "undefined" ? ClassPicker : null;
    let targets = null, twice;
    return {
      hd(key, ownerClass) {
        const k = `${key}|${ownerClass || ""}`;
        if (!memo.has(k)) {
          let n = 0;
          try {
            if (key === "racial") n = cp && cp.racialHitDice ? cp.racialHitDice() : 0;
            else if (key === "total") n = totalHitDice();
            else if (key === "class") n = ownerClass && cp && cp.classHitDice ? cp.classHitDice(ownerClass) : 0;
          } catch (e) { n = 0; }
          memo.set(k, Math.max(0, Number(n) || 0));
        }
        return memo.get(k);
      },
      mod(code) {
        if (!getMod) return 0;
        try { return Number(getMod(code.toUpperCase())) || 0; } catch (e) { return 0; }
      },
      nonability: isNonability,
      focus(name) { if (!targets) targets = focusSet(); return focuses(targets, name); },
      get doubleCount() {
        if (twice === undefined) {
          try { twice = cp && cp.racialDoubleCount ? cp.racialDoubleCount() : null; }
          catch (e) { twice = null; }
        }
        return twice;
      },
    };
  }

  // ---- Rows ------------------------------------------------------------------

  // The resolution is cached per row and redone only when what it reads changes
  // (the text, the pin, an owner marker, the race), so a recalc does arithmetic.
  const cache = new WeakMap();
  function keyOf(ta) {
    return [ta.value, ta.dataset.ref || "", ta.getAttribute("data-from-class") || "",
      ta.getAttribute("data-from-template") || "", ta.hasAttribute("data-from-race") ? "r" : "",
      ta.hasAttribute("data-from-creature-race") ? "c" : "", raceName()].join("\u0001");
  }
  function resolve(ta) {
    if (!ta || !dbReady()) return null;
    const key = keyOf(ta);
    const hit = cache.get(ta);
    if (hit && hit.key === key) return hit.value;
    let value = null;
    try { value = saveOf(ta); } catch (e) { value = null; }
    cache.set(ta, { key, value });
    return value;
  }
  function overrideOf(ta) {
    return { ability: ta.dataset.dcAbility || null, hd: ta.dataset.dcHd || null };
  }
  function evaluate(ta, ctx) {
    const found = resolve(ta);
    const ownerClass = found && found.owner && found.owner.kind === "class" ? found.owner.name : null;
    return compute(found && found.save, overrideOf(ta), ctx,
      { ownerClass, abilityName: found ? found.save.name : labelOf(ta.value).name });
  }

  // The chip: a sibling of the row's name box (or of its textarea, on a typed
  // row), just before the ⓘ. Clicking it opens the ⓘ, where the breakdown and
  // the override live.
  function chipOf(row) {
    let chip = row.querySelector(":scope > .sa-dc");
    if (chip) return chip;
    chip = document.createElement("button");
    chip.type = "button";
    chip.className = "sa-dc";
    chip.hidden = true;
    chip.addEventListener("click", () => {
      const info = row.querySelector(":scope > .btn-feat-info");
      if (info && info.getAttribute("aria-expanded") !== "true") info.click();
      const sel = row.querySelector(".feat-rules .sa-dc-ability");
      if (sel) sel.focus();
    });
    const info = row.querySelector(":scope > .btn-feat-info");
    row.insertBefore(chip, info || null);
    return chip;
  }
  function paint(row, ctx) {
    const ta = row.querySelector(":scope > .special-ability-entry");
    if (!ta) return;
    const res = String(ta.value || "").trim() ? evaluate(ta, ctx) : null;
    const chip = chipOf(row);
    if (!res || res.dc == null) {
      chip.hidden = true;
      chip.textContent = "";
      chip.removeAttribute("title");
      chip.classList.remove("sa-dc-warn", "sa-dc-own");
    } else {
      chip.hidden = false;
      chip.textContent = `DC ${res.dc}`;
      chip.title = res.title;
      chip.setAttribute("aria-label", `Save DC ${res.dc}. ${res.title}`);
      chip.classList.toggle("sa-dc-warn", !!res.warn);
      chip.classList.toggle("sa-dc-own", !!res.own);
    }
    const now = row.querySelector(".feat-rules .sa-dc-now");
    if (now) now.textContent = nowText(res);
  }

  let lastGetMod = null;
  // Every row, from app.js recalcAll (with the modifier function every other
  // module gets), or on its own after an edit.
  function recalc(getMod) {
    if (getMod) lastGetMod = getMod;
    const box = document.getElementById("special-abilities-container");
    if (!box) return;
    const ctx = context(lastGetMod);
    box.querySelectorAll(":scope > .feat-row").forEach((row) => paint(row, ctx));
  }
  function refreshRow(row) {
    if (row) paint(row, context(lastGetMod));
  }

  // ---- The override, in the row's ⓘ ------------------------------------------

  function nowText(res) {
    if (!res) return "No save DC: the database has none for this ability. Pick an ability to give it one.";
    if (res.dc != null) return `DC ${res.dc}: ${res.title.replace(/\n/g, " ")}`;
    return {
      off: "No DC shown (your choice).",
      none: "No save DC: the database has none for this ability. Pick an ability to give it one.",
      "no-basis": "The printing gives this DC no governing ability. Pick one.",
      "no-hd": "No single DC here: each ability in this group has its own.",
    }[res.reason] || "";
  }
  function option(value, text) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = text;
    return o;
  }
  // Ability and Hit Dice selects, saved per row only when set. Shown at once on
  // a row with a DC or an override; otherwise behind "+ Add save DC".
  function appendOverride(panel, row) {
    const ta = row && row.querySelector(":scope > .special-ability-entry");
    if (!panel || !ta || !String(ta.value || "").trim()) return;
    const found = resolve(ta);
    const save = found && found.save;
    const ownerClass = found && found.owner && found.owner.kind === "class" ? found.owner.name : null;
    const wrap = document.createElement("div");
    wrap.className = "sa-dc-wrap";
    const build = () => {
      wrap.textContent = "";
      const head = document.createElement("span");
      head.className = "sa-dc-head";
      head.textContent = "Save DC";
      const ab = document.createElement("select");
      ab.className = "sa-dc-ability";
      ab.setAttribute("aria-label", "Ability the save DC uses");
      const printedBasis = basisCode(save && save.save_ability_basis);
      const autoAb = printedBasis
        ? `auto: ${NAMES[printedBasis]}${save.save_ability_basis_derived ? " (rule default)" : ""}`
        : (save && PRINTED_HD.has(save.save_dc_hd) && save.save_dc_hd !== "fixed"
          ? "auto: not printed" : "auto: none");
      ab.appendChild(option("auto", autoAb));
      for (const c of CODES) ab.appendChild(option(c, NAMES[c]));
      ab.appendChild(option("none", "No DC"));
      ab.value = ABILITY_KEYS.includes(ta.dataset.dcAbility) ? ta.dataset.dcAbility : "auto";
      const hd = document.createElement("select");
      hd.className = "sa-dc-hd";
      hd.setAttribute("aria-label", "Hit Dice the save DC halves");
      const p = save && save.save_dc_hd;
      const autoHd = HD_LABEL[p] ? `auto: ${HD_LABEL[p]}`
        : p === "spell_level" ? "auto: spell level" : p === "fixed" ? "auto: fixed DC" : "auto: racial HD";
      hd.appendChild(option("auto", autoHd));
      hd.appendChild(option("racial", "racial HD"));
      hd.appendChild(option("total", "total HD"));
      if (ownerClass || ta.dataset.dcHd === "class") hd.appendChild(option("class", `${ownerClass || "class"} HD`));
      hd.value = [...hd.options].some(o => o.value === ta.dataset.dcHd) ? ta.dataset.dcHd : "auto";
      const ofLabel = document.createElement("span");
      ofLabel.className = "sa-dc-of";
      ofLabel.textContent = "½ of";
      const now = document.createElement("div");
      now.className = "sa-dc-now";
      // The panel is not in the row yet while it is being built, so this line
      // is written here; after a change, paint() rewrites it with the chip.
      now.textContent = nowText(evaluate(ta, context(lastGetMod)));
      const changed = () => {
        if (ab.value === "auto") delete ta.dataset.dcAbility; else ta.dataset.dcAbility = ab.value;
        if (hd.value === "auto") delete ta.dataset.dcHd; else ta.dataset.dcHd = hd.value;
        now.textContent = nowText(evaluate(ta, context(lastGetMod)));
        refreshRow(row);
      };
      ab.addEventListener("change", changed);
      hd.addEventListener("change", changed);
      wrap.append(head, ab, ofLabel, hd, now);
    };
    const res = evaluate(ta, context(lastGetMod));
    const hasOverride = !!(ta.dataset.dcAbility || ta.dataset.dcHd);
    if ((res && res.dc != null) || hasOverride || (save && res && res.reason === "no-basis")) build();
    else {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "sa-dc-add";
      add.textContent = "+ Add save DC";
      add.addEventListener("click", () => { build(); const s = wrap.querySelector(".sa-dc-ability"); if (s) s.focus(); });
      wrap.appendChild(add);
    }
    panel.appendChild(wrap);
  }

  // Rows built before the DB finished loading resolve now, once recalcAll has
  // handed over the modifiers (before that every modifier would read 0).
  if (typeof DB !== "undefined" && DB && DB.ready && typeof DB.ready.then === "function") {
    DB.ready.then(() => { if (lastGetMod) recalc(); }, () => {});
  }

  return {
    recalc, refreshRow, appendOverride,
    // Exposed for tests.
    saveOf, compute, basisCode, matchAbility, focuses,
    ABILITY_KEYS, HD_KEYS,
  };
})();
