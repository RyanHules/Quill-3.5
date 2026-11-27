// senses.js — the Senses block (2026-08-21).
//
// WHY. The sheet already HAD this data and never showed it. A race's canonical
// `senses` list — [{sense, range_ft?, multiplier?}] — has been parsed and
// variant-merged in race-picker for months, and its only destination was one
// sentence inside the race panel. Soulmelds grant darkvision. Nothing on the
// sheet could answer "how far can I see in the dark", which is a question that
// comes up every time the party walks into a cave.
//
// So this is a central place for senses, and it follows defense-riders.js
// rather than inventing a second idiom: rows carry a `from` source key, are
// pushed in by whoever grants them, and a hand-added row is the player's own.
//
// RANGES DO NOT ADD — the best applies. Darkvision 60 from your race and
// darkvision 60 from a soulmeld is darkvision 60, not 120. Dragonfire Mask
// says so explicitly ("you gain darkvision out to 60 feet, OR your existing
// darkvision extends another 30 feet"), which is the exception that proves it:
// a soulmeld has to SAY it extends, because otherwise it would overlap. The
// extend case is a `plus_ft` row, resolved after the best base is chosen.
//
// ILLUMINATION AND LIGHT SOURCES. The chip shows the radius you are actually
// lighting, which is the better of a carried light source and any soulmeld
// illumination. The light sources carry their own burn-down, because "is the
// torch out yet" is real bookkeeping nobody enjoys doing on paper: six ticks
// each, where a tick is a sixth of that source's printed duration, and a reset
// for lighting a fresh one. Every radius and duration below is the PHB's own
// text, read out of the DB rather than from memory — a torch is 1 hour and a
// 20-foot radius; a pint of oil is 6 hours in a lantern.
const Senses = (function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }

  // The senses a 3.5 character can have, in the DB's own vocabulary (the
  // `sense` key of a canonical senses row), plus how each is measured.
  //   range  — feet, best-of
  //   mult   — a multiplier on normal sight (low-light vision)
  //   flag   — you either have it or you do not, and it MAY carry a range
  //            (report rmwyawv9b-gmqb, Ryan: every yes/no sense takes an
  //            optional one). The books print some: Kalaraq Quori's true
  //            seeing 120 ft., Frostburn's scent 30 ft., Sepulchral Thief's
  //            see in darkness 60 ft. Shown when present, best-of like a
  //            range; plain "scent" when not.
  const SENSE_KINDS = [
    ['darkvision', 'darkvision', 'range'],
    ['low_light_vision', 'low-light vision', 'mult'],
    // The DB's other vision keys (RQ4 deferral, 2026-11-26): Fiend Folio's
    // shadar-kai see four times as far in shadowy light, and devils "see
    // perfectly in darkness of any kind". Without an entry here they rendered
    // as bare words and the x4 was lost.
    ['superior_low_light_vision', 'superior low-light vision', 'mult'],
    ['see_in_darkness', 'see in darkness', 'flag'],
    ['blindsense', 'blindsense', 'range'],
    ['blindsight', 'blindsight', 'range'],
    ['tremorsense', 'tremorsense', 'range'],
    ['scent', 'scent', 'flag'],
    ['see_invisibility', 'see invisibility', 'flag'],
    ['true_seeing', 'true seeing', 'flag'],
    // Arcane sight (report rmwv5hdb4-1s1g): the PHB spell's "see magical auras
    // within 120 feet", which Zern Arcanovore, the Dweomerkeeper and others
    // grant constantly. A flag, like true seeing: its 120 ft. is the spell's.
    ['arcane_sight', 'arcane sight', 'flag'],
    ['lifesense', 'lifesense', 'range'],
    ['mindsight', 'mindsight', 'range'],
    // The senses the later stat blocks print on their Senses line (DB
    // 2026-11-26, when 550 printed lines became rows): a range where the books
    // print one (keen scent 180 ft., sense emotions 60 ft., dweomersight 120
    // ft.), a flag where they never do.
    ['all_around_vision', 'all-around vision', 'flag'],
    ['keen_senses', 'keen senses', 'flag'],
    ['keen_sight', 'keen sight', 'flag'],
    ['keen_scent', 'keen scent', 'range'],
    ['scent_goodness', 'scent goodness', 'flag'],
    ['wide_vision', 'wide vision', 'flag'],
    ['sense_emotions', 'sense emotions', 'range'],
    ['sense_magic', 'sense magic', 'range'],
    ['dweomersight', 'dweomersight', 'range'],
    ['ghost_sight', 'ghost sight', 'flag'],
  ];
  const KIND_OF = {};
  const LABEL_OF = {};
  SENSE_KINDS.forEach(([k, label, kind]) => { KIND_OF[k] = kind; LABEL_OF[k] = label; });

  // PHB light sources. Radius / duration are the book's own values, taken from
  // the DB entries rather than recalled: a torch clearly illuminates a 20-foot
  // radius and burns 1 hour; a candle 5 feet and 1 hour; hooded lantern and
  // sunrod 30 feet, 6 hours; a bullseye lantern is a 60-foot CONE, not a
  // radius, which is why it is labelled as one.
  //   [key, label, radius_ft, minutes, note]
  const LIGHT_SOURCES = [
    ['', '— none —', 0, 0, ''],
    ['candle', 'Candle', 5, 60, 'dim light only'],
    ['torch', 'Torch', 20, 60, 'shadowy to 40 ft.'],
    ['lantern_hooded', 'Lantern, hooded', 30, 360, 'shadowy to 60 ft.; 1 pint of oil'],
    ['lantern_bullseye', 'Lantern, bullseye', 60, 360, '60-ft. CONE, not a radius; 1 pint of oil'],
    ['sunrod', 'Sunrod', 30, 360, 'shadowy to 60 ft.; burns out for good'],
    ['everburning', 'Everburning torch', 20, 0, 'continual flame — never burns out'],
  ];
  const LIGHT_BY_KEY = {};
  LIGHT_SOURCES.forEach(l => { LIGHT_BY_KEY[l[0]] = l; });

  // Soulmelds express a sense as a BONUS row rather than a senses row,
  // because that is the shape the rest of their effects use. These are the
  // bonus_types that are really senses.
  const SENSE_BONUS_TYPES = new Set(['darkvision', 'blindsense', 'blindsight',
                                     'tremorsense', 'lifesense', 'mindsight']);

  const TICKS = 6;          // always six, so a tick is duration/6 whatever it is

  // ---- state --------------------------------------------------------------
  //
  // `rows` are only the PLAYER's own additions; everything auto-derived is
  // recomputed on every render from its source, so a DB correction reaches the
  // character instead of being frozen into the save.
  let manual = [];                       // [{sense, range_ft, multiplier, note}]
  let light = { source: '', used: 0 };   // used = ticks burned

  // ---- collection ---------------------------------------------------------

  // Everything granting a sense right now, each tagged with where it came from.
  // `plus_ft` rows EXTEND rather than replace (Dragonfire Mask's brow bind).
  function collect() {
    const out = [];
    const push = (s, from) => {
      if (!s || !s.sense) return;
      out.push({ sense: s.sense, range_ft: s.range_ft || null,
                 multiplier: s.multiplier || null, plus_ft: s.plus_ft || null,
                 note: s.note || null, from });
    };
    if (typeof RacePicker !== 'undefined' && RacePicker.getActiveSenses) {
      try { for (const s of RacePicker.getActiveSenses()) push(s, s.source || 'race'); }
      catch (e) { /* a picker that is not ready must not break the block */ }
    }
    // UA traits: Nightsighted is a `plus_ft` row, so it lands on top of
    // whatever darkvision the race already gave — 60 becomes 70, and it
    // stays right if the race changes underneath it.
    if (typeof TraitPicker !== 'undefined' && TraitPicker.getActiveSenses) {
      try { for (const s of TraitPicker.getActiveSenses()) push(s, s.source || 'trait'); }
      catch (e) { /* likewise */ }
    }
    // Applied templates (2026-11-26): Bone Creature's darkvision 60, Insectile
    // Creature's tremorsense 60 and wide vision. Each row names its template,
    // and best-of below is the templates' own rule ("gains darkvision ... if
    // she does not have darkvision already"), so a drow's 120 stays 120.
    if (typeof TemplatePicker !== 'undefined' && TemplatePicker.getActiveSenses) {
      try { for (const s of TemplatePicker.getActiveSenses()) push(s, s.source || 'template'); }
      catch (e) { /* likewise */ }
    }
    // Soulmelds express a sense as a bonus row (`bonus_type:'darkvision'`)
    // because that is the shape the rest of their effects use; translate it
    // here rather than making the DB carry a second shape for one case.
    if (typeof SoulmeldEffects !== 'undefined' && SoulmeldEffects.computeAll) {
      try {
        for (const e of SoulmeldEffects.computeAll()) {
          if (!SENSE_BONUS_TYPES.has(e.bonus_type) || !e.amount) continue;
          push({ sense: e.bonus_type, range_ft: e.amount, note: e.condition },
               e.soulmeld);
        }
      } catch (e) { /* likewise */ }
      // ...and the senses that CANNOT be a number: low-light vision and its
      // multiplier, see invisibility, true seeing, scent. Those have no range
      // to put in an `amount`, so they arrive as granted abilities instead
      // (2026-08-21). Two shapes, one destination — which is the right way
      // round: the DB says what each sense IS, and this block is the single
      // place that resolves them all against each other.
      if (SoulmeldEffects.grantedSenses) {
        try {
          for (const s of SoulmeldEffects.grantedSenses()) {
            push({ sense: s.sense, range_ft: s.range_ft,
                   multiplier: s.multiplier, note: s.note }, s.from);
          }
        } catch (e) { /* likewise */ }
      }
    }
    for (const m of manual) push(m, 'you');
    return out;
  }

  // Resolve to one row per sense: BEST range wins (they overlap, they do not
  // add), then any `plus_ft` extensions are added on top of that winner.
  function resolved() {
    const best = new Map();
    const extend = new Map();
    const extendFrom = new Map();      // sense -> [source, …] of the extenders
    for (const r of collect()) {
      if (r.plus_ft) {
        extend.set(r.sense, (extend.get(r.sense) || 0) + r.plus_ft);
        if (!extendFrom.has(r.sense)) extendFrom.set(r.sense, []);
        extendFrom.get(r.sense).push(r.from);
        continue;
      }
      const cur = best.get(r.sense);
      const kind = KIND_OF[r.sense] || 'flag';
      const val = kind === 'mult' ? (r.multiplier || 2) : (r.range_ft || 0);
      const curVal = !cur ? -1
        : (kind === 'mult' ? (cur.multiplier || 2) : (cur.range_ft || 0));
      if (!cur || val > curVal) {
        // Carry the LOSERS' names forward. The winner's number is the one that
        // applies, but "darkvision 90 (Basilisk Mask)" with the Dwarf's 60
        // silently dropped is the kind of provenance gap that sends a player
        // off to re-derive by hand where a number came from.
        const froms = (cur ? cur.froms : []).concat([r.from]);
        best.set(r.sense, Object.assign({}, r, { froms }));
      } else {
        cur.froms.push(r.from);
      }
    }
    for (const [sense, plus] of extend) {
      const row = best.get(sense);
      // Same provenance rule as the best-of above: the thing that ADDED the
      // ten feet has to appear in the source list, or the chip says
      // "darkvision 70 (Dwarf)" and a dwarf has 60.
      const who = extendFrom.get(sense) || [];
      if (row) {
        row.range_ft = (row.range_ft || 0) + plus;
        row.extended = plus;
        row.froms = row.froms.concat(who);
      } else {
        // An extension with nothing to extend. Nightsighted's own text says
        // you must already have racial darkvision, so this is a build error
        // rather than a 10-foot darkvision — say so instead of quietly
        // inventing a sense.
        best.set(sense, { sense, range_ft: plus, extended: plus,
                          note: 'extends a sense you do not have',
                          froms: who.length ? who : ['(extension only)'] });
      }
    }
    return Array.from(best.values());
  }

  // ---- illumination -------------------------------------------------------

  function lightSpec() { return LIGHT_BY_KEY[light.source] || LIGHT_BY_KEY['']; }

  function minutesLeft() {
    const spec = lightSpec();
    if (!spec[3]) return null;                    // no duration = everburning
    const per = spec[3] / TICKS;
    return Math.max(0, spec[3] - light.used * per);
  }

  // The radius actually being lit: the better of a live light source and any
  // soulmeld illumination. A burned-out source lights nothing.
  function illumination() {
    const spec = lightSpec();
    const burnt = spec[3] > 0 && light.used >= TICKS;
    let best = (spec[0] && !burnt) ? { radius: spec[2], from: spec[1] } : null;
    if (typeof SoulmeldEffects !== 'undefined' && SoulmeldEffects.computeAll) {
      try {
        for (const e of SoulmeldEffects.computeAll()) {
          if (e.bonus_type !== 'illumination' || !e.amount) continue;
          if (!best || e.amount > best.radius) best = { radius: e.amount, from: e.soulmeld };
        }
      } catch (e) { /* ignore */ }
    }
    return best;
  }

  // ---- rendering ----------------------------------------------------------

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  }

  function describe(r) {
    const kind = KIND_OF[r.sense] || 'flag';
    const label = LABEL_OF[r.sense] || String(r.sense).replace(/_/g, ' ');
    if (kind === 'range') return `${label} ${r.range_ft || 0} ft.`;
    if (kind === 'mult') {
      const m = r.multiplier || 2;
      return m >= 4 ? `${label} (×${m})` : label;
    }
    return r.range_ft ? `${label} ${r.range_ft} ft.` : label;
  }

  // `skipManual` leaves the editable manual rows alone and refreshes only the
  // derived chips. Needed because this runs on every `input` event: rebuilding
  // `senses-manual` replaces the very <input> being typed into, so the browser
  // drops focus and the caret — the user got one character per click (report
  // rmtbznnor-6ayt). The derived chips DO need updating live, so the answer is
  // to re-render the half the user is not standing in, not to defer both.
  function render(skipManual) {
    const host = byId('senses-list');
    if (!host) return;
    const rows = resolved();
    host.innerHTML = rows.length
      ? rows.map((r) => {
          const from = r.froms.join(', ');
          const ext = r.extended ? ` (+${r.extended} extended)` : '';
          return `<span class="sense-chip" title="${esc(from)}${r.note ? ' — ' + esc(r.note) : ''}">`
            + `${esc(describe(r))}${ext}`
            + `<span class="sense-from">${esc(from)}</span></span>`;
        }).join('')
      : '<span class="senses-empty">No special senses.</span>';

    // Manual rows are editable; auto rows are not, because editing one would
    // just be overwritten on the next recalc.
    // Never rebuild the manual rows while the user is typing in one. The
    // explicit `skipManual` covers this module's own edit handler; the guard
    // below covers everyone else, and everyone else is who actually broke it:
    // typing fires a global recalc, and character.js's recalc path calls
    // `Senses.render()` with no arguments, so the parameter alone fixed
    // nothing. Verified in the browser — the node was still being detached.
    //
    // Safe to skip, because `manual` is the USER's own list. Nothing derived
    // writes to it: a race, template, soulmeld or essentia change moves the
    // RESOLVED senses above, not these rows. So there is no stale-row risk,
    // only a preserved caret. Guarded on a focused field specifically, so the
    // add/remove buttons (which do mutate `manual`) still redraw.
    // `skipManual` is THREE-state on purpose:
    //   true      — caller knows it is mid-edit; never touch the rows.
    //   false     — caller changed `manual` STRUCTURALLY (add / remove /
    //               kind switch); always rebuild, even mid-edit.
    //   undefined — an incidental render from outside this module; rebuild
    //               only if the user is not typing in one of the rows.
    // The undefined case is the one that matters: typing fires a global
    // recalc and character.js's recalc path calls `Senses.render()` with no
    // arguments, so a plain parameter fixed nothing — verified in the browser,
    // the node was still being detached. But a blanket focus guard then broke
    // "+ sense" (model gained a row, DOM did not), so the internal callers
    // have to be able to override it. Both halves verified in the browser.
    const mHost = byId('senses-manual');
    const ae = document.activeElement;
    const typingHere = !!(mHost && ae && mHost.contains(ae)
      && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT'));
    const skip = skipManual === true
      || (skipManual === undefined && typingHere);
    if (mHost && !skip) {
      mHost.innerHTML = manual.map((m, i) => {
        const opts = SENSE_KINDS.map(([k, label]) =>
          `<option value="${k}"${k === m.sense ? ' selected' : ''}>${esc(label)}</option>`).join('');
        const kind = KIND_OF[m.sense] || 'flag';
        // A flag sense's box is the OPTIONAL range: empty means plain "true
        // seeing", a number means "true seeing 120 ft.".
        const ph = kind === 'mult' ? '×' : (kind === 'flag' ? 'ft. (opt.)' : 'ft.');
        return `<div class="sense-row" data-idx="${i}">`
          + `<select class="sense-kind">${opts}</select>`
          + `<input type="number" class="sense-val${kind === 'flag' ? ' sense-val-optional' : ''}" min="0" placeholder="${ph}" `
          + `title="${kind === 'flag' ? 'Range in feet, if the source prints one (leave empty if not)' : ''}" `
          + `value="${kind === 'mult' ? (m.multiplier || '') : (m.range_ft || '')}">`
          + `<button type="button" class="sense-remove" title="Remove">&times;</button>`
          + `</div>`;
      }).join('');
    }
    renderLight();
  }

  function renderLight() {
    const sel = byId('light-source');
    if (sel && sel.value !== light.source) sel.value = light.source;
    const spec = lightSpec();
    const ticksHost = byId('light-ticks');
    if (ticksHost) {
      if (!spec[0] || !spec[3]) {
        ticksHost.innerHTML = spec[0]
          ? '<span class="light-note">never burns out</span>' : '';
      } else {
        const per = spec[3] / TICKS;
        const perLabel = per >= 60 ? `${per / 60} hr` : `${per} min`;
        let html = '';
        for (let i = 0; i < TICKS; i++) {
          html += `<button type="button" class="light-tick${i < light.used ? ' used' : ''}" `
            + `data-tick="${i}" title="Each tick is ${perLabel}"></button>`;
        }
        const left = minutesLeft();
        const leftLabel = left >= 60
          ? `${Math.round(left / 60 * 10) / 10} hr left`
          : `${left} min left`;
        html += `<span class="light-note">${left > 0 ? leftLabel : 'burned out'}</span>`;
        ticksHost.innerHTML = html;
      }
    }
    const chip = byId('illumination-chip');
    if (chip) {
      const lit = illumination();
      if (!lit) { chip.hidden = true; chip.textContent = ''; }
      else {
        chip.hidden = false;
        chip.textContent = `lighting ${lit.radius} ft.`;
        chip.title = `${lit.from}${spec[4] ? ' — ' + spec[4] : ''}`;
      }
    }
  }

  // ---- wiring -------------------------------------------------------------

  function build() {
    const host = byId('senses-block');
    if (!host || host.dataset.wired) return;
    host.dataset.wired = '1';

    const sel = byId('light-source');
    if (sel && !sel.options.length) {
      sel.innerHTML = LIGHT_SOURCES.map(([k, label]) =>
        `<option value="${k}">${esc(label)}</option>`).join('');
    }

    host.addEventListener('click', (ev) => {
      const tick = ev.target.closest('.light-tick');
      if (tick) {
        const i = parseInt(tick.dataset.tick, 10);
        // Clicking a tick burns UP TO it, so marking "an hour gone" is one
        // click rather than six; clicking the last used one un-burns it.
        light.used = (light.used === i + 1) ? i : i + 1;
        renderLight(); return;
      }
      if (ev.target.closest('#light-reset')) {
        light.used = 0; renderLight(); return;
      }
      if (ev.target.closest('#senses-add')) {
        manual.push({ sense: 'darkvision', range_ft: 60 });
        render(false); return;   // structural (add) — force it
      }
      const rm = ev.target.closest('.sense-remove');
      if (rm) {
        const row = rm.closest('.sense-row');
        manual.splice(parseInt(row.dataset.idx, 10), 1);
        render(false); return;   // structural (remove) — force it
      }
    });

    const onEdit = (ev) => {
      if (ev.target.id === 'light-source') {
        light.source = ev.target.value;
        light.used = 0;                 // a new source starts full
        renderLight(); return;
      }
      const row = ev.target.closest('.sense-row');
      if (!row) return;
      const m = manual[parseInt(row.dataset.idx, 10)];
      if (!m) return;
      if (ev.target.classList.contains('sense-kind')) {
        m.sense = ev.target.value;
        // Switching kind drops a value that no longer means anything. A flag
        // sense starts with NO range even though it may take one: a new row
        // is "darkvision 60", and switching it to true seeing must not invent
        // "true seeing 60 ft.".
        if (KIND_OF[m.sense] !== 'range') delete m.range_ft;
        if (KIND_OF[m.sense] !== 'mult') delete m.multiplier;
        render(false); return;   // structural (kind switch) — force it
      }
      if (ev.target.classList.contains('sense-val')) {
        const v = parseInt(ev.target.value, 10) || 0;
        if (KIND_OF[m.sense] === 'mult') m.multiplier = v;
        else if (v) m.range_ft = v;
        else delete m.range_ft;   // an emptied optional range is no range
        // Skip the manual rows: this fires per keystroke and the target IS a
        // manual row's input. The sense-kind branch above still does a full
        // render, correctly — switching kind changes which control the row
        // needs, and a <select> change does not leave a caret to preserve.
        render(true);
      }
    };
    host.addEventListener('input', onEdit);
    host.addEventListener('change', onEdit);
    render(false);   // structural (first paint) — force it
  }

  // ---- save / load --------------------------------------------------------

  function collectData() {
    return { _senses: { manual, light } };
  }

  function loadData(data) {
    const d = (data && data._senses) || {};
    manual = Array.isArray(d.manual) ? JSON.parse(JSON.stringify(d.manual)) : [];
    light = (d.light && typeof d.light === 'object')
      ? { source: d.light.source || '', used: parseInt(d.light.used, 10) || 0 }
      : { source: '', used: 0 };
    build();
    render(false);   // structural (load) — force it
  }

  return {
    build, render, resolved, illumination, minutesLeft,
    collectData, loadData,
    SENSE_KINDS, LIGHT_SOURCES,
  };
})();
