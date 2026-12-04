// buffs.js — the Buff Stack (report rmx5yyxyo-6e29; Ryan's rulings 2026-12-03).
//
// A section under Conditions on the Character tab. Each buff is a spell, power,
// invocation, mystery, maneuver, special ability or hand-made effect the
// character is under, with TYPED bonus rows that reach the sheet's own
// aggregators. It is one more SOURCE module, built on the worn-item DB-row
// pattern (equipment.js wornItemDbRows + its getters): every getter hands the
// rows to the DND35.categorize* helper the other sources already use, so a
// buff stacks against an item, a race or a condition by the 3.5 rules and not
// by a second implementation of them.
//
// THE ROWS are the DB's canonical `bonuses` shape: {bonus_type, target, amount,
// bonus_category, condition} plus target_scope, applies_to and scaling. An
// UNEDITED buff reads its entry's rows LIVE (by name + source + type, never an
// entry id: save-stability #7), so a DB correction reaches a saved character.
// The first player edit copies them into the buff, which is then stored whole
// (the soulmeld store's rule). Every edit changes ONE field of ONE row object
// in memory; the editor never rebuilds a row from the DOM, so a DB row keeps
// its scaling, scope and flags (soulmeld-effects.js's readBlock dropped them).
//
// The RULES (which printing, the DB's rows, scaling by caster level, whom a
// row lands on by `castBy`, which attacks and which skill row it reaches) are
// in buff-rules.js (`BuffRules`, loaded just before this file); this is the
// stack, its routing into the sheet, the card and the editor.
//
// SAME SPELL TWICE does not stack (PHB p.171-172, "two bless spells don't give
// twice the benefit of one bless"; "only the best one applies"). Required, not
// tidy: DND35.stackBonuses always sums dodge and untyped bonuses, so two
// Hastes would give +2 dodge. activeRows() keeps the STRONGEST active instance
// of each effect (see countedBuffs).
//
// Ability buffs raise save DCs but grant no bonus spells (PHB Eagle's
// Splendor: "do not gain any additional bonus spells for the increased
// Charisma, but the save DCs ... do increase") nor bonus power points (XPH
// animal affinity); app.js hands Spells.recalc a no-buff ability function for those.
//
// Not modelled (shown as notes): a size change (Enlarge Person, Righteous
// Might), Divine Power's base attack, Haste's extra attack, Magic Vestment's
// armor enhancement. Never reuses .magic-item-entry or .mi-* classes:
// equipment.js reads those document-wide (weight, saves, AC).
const Buffs = (function () {
  'use strict';

  const R = BuffRules;
  const { DB_TYPES, AUDIENCE, lower, toNum, cat, cond, findEntry, dbReady, foldScaling,
    scopeOf, rowReaches, selectRows, attackScope, rowApplies, skillKey } = R;
  const TYPES = ['spell', 'power', 'invocation', 'mystery', 'maneuver', 'special', 'custom'];
  const CAST_BY = [['self', 'Cast by me'], ['ally', 'Cast by an ally'], ['enemy', 'Cast by an enemy']];
  // Grouped like the magic-item sections, in this order.
  const KINDS = [
    ['ability', 'Ability scores'], ['ac', 'Armor Class'],
    ['natural_armor', 'Natural armor (enhancement to it)'], ['save', 'Saving throws'],
    ['skill', 'Skills'], ['ability_check', 'Ability checks'], ['attack', 'Attack rolls'],
    ['damage', 'Weapon damage'], ['initiative', 'Initiative'], ['grapple', 'Grapple'],
    ['speed', 'Speed'], ['energy_resistance', 'Energy resistance'],
    ['damage_reduction', 'Damage reduction'], ['immunity', 'Immunities'],
    ['other', 'Other (a note, not applied)'],
  ];
  const ROUTED = new Set(KINDS.map(k => k[0]).filter(k => k !== 'other'));
  // The DB's lowercase bonus_category vocabulary.
  const BONUS_TYPES = ['untyped', 'alchemical', 'armor', 'circumstance', 'competence',
    'deflection', 'dodge', 'enhancement', 'insight', 'luck', 'morale', 'natural', 'profane',
    'racial', 'resistance', 'sacred', 'shield', 'size', 'inherent'];
  const SCOPES = [['all', 'any attack'], ['melee', 'melee'], ['ranged', 'ranged'],
    ['natural', 'natural weapons'], ['bite', 'bite'], ['manufactured', 'manufactured weapons'],
    ['unarmed', 'unarmed strikes'], ['one_weapon', 'one weapon (below)']];
  const WHO = [['', 'its target'], ['self', 'the caster'], ['allies', 'the caster\'s allies'],
    ['self_and_allies', 'caster and allies'], ['enemies', 'the caster\'s enemies']];
  const ABILS = ['Str', 'Dex', 'Con', 'Int', 'Wis', 'Cha'];
  const SAVES = [['all', 'all saves'], ['fort', 'Fortitude'], ['ref', 'Reflex'], ['will', 'Will']];
  const MODES = ['land', 'fly', 'swim', 'burrow', 'climb'];
  const ENERGIES = ['acid', 'cold', 'electricity', 'fire', 'sonic'];
  const RIDER_PREFIX = 'buff:';
  // What the sheet does not model, said on the buff (Ryan's ruling: notes).
  // Size by hand moves the size modifiers (AC, attack, grapple) only: the
  // sheet never changes an ability score with size, so those are rows (PHB).
  const SIZE_BY_HAND = 'set Size by hand for its AC, attack and grapple modifiers; Size does not change ability scores, so add ';
  const NOT_MODELLED = {
    'enlarge person': `Size goes up one category: ${SIZE_BY_HAND}Str +2 and Dex −2 (size) rows here.`,
    'enlarge person, mass': `Size goes up one category: ${SIZE_BY_HAND}Str +2 and Dex −2 (size) rows here.`,
    'reduce person': `Size goes down one category: ${SIZE_BY_HAND}Dex +2 and Str −2 (size) rows here.`,
    'reduce person, mass': `Size goes down one category: ${SIZE_BY_HAND}Dex +2 and Str −2 (size) rows here.`,
    'righteous might': `Size goes up one category: ${SIZE_BY_HAND}Str +4 and Con +2 (size), natural armor +2 (enhancement) and its DR as rows here.`,
    'divine power': 'Base attack becomes your character level: not modelled (adjust BAB by hand).',
    'haste': 'One extra attack at your full bonus on a full attack: add it by hand.',
    'magic vestment': 'Enhancement to armor or shield: raise the armor/shield bonus by hand.',
  };

  let buffs = [];            // the stack, in the player's order
  let lastRiderSig = null;   // DefenseRiders push guard (see syncDefenseRiders)
  const optionsCache = new Map();

  // ---- small helpers -------------------------------------------------------
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const signed = (n) => (n < 0 ? '−' + Math.abs(n) : '+' + n);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const byId = (id) => (typeof document !== 'undefined' && document.getElementById)
    ? document.getElementById(id) : null;
  function opts(list, cur) {
    return list.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(l)}</option>`).join('');
  }
  function recalc() {
    try { if (typeof window !== 'undefined' && typeof window.recalcAll === 'function') window.recalcAll(); }
    catch (e) { /* never break an edit */ }
  }
  function charLevel() {
    const v = toNum((byId('char-level') || {}).value);
    return v && v > 0 ? v : null;
  }

  // A special ability prefills nothing: its owner (class, race, template,
  // creature) already routes that ability's DB rows, so a copy would count twice.
  function dbRows(b) {
    if (b.type === 'special' || b.type === 'custom') return [];
    const e = findEntry(b.name, b.type, b.source);
    return e ? e.rows : [];
  }
  function rowsOf(b) { return Array.isArray(b.rows) ? b.rows : dbRows(b); }

  // One buff's rows as they land on this character: resolved to flat amounts,
  // scope and scaling gone (so DND35.flatBonusRowOk takes them), tagged with
  // the buff. `unresolved` / `skipped` feed the card's readout.
  function resolveBuff(b) {
    const out = { applied: [], unresolved: [], skipped: 0, needsCL: false };
    const all = rowsOf(b).filter(r => r && typeof r === 'object');
    const named = all.some(r => AUDIENCE.has(scopeOf(r)));
    for (const r of all) {
      if (!r.bonus_type) { out.unresolved.push({ row: r, why: 'it is not in the canonical row shape' }); continue; }
      if (!rowReaches(r, b.castBy, named)) { out.skipped++; continue; }
      let flat = null;
      if (r.bonus_type === 'immunity') {
        flat = Object.assign({}, r);       // a name, never an amount
      } else if (r.scaling && r.scaling.kind === 'ability') {
        flat = (b.castBy === 'self' && typeof DND35 !== 'undefined' && DND35.resolveAbilityLinkedBonus)
          ? DND35.resolveAbilityLinkedBonus(r) : null;
        if (!flat) { out.unresolved.push({ row: r, why: 'it follows the caster\'s ability score' }); continue; }
      } else {
        const f = foldScaling(r, b.cl);
        if (f.unresolved) { out.unresolved.push({ row: r, why: f.unresolved }); continue; }
        if (f.needsCL && r.scaling) out.needsCL = true;
        flat = Object.assign({}, r, { amount: f.amount });
      }
      delete flat.scaling;
      delete flat.target_scope;
      flat.source = b.name;
      flat.origin = 'buff';
      if (b.weaponTarget) flat.weaponTarget = b.weaponTarget;
      out.applied.push(flat);
    }
    return out;
  }

  // The strongest active instance of each EFFECT (PHB p.171-172). A friend's
  // casting and an enemy's are different effects (an ally's prayer is a +1 luck
  // bonus, an enemy's a −1 luck penalty, and both apply), so the key carries the
  // direction. Strongest = its unconditional applied effects, then its
  // conditional and unapplied ones, then the higher caster level: a casting whose
  // rows are all notes never shadows one that adds to a total.
  const effectKey = (b) => `${lower(b.name)}|${b.castBy === 'enemy' ? 'enemy' : 'friend'}`;
  function strength(b) {
    const s = [0, 0, toNum(b.cl) || 0];
    for (const r of resolveBuff(b).applied) {
      s[!cond(r) && ROUTED.has(r.bonus_type) ? 0 : 1] += Math.abs(toNum(r.amount) || 0);
    }
    return s;
  }
  const beats = (a, c) => { for (let i = 0; i < 3; i++) if (a[i] !== c[i]) return a[i] > c[i]; return false; };
  function countedBuffs() {
    const best = new Map();
    for (const b of buffs) {
      if (!b.active) continue;
      const k = effectKey(b);
      const cur = best.get(k);
      if (!cur || beats(strength(b), strength(cur))) best.set(k, b);
    }
    return buffs.filter(b => b.active && best.get(effectKey(b)) === b);
  }
  function activeRows() {
    const out = [];
    for (const b of countedBuffs()) out.push(...resolveBuff(b).applied);
    return out;
  }

  // ---- the sheet's aggregators (one getter each) ---------------------------
  function categorize(fn, empty) {
    return (typeof DND35 !== 'undefined' && DND35[fn]) ? DND35[fn](activeRows()) : empty;
  }
  function getActiveSaveBonuses() {
    return categorize('categorizeSaveBonuses', { direct: { fort: [], ref: [], will: [] }, situational: [] });
  }
  function getActiveInitiativeBonuses() {
    return categorize('categorizeInitiativeBonuses', { direct: [], situational: [] });
  }
  function getActiveAbilityCheckBonuses() {
    return categorize('categorizeAbilityCheckBonuses', { direct: [], situational: [] });
  }
  function getActiveGrappleBonuses() {
    return categorize('categorizeGrappleBonuses', { direct: [], situational: [] });
  }
  // AC: the shared categorizer for every type but natural armor, which it
  // skips by design (#ac-natural is a race's). A natural armor BONUS overlaps
  // the field (best applies); an ENHANCEMENT to natural armor (Barkskin) is its
  // own best-of bucket that adds on top, never against touch.
  function getActiveACBonuses() {
    const rows = activeRows();
    const c = (typeof DND35 !== 'undefined' && DND35.categorizeACBonuses)
      ? DND35.categorizeACBonuses(rows) : { items: [], situational: [] };
    const items = (c.items || []).map(i => Object.assign({ source: 'buff' }, i));
    const situational = (c.situational || []).slice();
    for (const r of rows) {
      const natural = r.bonus_type === 'natural_armor'
        || (r.bonus_type === 'ac' && (cat(r) === 'natural' || cat(r) === 'natural_armor'));
      const amt = toNum(r.amount);
      if (!natural || !amt) continue;
      const enh = r.bonus_type === 'natural_armor' && cat(r) === 'enhancement';
      const type = enh ? 'Natural Armor Enhancement' : 'Natural Armor';
      if (cond(r)) { situational.push({ type, ac: amt, condition: cond(r), category: cat(r), source: r.source }); continue; }
      items.push({ type, ac: amt, touch: false, flatfooted: true, stacks: false, source: r.source });
    }
    return { items, situational };
  }
  // Speed rows in the raw shape app.js hands DND35.categorizeSpeedBonuses.
  function getActiveSpeedBonuses() {
    return activeRows().filter(r => r.bonus_type === 'speed' && toNum(r.amount))
      .map(r => ({ bonus_type: 'speed', mode: lower(r.mode || r.target) || 'land',
        amount: toNum(r.amount), bonus_category: cat(r), condition: cond(r) || null, source: r.source }));
  }
  // Typed ability rows for app.js's per-ability stack. Conditional ones are a
  // note on the card, never a score.
  function getActiveAbilityRows() {
    const out = [];
    for (const r of activeRows()) {
      if (r.bonus_type !== 'ability' || cond(r)) continue;
      const amt = toNum(r.amount);
      if (!amt) continue;
      const t = lower(r.target);
      const codes = t === 'all' ? ABILS : [t.slice(0, 3)];
      for (const c of codes) {
        const code = c.toUpperCase();
        if (!ABILS.some(a => a.toUpperCase() === code)) continue;
        out.push({ ability: code, amount: amt, bonus_category: cat(r), source: r.source, origin: 'buff' });
      }
    }
    return out;
  }
  // Skills: a TYPED list (not DND35.categorizeSkillBonuses, which is untyped
  // and first-wins). skills.js stacks it per row with the conditions' rows.
  function getActiveSkillBonuses() {
    const out = { direct: [], situational: [] };
    for (const r of activeRows()) {
      if (r.bonus_type !== 'skill') continue;
      const amt = toNum(r.amount);
      const k = skillKey(r.target);
      if (!amt || k.unknown) continue;
      const skill = k.skill, why = [cond(r), k.cond].filter(Boolean).join('; ');
      if (why) {
        out.situational.push({ skill, amount: amt, condition: why, category: cat(r), source: r.source });
      } else {
        out.direct.push({ skill, amount: amt, bonus_category: cat(r), source: r.source, origin: 'buff' });
      }
    }
    return out;
  }
  // Attack and damage, for app.js's attackTyped / damageTyped (stacked with the
  // conditions in ONE pass per row). Enhancement rows go apart: they join the
  // row's Enh term, the highest of the weapon's own, a soulmeld's and these. A
  // row whose scope is still prose in `target` (pre-canon) is a note, not a
  // number on every weapon.
  function getActiveAttackDamage() {
    const out = { attack: [], damage: [], attackEnh: [], damageEnh: [], situational: [] };
    for (const r of activeRows()) {
      if (r.bonus_type !== 'attack' && r.bonus_type !== 'damage') continue;
      const amt = toNum(r.amount);
      if (!amt) continue;
      const scope = attackScope(r);
      if (scope == null || cond(r)) {
        out.situational.push(Object.assign({}, r, { amount: amt,
          condition: [cond(r), scope == null ? r.target : ''].filter(Boolean).join('; ') }));
        continue;
      }
      const row = { amount: amt, bonus_category: cat(r), source: r.source, origin: 'buff' };
      if (scope !== 'all') row.appliesTo = scope;
      if (r.weaponTarget) row.weaponTarget = r.weaponTarget;
      const enh = row.bonus_category === 'enhancement' && amt > 0;
      if (r.bonus_type === 'attack') (enh ? out.attackEnh : out.attack).push(row);
      else (enh ? out.damageEnh : out.damage).push(row);
    }
    return out;
  }

  // ---- energy resistance / DR / immunities: DefenseRiders rows, keyed buff:<name>
  function getDefenseRiderSpec() {
    const bySource = new Map();
    for (const r of activeRows()) {
      const isER = r.bonus_type === 'energy_resistance', isDR = r.bonus_type === 'damage_reduction';
      const isImm = r.bonus_type === 'immunity';
      const amt = toNum(r.amount);
      if ((!isER && !isDR && !isImm) || cond(r) || (isImm ? !String(r.target || '').trim() : !amt)) continue;
      const key = RIDER_PREFIX + r.source;
      if (!bySource.has(key)) bySource.set(key, { resistances: [], damage_reduction: [], immunities: [] });
      const spec = bySource.get(key);
      if (isImm) spec.immunities.push(String(r.target).trim());
      else if (isER) { if (r.target) spec.resistances.push({ damage_type: lower(r.target), amount: amt }); }
      else spec.damage_reduction.push({ amount: amt, bypass: String(r.target || '').trim(), stacks: false });
    }
    return Array.from(bySource, ([key, spec]) => ({ key, spec }));
  }
  // NOT called from recalc: applyFromSource ends in its own recalcAll. Pushed
  // after a buff changes, on load and once the DB arrives; the signature guard
  // makes a no-change pass free. Stale buff: keys (a removed buff, the last
  // character's) are swept by prefix.
  function syncDefenseRiders() {
    if (typeof DefenseRiders === 'undefined' || !DefenseRiders.applyFromSource) return;
    const sources = getDefenseRiderSpec();
    const sig = JSON.stringify(sources);
    if (sig === lastRiderSig) return;
    lastRiderSig = sig;
    const live = new Set(sources.map(s => s.key));
    if (DefenseRiders.sourceKeys) {
      for (const k of DefenseRiders.sourceKeys()) {
        if (String(k).indexOf(RIDER_PREFIX) === 0 && !live.has(k)) DefenseRiders.applyFromSource(k, null);
      }
    }
    for (const { key, spec } of sources) DefenseRiders.applyFromSource(key, spec);
  }
  let riderTimer = null;
  function scheduleRiders() {
    if (typeof setTimeout !== 'function') return;
    clearTimeout(riderTimer);
    riderTimer = setTimeout(() => { riderTimer = null; syncDefenseRiders(); }, 0);
  }
  function changed(structural) {
    if (structural) render(); else refreshCards();
    scheduleRiders();
    recalc();
  }

  // ---- adding, sending, resting -------------------------------------------
  function normalize(d) {
    d = d || {};
    const b = {
      name: String(d.name || '').trim() || 'Buff',
      source: String(d.source || ''),
      type: TYPES.includes(d.type) ? d.type : 'custom',
      castBy: CAST_BY.some(c => c[0] === d.castBy) ? d.castBy : 'self',
      cl: toNum(d.cl),
      active: d.active !== false,
      rows: Array.isArray(d.rows) ? d.rows.filter(r => r && typeof r === 'object').map(clone) : null,
      notes: String(d.notes || ''),
    };
    if (d.ref && typeof d.ref === 'object') b.ref = clone(d.ref);
    if (d.weaponTarget) b.weaponTarget = String(d.weaponTarget);
    if (b.type === 'special' || b.type === 'custom') b.rows = b.rows || [];
    return b;
  }
  // Add a buff (send button, picker, tests). The same name, type and caster
  // already in the stack is switched on instead of added twice.
  function add(spec) {
    const b = normalize(spec);
    if (DB_TYPES.has(b.type)) {
      const e = findEntry(b.name, b.type, b.source);
      if (e) { b.name = e.name; b.source = e.source; }
    }
    const same = buffs.find(x => lower(x.name) === lower(b.name) && x.type === b.type && x.castBy === b.castBy);
    if (same) {
      same.active = true;
      if (b.cl != null) same.cl = b.cl;
      changed(true);
      return same;
    }
    // Nothing to apply yet: open the editor, so the player sees where the
    // effects go (most core spells carry no DB rows today).
    if (!rowsOf(b).length) b._open = true;
    buffs.push(b);
    changed(true);
    return b;
  }
  function remove(b) {
    buffs = buffs.filter(x => x !== b);
    changed(true);
  }
  // 🛌 Rest: every buff ends by morning. Unticked, not deleted, so authored
  // rows are there for the next casting.
  function rest() {
    if (!buffs.some(b => b.active)) return;
    buffs.forEach(b => { b.active = false; });
    changed(true);
  }
  function sendButtonHtml(kind) {
    return `<button type="button" class="btn-feat-info buff-send" data-buff-send="${esc(kind)}" ` +
      'title="Send to the Buff Stack (Character tab, under Conditions). It is listed there, switched on; no slot or use is spent.">buff</button>';
  }
  function firstLine(s) { return String(s || '').split(/\r?\n/)[0].trim(); }
  function clForSend(btn) {
    const sla = btn.closest('.sla-entry');
    if (sla) return toNum((sla.querySelector('.sla-cl') || {}).value) || charLevel();
    const panel = btn.closest('[data-caster-type]');
    if (!panel) return null;
    const own = panel.querySelector('.invo-caster-level, .sh-caster-level');
    if (own) return toNum(own.value) || null;
    if (typeof Spells !== 'undefined' && Spells.effectiveCasterLevel) return Spells.effectiveCasterLevel(panel) || null;
    return null;
  }
  function specFromSend(btn) {
    const kind = btn.dataset.buffSend;
    const q = (root, sel) => (root && root.querySelector(sel)) || null;
    let name = '', type = kind, ref = null;
    if (kind === 'spell') {
      const prep = btn.closest('.sc-prepared-row');
      // A prepared row's display name carries its metamagic; the spell is the base.
      name = prep ? (prep.dataset.base || (q(prep, '.sc-prep-name') || {}).value)
        : (q(btn.closest('.sc-known-row'), '.sc-known-name') || {}).value;
    } else if (kind === 'power') {
      name = (q(btn.closest('.psi-known-row'), '.psi-known-name') || {}).value;
    } else if (kind === 'invocation') {
      name = (q(btn.closest('.invo-known-row'), '.invo-known-name') || {}).value;
    } else if (kind === 'sla' || kind === 'psilike') {
      name = (q(btn.closest('.sla-entry'), '.sla-name') || {}).value;
      type = kind === 'psilike' ? 'power' : 'spell';
    } else if (kind === 'mystery') {
      name = firstLine((q(btn.closest('.sh-mystery'), '.sh-myst-name') || {}).value);
    } else if (kind === 'special') {
      const ta = q(btn.closest('.feat-row'), '.special-ability-entry');
      name = firstLine(ta && ta.value);
      try { ref = ta && ta.dataset.ref ? JSON.parse(ta.dataset.ref) : null; } catch (e) { ref = null; }
    }
    name = String(name || '').trim();
    if (!name) return null;
    return { name, type, castBy: 'self', cl: type === 'special' ? null : clForSend(btn),
      source: (ref && ref.source) || '', ref, active: true };
  }
  function onSendClick(e) {
    const btn = e.target && e.target.closest && e.target.closest('[data-buff-send]');
    if (!btn) return;
    const spec = specFromSend(btn);
    const note = (m, err) => { if (typeof window !== 'undefined' && window.App && App.showNotification) App.showNotification(m, err); };
    if (!spec) { note('Name it first: there is nothing to send to the Buff Stack.', true); return; }
    const b = add(spec);
    note(`${b.name} is in the Buff Stack (Character tab), switched on.`);
  }

  // ---- the card readout and the ⓘ ------------------------------------------
  // The defensive kinds in their own words ("DR 10/magic"), the rest through
  // the lookup's wording.
  function defWords(r) {
    const a = toNum(r.amount), n = a == null ? '?' : a;
    const w = { energy_resistance: () => `resistance to ${r.target || 'energy'} ${n}`,
      damage_reduction: () => `DR ${n}/${r.target || '—'}`, immunity: () => `immunity to ${r.target || '?'}`,
      fast_healing: () => `fast healing ${n}` }[r.bonus_type];
    return w ? w() + (cond(r) ? ` (${cond(r)})` : '') : null;
  }
  function words(rows) {
    if (!rows.length) return [];
    const def = rows.map(defWords).filter(Boolean);
    // The scope an attack or damage row is limited to reads as its target.
    rows = rows.filter(r => !defWords(r)).map((r) => {
      const scope = (r.bonus_type === 'attack' || r.bonus_type === 'damage') ? attackScope(r) : null;
      if (scope && scope !== 'all') {
        return Object.assign({}, r, { target: scope === 'one_weapon' ? (r.weaponTarget || 'one weapon, not picked') : scope });
      }
      return r.bonus_type === 'speed' ? Object.assign({}, r, { target: `${r.mode || r.target || 'land'} speed` }) : r;
    });
    if (typeof Lookup !== 'undefined' && Lookup.formatBonuses) {
      try { return Lookup.formatBonuses(rows).concat(def); } catch (e) { /* fall through */ }
    }
    return rows.map(r => `${signed(toNum(r.amount) || 0)} ${cat(r) === 'untyped' ? '' : cat(r) + ' '}${r.bonus_type}${r.target ? ' ' + r.target : ''}`).concat(def);
  }
  function summaryHtml(b) {
    const r = resolveBuff(b);
    const counted = countedBuffs().includes(b);
    const lines = [];
    // A skill row naming no skill on this sheet lands nowhere: said, not listed as applied.
    const noSkill = (x) => x.bonus_type === 'skill' && skillKey(x.target).unknown;
    const shown = r.applied.filter(x => ROUTED.has(x.bonus_type) && !noSkill(x));
    if (shown.length) lines.push(`<span class="buff-effects">${esc(words(shown).join('; '))}</span>`);
    else if (!r.unresolved.length && !r.applied.length) lines.push('<span class="buff-hint">No effects yet: open ✎ effects and add its bonuses.</span>');
    const unrouted = r.applied.filter(x => !ROUTED.has(x.bonus_type));
    if (unrouted.length) lines.push(`<span class="buff-hint">Not applied by the sheet: ${esc(words(unrouted).join('; '))}</span>`);
    const lost = r.applied.filter(noSkill);
    if (lost.length) lines.push(`<span class="buff-hint">Not applied (names no skill on this sheet): ${esc(words(lost).join('; '))}</span>`);
    if (r.unresolved.length) {
      lines.push(`<span class="buff-hint">${r.unresolved.length} row${r.unresolved.length === 1 ? '' : 's'} not applied: ` +
        esc(r.unresolved.map(u => `${u.row.bonus_type || 'a row'} (${u.why})`).join('; ')) + '</span>');
    }
    if (r.needsCL) lines.push('<span class="buff-hint">No caster level: its scaling bonuses are at their minimum.</span>');
    if (r.skipped) lines.push(`<span class="buff-hint">${r.skipped} row${r.skipped === 1 ? '' : 's'} for someone else (who cast it decides).</span>`);
    if (b.active && !counted) lines.push('<span class="buff-hint">A stronger casting of the same spell is on: this one adds nothing (PHB p.171).</span>');
    const nm = NOT_MODELLED[lower(b.name)];
    if (nm) lines.push(`<span class="buff-hint">${esc(nm)}</span>`);
    return lines.join('');
  }
  function rulesHtml(b) {
    let html = '';
    if (b.type === 'special') {
      html = (typeof Feats !== 'undefined' && Feats.renderAbilityRules)
        ? (Feats.renderAbilityRules(b.name, b.ref || null) || {}).html || '' : '';
    } else if (DB_TYPES.has(b.type)) {
      const e = findEntry(b.name, b.type, b.source);
      if (e && typeof Lookup !== 'undefined' && Lookup.renderEntryRules) html = Lookup.renderEntryRules(e.id, e.type) || '';
      else if (!e) html = `<i>${dbReady() ? 'Not found in the database.' : 'Database not loaded.'}</i>`;
    } else {
      html = '<i>A buff you made: its rules are the effects below and your notes.</i>';
    }
    const rows = resolveBuff(b).applied;
    if (rows.length) html += `<div class="buff-rules-effects"><b>On the sheet:</b> ${esc(words(rows).join('; '))}</div>`;
    if (b.notes) html += `<div class="buff-rules-notes"><b>Notes:</b> ${esc(b.notes)}</div>`;
    return html || '<i>No rules text.</i>';
  }

  // ---- the editor ------------------------------------------------------------
  function targetHtml(r) {
    const t = r.target == null ? '' : String(r.target);
    // A stored value the list lacks ("Fortitude") is shown as itself, never
    // silently swapped for the first option; a missing one shows as unpicked
    // (such a row reaches nothing, and the select must not claim otherwise).
    const sel = (list, cur) => {
      const hit = list.find(([v]) => lower(v) === lower(cur));
      const full = !cur ? [['', '(pick)']].concat(list) : (hit ? list : list.concat([[cur, cur]]));
      return `<select class="buff-row-target">${opts(full, hit ? hit[0] : (cur || ''))}</select>`;
    };
    const abil = ABILS.find(a => lower(a) === lower(t).slice(0, 3));
    switch (r.bonus_type) {
      case 'ability': return sel(ABILS.map(a => [a, a.toUpperCase()]).concat([['all', 'all']]), abil || t);
      case 'ability_check': return sel([['all', 'all']].concat(ABILS.map(a => [a, a.toUpperCase()])), abil || t);
      case 'save': return sel(SAVES, t || 'all');
      case 'speed': return `<select class="buff-row-mode">${opts(MODES.map(m => [m, m]), lower(r.mode || r.target) || 'land')}</select>`;
      case 'energy_resistance': return sel(ENERGIES.map(x => [x, x]), t);
      case 'skill': return `<input type="text" class="buff-row-target" list="buff-skill-options" value="${esc(t)}" placeholder="skill, or all">`;
      case 'damage_reduction': return `<input type="text" class="buff-row-target" value="${esc(t)}" placeholder="bypass: adamantine… (blank = —)" title="What overcomes it. Blank is DR X/—, which nothing bypasses.">`;
      case 'immunity': return `<input type="text" class="buff-row-target buff-row-wide" value="${esc(t)}" placeholder="immune to: poison, fear…">`;
      case 'other': return `<input type="text" class="buff-row-target buff-row-wide" value="${esc(t)}" placeholder="what it does">`;
      default: return '';
    }
  }
  function scaleNote(r, b) {
    if (!r.scaling) return '';
    const f = r.scaling.kind === 'ability' ? null : foldScaling(r, b.cl);
    const sc = r.scaling;
    let how = sc.kind === 'per_level'
      ? `${signed(toNum(sc.step ?? sc.per_level ?? sc.amount) ?? 1)} per ${toNum(sc.per) || 1} CL` +
        (toNum(sc.offset ?? sc.onset_level) ? ` above ${toNum(sc.offset ?? sc.onset_level)}` : '') +
        (toNum(sc.max ?? sc.cap) != null ? `, max ${signed(toNum(sc.max ?? sc.cap))}` : '')
      : sc.kind === 'table' ? 'by caster level (table)' : `${sc.kind || 'scaling'}`;
    if (f && !f.unresolved) how += ` → ${signed(f.amount)}`;
    return `<span class="buff-row-scale" title="The amount box is the starting value; caster level adds the rest.">(${esc(how)})</span>`;
  }
  function rowHtml(r, j, b, reaches) {
    const attackish = r.bonus_type === 'attack' || r.bonus_type === 'damage';
    const kindKnown = KINDS.some(k => k[0] === r.bonus_type);
    return `<div class="buff-row${reaches ? '' : ' buff-row-other'}" data-row-idx="${j}"` +
      (reaches ? '' : ' title="Not for this character with the current caster: see Who."') + '>' +
      (kindKnown ? '' : `<span class="buff-row-kind">${esc(r.bonus_type || '?')}</span>`) +
      targetHtml(r) +
      (r.bonus_type === 'immunity' ? '' : // an immunity has no amount and no bonus type
        `<input type="number" class="buff-row-amount" value="${esc(r.amount == null ? '' : r.amount)}" placeholder="±N" title="Negative for a penalty.">` +
        `<select class="buff-row-type" title="Bonus type: two of one type do not stack; untyped, dodge and circumstance do.">${opts(BONUS_TYPES.map(t => [t, t]).concat(BONUS_TYPES.includes(cat(r)) ? [] : [[cat(r), cat(r)]]), cat(r))}</select>`) +
      (attackish ? `<select class="buff-row-scope" title="Which attacks it reaches.">${opts(SCOPES, attackScope(r) || 'all')}</select>` : '') +
      `<select class="buff-row-who" title="Who the row is for. With the caster set above, this decides whether it reaches you.">${opts(WHO.concat(WHO.some(w => w[0] === scopeOf(r)) ? [] : [[scopeOf(r), scopeOf(r)]]), scopeOf(r))}</select>` +
      `<input type="text" class="buff-row-cond" value="${esc(cond(r))}" placeholder="always" title="When it applies. A row with a condition is listed as a note, never added to a total.">` +
      scaleNote(r, b) +
      '<button type="button" class="btn-remove buff-row-remove" title="Remove this effect">&times;</button></div>';
  }
  function attackNames() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return [];
    return Array.from(document.querySelectorAll('#attacks-container .atk-name'))
      .map(i => String(i.value || '').trim()).filter(Boolean);
  }
  function editorHtml(b) {
    const rows = rowsOf(b);
    const named = rows.some(r => AUDIENCE.has(scopeOf(r)));
    const groups = [];
    for (const [kind, label] of KINDS.concat([['__unknown', 'Other rows from the book']])) {
      const idx = rows.map((r, j) => j).filter(j => {
        const bt = rows[j].bonus_type;
        return kind === '__unknown' ? !KINDS.some(k => k[0] === bt) : bt === kind;
      });
      if (!idx.length) continue;
      groups.push(`<div class="buff-group"><div class="buff-group-head">${esc(label)}</div>` +
        idx.map(j => rowHtml(rows[j], j, b, !!rows[j].bonus_type && rowReaches(rows[j], b.castBy, named))).join('') + '</div>');
    }
    const oneWeapon = rows.some(r => (r.bonus_type === 'attack' || r.bonus_type === 'damage') && attackScope(r) === 'one_weapon');
    const names = attackNames();
    const weapon = oneWeapon
      ? `<label class="buff-weapon-wrap">Weapon <select class="buff-weapon"><option value="">(pick an attack)</option>` +
        opts(names.concat(b.weaponTarget && !names.includes(b.weaponTarget) ? [b.weaponTarget] : []).map(n => [n, n]), b.weaponTarget || '') +
        '</select></label>' : '';
    const reset = Array.isArray(b.rows) && dbRows(Object.assign({}, b, { rows: null })).length
      ? '<button type="button" class="btn-small buff-reset-db" title="Drop your edits and read the book\'s rows again.">Use the book\'s rows</button>' : '';
    return '<div class="buff-editor">' + (groups.join('') || '<div class="buff-hint">No effects. Add one below: its kind, amount and bonus type.</div>') +
      `<div class="buff-editor-add"><select class="buff-new-kind">${opts(KINDS, 'ability')}</select>` +
      `<button type="button" class="btn-add buff-row-add">+ effect</button>${reset}</div>` + weapon +
      `<textarea class="buff-notes" rows="1" placeholder="Notes: duration, what the sheet does not model (a size change, an extra attack)…">${esc(b.notes)}</textarea></div>`;
  }
  function cardHtml(b, i, counted) {
    const nameEl = b.type === 'custom'
      ? `<input type="text" class="buff-name-input" value="${esc(b.name)}" placeholder="Buff name">`
      : `<span class="buff-name">${esc(b.name)}</span>`;
    const src = b.source ? `<span class="buff-src" title="${esc(b.source)}">${esc(b.type === 'special' ? 'ability' : b.type)}</span>`
      : `<span class="buff-src">${esc(b.type)}</span>`;
    return `<div class="buff-card${b.active ? '' : ' buff-off'}${b.active && !counted ? ' buff-shadowed' : ''}" data-buff-idx="${i}">` +
      '<div class="buff-head">' +
      `<input type="checkbox" class="buff-active"${b.active ? ' checked' : ''} title="On: its effects reach the sheet.">` +
      nameEl + src +
      `<select class="buff-castby" title="Who cast it decides which of its rows land on you (an enemy's casting brings its penalties).">${opts(CAST_BY, b.castBy)}</select>` +
      `<label class="buff-cl-wrap" title="Caster level: scales the bonuses that grow with it.">CL <input type="number" class="buff-cl" min="0" value="${esc(b.cl == null ? '' : b.cl)}"></label>` +
      `<button type="button" class="btn-feat-info buff-info${b._info ? ' active' : ''}" title="What it does" aria-expanded="${b._info ? 'true' : 'false'}">ⓘ</button>` +
      `<button type="button" class="btn-small buff-edit${b._open ? ' active' : ''}" title="Its effects, by kind and bonus type">✎ effects</button>` +
      '<button type="button" class="btn-remove buff-remove" title="Remove from the stack">X</button></div>' +
      `<div class="buff-summary">${summaryHtml(b)}</div>` +
      (b._info ? `<div class="feat-rules buff-rules">${rulesHtml(b)}</div>` : '') +
      (b._open ? editorHtml(b) : '') + '</div>';
  }

  // ---- rendering ---------------------------------------------------------------
  function host() { return byId('buff-stack-container'); }
  function render() {
    const h = host();
    if (!h) return;
    const list = h.querySelector('.buff-list');
    if (!list) return;
    const counted = countedBuffs();
    list.innerHTML = buffs.map((b, i) => cardHtml(b, i, counted.includes(b))).join('');
    const empty = h.querySelector('.buff-empty');
    if (empty) empty.style.display = buffs.length ? 'none' : '';
  }
  // Summaries only, so an edit keeps the focus in the field being typed in.
  function refreshCards() {
    const h = host();
    if (!h) return;
    const counted = countedBuffs();
    h.querySelectorAll('.buff-card').forEach((card) => {
      const b = buffs[+card.dataset.buffIdx];
      if (!b) return;
      card.classList.toggle('buff-off', !b.active);
      card.classList.toggle('buff-shadowed', b.active && !counted.includes(b));
      const s = card.querySelector('.buff-summary');
      if (s) s.innerHTML = summaryHtml(b);
      card.querySelectorAll('.buff-row').forEach((rowEl) => {
        const r = rowsOf(b)[+rowEl.dataset.rowIdx];
        const sc = rowEl.querySelector('.buff-row-scale');
        if (r && sc) sc.outerHTML = scaleNote(r, b);
      });
    });
  }
  function build() {
    const h = host();
    if (!h) return;
    h.innerHTML =
      '<div class="buff-add-bar">' +
      `<select class="buff-add-kind" title="What to look up">${opts([['spell', 'Spell'], ['power', 'Power'], ['invocation', 'Invocation'], ['mystery', 'Mystery'], ['maneuver', 'Maneuver']], 'spell')}</select>` +
      '<input type="text" class="buff-add-name" list="buff-add-options" placeholder="An ally\'s bless, a potion of haste…" autocomplete="off">' +
      `<select class="buff-add-castby">${opts(CAST_BY, 'ally')}</select>` +
      '<input type="number" class="buff-add-cl" min="0" placeholder="CL" title="Caster level">' +
      '<button type="button" class="btn-add buff-add-btn">+ Add</button>' +
      '<button type="button" class="btn-add buff-add-custom" title="A buff the database does not have: you add its effects.">+ Custom</button>' +
      '<datalist id="buff-add-options"></datalist><datalist id="buff-skill-options"></datalist></div>' +
      '<div class="buff-empty">Spells and abilities you are under, typed so they stack by the rules (two enhancement bonuses do not). ' +
      'Send one from a Spells, Psionics, Invocations, Mysteries, Spell-Like or Special Abilities row (its <b>buff</b> button), or add one here.</div>' +
      '<div class="buff-list"></div>';
    const skills = h.querySelector('#buff-skill-options');
    if (skills && typeof DND35 !== 'undefined' && Array.isArray(DND35.skills)) {
      skills.innerHTML = ['all'].concat(DND35.skills.map(s => s.name)).map(n => `<option value="${esc(n)}">`).join('');
    }
    h.addEventListener('click', onClick);
    h.addEventListener('input', onInput);
    h.addEventListener('change', onChange);
    const name = h.querySelector('.buff-add-name');
    if (name) name.addEventListener('focus', fillAddOptions);
    const kind = h.querySelector('.buff-add-kind');
    if (kind) kind.addEventListener('change', fillAddOptions);
    render();
  }
  // Names for the add picker, book-filtered (BookFilter.allowsEntry).
  function fillAddOptions() {
    const h = host();
    const dl = h && h.querySelector('#buff-add-options');
    const kind = (h && h.querySelector('.buff-add-kind') || {}).value || 'spell';
    if (!dl || !dbReady()) return;
    if (dl.dataset.kind === kind) return;
    let names = optionsCache.get(kind);
    if (!names) {
      const seen = new Set();
      names = [];
      let rows = [];
      try { rows = DB.query('SELECT name, source, version FROM entry WHERE type = ? ORDER BY name', [kind]) || []; } catch (e) { rows = []; }
      for (const r of rows) {
        if (typeof BookFilter !== 'undefined' && BookFilter.allowsEntry
            && !BookFilter.allowsEntry({ source: r.source, version: r.version, name: r.name, type: kind })) continue;
        if (seen.has(r.name)) continue;
        seen.add(r.name);
        names.push(r.name);
      }
      optionsCache.set(kind, names);
    }
    dl.innerHTML = names.map(n => `<option value="${esc(n)}">`).join('');
    dl.dataset.kind = kind;
  }

  function cardOf(el) {
    const card = el.closest('.buff-card');
    return card ? { card, b: buffs[+card.dataset.buffIdx] } : { card: null, b: null };
  }
  // The first edit of a book buff copies its rows in; from then on it is the
  // player's, saved whole.
  function ownRows(b) {
    if (!Array.isArray(b.rows)) b.rows = clone(dbRows(b));
    return b.rows;
  }
  function onClick(e) {
    const t = e.target;
    const h = host();
    if (t.closest('.buff-add-btn')) {
      const name = String((h.querySelector('.buff-add-name') || {}).value || '').trim();
      if (!name) return;
      add({ name, type: h.querySelector('.buff-add-kind').value,
        castBy: h.querySelector('.buff-add-castby').value, cl: h.querySelector('.buff-add-cl').value });
      h.querySelector('.buff-add-name').value = '';
      return;
    }
    if (t.closest('.buff-add-custom')) {
      // A name of its own: two buffs of one name are one spell (they don't stack).
      let n = 1;
      const taken = new Set(buffs.map(x => lower(x.name)));
      while (taken.has(lower(n === 1 ? 'Custom buff' : `Custom buff ${n}`))) n++;
      add({ name: n === 1 ? 'Custom buff' : `Custom buff ${n}`, type: 'custom', rows: [] });
      return;
    }
    const { b } = cardOf(t);
    if (!b) return;
    if (t.closest('.buff-remove')) { remove(b); return; }
    if (t.closest('.buff-info')) { b._info = !b._info; render(); return; }
    if (t.closest('.buff-edit')) { b._open = !b._open; render(); return; }
    if (t.closest('.buff-reset-db')) { b.rows = null; changed(true); return; }
    if (t.closest('.buff-row-add')) {
      const kind = (t.closest('.buff-editor').querySelector('.buff-new-kind') || {}).value || 'ability';
      const row = { bonus_type: kind, target: null, amount: null, bonus_category: 'untyped', condition: null };
      if (kind === 'ability') { row.target = 'Str'; row.bonus_category = 'enhancement'; }
      if (kind === 'save' || kind === 'ability_check') row.target = 'all';
      if (kind === 'skill') row.target = 'all';
      if (kind === 'natural_armor') row.bonus_category = 'enhancement';
      if (kind === 'energy_resistance') row.target = 'fire';
      if (kind === 'speed') { row.mode = 'land'; row.bonus_category = 'enhancement'; }
      if (kind === 'attack' || kind === 'damage') row.applies_to = 'all';
      // In an entry that names its audiences, an unscoped row is the caster's
      // own; a new row is for whoever has it now, so it reaches this caster.
      if (rowsOf(b).some(r => AUDIENCE.has(scopeOf(r))) && b.castBy !== 'self') {
        row.target_scope = b.castBy === 'ally' ? 'allies' : 'enemies';
      }
      ownRows(b).push(row);
      changed(true);
      return;
    }
    if (t.closest('.buff-row-remove')) {
      const j = +t.closest('.buff-row').dataset.rowIdx;
      ownRows(b).splice(j, 1);
      changed(true);
    }
  }
  // One field of one row object; nothing else on the row is touched.
  function applyField(b, el) {
    const rowEl = el.closest('.buff-row');
    if (rowEl) {
      const r = ownRows(b)[+rowEl.dataset.rowIdx];
      if (!r) return false;
      const v = el.value;
      if (el.classList.contains('buff-row-amount')) r.amount = toNum(v);
      else if (el.classList.contains('buff-row-type')) r.bonus_category = v;
      else if (el.classList.contains('buff-row-scope')) r.applies_to = v;
      else if (el.classList.contains('buff-row-cond')) r.condition = v.trim() ? v : null;
      else if (el.classList.contains('buff-row-target')) r.target = v.trim() ? v.trim() : null;
      else if (el.classList.contains('buff-row-mode')) r.mode = v;
      else if (el.classList.contains('buff-row-who')) { if (v) r.target_scope = v; else delete r.target_scope; }
      else return false;
      return true;
    }
    if (el.classList.contains('buff-active')) b.active = el.checked;
    else if (el.classList.contains('buff-castby')) b.castBy = el.value;
    else if (el.classList.contains('buff-cl')) b.cl = toNum(el.value);
    else if (el.classList.contains('buff-notes')) b.notes = el.value;
    else if (el.classList.contains('buff-name-input')) b.name = el.value.trim() || 'Custom buff';
    else if (el.classList.contains('buff-weapon')) b.weaponTarget = el.value || undefined;
    else return false;
    return true;
  }
  // Typing: the state follows at once; app.js's listener recalcs (this section
  // is inside #tab-character).
  function onInput(e) {
    const { b } = cardOf(e.target);
    if (b && applyField(b, e.target)) { refreshCards(); scheduleRiders(); }
  }
  function onChange(e) {
    const el = e.target;
    const { b } = cardOf(el);
    if (!b) return;
    if (!applyField(b, el)) return;
    // These change which rows show or how the card reads.
    const structural = el.classList.contains('buff-castby') || el.classList.contains('buff-row-scope')
      || el.classList.contains('buff-row-who');
    changed(structural);
  }

  // ---- save / load / live bus ------------------------------------------------
  // Keyed by name + source + type (and a special ability's pin), never an entry
  // id. `rows` only when the player edited them.
  function collectData() {
    return { _buffs: buffs.map((b) => {
      const o = { name: b.name, source: b.source || '', type: b.type, castBy: b.castBy,
        cl: b.cl == null ? null : b.cl, active: !!b.active };
      if (b.notes) o.notes = b.notes;
      if (Array.isArray(b.rows)) o.rows = clone(b.rows);
      if (b.ref) o.ref = clone(b.ref);
      if (b.weaponTarget) o.weaponTarget = b.weaponTarget;
      return o;
    }) };
  }
  // State resets on every load and on New (save-stability #9): the stack, the
  // rider signature, and any buff: rows a previous character left behind.
  function loadData(data) {
    const saved = data && Array.isArray(data._buffs) ? data._buffs : [];
    buffs = saved.filter(d => d && typeof d === 'object').map(normalize);
    lastRiderSig = null;
    render();
    scheduleRiders();
  }
  function publish() {
    const counted = countedBuffs();
    return buffs.map(b => ({ name: b.name, source: b.source || null, type: b.type,
      cast_by: b.castBy, cl: b.cl == null ? null : b.cl, active: !!b.active,
      counted: counted.includes(b) }));
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('click', (e) => {
      // 🛌 Rest, after character.js's own handler (that one is on the button,
      // this one on the document), the StaffUse pattern.
      if (e.target && e.target.closest && e.target.closest('#btn-rest, #btn-rest-longterm')) rest();
      else onSendClick(e);
    });
    document.addEventListener('book-filter-changed', () => {
      optionsCache.clear();
      const dl = byId('buff-add-options');
      if (dl) delete dl.dataset.kind;
    });
    // database.js loads after this file: wait for the page, then for the DB.
    // Live rows arrive with it: redraw, push riders, recalc.
    const hookDb = () => {
      if (typeof DB !== 'undefined' && DB && DB.ready && typeof DB.ready.then === 'function') {
        DB.ready.then(() => { R.clearCache(); render(); scheduleRiders(); recalc(); }, () => {});
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hookDb);
    else hookDb();
  }

  return {
    build, render, add, remove, rest, sendButtonHtml,
    collectData, loadData, publish,
    getActiveSaveBonuses, getActiveACBonuses, getActiveInitiativeBonuses,
    getActiveSpeedBonuses, getActiveAbilityCheckBonuses, getActiveGrappleBonuses,
    getActiveAbilityRows, getActiveSkillBonuses, getActiveAttackDamage,
    rowApplies, syncDefenseRiders, getDefenseRiderSpec,
    // Pure pieces, for tests.
    foldScaling, selectRows, resolveBuff, activeRows, countedBuffs, findEntry, applyField,
    list: () => buffs.slice(),
    TYPES, KINDS, BONUS_TYPES, SCOPES,
  };
})();
