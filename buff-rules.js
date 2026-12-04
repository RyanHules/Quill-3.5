// buff-rules.js — the Buff Stack's rules, without the stack or its UI
// (global `BuffRules`; buffs.js is the stack). Pure functions plus the one DB
// read, so the tests drive them with no page: which printing a buff name is,
// its rows (the DB's canonical `bonuses` plus its defensive fields), how a row
// scales with caster level, whom a row lands on, which attacks it reaches, and
// which skill row it keys to. Split out of buffs.js (2026-12-04) to keep both
// files under the project's 1000-line rule.
//
// WHO GETS A ROW (`castBy`). target_scope says who a row is for, so the
// caster decides which rows land on this character:
//   self  (I cast it):        no scope, 'self', 'self_*'
//   ally  (an ally cast it):  'allies', 'self_and_allies' (and 'self_or_ally',
//                             'single_ally')
//   enemy (an enemy cast it): 'enemies' — the debuffs (72 of the DB's 75
//                             spell rows scoped 'enemies' are penalties)
// A row with NO scope is the spell's ordinary effect on its target, so it
// also reaches an ally- or enemy-cast buff WHEN the entry never names an
// audience: an ally's Bull's Strength is the same +4 as your own. When an
// entry does name one (Battletide: 'enemies' rows plus unscoped rows for the
// caster), the unscoped rows are the caster's own share and stay with 'self'.
const BuffRules = (function () {
  'use strict';

  const DB_TYPES = new Set(['spell', 'power', 'invocation', 'mystery', 'maneuver']);
  const AUDIENCE = new Set(['allies', 'enemies', 'self_and_allies', 'self_or_ally', 'single_ally']);
  const GLOBAL_SKILLS = new Set(['all', 'all skills', 'all skill checks', 'skills', '*']);
  const SUBTYPE_BASES = new Set(['craft', 'knowledge', 'perform', 'profession']);

  const lower = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const toNum = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const n = parseInt(String(v == null ? '' : v).trim(), 10);
    return Number.isFinite(n) ? n : null;
  };
  const cat = (r) => lower(r.bonus_category) || 'untyped';
  const cond = (r) => String(r.condition == null ? '' : r.condition).trim();
  function parseJson(v) {
    if (v == null || typeof v !== 'string') return v == null ? null : v;
    try { return JSON.parse(v); } catch (e) { return null; }
  }

  // ---- the DB ----------------------------------------------------------------
  const entryCache = new Map();
  function dbReady() {
    return typeof DB !== 'undefined' && DB && typeof DB.isLoaded === 'function' && DB.isLoaded();
  }
  // "Greater Magic Weapon" is "Magic Weapon, Greater" in the DB.
  function invertName(n) {
    const m = String(n || '').trim().match(/^(Greater|Lesser|Mass|Improved|Superior|Psionic)\s+(.+)$/i);
    return m ? `${m[2]}, ${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()}` : null;
  }
  // One printing of a name: the one `source` names, else a 3.5 printing, newest
  // book first (the sheet's source-recency rule). Cached once the DB answers.
  function findEntry(name, type, source) {
    if (!dbReady() || !DB_TYPES.has(type) || !String(name || '').trim()) return null;
    const key = `${type}|${lower(name)}|${source || ''}`;
    if (entryCache.has(key)) return entryCache.get(key);
    const sql = "SELECT e.id AS id, e.name AS name, e.type AS type, e.source AS source, " +
      "e.version AS version, json_extract(e.data,'$.bonuses') AS b, " +
      "json_extract(e.data,'$.resistances') AS res, json_extract(e.data,'$.damage_reduction') AS dr, " +
      "json_extract(e.data,'$.immunities') AS imm, json_extract(e.data,'$.fast_healing') AS fh FROM entry e " +
      "LEFT JOIN book bk ON bk.name = e.source WHERE e.type = ? AND LOWER(e.name) = ? " +
      "ORDER BY CASE WHEN e.source = ? THEN 0 ELSE 1 END, " +
      "CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, bk.publication_date DESC LIMIT 1";
    let hit = null;
    for (const n of [name, invertName(name)].filter(Boolean)) {
      try { hit = DB.queryOne(sql, [type, lower(n), source || '']); } catch (e) { hit = null; }
      if (hit) break;
    }
    const rows = parseJson(hit && hit.b);
    const out = hit ? { id: hit.id, name: hit.name, type: hit.type, source: hit.source,
      version: hit.version, rows: (Array.isArray(rows) ? rows.filter(r => r && typeof r === 'object') : [])
        .concat(defenseRows(hit)) } : null;
    entryCache.set(key, out);
    return out;
  }
  // A spell's energy resistance, DR, immunities and fast healing are NOT
  // `bonuses` rows in the DB (no buff-type bonus row is defensive): they are the
  // top-level fields a race or creature carries too, DefenseRiders' vocabulary
  // (82 spells / powers / invocations: resistances 32, immunities 32, DR 20,
  // fast healing 9). They join the buff's rows as the editor's own kinds, so an
  // edit, "Use the book's rows" and the rider push treat them like any row.
  function defenseRows(hit) {
    const list = (v) => { const p = parseJson(v); return Array.isArray(p) ? p : (p && typeof p === 'object' ? [p] : []); };
    const row = (bonus_type, target, amount, condition) =>
      ({ bonus_type, target, amount, bonus_category: 'untyped', condition: condition || null });
    const out = [];
    for (const r of list(hit.res)) {
      if (r && (r.damage_type || r.type)) out.push(row('energy_resistance', lower(r.damage_type || r.type), toNum(r.amount), r.condition));
    }
    // A bypass of a dash (em or en: the DB has both) is DR X/—, nothing bypasses.
    for (const d of list(hit.dr)) {
      const by = String(d && d.bypass != null ? d.bypass : '').trim();
      if (d && d.amount != null) out.push(row('damage_reduction', /^[-–—]?$/.test(by) ? null : by, toNum(d.amount), d.condition));
    }
    for (const t of list(hit.imm)) if (t && typeof t !== 'object') out.push(row('immunity', String(t), null));
    const fh = toNum(parseJson(hit.fh));
    if (fh) out.push(row('fast_healing', null, fh));
    return out;
  }

  // ---- scaling ---------------------------------------------------------------
  // per_level: value at CL = amount + step * floor((CL - offset) / per),
  // clamped to [min, max]; the step count never goes below 0 ("+1 per three
  // levels ABOVE 3rd" adds nothing below 3rd). table: the row for the highest
  // level at or below CL. With no caster level, the minimum (no steps).
  // The `??` fallbacks read the pre-canon key spellings an older deployed DB
  // still carries (CLAUDE.md: coerce in the DB, a fallback here is fine).
  function foldScaling(row, cl) {
    const sc = row && row.scaling;
    // A per_level row with a `class` key scales with THAT class's level, not
    // the caster level (DB round 7 T5 deviation: Knight of Tyr's Holy
    // Judgment, "add your paladin level").
    const lvl = (sc && sc.kind === 'per_level' && sc.class && typeof ClassPicker !== 'undefined'
      && ClassPicker.getClassLevel) ? toNum(ClassPicker.getClassLevel(sc.class)) : toNum(cl);
    if (!sc || typeof sc !== 'object') {
      const a = toNum(row && row.amount);
      return a == null ? { unresolved: 'its amount is not a fixed number' } : { amount: a };
    }
    if (sc.kind === 'per_level') {
      const per = toNum(sc.per) || 1;
      const step = toNum(sc.step ?? sc.per_level ?? sc.amount) ?? 1;
      const base = toNum(row.amount ?? sc.base) ?? 0;
      const offset = toNum(sc.offset ?? sc.onset_level) ?? 0;
      const steps = lvl && lvl > 0 ? Math.max(0, Math.floor((lvl - offset) / per)) : 0;
      let v = base + step * steps;
      const max = toNum(sc.max ?? sc.cap), min = toNum(sc.min);
      if (max != null) v = Math.min(v, max);
      if (min != null) v = Math.max(v, min);
      return { amount: v, needsCL: !(lvl && lvl > 0) };
    }
    if (sc.kind === 'table' && Array.isArray(sc.rows) && sc.rows.length) {
      const rows = sc.rows.filter(r => r && toNum(r.amount) != null)
        .sort((a, b) => (toNum(a.level) || 0) - (toNum(b.level) || 0));
      if (!rows.length) return { unresolved: 'its level table is empty' };
      let pick = rows[0];
      if (lvl && lvl > 0) for (const r of rows) if ((toNum(r.level) || 0) <= lvl) pick = r;
      return { amount: toNum(pick.amount), needsCL: !(lvl && lvl > 0) };
    }
    return { unresolved: `its ${sc.kind || 'scaling'} rule is not one the sheet resolves` };
  }

  // ---- whom a row lands on ---------------------------------------------------
  const scopeOf = (r) => lower(r && r.target_scope);
  const namesAudience = (rows) => rows.some(r => r && AUDIENCE.has(scopeOf(r)));
  function rowReaches(r, castBy, entryNamesAudience) {
    const s = scopeOf(r);
    if (castBy === 'enemy') return s === 'enemies' || (s === '' && !entryNamesAudience);
    if (castBy === 'ally') {
      return s === 'allies' || s === 'self_and_allies' || s === 'self_or_ally'
        || s === 'single_ally' || (s === '' && !entryNamesAudience);
    }
    return s === '' || s === 'self' || s.indexOf('self_') === 0;
  }
  function selectRows(rows, castBy) {
    const list = (Array.isArray(rows) ? rows : []).filter(r => r && typeof r === 'object');
    const named = namesAudience(list);
    return list.filter(r => rowReaches(r, castBy, named));
  }

  // ---- which attacks a row reaches -------------------------------------------
  // The scope of an attack / damage row: `applies_to`; else a prose target is
  // a note (null); else an ENHANCEMENT row is the one weapon the spell enchants
  // (Boneblade's "+1 enhancement bonus" is its conjured blade's), picked on the
  // card, never every attack. Rows made in the editor always carry applies_to.
  function attackScope(r) {
    if (r.applies_to) return lower(r.applies_to);
    const t = lower(r.target);
    if (t && t !== 'all') return null;
    return cat(r) === 'enhancement' ? 'one_weapon' : 'all';
  }
  // Does a typed attack/damage row (a buff's or a condition's) reach this
  // attack row? ctx: {kind: 'melee'|'ranged', style: the damage row's fighting
  // style, weaponName, monk?}. An unarmed strike is a natural weapon to the
  // magic fang family ("a slam attack, fist, bite, or other natural weapon",
  // PHB p.250), and a MONK's is a manufactured one too ("treated both as a
  // manufactured weapon and a natural weapon for ... magic fang and magic
  // weapon", PHB p.41).
  function rowApplies(b, ctx) {
    const scope = lower(b && b.appliesTo) || 'all';
    const c = ctx || {};
    const style = String(c.style || '');
    const natural = style.indexOf('natural') === 0, unarmed = style === 'unarmed';
    const monk = () => (c.monk != null ? !!c.monk : (typeof ClassPicker !== 'undefined' && ClassPicker.getClassLevel
      ? (toNum(ClassPicker.getClassLevel('Monk')) || 0) > 0 : false));
    switch (scope) {
      case 'all': return true;
      case 'melee': case 'ranged': return scope === (c.kind === 'ranged' ? 'ranged' : 'melee');
      case 'natural': return natural || unarmed;
      case 'bite': return natural && /\bbite\b/i.test(String(c.weaponName || ''));
      case 'unarmed': return unarmed;
      case 'manufactured': return (!natural && !unarmed) || (unarmed && monk());
      case 'one_weapon': return !!b.weaponTarget && lower(b.weaponTarget) === lower(c.weaponName);
      default: return false;
    }
  }

  // ---- which skill row a row keys to -----------------------------------------
  // The key as skills.js matches it (a row's own name, its subtype base, or
  // 'all'). "Knowledge (all)" is the base, which reaches every Knowledge row.
  // On any other skill a parenthetical is a CONDITION (DND35.categorizeSkill-
  // Bonuses' rule). `unknown`: it names no skill on this sheet ("animal
  // empathy", a 3.0 skill), so it lands nowhere and the card says so.
  function skillKey(target) {
    const t = lower(target) || 'all';
    if (GLOBAL_SKILLS.has(t)) return { skill: 'all' };
    const m = t.match(/^(.*?)\s*\(([^)]*)\)$/);
    if (m && SUBTYPE_BASES.has(m[1].trim())) return { skill: /^(all|any|every)\b/.test(m[2].trim()) ? m[1].trim() : t };
    const skill = m ? m[1].trim() : t;
    const known = SUBTYPE_BASES.has(skill)
      || (typeof DND35 !== 'undefined' && Array.isArray(DND35.skills) && DND35.skills.some(s => lower(s.name) === skill))
      || (typeof document !== 'undefined' && document.querySelectorAll
        && Array.from(document.querySelectorAll('.custom-skill-name')).some(i => lower(i.value) === skill));
    return { skill, cond: m ? m[2].trim() : '', unknown: !known };
  }

  return {
    DB_TYPES, AUDIENCE,
    lower, toNum, cat, cond,
    dbReady, findEntry, clearCache: () => entryCache.clear(),
    foldScaling, scopeOf, namesAudience, rowReaches, selectRows,
    attackScope, rowApplies, skillKey,
  };
})();
