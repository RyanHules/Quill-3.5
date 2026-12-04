// custom-class.js — custom class levels, and the UA generic classes' designation.
//
// Report rmx5fwu09-3v9z (Ryan): "add option to add custom class levels ... taking
// BAB as good/avg/bad, and saves as good/bad for each, and incorporating them as
// normal for a class level", for a class that isn't in the DB yet, gestalt
// especially. Ryan's ruling (2026-12-03): made from a form on the class row, not
// from the Build Timeline, which lists the class anyway because it reads the
// class list.
//
// This module is the FORM and the VALIDATION (the name guard). class-picker.js is
// the model: ClassPicker.addCustomClass puts a synthetic entry on a side, like the
// racial-HD row, and it is saved in the _multiclass stubs. Nothing here is saved,
// and the form is closed on every load (class-picker's load hook), so no state
// outlives the character.
//
// Bundled, a verified bug: Unearthed Arcana's generic classes (Warrior, Expert,
// Spellcaster) print "varies (player-designated; ...)" for their base saves, which
// counts as nothing, so they added +0 to every save; and their class skills are a
// sentence no checkbox matches. UA: "At 1st level, the character designates which
// saves are good or poor" and "When a character takes his first level in a generic
// class, he chooses which skills to designate as class skills"
// (unearthed_arcana_oef.txt L8697-8714; the counts at L8829-8832, L8862-8867,
// L8954-8956). The same selects and checklist write that choice as a Class Features
// customization row, which is already saved, layered on by class-picker's progFor
// and classSkillsWithVariants, tagged on the chip and removed with the class.

const CustomClass = (function () {
  'use strict';

  // The DB's own progression labels, so a custom row reads like any class's.
  const BAB_CHOICES = [
    { value: 'good', label: 'Good (= class level, as a fighter)' },
    { value: 'average', label: 'Average (3/4, as a cleric)' },
    { value: 'poor', label: 'Poor (1/2, as a wizard)' },
  ];
  const SAVE_CHOICES = [
    { value: 'good', label: 'Good (+2, then +1 per 2 levels)' },
    { value: 'poor', label: 'Poor (+1 per 3 levels)' },
  ];
  const HIT_DICE = [4, 6, 8, 10, 12];
  const SAVES = [['fort', 'Fortitude'], ['ref', 'Reflex'], ['will', 'Will']];
  const MAX_LEVEL = 40;                    // #class-lookup-level's own max
  const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
    seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
  const DESIGNATION_KIND = 'Designation';
  const DESIGNATION_NAME = 'Designated saves and class skills';
  const VARIES_RE = /^varies \(player-designated/i;

  const HELP =
    'A custom class counts like any class for base attack, base saves, character ' +
    'level, maximum skill ranks, class skills, gestalt and epic levels, and its Hit Die ' +
    'feeds the Build Timeline\'s hit points. It has no class features, no automatic ' +
    'spellcasting, psionics or maneuvers tab (add one with the Spells tab\'s + buttons ' +
    'and set its Casting Type; prestige classes can advance it), no alternate class ' +
    'features or substitution levels, no class bonus feats, no feature bonuses (fast ' +
    'movement, trap sense...), no spell or power resistance, and no monster-class ' +
    'changes. Add those by hand, as Special Abilities rows and the like.';

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function CP() { return (typeof window !== 'undefined' && window.ClassPicker) || null; }
  function dbUp() { return typeof DB !== 'undefined' && DB && DB.isLoaded && DB.isLoaded(); }

  // ---- The sheet's skills: what a class-skill list can name ------------------------
  // The Skills tab's own names ("Knowledge (Arcana)", "Craft"), which is what
  // class-picker's findSkillCheckboxesForSpec matches. Craft, Perform and Profession
  // mean every subtype row.
  function skillSpecs() {
    const list = (typeof DND35 !== 'undefined' && DND35 && Array.isArray(DND35.skills))
      ? DND35.skills : [];
    const out = [];
    for (const s of list) {
      const spec = (s.hasSubtype && s.subtypeLabel) ? `${s.name} (${s.subtypeLabel})` : s.name;
      if (spec && !out.includes(spec)) out.push(spec);
    }
    return out;
  }

  // ---- The name guard ---------------------------------------------------------------
  // A custom class may not take the name of a DB class or prestige class, in any book
  // (the book filter is not applied: a book switched on later must not collide), nor
  // a name one answers to by ClassVariants.matchesClass: parentheticals off, split on
  // "/", "," and "or", any case. "Warrior" is a name UA's "Warrior (Generic Class)"
  // answers to, so its customizations would be the custom class's too.
  let _dbNames = null;
  function dbClassNames() {
    if (_dbNames) return _dbNames;
    if (!dbUp()) return null;
    const rows = DB.query("SELECT name FROM entry WHERE type IN ('class', 'prc')") || [];
    _dbNames = [...new Set(rows.map(r => r && r.name).filter(Boolean))].sort();
    return _dbNames;
  }
  // ClassVariants.matchesClass when it is loaded (it is, before class-picker); else
  // the same rule.
  function matchesClass(target, field) {
    if (typeof ClassVariants !== 'undefined' && ClassVariants && ClassVariants.matchesClass) {
      return ClassVariants.matchesClass(target, field);
    }
    if (!target || !field) return false;
    const t = String(target).toLowerCase();
    if (String(field).toLowerCase() === t) return true;
    return String(field).replace(/\([^)]*\)/g, '').split(/\s*(?:\/|,|\bor\b)\s*/i)
      .map(s => s.trim().toLowerCase()).filter(Boolean).includes(t);
  }
  // { dbName, exact } when the DB has the name or answers to it, else null. Null too
  // while the DB is loading: validate refuses to create a class then.
  function nameConflict(name) {
    const n = String(name || '').trim();
    const names = n ? dbClassNames() : null;
    if (!names) return null;
    const lower = n.toLowerCase();
    const exact = names.find(d => d.toLowerCase() === lower);
    if (exact) return { dbName: exact, exact: true };
    const answers = names.find(d => matchesClass(n, d));
    return answers ? { dbName: answers, exact: false } : null;
  }

  function sideEntries(side) {
    const cp = CP();
    if (!cp) return [];
    if (side === 'B') return typeof cp.getStateB === 'function' ? cp.getStateB() : [];
    return typeof cp.getState === 'function' ? cp.getState() : [];
  }
  function gestaltOn() { const cp = CP(); return !!(cp && cp.isGestalt && cp.isGestalt()); }
  // The side(s) a custom class is on.
  function sidesOf(name) {
    const k = String(name || '').toLowerCase();
    return ['A', 'B'].filter(s => (s === 'A' || gestaltOn())
      && sideEntries(s).some(e => e && e.custom && String(e.className).toLowerCase() === k));
  }

  // What is wrong with a name, or null. `editing`: the class being edited, which may
  // keep a name the DB has since gained.
  function nameProblem(name, editing, side) {
    if (!name) return 'Give the class a name.';
    if (name.length > 60) return 'Keep the name under 60 characters.';
    if (name.includes('/')) return 'A name can\'t hold "/": the Class & Level box separates classes with it.';
    // The Skills tab records which classes make a skill a class skill as a
    // comma-separated list, so a comma would split the name in two there.
    if (name.includes(',')) return 'A name can\'t hold ",": the Skills tab lists the classes behind a class skill with commas.';
    if (/\(racial HD\)\s*$/i.test(name)) return '"(racial HD)" is the racial Hit Dice row\'s name.';
    if (/\(monster class\)\s*$/i.test(name)) {
      return '"(Monster Class)" is how older saves named monster classes, and loading rewrites it.';
    }
    const unchanged = !!editing && editing.toLowerCase() === name.toLowerCase();
    if (unchanged) return null;
    if (!dbUp()) return 'The database is still loading, so the name can\'t be checked yet. Try again in a moment.';
    const c = nameConflict(name);
    if (c && c.exact) return `The DB has a class named ${c.dbName}: apply it from the Class Lookup instead.`;
    if (c) {
      return `The DB's ${c.dbName} answers to "${name}", so the sheet would mix the two up. ` +
        `Add a qualifier in parentheses, e.g. "${name} (NPC)" or "${name} (homebrew)".`;
    }
    if (!editing && sideEntries(side).some(e => e && e.custom
        && String(e.className).toLowerCase() === name.toLowerCase())) {
      return `${name} is already on Side ${side}: edit it with its ✎.`;
    }
    // A rename onto another custom class, on either side, would merge the two and
    // overwrite that one's definition (ClassPicker.addCustomClass refuses it too).
    const cp = CP();
    const other = editing && cp && cp.getCustomClass ? cp.getCustomClass(name) : null;
    if (other) return `${other.className} is already a custom class: remove or rename it first.`;
    return null;
  }

  // Check a definition and normalize it. opts.editing: the name of the class being
  // edited. Returns { ok, error } or { ok, def }.
  function validate(def, opts) {
    def = def || {};
    opts = opts || {};
    const editing = opts.editing ? String(opts.editing) : null;
    const side = (gestaltOn() && def.side === 'B') ? 'B' : 'A';
    const name = String(def.name || '').trim().replace(/\s+/g, ' ');
    const bad = nameProblem(name, editing, side);
    if (bad) return { ok: false, error: bad };
    const level = Number(def.level);
    if (!Number.isInteger(level) || level < 1 || level > MAX_LEVEL) {
      return { ok: false, error: `The level is a whole number from 1 to ${MAX_LEVEL}.` };
    }
    const p = def.prog || {};
    if (!BAB_CHOICES.some(c => c.value === p.bab)) {
      return { ok: false, error: 'Base attack is good, average or poor.' };
    }
    for (const [k, label] of SAVES) {
      if (!SAVE_CHOICES.some(c => c.value === p[k])) {
        return { ok: false, error: `${label} is a good or a poor save.` };
      }
    }
    const hd = Number(def.hitDie);
    if (!HIT_DICE.includes(hd)) return { ok: false, error: 'The Hit Die is a d4, d6, d8, d10 or d12.' };
    const known = skillSpecs();
    const skills = [...new Set((Array.isArray(def.classSkills) ? def.classSkills : [])
      .map(s => String(s || '').trim()).filter(Boolean))];
    const unknown = skills.filter(s => !known.includes(s));
    if (unknown.length) return { ok: false, error: `Not a skill on the sheet: ${unknown.join(', ')}.` };
    return { ok: true, def: {
      name, level, side,
      prog: { bab: p.bab, fort: p.fort, ref: p.ref, will: p.will },
      hitDie: hd, classSkills: skills,
      before: def.before || undefined, atEnd: def.atEnd ? true : undefined,
    } };
  }

  // Add a custom class, or change one (opts.editing: its current name). The one
  // writer the form and the suites use. Returns { ok, error? }. A rename reaches a
  // curated Build Timeline through the model (ClassPicker.addCustomClass).
  function add(def, opts) {
    opts = opts || {};
    const v = validate(def, opts);
    if (!v.ok) return v;
    const cp = CP();
    if (!cp || typeof cp.addCustomClass !== 'function') {
      return { ok: false, error: 'The class picker is not loaded.' };
    }
    const d = v.def;
    return cp.addCustomClass(Object.assign({}, d,
      opts.editing ? { renameFrom: opts.editing } : {}));
  }

  // ---- UA generic classes: the designation ------------------------------------------
  function isDesignatable(entry) {
    const p = (entry && entry.prog) || {};
    return !entry || entry.custom ? false
      : ['fort', 'ref', 'will'].some(k => VARIES_RE.test(String(p[k] || '')));
  }
  // The class's printed class-skill sentence(s), from the DB.
  function dbClassSkills(className, source) {
    if (!dbUp()) return [];
    const rows = DB.query(
      "SELECT source, json_extract(data, '$.class_skills') AS cs FROM entry " +
      "WHERE type IN ('class', 'prc') AND name = ? COLLATE NOCASE", [className]) || [];
    const row = rows.find(r => r.source === source) || rows[0];
    let cs = null;
    try { cs = row && row.cs ? JSON.parse(row.cs) : null; } catch (e) { cs = null; }
    return Array.isArray(cs) ? cs.filter(s => typeof s === 'string') : [];
  }
  // What the class leaves to the player: how many good saves (from its own save
  // label), how many class skills to choose and which come with it ("plus Craft").
  // Null for a class that designates nothing.
  function designationSpec(entry) {
    if (!isDesignatable(entry)) return null;
    const p = entry.prog || {};
    const label = ['fort', 'ref', 'will'].map(k => p[k]).find(l => VARIES_RE.test(String(l || '')));
    const g = /\b(one|two)\s+good\b/i.exec(String(label));
    const prose = dbClassSkills(entry.className, entry.source);
    let free = null, fixed = [];
    for (const line of prose) {
      const m = /choose any (\w+) skills as class skills(?:,\s*plus\s+(.+?))?\.?\s*$/i.exec(line);
      if (!m) continue;
      free = NUMBER_WORDS[m[1].toLowerCase()] || parseInt(m[1], 10) || null;
      if (m[2]) fixed = m[2].split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map(s => s.trim()).filter(Boolean);
    }
    return { label: String(label), good: g ? NUMBER_WORDS[g[1].toLowerCase()] : null,
             free, fixed, prose };
  }
  // A skill the class gives with no choice: "Craft", or every Knowledge for
  // "Knowledge (all)".
  function impliedBy(spec, fixed) {
    const s = String(spec).toLowerCase();
    return (fixed || []).some(f => {
      const fl = String(f).toLowerCase();
      return fl === s || (/^knowledge\s*\((all|any)\b/.test(fl) && /^knowledge\b/.test(s));
    });
  }
  function getDesignation(className) {
    if (typeof ClassFeatures === 'undefined' || !ClassFeatures.getCustomizations) return null;
    const k = String(className || '').toLowerCase();
    return ClassFeatures.getCustomizations().find(c => c && c.kind === DESIGNATION_KIND
      && String(c.class || '').toLowerCase() === k) || null;
  }
  function classOnSheet(className) {
    const cp = CP();
    const k = String(className || '').toLowerCase();
    const all = cp ? sideEntries('A').concat(gestaltOn() ? sideEntries('B') : []) : [];
    return all.find(e => e && String(e.className).toLowerCase() === k) || null;
  }
  // Write the designation: { saves: {fort, ref, will}, skills: [chosen, without the
  // ones the class gives] }. Replaces an earlier one. Returns { ok, error? }.
  function designate(className, choice) {
    const entry = classOnSheet(className);
    const spec = entry ? designationSpec(entry) : null;
    if (!spec) return { ok: false, error: `${className} has no saves to designate.` };
    choice = choice || {};
    const saves = choice.saves || {};
    for (const [k, label] of SAVES) {
      if (saves[k] !== 'good' && saves[k] !== 'poor') {
        return { ok: false, error: `Designate ${label} as good or poor.` };
      }
    }
    const goods = SAVES.filter(([k]) => saves[k] === 'good').map(([, l]) => l);
    if (spec.good != null && goods.length !== spec.good) {
      return { ok: false, error: `${entry.className} has ${spec.good === 1 ? 'one good save' : 'two good saves'} ` +
        `(${spec.label.replace(/^varies \(player-designated;\s*/i, '').replace(/\)$/, '')}).` };
    }
    const known = skillSpecs();
    const chosen = [...new Set((choice.skills || []).map(s => String(s).trim()).filter(Boolean))]
      .filter(s => !impliedBy(s, spec.fixed));
    const unknown = chosen.filter(s => !known.includes(s));
    if (unknown.length) return { ok: false, error: `Not a skill on the sheet: ${unknown.join(', ')}.` };
    // More skills than the class prints is a WARNING, not a refusal: UA's own worked
    // example designates seven for "six class skills, plus Craft" (L8722-8727 against
    // L8956), so the book reads both ways. The good-save count stays a hard check.
    const over = spec.free != null && chosen.length > spec.free;
    const warning = over
      ? `${entry.className} chooses ${spec.free} class skills` +
        `${spec.fixed.length ? `, plus ${spec.fixed.join(', ')}` : ''}, and ${chosen.length} are ` +
        'chosen. Saved as chosen: UA\'s own warrior example picks seven.'
      : '';
    if (typeof ClassFeatures === 'undefined' || !ClassFeatures.addCustomization) {
      return { ok: false, error: 'The Class Features tab is not loaded.' };
    }
    removeDesignation(entry.className);
    const added = ClassFeatures.addCustomization({
      kind: DESIGNATION_KIND, name: DESIGNATION_NAME, class: entry.className, level: 1,
      saveProgressions: { fort: saves.fort, ref: saves.ref, will: saves.will },
      // The printed sentence names no skill a checkbox knows, so it goes, and the
      // chosen skills and the ones the class gives take its place.
      classSkillChanges: { add: spec.fixed.concat(chosen), remove: spec.prose.slice() },
      grants: `Good saves: ${goods.join(', ') || 'none'}. Class skills: ` +
        `${chosen.length ? chosen.join(', ') : '(none chosen)'}` +
        (spec.fixed.length ? `, plus ${spec.fixed.join(', ')}` : '') +
        (over ? ` (${chosen.length} chosen; the class prints ${spec.free})` : '') + '.',
      source: entry.source || '',
    });
    // Class Features keeps one row per (name, class) and turns a second away with
    // null: the earlier designation was not removed, so nothing changed.
    if (added == null) {
      return { ok: false, error: `The earlier designation of ${entry.className} could not be ` +
        'replaced: remove it on the Class Features tab, then designate again.' };
    }
    return warning ? { ok: true, warning } : { ok: true };
  }
  function removeDesignation(className) {
    if (typeof document === 'undefined' || typeof ClassFeatures === 'undefined') return;
    const key = `${DESIGNATION_NAME}|${className}`;
    const row = [...document.querySelectorAll('#class-customizations-list .cf-customization')]
      .find(r => r.dataset && r.dataset.custKey === key);
    if (row && ClassFeatures.removeCustomization) ClassFeatures.removeCustomization(row.dataset.custIdx);
  }

  // ---- The chip ---------------------------------------------------------------------
  // An actionable tag: a span with role=button, so the chip's only <button> stays its
  // ×, which the suites click to remove a class.
  function actionTag(cls, text, title, onClick) {
    const t = document.createElement('span');
    t.className = `mc-chip-tag mc-chip-action ${cls}`;
    t.setAttribute('role', 'button');
    t.tabIndex = 0;
    t.textContent = text;
    t.title = title;
    t.addEventListener('click', (ev) => { ev.stopPropagation(); onClick(); });
    t.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onClick(); }
    });
    return t;
  }
  function progSummary(d) {
    const p = d.prog || {};
    return `BAB ${p.bab}, Fort ${p.fort}, Ref ${p.ref}, Will ${p.will}` +
      (d.hitDie ? `, d${d.hitDie}` : '') +
      `; class skills: ${(d.classSkills || []).length ? d.classSkills.join(', ') : 'none'}`;
  }
  // class-picker's renderChipRow calls this for every chip.
  function decorateChip(chip, entry, side) {
    if (!chip || !entry || entry._unhydrated) return;
    if (entry.custom) {
      chip.classList.add('mc-chip-is-custom');
      chip.appendChild(actionTag('mc-chip-custom', 'custom ✎',
        `Custom class: ${progSummary(entry)}. Click to edit.`,
        () => openForm({ mode: 'edit', name: entry.className, side })));
      const c = nameConflict(entry.className);
      if (c) {
        const warn = document.createElement('span');
        warn.className = 'mc-chip-tag mc-chip-warn';
        warn.textContent = '⚠ DB';
        warn.title = c.exact
          ? `The DB now has a class named ${c.dbName}. This row stays custom, with your ` +
            'progressions, until you switch it.'
          : `The DB's ${c.dbName} answers to this name. This row stays custom; ` +
            'nothing of that class applies to it.';
        chip.appendChild(warn);
        if (c.exact) {
          chip.appendChild(actionTag('mc-custom-convert', 'use DB class',
            `Replace the custom class with the DB's ${c.dbName}: same side, same place, ` +
            'same level, and its features, skills and progressions from the book.',
            () => {
              const res = CP().convertCustomToDb(entry.className);
              if (!res || !res.ok) notify((res && res.error) || 'Could not switch the class.');
            }));
        }
      }
      return;
    }
    if (isDesignatable(entry)) {
      // The chip's generic tag for the designation row (renderChipRow tags every
      // Class Features customization): this tag says the same, and edits it.
      for (const t of [...chip.querySelectorAll('.mc-chip-tag')]) {
        if (String(t.title || '').startsWith(`${DESIGNATION_KIND}: `)) t.remove();
      }
      const d = getDesignation(entry.className);
      const goods = d && d.saveProgressions
        ? SAVES.filter(([k]) => d.saveProgressions[k] === 'good').map(([, l]) => l) : [];
      const tag = actionTag(`mc-chip-designate${d ? '' : ' cc-undesignated'}`,
        d ? `good: ${goods.map(g => g.slice(0, 4)).join(', ') || 'none'} ✎` : '⚠ designate saves',
        d ? `${DESIGNATION_NAME}: ${d.grants || ''} Click to change.`
          : 'UA: this class\'s good saves and class skills are chosen at 1st level. ' +
            'Until they are, it adds +0 to every base save and gives no class skills. Click to choose.',
        () => openForm({ mode: 'designate', name: entry.className }));
      chip.appendChild(tag);
    }
  }

  // ---- The form ---------------------------------------------------------------------
  let state = null;   // { mode, name, side } while the form is open
  function formHost() {
    return typeof document !== 'undefined' ? document.getElementById('custom-class-form-host') : null;
  }
  function optionsHtml(choices, current) {
    return choices.map(c => `<option value="${esc(c.value)}"${c.value === current ? ' selected' : ''}>` +
      `${esc(c.label)}</option>`).join('');
  }
  function placeOptionsHtml(side, editing) {
    const out = editing
      ? ['<option value="" selected>Where it is</option>', '<option value="__end__">At the end</option>']
      : ['<option value="" selected>At the end</option>'];
    for (const e of sideEntries(side)) {
      if (!e || !e.className) continue;
      if (editing && String(e.className).toLowerCase() === editing.toLowerCase()) continue;
      out.push(`<option value="${esc(e.className)}">Before ${esc(e.className)} ${esc(e.level)}</option>`);
    }
    return out.join('');
  }
  function skillsHtml(selected, fixed) {
    const sel = new Set((selected || []).map(s => String(s).toLowerCase()));
    return skillSpecs().map(spec => {
      const locked = impliedBy(spec, fixed);
      const on = locked || sel.has(spec.toLowerCase());
      return `<label class="cc-skill${locked ? ' cc-skill-fixed' : ''}">` +
        `<input type="checkbox" class="cc-skill-check" value="${esc(spec)}"` +
        `${on ? ' checked' : ''}${locked ? ' disabled' : ''}> ${esc(spec)}</label>`;
    }).join('');
  }
  function selectHtml(cls, label, choices, current) {
    return `<label>${esc(label)}<select class="${cls}">${optionsHtml(choices, current)}</select></label>`;
  }
  const HD_CHOICES = HIT_DICE.map(n => ({ value: String(n), label: `d${n}` }));

  function classFormHtml(mode, def, side, level) {
    const editing = mode === 'edit' ? def.className : null;
    const p = def.prog || {};
    const sideField = (mode === 'new' && gestaltOn())
      ? `<label>Side<select class="cc-side"><option value="A"${side === 'A' ? ' selected' : ''}>Side A</option>` +
        `<option value="B"${side === 'B' ? ' selected' : ''}>Side B</option></select></label>`
      : '';
    const title = mode === 'edit'
      ? `Edit custom class: ${esc(def.className)}${gestaltOn() ? ` (Side ${side})` : ''}`
      : 'New custom class';
    return `<div class="cc-form" data-mode="${mode}">` +
      `<div class="cc-title">${title}</div>` +
      '<div class="cc-grid">' +
        `<label>Name<input type="text" class="cc-name" maxlength="60" autocomplete="off" value="${esc(def.className || '')}"></label>` +
        `<label>Level<input type="number" class="cc-level" min="1" max="${MAX_LEVEL}" value="${esc(level || 1)}"></label>` +
        sideField +
        `<label>Place<select class="cc-place">${placeOptionsHtml(side, editing)}</select></label>` +
        selectHtml('cc-bab', 'Base attack', BAB_CHOICES, p.bab || 'average') +
        SAVES.map(([k, l]) => selectHtml(`cc-${k}`, l, SAVE_CHOICES, p[k] || 'poor')).join('') +
        selectHtml('cc-hd', 'Hit Die', HD_CHOICES, String(def.hitDie || 8)) +
      '</div>' +
      `<div class="cc-skills-head">Class skills <span class="cc-skill-count"></span></div>` +
      `<div class="cc-skills">${skillsHtml(def.classSkills, [])}</div>` +
      '<div class="cc-note"></div>' +
      `<p class="cc-help">${esc(HELP)}</p>` +
      '<div class="cc-error" role="alert"></div>' +
      '<div class="cc-actions">' +
        `<button type="button" class="btn-add btn-add-inline cc-save">${mode === 'edit' ? 'Save changes' : 'Add class'}</button>` +
        '<button type="button" class="cc-cancel">Cancel</button>' +
      '</div></div>';
  }

  function designateFormHtml(entry, spec, d) {
    const cur = (d && d.saveProgressions) || {};
    const chosen = d && d.classSkillChanges && Array.isArray(d.classSkillChanges.add)
      ? d.classSkillChanges.add.filter(s => !impliedBy(s, spec.fixed)) : [];
    const goodWords = spec.good === 1 ? 'one good save and two poor saves'
      : spec.good === 2 ? 'two good saves and one poor save' : 'player-designated saves';
    const skillsLine = spec.free != null
      ? `choose ${spec.free}` + (spec.fixed.length ? `, plus ${spec.fixed.join(', ')}` : '')
      : spec.prose.join(' ');
    return '<div class="cc-form" data-mode="designate">' +
      `<div class="cc-title">Designate saves and class skills: ${esc(entry.className)}</div>` +
      `<p class="cc-help">Unearthed Arcana: the character designates at 1st level which saves are ` +
      `good or poor, and which skills are class skills. ${esc(entry.className)} has ${goodWords}; ` +
      `class skills: ${esc(skillsLine)}.</p>` +
      '<div class="cc-grid">' +
        SAVES.map(([k, l]) => selectHtml(`cc-${k}`, l, SAVE_CHOICES, cur[k] || 'poor')).join('') +
      '</div>' +
      `<div class="cc-skills-head">Class skills <span class="cc-skill-count"></span></div>` +
      `<div class="cc-skills">${skillsHtml(chosen, spec.fixed)}</div>` +
      '<div class="cc-error" role="alert"></div>' +
      '<div class="cc-actions">' +
        '<button type="button" class="btn-add btn-add-inline cc-save">Save designation</button>' +
        '<button type="button" class="cc-cancel">Cancel</button>' +
      '</div></div>';
  }

  // Open the form: { mode: 'new' } (on the Apply-to side), { mode: 'edit', name,
  // side }, or { mode: 'designate', name }. Returns the form element, or null.
  function openForm(opts) {
    opts = opts || {};
    const host = formHost();
    if (!host) return null;
    const mode = opts.mode === 'edit' || opts.mode === 'designate' ? opts.mode : 'new';
    const cp = CP();
    if (mode === 'designate') {
      const entry = classOnSheet(opts.name);
      const spec = entry ? designationSpec(entry) : null;
      if (!spec) return null;
      state = { mode, name: entry.className, side: null };
      host.innerHTML = designateFormHtml(entry, spec, getDesignation(entry.className));
      state.fixed = spec.fixed;
      state.free = spec.free;
    } else if (mode === 'edit') {
      const def = cp && cp.getCustomClass ? cp.getCustomClass(opts.name) : null;
      if (!def) return null;
      const sides = sidesOf(def.className);
      const side = sides.includes(opts.side) ? opts.side : (sides[0] || 'A');
      const entry = sideEntries(side).find(e => e && e.custom
        && String(e.className).toLowerCase() === def.className.toLowerCase());
      state = { mode, name: def.className, side };
      host.innerHTML = classFormHtml(mode, def, side, entry ? entry.level : 1);
      if (sides.length > 1) {
        host.querySelector('.cc-note').textContent =
          `${def.className} is on both sides: one definition, so a change here changes both. ` +
          `The level and place are Side ${side}'s.`;
      }
    } else {
      const side = gestaltOn() && cp && cp.getActiveSide && cp.getActiveSide() === 'B' ? 'B' : 'A';
      state = { mode, name: '', side, prefilled: null };
      host.innerHTML = classFormHtml(mode, { className: '', prog: {}, hitDie: 8, classSkills: [] }, side, 1);
    }
    host.hidden = false;
    const form = host.querySelector('.cc-form');
    wireForm(form);
    updateCount(form);
    const first = form.querySelector('.cc-name') || form.querySelector('select');
    if (first && first.focus) first.focus();
    return form;
  }
  function closeForm() {
    const host = formHost();
    state = null;
    if (!host) return;
    host.innerHTML = '';
    host.hidden = true;
  }
  // A message with no form open: a failed switch (kind 'error'), or a designation
  // saved over the printed skill count ('warn').
  function notify(msg, kind) {
    const host = formHost();
    if (!host) return;
    if (state) { showError(host.querySelector('.cc-form'), msg); return; }
    host.hidden = false;
    const cls = kind === 'warn' ? 'cc-warn' : 'cc-error';
    host.innerHTML = `<div class="${cls} cc-flash" role="${kind === 'warn' ? 'status' : 'alert'}">${esc(msg)}</div>`;
    setTimeout(() => { if (!state && host.querySelector('.cc-flash')) closeForm(); }, 5000);
  }
  function showError(form, msg) {
    const el = form && form.querySelector('.cc-error');
    if (el) el.textContent = msg || '';
  }
  function updateCount(form) {
    const el = form && form.querySelector('.cc-skill-count');
    if (!el || !state) return;
    const picked = [...form.querySelectorAll('.cc-skill-check')].filter(c => c.checked && !c.disabled).length;
    el.textContent = state.mode === 'designate' && state.free != null
      ? `(${picked} of ${state.free} chosen)` : `(${picked})`;
    el.classList.toggle('cc-over', state.mode === 'designate' && state.free != null && picked > state.free);
  }
  // A name on the other side is the same class: its definition fills the form.
  function prefillFromOtherSide(form) {
    if (!state || state.mode !== 'new') return;
    const cp = CP();
    const name = form.querySelector('.cc-name').value.trim();
    const def = name && cp && cp.getCustomClass ? cp.getCustomClass(name) : null;
    const note = form.querySelector('.cc-note');
    if (!def) { if (note) note.textContent = ''; state.prefilled = null; return; }
    if (state.prefilled === def.className) return;
    state.prefilled = def.className;
    form.querySelector('.cc-bab').value = def.prog.bab;
    for (const [k] of SAVES) form.querySelector(`.cc-${k}`).value = def.prog[k];
    form.querySelector('.cc-hd').value = String(def.hitDie || 8);
    const sel = new Set((def.classSkills || []).map(s => s.toLowerCase()));
    form.querySelectorAll('.cc-skill-check').forEach(c => { c.checked = sel.has(c.value.toLowerCase()); });
    if (note) {
      note.textContent = `${def.className} is already a custom class: one definition, so the ` +
        'progressions and skills are its, and a change here changes it everywhere.';
    }
    updateCount(form);
  }
  function wireForm(form) {
    if (!form) return;
    form.addEventListener('change', (ev) => {
      const t = ev.target;
      if (t.classList.contains('cc-skill-check')) updateCount(form);
      if (t.classList.contains('cc-side')) {
        state.side = t.value === 'B' ? 'B' : 'A';
        form.querySelector('.cc-place').innerHTML = placeOptionsHtml(state.side, null);
      }
      if (t.classList.contains('cc-name')) prefillFromOtherSide(form);
    });
    form.addEventListener('input', (ev) => {
      if (ev.target.classList.contains('cc-name')) prefillFromOtherSide(form);
    });
    form.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && ev.target.matches('input.cc-name, input.cc-level')) {
        ev.preventDefault();
        submit();
      } else if (ev.key === 'Escape') {
        closeForm();
      }
    });
    form.querySelector('.cc-save').addEventListener('click', () => submit());
    form.querySelector('.cc-cancel').addEventListener('click', () => closeForm());
  }
  function readClassForm(form) {
    const q = (s) => form.querySelector(s);
    const place = q('.cc-place') ? q('.cc-place').value : '';
    return {
      name: q('.cc-name').value,
      level: Number(q('.cc-level').value),
      side: q('.cc-side') ? q('.cc-side').value : (state && state.side) || 'A',
      prog: { bab: q('.cc-bab').value, fort: q('.cc-fort').value,
              ref: q('.cc-ref').value, will: q('.cc-will').value },
      hitDie: Number(q('.cc-hd').value),
      classSkills: [...form.querySelectorAll('.cc-skill-check')].filter(c => c.checked).map(c => c.value),
      before: place && place !== '__end__' ? place : undefined,
      atEnd: place === '__end__' ? true : undefined,
    };
  }
  // Save what the form says. Returns { ok, error? }.
  function submit() {
    const host = formHost();
    const form = host && host.querySelector('.cc-form');
    if (!form || !state) return { ok: false, error: 'No form is open.' };
    let res;
    if (state.mode === 'designate') {
      const saves = {};
      for (const [k] of SAVES) saves[k] = form.querySelector(`.cc-${k}`).value;
      const skills = [...form.querySelectorAll('.cc-skill-check')]
        .filter(c => c.checked && !c.disabled).map(c => c.value);
      res = designate(state.name, { saves, skills });
    } else {
      const def = readClassForm(form);
      if (state.mode === 'edit') def.side = state.side;
      res = add(def, { editing: state.mode === 'edit' ? state.name : null });
    }
    if (!res || !res.ok) {
      showError(form, (res && res.error) || 'Could not save.');
      return res || { ok: false };
    }
    closeForm();
    if (res.warning) notify(res.warning, 'warn');
    return res;
  }

  // The sheet moved under an open form. An edit or designate form whose class is
  // gone (its chip's ×, Clear All, a rename) has nothing left to save, and saving
  // would add the class back: it closes. Otherwise its placement list follows the
  // class list.
  function onClassesChanged() {
    if (!state) return;
    const host = formHost();
    const form = host && host.querySelector('.cc-form');
    if (!form) return;
    if (state.mode === 'designate') {
      if (!classOnSheet(state.name)) closeForm();
      return;
    }
    const k = String(state.name || '').toLowerCase();
    if (state.mode === 'edit' && !((state.side === 'A' || gestaltOn())
        && sideEntries(state.side).some(e => e && e.custom && String(e.className).toLowerCase() === k))) {
      closeForm();
      return;
    }
    const place = form.querySelector('.cc-place');
    if (!place) return;
    const was = place.value;
    place.innerHTML = placeOptionsHtml(state.side, state.mode === 'edit' ? state.name : null);
    if ([...place.querySelectorAll('option')].some(o => o.value === was)) place.value = was;
  }

  function init() {
    const btn = document.getElementById('class-custom-add');
    if (!btn || btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      // A second click closes an open new-class form.
      if (state && state.mode === 'new') closeForm();
      else openForm({ mode: 'new' });
    });
  }
  if (typeof document !== 'undefined' && document && document.addEventListener) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
    document.addEventListener('classes-changed', onClassesChanged);
    // Turning gestalt on or off changes which sides exist (a Side B class stops
    // counting): an open form was laid out for the old ones, so it closes.
    document.addEventListener('change', (ev) => {
      if (state && ev && ev.target && ev.target.id === 'mc-gestalt') closeForm();
    });
  }

  return {
    // The guard and the checks.
    nameConflict, validate, skillSpecs,
    // The writer (validates, then ClassPicker.addCustomClass).
    add,
    // UA generic classes.
    isDesignatable, designationSpec, designate, getDesignation,
    // The UI.
    decorateChip, openForm, closeForm, submit, isOpen: () => !!state,
    BAB_CHOICES, SAVE_CHOICES, HIT_DICE,
    // The form markup, for the Node suite (no DOM there).
    _html: { classForm: classFormHtml, designateForm: designateFormHtml },
  };
})();
if (typeof window !== 'undefined') window.CustomClass = CustomClass;
