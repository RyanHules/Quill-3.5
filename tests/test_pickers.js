// Smoke test: runs the EXACT SQL each *-picker.js issues against
// dnd35.db via the same sql.js library the browser uses.
//
// Run: node tests/test_pickers.js
// Exits 0 on all-pass, 1 on any failure.
//
// Methodology: the queries below are pulled verbatim from the picker
// .js files. If you change a picker query, update the matching test.
// `grep -nE "DB\\.(query|queryOne)\\(" *-picker.js` lists them all.
//
// IMPORTANT: as of the 2026-05-14 schema cleanup, ALL pickers query
// the unified `entry` table directly (with json_extract for per-type
// fields). The old per-type compatibility views (spell, feat, item,
// race, monster, class_pc, class_table, class_level, race_*,
// template_*) are gone.

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DB_PATH = path.join(ROOT, 'data/dnd35.db');
const SQL_JS_PATH = path.join(ROOT, 'vendor/sql-wasm.js');
const WASM_PATH = path.join(ROOT, 'vendor/sql-wasm.wasm');

// ---- tiny test framework --------------------------------------------------

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
function assertGE(actual, expected, msg) {
  assert(actual >= expected,
    msg || `expected >= ${expected}, got ${actual}`);
}
function assertNotEmpty(arr, msg) {
  assert(Array.isArray(arr) && arr.length > 0,
    msg || `expected non-empty array, got ${arr && arr.length}`);
}
function assertEq(actual, expected, msg) {
  assert(actual === expected,
    (msg || 'values differ') + ` (expected ${expected}, got ${actual})`);
}

// ---- DB loader ------------------------------------------------------------

async function loadDb() {
  const initSqlJs = require(SQL_JS_PATH);
  const SQL = await initSqlJs({
    locateFile: () => WASM_PATH,
  });
  const buf = fs.readFileSync(DB_PATH);
  return new SQL.Database(new Uint8Array(buf));
}

function execAll(db, sql, params) {
  const stmt = db.prepare(sql);
  try {
    if (params) stmt.bind(params);
    const cols = stmt.getColumnNames();
    const rows = [];
    while (stmt.step()) {
      const vs = stmt.get();
      const r = {};
      for (let i = 0; i < cols.length; i++) r[cols[i]] = vs[i];
      rows.push(r);
    }
    return rows;
  } finally {
    stmt.free();
  }
}

function execOne(db, sql, params) {
  const r = execAll(db, sql, params);
  return r.length ? r[0] : null;
}

// ---- tests: database.js load-time queries ---------------------------------

test('count of races > 80', (db) => {
  const r = execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type = 'race'");
  assertGE(r.n, 80);
});

test('RotD web enhancement: kobold optional_features + standalone entries', (db) => {
  // The 4 variant kobold traits are folded onto the RotD Kobold race as
  // `optional_features` (additive, combinable, inherited by the UA kobold
  // variants). A rebuild dropping the field or clearing the rotd_we_* emit
  // dirs would silently regress the web enhancement — guard both here.
  // (2026-07-09)
  const of = execOne(db,
    "SELECT json_array_length(json_extract(data,'$.optional_features')) AS n "
    + "FROM entry WHERE type='race' AND name='Kobold' "
    + "AND source='Races of the Dragon'");
  assertEq(of.n, 4, 'RotD Kobold should carry 4 optional_features');
  // 9 standalone web-enh entries (4 weapon, 1 domain, 3 rule, 1 feat).
  const we = execOne(db,
    "SELECT COUNT(*) AS n FROM entry "
    + "WHERE source='Races of the Dragon Web Enhancement'");
  assertEq(we.n, 9, 'expected 9 standalone web-enhancement entries');
});

test('count of spells > 2500', (db) => {
  const r = execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type = 'spell'");
  assertGE(r.n, 2500);
});

test('count of feats > 1000', (db) => {
  // feat-picker covers type='feat' only now — ACFs relocated to
  // class-variants and skill_tricks to special-ability-picker
  // (2026-05-17 / 2026-06-16).
  const r = execOne(db, "SELECT COUNT(*) AS n FROM entry "
    + "WHERE type = 'feat'");
  assertGE(r.n, 1000);
});

test('count of skill_tricks >= 40', (db) => {
  // Skill tricks are now their own pickable scope (Special Abilities).
  const r = execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type = 'skill_trick'");
  assertGE(r.n, 40);
});

test('count of items > 1500', (db) => {
  const r = execOne(db, "SELECT COUNT(*) AS n FROM entry "
    + "WHERE type IN ('item','weapon','armor','gear')");
  assertGE(r.n, 1500);
});

test('count of templates >= 12 (post-cleanup)', (db) => {
  const r = execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type = 'template'");
  assertGE(r.n, 12);
});

test('no per-type compat views remain', (db) => {
  const rows = execAll(db,
    "SELECT name FROM sqlite_master WHERE type = 'view'");
  assert(rows.length === 0,
    `unexpected views: ${rows.map(r => r.name).join(',')}`);
});

// ---- tests: feat-picker.js ------------------------------------------------

test('feat-picker: list query (init)', (db) => {
  // Mirrors feat-picker.js buildIndex: player-selectable feats only —
  // no ACFs (those live in class-variants), no Monstrous Variant sidebars.
  const rows = execAll(db,
    "SELECT id AS feat_id, name, version, types_csv FROM entry "
    + "WHERE type = 'feat' "
    + "AND (types_csv IS NULL OR types_csv NOT LIKE '%Monstrous Variant%') "
    + "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END, "
    + "name COLLATE NOCASE");
  assertGE(rows.length, 1000);
  assert(rows[0].name && rows[0].feat_id != null);
});

test('feat-picker: excludes ACFs + Monstrous Variant sets (2026-06-16)', (db) => {
  // Regression for the 2026-06-16 narrowing (Ryan): the Feats list shows
  // ONLY player-selectable feats. ACFs belong to class-variants; the
  // Dungeonscape "Alternative Feats: <monster>" sidebars (types_csv
  // 'Monstrous Variant') are monster-customization SETS, not feats. Real
  // monster feats ('Monstrous' / 'Monster') deliberately stay.
  const src = readSource('feat-picker.js');
  assert(!/IN \(\s*'feat'\s*,\s*'acf'\s*\)/.test(src),
    "feat-picker still queries type IN ('feat','acf') — ACFs leak in.");
  assert(/NOT LIKE '%Monstrous Variant%'/.test(src),
    'feat-picker is missing the Monstrous Variant exclusion.');
  // The excluded rows still EXIST (in their proper homes)...
  assertGE(execOne(db, "SELECT COUNT(*) AS n FROM entry WHERE type='acf'").n, 1);
  // ...and the Dungeonscape profiles' proper home is now `rule`: the 2026-11-08
  // walk files all ten ("Basilisk (Alternative Monster Feats)" ... "Umber Hulk")
  // as rules, where the legacy layer had them as feat-typed 'Monstrous Variant'
  // sets. The NOT LIKE exclusion above STAYS: an older hand-copied blob (the DM's)
  // can still carry the feat-typed rows.
  assertGE(execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type='rule' AND source='Dungeonscape' "
    + "AND name LIKE '% (Alternative Monster Feats)'").n, 10);
  // ...but the mirrored picker query returns none of them.
  const picked = execAll(db,
    "SELECT type, types_csv FROM entry "
    + "WHERE type = 'feat' "
    + "AND (types_csv IS NULL OR types_csv NOT LIKE '%Monstrous Variant%')");
  assert(picked.every(r => r.type === 'feat'), 'picker leaked a non-feat type');
  assert(picked.every(r => !/Monstrous Variant/.test(r.types_csv || '')),
    'picker leaked a Monstrous Variant set');
});

test('feat-picker: detail query (onSelect)', (db) => {
  const list = execAll(db,
    "SELECT id AS feat_id FROM entry "
    + "WHERE type = 'feat' "
    + "AND (types_csv IS NULL OR types_csv NOT LIKE '%Monstrous Variant%') LIMIT 1");
  const detail = execOne(db,
    "SELECT id AS feat_id, name, source, version, types_csv, "
    + "json_extract(data, '$.prerequisites') AS prerequisites, "
    + "json_extract(data, '$.benefit')       AS benefit, "
    + "json_extract(data, '$.normal')        AS normal, "
    + "json_extract(data, '$.special')       AS special, "
    + "json_extract(data, '$.description')   AS description "
    + "FROM entry WHERE id = ?", [list[0].feat_id]);
  assert(detail && detail.name);
});

// ---- tests: item-picker.js ------------------------------------------------

test('item-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS item_id, name, version, item_type AS type FROM entry "
    + "WHERE type IN ('item', 'weapon', 'armor', 'gear') "
    + "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END, "
    + "name COLLATE NOCASE");
  assertGE(rows.length, 1500);
});

test('item-picker: detail query', (db) => {
  const list = execAll(db,
    "SELECT id AS item_id FROM entry "
    + "WHERE type IN ('item','weapon','armor','gear') LIMIT 1");
  const detail = execOne(db,
    "SELECT id AS item_id, name, source, version, "
    + "item_type AS type, body_slot, aura, caster_level, price, weight, "
    + "json_extract(data, '$.prerequisites') AS prerequisites, "
    + "json_extract(data, '$.cost')          AS cost, "
    + "json_extract(data, '$.description')   AS description "
    + "FROM entry WHERE id = ?", [list[0].item_id]);
  assert(detail && detail.name);
});

// ---- tests: spell-picker.js -----------------------------------------------

test('spell-picker: distinct class names (init)', (db) => {
  const rows = execAll(db,
    'SELECT DISTINCT class_name FROM spell_class_level');
  assertGE(rows.length, 25);
  const classes = new Set(rows.map(r => r.class_name));
  assert(classes.has('Sorcerer'));
  assert(classes.has('Cleric'));
  assert(classes.has('Spellthief'));
});

// normalizeClass reads CLASS_ALIASES with a lower-cased class name. On a plain {} the
// Mind's Eye PrC "Constructor" read Object.prototype.constructor and came back as the
// Object function (DB 2026-12-08). Every class / prc name the DB ships must come back a
// string; an alias still resolves, and a name with none is title-cased as before.
test('spell-picker: normalizeClass returns a string for every class name, "Constructor" included', (db) => {
  const src = readSource('spell-picker.js');
  const a = src.indexOf('const CLASS_ALIASES = ');
  const b = src.indexOf('\n  // canonical class name', a);
  assert(a >= 0 && b > a, 'CLASS_ALIASES declaration not found');
  const fn = (name, params) => `function ${name}(${params}) {${extractFunctionBody(src, name)}}\n`;
  const normalizeClass = new Function(
    src.slice(a, b) + '\n' + fn('squashKey', 's') + fn('normalizeClass', 'rawName') +
    'return normalizeClass;')();
  assertEq(normalizeClass('Constructor'), 'Constructor', 'Constructor');
  assertEq(normalizeClass('wiz'), 'Wizard', 'an alias');
  assertEq(normalizeClass('psychic theurge'), 'Psychic Theurge', 'a name with no alias');
  const rows = execAll(db, "SELECT DISTINCT name FROM entry WHERE type IN ('class', 'prc')");
  assertGE(rows.length, 600, 'class and prc names');
  const bad = rows.map(r => r.name).filter(n => typeof normalizeClass(n) !== 'string');
  assert(!bad.length, `normalizeClass gave a non-string for ${bad.length}: ${bad.slice(0, 6).join(', ')}`);
});

test('spell-picker: spell list join via entry table', (db) => {
  const rows = execAll(db,
    "SELECT DISTINCT e.id AS spell_id, e.name, e.school, e.version "
    + "FROM entry e JOIN spell_class_level scl ON e.id = scl.entry_id "
    + "WHERE e.type = 'spell' "
    + "AND scl.class_name IN (?) AND scl.level = ? "
    + "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, "
    + "e.name COLLATE NOCASE",
    ['Sorcerer', 3]);
  assertGE(rows.length, 30, 'Sor 3 spell list looks thin');
});

test('spell-picker: spell detail by name', (db) => {
  const r = execOne(db,
    "SELECT id AS spell_id, name, source, version, school, subschool, "
    + "descriptor, "
    + "json_extract(data, '$.components')        AS components, "
    + "json_extract(data, '$.casting_time')      AS casting_time, "
    + "json_extract(data, '$.range')             AS range, "
    + "json_extract(data, '$.target')            AS target, "
    + "json_extract(data, '$.area')              AS area, "
    + "json_extract(data, '$.effect')            AS effect, "
    + "json_extract(data, '$.duration')          AS duration, "
    + "json_extract(data, '$.saving_throw')      AS saving_throw, "
    + "json_extract(data, '$.spell_resistance')  AS spell_resistance, "
    + "json_extract(data, '$.description')       AS description "
    + "FROM entry "
    + "WHERE type = 'spell' AND name = ? COLLATE NOCASE "
    + "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1",
    ['Fireball']);
  assert(r && r.name === 'Fireball');
  assert(r.school === 'Evocation');
});

// ---- tests: race-picker.js ------------------------------------------------

test('race-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT e.id AS race_id, e.name, e.version, e.source, "
    + "       b.publication_date "
    + "FROM entry e "
    + "LEFT JOIN book b ON b.name = e.source "
    + "WHERE e.type = 'race' "
    + "ORDER BY e.name, "
    + "         CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, "
    + "         b.publication_date DESC");
  assertGE(rows.length, 80);
  // Every row should have a publication_date (book table coverage).
  const missing = rows.filter(r => !r.publication_date).map(r => r.source);
  const missingSet = new Set(missing);
  assert(missingSet.size === 0,
    `race rows missing book metadata: ${[...missingSet].slice(0, 5)}`);
});

test('race-picker: Aasimar tiebreak prefers Planar Handbook (2004) over FRCS (2001)', (db) => {
  const rows = execAll(db,
    "SELECT e.id, e.source, b.publication_date "
    + "FROM entry e LEFT JOIN book b ON b.name = e.source "
    + "WHERE e.type = 'race' AND e.name = 'Aasimar' "
    + "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, "
    + "         b.publication_date DESC");
  if (rows.length < 2) return; // skip if only one Aasimar
  assert(rows[0].source.includes('Planar'),
    `expected Planar Handbook first, got ${rows[0].source}`);
});

test('book table: every entry.source has a matching book row', (db) => {
  const orphans = execAll(db,
    "SELECT DISTINCT source FROM entry "
    + "WHERE source NOT IN (SELECT name FROM book)");
  assert(orphans.length === 0,
    `${orphans.length} sources without book metadata: `
    + orphans.slice(0, 5).map(r => r.source).join(', '));
});

test('book table: 29+ rows seeded, all with valid ISO publication_date', (db) => {
  const rows = execAll(db, "SELECT name, publication_date FROM book");
  assertGE(rows.length, 29);
  for (const r of rows) {
    assert(/^\d{4}-\d{2}-\d{2}$/.test(r.publication_date || ''),
      `bad date for ${r.name}: ${r.publication_date}`);
  }
});

test('race-picker: detail query (entry + JSON.parse-able data)', (db) => {
  const list = execAll(db,
    "SELECT id AS race_id FROM entry WHERE type = 'race' LIMIT 1");
  const r = execOne(db,
    "SELECT id AS race_id, name, source, version, "
    + "creature_size, creature_type, data "
    + "FROM entry WHERE id = ?", [list[0].race_id]);
  assert(r && r.name);
  // data must be parseable JSON
  const parsed = JSON.parse(r.data);
  assert(typeof parsed === 'object', 'data is a JSON object');
});

test('race-picker: ability_mods canonical shape', (db) => {
  const r = execOne(db,
    "SELECT data FROM entry WHERE type = 'race' AND name = 'Dwarf'");
  if (!r) return;
  const d = JSON.parse(r.data);
  assert(Array.isArray(d.ability_mods), 'ability_mods is a list');
  assert(d.ability_mods.length > 0);
  const first = d.ability_mods[0];
  assert(first && 'ability' in first && 'modifier' in first,
    'ability_mods rows are {ability, modifier}');
});

test('race-picker: languages canonical shape', (db) => {
  const r = execOne(db,
    "SELECT data FROM entry WHERE type = 'race' AND name = 'Dwarf'");
  if (!r) return;
  const d = JSON.parse(r.data);
  assert(Array.isArray(d.languages), 'languages is a list');
  const first = d.languages[0];
  assert(first && 'language' in first && 'is_automatic' in first,
    'languages rows are {language, is_automatic}');
});

// ---- tests: template-picker.js --------------------------------------------

test('template-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS template_id, name, source, version, "
    + "json_extract(data, '$.template_type')      AS template_type, "
    + "json_extract(data, '$.level_adjustment')   AS level_adjustment, "
    + "COALESCE(json_extract(data, '$.new_creature_type'), "
    + "         json_extract(data, '$.type_change')) AS new_creature_type, "
    + "json_extract(data, '$.description')        AS description "
    + "FROM entry WHERE type = 'template' "
    + "ORDER BY name COLLATE NOCASE, "
    + "CASE version WHEN '3.5' THEN 0 ELSE 1 END");
  assertGE(rows.length, 12);
});

test('template-picker: detail query loads parseable data', (db) => {
  const list = execAll(db,
    "SELECT id AS template_id FROM entry WHERE type = 'template' LIMIT 1");
  const r = execOne(db,
    "SELECT id AS template_id, name, source, version, data "
    + "FROM entry WHERE id = ?", [list[0].template_id]);
  assert(r && r.name);
  const parsed = JSON.parse(r.data);
  assert(typeof parsed === 'object');
});

// ---- tests: class-picker.js -----------------------------------------------

test('class-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS class_id, name AS class, version, source, "
    + "json_extract(data, '$.bab_progression')  AS bab_progression, "
    + "json_extract(data, '$.fort_progression') AS fort_progression, "
    + "json_extract(data, '$.ref_progression')  AS ref_progression, "
    + "json_extract(data, '$.will_progression') AS will_progression, "
    + "json_extract(data, '$.table_caption')    AS table_caption "
    + "FROM entry WHERE type IN ('class', 'prc') "
    + "ORDER BY name, CASE version WHEN '3.5' THEN 0 ELSE 1 END");
  assertGE(rows.length, 200);
  assert(rows[0].class, 'class column populated');
});

test('class-picker: detail by id (multiclass load)', (db) => {
  const list = execAll(db,
    "SELECT id FROM entry WHERE type IN ('class','prc') LIMIT 1");
  const r = execOne(db,
    "SELECT id AS class_id, name AS class, version, "
    + "json_extract(data, '$.bab_progression')  AS bab_progression, "
    + "json_extract(data, '$.fort_progression') AS fort_progression, "
    + "json_extract(data, '$.ref_progression')  AS ref_progression, "
    + "json_extract(data, '$.will_progression') AS will_progression "
    + "FROM entry WHERE id = ? AND type IN ('class','prc')",
    [list[0].id]);
  assert(r && r.class);
});

test('class-picker: class_table JSON parses to list-of-rows', (db) => {
  // Wizard should have a 20-row class_table after normalization.
  const r = execOne(db,
    "SELECT json_extract(data, '$.class_table') AS ct "
    + "FROM entry WHERE type = 'class' AND name = 'Wizard'");
  assert(r && r.ct, 'wizard.class_table exists');
  const arr = JSON.parse(r.ct);
  assert(Array.isArray(arr), 'class_table is a list');
  assert(arr.length === 20, `expected 20 rows, got ${arr.length}`);
  const row0 = arr[0];
  assert(row0.level === 1);
  assert('bab' in row0 && 'special' in row0);
  // Wizards have spells_per_day merged in.
  assert(Array.isArray(row0.spells_per_day),
    'spells_per_day merged into row');
});

test('class-picker: spell_class_level MIN level (caster offset)', (db) => {
  const r = execOne(db,
    "SELECT MIN(level) AS mn FROM spell_class_level "
    + "WHERE class_name IN (?)", ['Wizard']);
  assert(r && r.mn !== null);
});

// ---- tests: domain-picker.js ----------------------------------------------

test('domain-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS domain_id, name, source, version, "
    + "json_extract(data, '$.granted_power') AS granted_power, "
    + "json_extract(data, '$.spells')        AS spells_json, "
    + "json_extract(data, '$.deities')       AS deities_json "
    + "FROM entry WHERE type = 'domain' "
    + "ORDER BY name COLLATE NOCASE, "
    + "CASE version WHEN '3.5' THEN 0 ELSE 1 END");
  assertGE(rows.length, 65);
  // Every row must have a name. The majority should have a
  // granted_power (some PGtF entries are deity-list-only refs back
  // to PHB and have null granted_power — those rely on the
  // picker's name-based fallback to find the canonical version).
  assert(rows.every(r => r.name), 'every domain has a name');
  const withPower = rows.filter(r => r.granted_power).length;
  assertGE(withPower, rows.length * 0.5,
    `at least half of domains should have a granted_power; only ` +
    `${withPower}/${rows.length} do — picker fallback may not work`);
});

test('domain-picker: Celerity domain has spell list and granted power', (db) => {
  // Celerity is the Complete Divine speed domain — we use it instead of
  // Travel because PHB1 hasn't been re-extracted into the new DB yet.
  const r = execOne(db,
    "SELECT name, "
    + "json_extract(data, '$.granted_power') AS granted_power, "
    + "json_extract(data, '$.spells')        AS spells_json "
    + "FROM entry WHERE type = 'domain' AND name = 'Celerity'");
  assert(r && r.granted_power, 'Celerity domain has granted_power');
  const spells = JSON.parse(r.spells_json);
  assert(spells && typeof spells === 'object',
    'Celerity.spells is a dict');
  assertGE(Object.keys(spells).length, 5);
});

// ---- tests: mantle-picker.js ----------------------------------------------

test('mantle-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS mantle_id, name, source, version, "
    + "json_extract(data, '$.granted_power')    AS granted_power, "
    + "json_extract(data, '$.powers')           AS powers_json, "
    + "json_extract(data, '$.divine_mind_aura') AS aura, "
    + "json_extract(data, '$.deities')          AS deities_json "
    + "FROM entry WHERE type = 'mantle' "
    + "ORDER BY name COLLATE NOCASE, "
    + "CASE version WHEN '3.5' THEN 0 ELSE 1 END");
  assertGE(rows.length, 30);
  const withPower = rows.filter(r => r.granted_power).length;
  assertGE(withPower, 30);
});

test('mantle-picker: Chaos mantle has powers list, granted power, aura, deities', (db) => {
  const r = execOne(db,
    "SELECT name, "
    + "json_extract(data, '$.granted_power')    AS granted_power, "
    + "json_extract(data, '$.powers')           AS powers_json, "
    + "json_extract(data, '$.divine_mind_aura') AS aura, "
    + "json_extract(data, '$.deities')          AS deities_json "
    + "FROM entry WHERE type = 'mantle' AND name = 'Chaos'");
  assert(r && r.granted_power, 'Chaos mantle has granted_power');
  const powers = JSON.parse(r.powers_json);
  assert(Array.isArray(powers) && powers.length >= 1,
    'Chaos.powers is a non-empty list (not domain\'s dict)');
  assert(powers[0].level != null && powers[0].name,
    'mantle powers rows are {level, name}');
  assert(r.aura, 'Chaos has divine_mind_aura');
  const deities = JSON.parse(r.deities_json);
  assert(Array.isArray(deities) && deities.length >= 1,
    'Chaos.deities is a non-empty list');
});

// ---- tests: maneuver-picker.js --------------------------------------------

test('maneuver-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS maneuver_id, name, source, version, discipline, "
    + "json_extract(data, '$.type')              AS type, "
    + "json_extract(data, '$.level')             AS level, "
    + "json_extract(data, '$.initiation_action') AS initiation_action, "
    + "json_extract(data, '$.range')             AS range, "
    + "json_extract(data, '$.target')            AS target, "
    + "json_extract(data, '$.duration')          AS duration, "
    + "json_extract(data, '$.saving_throw')      AS saving_throw, "
    + "json_extract(data, '$.prerequisite')      AS prerequisite, "
    + "json_extract(data, '$.classes')           AS classes_json, "
    + "json_extract(data, '$.description')       AS description "
    + "FROM entry WHERE type = 'maneuver' "
    + "ORDER BY name COLLATE NOCASE, "
    + "CASE version WHEN '3.5' THEN 0 ELSE 1 END");
  assertGE(rows.length, 200);
  // Disciplines present
  const disciplines = new Set(rows.map(r => r.discipline).filter(Boolean));
  assertGE(disciplines.size, 6, '6+ disciplines present');
  assert(disciplines.has('Iron Heart'));
  assert(disciplines.has('Stone Dragon'));
});

test('maneuver-picker: filter by discipline + level (Diamond Mind L2)', (db) => {
  const rows = execAll(db,
    "SELECT name, "
    + "json_extract(data, '$.level') AS level "
    + "FROM entry WHERE type = 'maneuver' "
    + "AND discipline = 'Diamond Mind' "
    + "AND CAST(json_extract(data, '$.level') AS INTEGER) = 2");
  assertGE(rows.length, 1);
});

// ---- tests: class-picker class-features auto-populate ---------------------

test('class-picker: Cleric class_features include Turn Undead', (db) => {
  const r = execOne(db,
    "SELECT json_extract(data, '$.class_features') AS cf "
    + "FROM entry WHERE type = 'class' AND name = 'Cleric'");
  assert(r && r.cf);
  const features = JSON.parse(r.cf);
  const names = features.map(f => f.name || '');
  assert(names.some(n => /turn|rebuke/i.test(n)),
    'Cleric should have Turn/Rebuke Undead');
});

test('class-picker: Barbarian class_features include Rage', (db) => {
  const r = execOne(db,
    "SELECT json_extract(data, '$.class_features') AS cf "
    + "FROM entry WHERE type = 'class' AND name = 'Barbarian'");
  assert(r && r.cf);
  const features = JSON.parse(r.cf);
  const names = features.map(f => f.name || '');
  assert(names.some(n => /^rage$/i.test(n)),
    'Barbarian should have Rage at L1');
});

// ---- tests: power-picker.js -----------------------------------------------

test('power-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS power_id, name, source, version, discipline, "
    + "json_extract(data, '$.level')              AS level_json, "
    + "json_extract(data, '$.power_points')       AS power_points, "
    + "json_extract(data, '$.description')        AS description "
    + "FROM entry WHERE type = 'power' "
    + "ORDER BY name COLLATE NOCASE, "
    + "CASE version WHEN '3.5' THEN 0 ELSE 1 END");
  assertGE(rows.length, 100);
  // Disciplines present
  const disciplines = new Set(rows.map(r => r.discipline).filter(Boolean));
  assertGE(disciplines.size, 5, '5+ disciplines (the 6 psionic ones)');
});

test('power-picker: level dict shape', (db) => {
  const r = execOne(db,
    "SELECT json_extract(data, '$.level') AS lvl "
    + "FROM entry WHERE type = 'power' AND name = 'Adrenaline Boost'");
  assert(r && r.lvl);
  const lvl = JSON.parse(r.lvl);
  assert(typeof lvl === 'object' && !Array.isArray(lvl),
    'power.level is a {className: level} dict');
  assert(Object.keys(lvl).length >= 1);
});

// ---- tests: mystery-picker.js ---------------------------------------------

test('mystery-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS mystery_id, name, source, version, "
    + "json_extract(data, '$.path')                 AS path, "
    + "json_extract(data, '$.mystery_level')        AS mystery_level, "
    + "json_extract(data, '$.level_in_progression') AS progression, "
    + "json_extract(data, '$.school')               AS school "
    + "FROM entry WHERE type = 'mystery' "
    + "ORDER BY name COLLATE NOCASE");
  assertGE(rows.length, 65);
  // Progressions present
  const progs = new Set(rows.map(r => r.progression).filter(Boolean));
  assert(progs.has('Fundamental'));
  assert(progs.has('Apprentice'));
  assert(progs.has('Initiate'));
  assert(progs.has('Master'));
});

test('mystery-picker: filter by path + progression', (db) => {
  const rows = execAll(db,
    "SELECT name FROM entry WHERE type = 'mystery' "
    + "AND json_extract(data, '$.level_in_progression') = 'Fundamental'");
  assertGE(rows.length, 5, 'Fundamentals exist');
});

// ---- tests: soulmeld-picker.js --------------------------------------------

test('soulmeld-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS soulmeld_id, name, source, version, "
    + "json_extract(data, '$.chakra')       AS chakra, "
    + "json_extract(data, '$.classes_csv')  AS classes_csv, "
    + "json_extract(data, '$.description')  AS description "
    + "FROM entry WHERE type = 'soulmeld' "
    + "ORDER BY name COLLATE NOCASE");
  assertGE(rows.length, 80);
  // Chakras present
  const chakras = new Set(rows.map(r => (r.chakra || '').split(/\s*\(/)[0].trim()).filter(Boolean));
  assert(chakras.size >= 8, `expected 8+ distinct chakras, got ${chakras.size}`);
});

// The DB canonized the structured soulmeld shape on 2026-08-03: `description`
// is the base effect ALONE, with `essentia` and `chakra_binds` as their own
// fields (canonical_fields.SOULMELD_SHAPE_CANON). This test used to assert the
// opposite — that description still carried "Base:" / "Essentia:" / "Chakra
// Bind" headers — because the picker reconstructed the structure with a regex.
// It now asserts the canon, and asserts the retired headers are GONE, so the
// consumer side fails if the old prose shape ever comes back.
test('soulmeld-picker: structured base / essentia / chakra_binds', (db) => {
  const r = execOne(db,
    "SELECT json_extract(data, '$.description')  AS d, "
    + "json_extract(data, '$.essentia')     AS e, "
    + "json_extract(data, '$.chakra_binds') AS b "
    + "FROM entry WHERE type = 'soulmeld' AND name = 'Acrobat Boots'");
  assert(r && r.d, 'has a description');
  assert(!/Base:|Essentia:|Chakra Bind\s*\(/i.test(r.d),
    'description must NOT still carry the retired prose headers');
  assert(r.e && r.e.length > 10, 'has an essentia field');
  const binds = JSON.parse(r.b || '[]');
  assert(Array.isArray(binds) && binds.length >= 1, 'has chakra_binds');
  assert(binds.every(x => x.chakra && x.description),
    'each bind has chakra + description');
});

// Every soulmeld, both books — the whole point of the canon is that Dragon
// Magic's 5 and Magic of Incarnum's 89 now read identically.
test('soulmeld-picker: canon holds for all soulmelds, both sources', (db) => {
  const rows = execAll(db,
    "SELECT name, source, json_extract(data, '$.description') AS d, "
    + "json_extract(data, '$.chakra_binds') AS b "
    + "FROM entry WHERE type = 'soulmeld'");
  assertGE(rows.length, 90);
  const prose = rows.filter(r => /Base:|Chakra Bind\s*\(/i.test(r.d || ''));
  assert(prose.length === 0,
    `still in prose shape: ${prose.slice(0, 3).map(r => r.name).join(', ')}`);
  const noBinds = rows.filter(r => {
    try { return !JSON.parse(r.b || '[]').length; } catch (e) { return true; }
  });
  assert(noBinds.length === 0,
    `missing chakra_binds: ${noBinds.slice(0, 3).map(r => r.name).join(', ')}`);
  const sources = new Set(rows.map(r => r.source));
  assertGE(sources.size, 2, 'covers both soulmeld books');
});

// ---- tests: vestige-picker.js ---------------------------------------------

test('vestige-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS vestige_id, name, source, version, "
    + "json_extract(data, '$.vestige_level') AS vestige_level, "
    + "json_extract(data, '$.binding_dc')    AS binding_dc, "
    + "json_extract(data, '$.granted_abilities') AS granted_abilities_json "
    + "FROM entry WHERE type = 'vestige' "
    + "ORDER BY CAST(json_extract(data, '$.vestige_level') AS INTEGER), "
    + "         name COLLATE NOCASE");
  assertGE(rows.length, 30);
  // Levels span 1-8.
  const levels = new Set(rows.map(r => r.vestige_level));
  assertGE(levels.size, 6, '6+ distinct vestige levels');
});

test('vestige-picker: Acererak has granted_abilities as a list of records', (db) => {
  const r = execOne(db,
    "SELECT json_extract(data, '$.granted_abilities') AS abil "
    + "FROM entry WHERE type = 'vestige' AND name = 'Acererak, the Devourer'");
  assert(r && r.abil);
  const abilities = JSON.parse(r.abil);
  assert(Array.isArray(abilities), 'granted_abilities is a list');
  assertGE(abilities.length, 2);
  assert('name' in abilities[0] && 'description' in abilities[0],
    'ability rows have {name, description}');
});

// ---- tests: invocation-picker.js ------------------------------------------

test('invocation-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS invocation_id, name, source, version, "
    + "json_extract(data, '$.grade')                  AS grade, "
    + "json_extract(data, '$.spell_level_equivalent') AS spell_level_equivalent, "
    + "json_extract(data, '$.subcategory')            AS subcategory, "
    + "json_extract(data, '$.description')            AS description "
    + "FROM entry WHERE type = 'invocation' "
    + "ORDER BY name COLLATE NOCASE");
  assertGE(rows.length, 45);
  const grades = new Set(rows.map(r => r.grade).filter(Boolean));
  // Canonical four grades present.
  assert(grades.has('Least'));
  assert(grades.has('Lesser'));
  assert(grades.has('Greater'));
  assert(grades.has('Dark'));
});

test('invocation-picker: filter by grade (Lesser invocations >= 8)', (db) => {
  const rows = execAll(db,
    "SELECT COUNT(*) AS n FROM entry "
    + "WHERE type = 'invocation' "
    + "AND json_extract(data, '$.grade') = 'Lesser'");
  assertGE(rows[0].n, 8);
});

// ---- invocation-picker: one name, two printings (2026-11-22) -------------
// Dragon Magic prints nine invocations under the same names as Complete
// Arcane's warlock invocations (Darkness, Charm, Voidsense, ...), reworded, as
// the dragonfire adept's own. The picker kept ONE row per name, so whichever
// printing sorted first was the only one, and the other class lost all nine.
// These run the picker's own query and choice, not a copy of them, and derive
// every expectation from the DB independently.
const SHARED_INVOCATIONS = ['Beguiling Influence', 'Breath of the Night', 'Charm',
  'Darkness', 'Devour Magic', 'See the Unseen', 'Voidsense', 'Voracious Dispelling',
  'Walk Unseen'];

function loadInvocationPicker(db) {
  const dbStub = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => execOne(db, sql, params),
    ready: new Promise(() => {}),   // never resolves: no init(), no DOM
  };
  const src = fs.readFileSync(path.join(ROOT, 'invocation-picker.js'), 'utf8');
  const fn = new Function('window', 'DB', src + '\n;return window.InvocationPicker;');
  return fn({ DB: dbStub }, dbStub);
}

test('invocation-picker: no class panel loses a name another printing gives it', (db) => {
  const P = loadInvocationPicker(db);
  assert(P && P.buildIndex && P.printingFor, 'invocation-picker.js must export InvocationPicker');
  const index = P.buildIndex(execAll(db, P.INDEX_SQL), null);
  for (const cls of ['Warlock', 'Dragonfire Adept']) {
    const expected = new Set(execAll(db,
      "SELECT DISTINCT lower(e.name) AS k FROM entry e, json_each(e.data, '$.classes') c "
      + "WHERE e.type = 'invocation' AND c.value = ?", [cls]).map(r => r.k));
    assertGE(expected.size, 30, `${cls}: too few invocations to be a real list`);
    const offered = new Set();
    for (const [k, printings] of index) {
      const r = P.printingFor(printings, cls);
      if (!r) continue;
      assert(r.classes.includes(cls), `${cls} panel offered ${r.name} (${r.source}), not on its list`);
      offered.add(k);
    }
    const lost = [...expected].filter(k => !offered.has(k));
    const extra = [...offered].filter(k => !expected.has(k));
    assert(!lost.length && !extra.length,
      `${cls} panel: lost [${lost.join(', ')}], extra [${extra.join(', ')}]`);
  }
  // A panel with no class (added by hand) offers every name.
  for (const [k, printings] of index) {
    assert(P.printingFor(printings, ''), `no-class panel lost ${k}`);
  }
});

test('invocation-picker: each class gets its own book\'s printing of the nine shared names', (db) => {
  const P = loadInvocationPicker(db);
  const index = P.buildIndex(execAll(db, P.INDEX_SQL), null);
  for (const name of SHARED_INVOCATIONS) {
    const printings = index.get(name.toLowerCase()) || [];
    const sources = printings.map(r => r.source).sort();
    assert(sources.join('|') === 'Complete Arcane|Dragon Magic',
      `${name}: expected the Complete Arcane and Dragon Magic printings, got [${sources}]`);
    assertEq(P.printingFor(printings, 'Warlock').source, 'Complete Arcane', `${name} for a warlock`);
    assertEq(P.printingFor(printings, 'Dragonfire Adept').source, 'Dragon Magic',
      `${name} for a dragonfire adept`);
    // With no class to decide, the newest printing (the reprint tiebreak).
    const newest = execOne(db,
      "SELECT e.source FROM entry e JOIN book b ON b.name = e.source "
      + "WHERE e.type = 'invocation' AND e.name = ? COLLATE NOCASE "
      + "ORDER BY b.publication_date DESC LIMIT 1", [name]).source;
    assertEq(P.printingFor(printings, '').source, newest, `${name} with no class`);
  }
});

test('invocation-picker: Dragon Magic without Complete Arcane keeps the adept\'s nine', (db) => {
  const P = loadInvocationPicker(db);
  const index = P.buildIndex(execAll(db, P.INDEX_SQL), (r) => r.source !== 'Complete Arcane');
  for (const name of SHARED_INVOCATIONS) {
    const r = P.printingFor(index.get(name.toLowerCase()), 'Dragonfire Adept');
    assert(r && r.source === 'Dragon Magic',
      `${name}: a DrM-only table's dragonfire adept should get Dragon Magic's printing`);
    assert(!P.printingFor(index.get(name.toLowerCase()), 'Warlock'),
      `${name}: with Complete Arcane unchecked, a warlock has no printing of it`);
  }
});

test('invocation-picker: the Known list rules panel shows the panel class\'s printing', (db) => {
  const P = loadInvocationPicker(db);
  const idOf = (source) => execOne(db,
    "SELECT id FROM entry WHERE type = 'invocation' AND name = 'Darkness' AND source = ?",
    [source]).id;
  assertEq(P.printingIdFor('Darkness', 'Warlock'), idOf('Complete Arcane'), 'warlock');
  assertEq(P.printingIdFor('darkness', 'Dragonfire Adept'), idOf('Dragon Magic'), 'adept');
  assertEq(P.printingIdFor('Darkness', ''), idOf('Dragon Magic'), 'no class: newest');
  // A DFA-only name typed onto a warlock's list still shows its rules.
  assert(P.printingIdFor('Acid Breath', 'Warlock') != null, 'hand-typed name falls back');
  assertEq(P.printingIdFor('No Such Invocation', 'Warlock'), null, 'unknown name');
  // spells.js must route its ⓘ panel through this, not its own LIMIT 1.
  assert(/InvocationPicker\.printingIdFor\(/.test(readSource('spells.js')),
    'spells.js renderInvocationRules must use InvocationPicker.printingIdFor');
});

// ---- tests: tag filtering -------------------------------------------------

test('feat-picker: tag filter (combat-maneuver feats >= 60)', (db) => {
  const rows = execAll(db,
    "SELECT COUNT(*) AS n FROM entry e "
    + "JOIN tag t ON t.entry_id = e.id "
    + "WHERE e.type = 'feat' "
    + "AND t.tag = 'combat-maneuver'");
  assertGE(rows[0].n, 60);
});

// ---- tests: class-variants (ACFs + sub levels) ----------------------------

test('class-variants: ACF query returns matches for common classes', (db) => {
  // The picker queries all ACFs and tokenizes the class field in JS.
  // Here we just confirm the underlying data: each common class has
  // at least one ACF whose class field mentions it.
  const rows = execAll(db,
    "SELECT name, json_extract(data, '$.class') AS class_field "
    + "FROM entry WHERE type = 'acf'");
  function tokenize(raw) {
    if (!raw) return [];
    return String(raw)
      .replace(/\([^)]*\)/g, '')
      .split(/\s*(?:\/|,|\bor\b)\s*/i)
      .map(s => s.trim()).filter(Boolean);
  }
  for (const expected of ['Wizard', 'Cleric', 'Fighter', 'Barbarian',
                          'Monk', 'Druid', 'Paladin', 'Rogue']) {
    const matched = rows.filter(r => tokenize(r.class_field)
      .some(t => t.toLowerCase() === expected.toLowerCase()));
    assert(matched.length > 0,
      `class-variants: no ACFs match class "${expected}" — picker ` +
      `would render an empty section for it.`);
  }
});

test('class-variants: sub-level query returns matches via class or base_class', (db) => {
  // Sub levels use `class` (PlH-style) or `base_class` (MoI-style).
  // Confirm at least a handful of common classes resolve at least one.
  const rows = execAll(db,
    "SELECT name, "
    + "  json_extract(data, '$.class')      AS class_field, "
    + "  json_extract(data, '$.base_class') AS base_class_field "
    + "FROM entry WHERE type = 'subst_level'");
  for (const expected of ['Wizard', 'Fighter', 'Cleric', 'Paladin']) {
    const matched = rows.filter(r =>
      r.class_field === expected || r.base_class_field === expected);
    assert(matched.length > 0,
      `class-variants: no sub levels for class "${expected}".`);
  }
});

test('cache buster: single CACHE_VERSION drives all script + stylesheet tags', () => {
  // Regression guard for the 2026-05-19 unification. We don't want to
  // drift back to ~42 hand-edited `?v=20260519f` strings sprinkled
  // across index.html. The contract:
  //   - index.html defines `window.CACHE_VERSION` in exactly ONE place
  //   - The stylesheet + script tags are emitted via document.write()
  //     reading from that constant
  //   - No literal `?v=<string>` outside the CACHE_VERSION assignment
  const html = readSource('index.html');

  const versionAssigns = (html.match(/window\.CACHE_VERSION\s*=/g) || []).length;
  assert(versionAssigns === 1,
    `index.html must define window.CACHE_VERSION exactly once (found ${versionAssigns}).`);

  // The loader uses document.write to emit each module's <script>.
  assert(/document\.write\s*\([^)]*<script/i.test(html),
    'index.html: module-loader document.write() emission is missing.');
  assert(/document\.write\s*\([^)]*<link/i.test(html),
    'index.html: stylesheet document.write() emission is missing.');

  // Reject lingering manually-versioned tags. The new pattern
  // computes ?v= at runtime from CACHE_VERSION; any literal
  // `?v=<datestring>` in the file is a regression.
  const literalVersionTags = html.match(/\?v=20\d{6}[a-z]?/g) || [];
  assert(literalVersionTags.length === 0,
    `index.html still contains ${literalVersionTags.length} hand-edited ?v= literals ` +
    `(${literalVersionTags.slice(0, 3).join(', ')}…). Use CACHE_VERSION + document.write() instead.`);

  // The module list should include the canonical core modules so
  // the loader doesn't silently drop one. Spot-check three.
  for (const m of ["'spells.js'", "'metamagic-preparer.js'", "'database.js'"]) {
    assert(html.includes(m),
      `index.html: module loader missing entry ${m}.`);
  }
});

test('class-variants: appendToCustomizations integrates with ClassFeatures API', () => {
  // The "+ To Customizations" button targets the structured list on
  // the Class Features tab. Guard the wiring contract:
  //   - index.html hosts the list container + empty-state element
  //   - class-features.js exposes addCustomization()
  //   - class-features.js collectData emits `customizations`
  //   - class-features.js loadData accepts both the new shape AND
  //     the legacy textarea field via migrateLegacyTextarea
  //   - class-variants.js invokes ClassFeatures.addCustomization
  const html = readSource('index.html');
  assert(/id="class-customizations-list"/.test(html),
    'index.html: #class-customizations-list container is missing — ' +
    'class-features.js cannot render customization rows.');
  assert(/id="class-customizations-empty"/.test(html),
    'index.html: #class-customizations-empty placeholder is missing.');

  const cf = readSource('class-features.js');
  assert(/function addCustomization\s*\(/.test(cf),
    'class-features.js: addCustomization API is missing — ' +
    'class-variants.js has no programmatic insert path.');
  assert(/function migrateLegacyTextarea\s*\(/.test(cf),
    'class-features.js: migrateLegacyTextarea is missing — pre-' +
    'structured-list saves with `class-customizations: <string>` ' +
    'would silently drop the user\'s customization list on load.');
  const collectBody = extractFunctionBody(cf, 'collectData');
  assert(/data\.customizations\s*=/.test(collectBody),
    'class-features.js: collectData does not emit `customizations` ' +
    '— the structured list would not survive save/load.');

  const cv = readSource('class-variants.js');
  assert(/ClassFeatures\.addCustomization\s*\(/.test(cv),
    'class-variants.js: "+ To Customizations" does not call ' +
    'ClassFeatures.addCustomization — clicks would no-op silently.');
});

test('class-variants: chips tagged with customizations + auto-strip on remove', () => {
  // Two contracts:
  //   (1) class-picker chip rendering injects a .mc-chip-tag badge
  //       per customization matching the chip's class.
  //   (2) removeClass strips customizations whose `class` matched the
  //       removed class via ClassFeatures.removeCustomizationsForClass.
  const cp = readSource('class-picker.js');
  assert(/mc-chip-tag/.test(cp),
    'class-picker.js: renderClassList does not render .mc-chip-tag ' +
    'badges — applied chips would not show their customizations.');
  assert(/ClassFeatures\.removeCustomizationsForClass\s*\(/.test(cp),
    'class-picker.js: removeClass does not call ' +
    'ClassFeatures.removeCustomizationsForClass — customizations ' +
    'for a removed class would persist as orphans.');

  const cf = readSource('class-features.js');
  assert(/function removeCustomizationsForClass\s*\(/.test(cf),
    'class-features.js: removeCustomizationsForClass API is missing.');
});

test('class-variants: class-picker strikes through replaced features', () => {
  // The whole point of customizations "doing something" is that
  // replaced class features get visually marked in the class-picker
  // info panel. Guard that the wiring is present (the runtime
  // assertion lives in playfeel-suite SS4).
  const src = readSource('class-picker.js');
  assert(/function buildReplacedMap\s*\(/.test(src),
    'class-picker.js: buildReplacedMap helper is missing.');
  assert(/function findReplacement\s*\(/.test(src),
    'class-picker.js: findReplacement helper is missing.');
  assert(/cf-replaced/.test(src),
    'class-picker.js: cumulative-features rendering does not apply ' +
    'the cf-replaced class — ACFs would have no visible effect.');
  assert(/class-customizations-changed/.test(src),
    'class-picker.js: info panel does not listen for ' +
    'class-customizations-changed — adding/removing a customization ' +
    'would not refresh the strike-through preview.');
});

// Load class-variants.js as a real module with a stubbed window + DB
// (backed by the live sql.js db) so the inheritance matching can be
// exercised end-to-end, not just grep-checked.
function loadClassVariants(db) {
  const src = readSource('class-variants.js');
  const stubDB = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
  };
  const win = { DB: stubDB };  // BookFilter intentionally absent → allow all
  const factory = new Function('window', 'DB', 'console', 'document',
    src + '\nreturn ClassVariants;');
  return factory(win, stubDB, console, undefined);
}

test('class-variants: variant class inherits valid parent ACFs at the variant\'s level', (db) => {
  const CV = loadClassVariants(db);

  // Feature→level map is derived correctly from the variant's table.
  const mr = CV.getClassData('Mystic Ranger');
  assert(mr && mr.variant_of === 'Ranger', 'Mystic Ranger missing variant_of=Ranger');
  const fmap = CV.buildFeatureLevelMap(mr);
  assertEq(fmap.get('combat style'), 3, 'combat style should map to Mystic Ranger L3');
  assertEq(fmap.get('swift tracker'), 8, 'swift tracker should map to L8');
  assertEq(fmap.get('3 favored enemy'), 14, '3rd favored enemy should map to L14');
  assert(fmap.has('spells') || fmap.has('spell'), 'spells feature should be present');

  const acfs = CV.getACFs('Mystic Ranger');
  const byName = Object.fromEntries(acfs.map(a => [a.name, a]));

  // INHERIT: combat-style ACF, surfaced at the VARIANT's level (L3, not L2).
  const ocv = byName['Other Class Variant: Ranger'];
  assert(ocv, 'Mystic Ranger should inherit "Other Class Variant: Ranger"');
  assertEq(Number(ocv._effLevel), 3, 'combat-style ACF should come in at Mystic Ranger L3');
  assertEq(ocv._inheritedFrom, 'Ranger', 'inherited ACF should be tagged from Ranger');

  // INHERIT: favored-enemy ACF at L2.
  assert(byName['Favored Enemy Variant: Favored Environment'],
    'Mystic Ranger should inherit the favored-enemy ACF');

  // STRICT EXCLUDE: anything replacing animal companion (traded away).
  assert(!byName['Distracting Attack'],
    'Mystic Ranger must NOT inherit an ACF that replaces its missing Animal Companion');
  assert(!byName['Ranger Variant: Planar Ranger'],
    'strict ACF rule: Planar Ranger replaces Animal Companion (absent) — must be excluded');
});

test('class-variants: Chaos Monk excludes flurry ACFs, keeps bonus-feat styles', (db) => {
  const CV = loadClassVariants(db);
  const acfs = CV.getACFs('Chaos Monk');
  const byName = Object.fromEntries(acfs.map(a => [a.name, a]));

  // EXCLUDE: Decisive Strike replaces Flurry of Blows, which the Chaos
  // Monk does not have (it has flailing strike instead).
  assert(!byName['Decisive Strike'],
    'Chaos Monk must NOT inherit Decisive Strike (replaces flurry of blows, which it lacks)');

  // INHERIT: the style ACFs replace monk bonus feats, which Chaos Monk has at L1.
  const style = byName['Sleeping Tiger Style'] || byName['Cobra Strike Style'];
  assert(style, 'Chaos Monk should inherit the bonus-feat style ACFs');
  assertEq(Number(style._effLevel), 1, 'bonus-feat style ACF should come in at L1');
  assertEq(style._inheritedFrom, 'Monk', 'inherited style ACF should be tagged from Monk');
});

test('class-picker: variant ⇄ base mutual exclusion (can\'t hold both)', (db) => {
  // DB carries the variant_of pointers the mutex keys on.
  const vrows = execAll(db,
    "SELECT name, json_extract(data,'$.variant_of') AS vof FROM entry " +
    "WHERE type IN ('class','prc') AND json_extract(data,'$.variant_of') IS NOT NULL");
  const vmap = Object.fromEntries(vrows.map(r => [r.name, r.vof]));
  assertEq(vmap['Chaos Monk'], 'Monk', 'Chaos Monk variant_of Monk');
  assertEq(vmap['Mystic Ranger'], 'Ranger', 'Mystic Ranger variant_of Ranger');

  // class-picker reads variant_of into its index + enforces the mutex.
  const cp = readSource('class-picker.js');
  assert(/AS variant_of/.test(cp),
    'class index query must select variant_of');
  assert(/function variantBaseOf/.test(cp) && /function findVariantConflict/.test(cp),
    'class-picker must expose variantBaseOf + findVariantConflict');
  // applyToSheet must consult the conflict finder and bail before pushing.
  assert(/findVariantConflict\(cls\.class\)/.test(cp),
    'applyToSheet must check findVariantConflict(cls.class)');
  assert(/const conflict = findVariantConflict[\s\S]{0,900}?flashPanel[\s\S]{0,80}?return;/.test(cp),
    'a detected conflict must flash a message and return early (block the apply)');
  // All three clash directions are covered: variant-over-base,
  // base-under-variant, sibling-variant.
  for (const kind of ["'base'", "'variant'", "'sibling'"]) {
    assert(cp.includes(`kind: ${kind}`),
      `findVariantConflict must report the ${kind} clash`);
  }
  // Self (re-apply at a new level) must be skipped, not flagged as a clash.
  assert(/eq\(e\.className,\s*applyingName\)\)\s*continue/.test(cp),
    're-applying the same variant (level bump) must not self-conflict');
});

test('class-variants: substitution-level inheritance is per-feature + level-adjusted', (db) => {
  const CV = loadClassVariants(db);
  const subs = CV.getSubLevels('Mystic Ranger');
  const byName = Object.fromEntries(subs.map(s => [s.name, s]));

  // Portal Intuition replaces Swift Tracker → Mystic Ranger L8.
  const pi = byName['Portal Intuition (Ranger Planar Substitution Level 8)'];
  assert(pi, 'Mystic Ranger should inherit Portal Intuition (replaces swift tracker, which it has)');
  assertEq(Number(pi._effLevel), 8, 'swift-tracker sub level should come in at Mystic Ranger L8');

  // A sub level replacing animal companion is excluded (no matched feature).
  assert(!byName['Planar Animal Companion (Ranger Planar Substitution Level 4)'],
    'sub level replacing the absent Animal Companion must be excluded');
});

test('class-variants: non-variant class ACFs are unchanged (no inheritance tags)', (db) => {
  const CV = loadClassVariants(db);
  const acfs = CV.getACFs('Ranger');
  assert(acfs.length > 0, 'Ranger should still have its own ACFs');
  assert(acfs.every(a => !a._inheritedFrom),
    'a base (non-variant) class must not carry inherited-ACF tags');
});

test('class-variants: matchFeatureLevel prefers exact over subset (variant feature levels)', (db) => {
  const CV = loadClassVariants(db);
  const fmap = CV.buildFeatureLevelMap(CV.getClassData('Mystic Ranger'));
  // Exact match wins over the generic it's a superset of.
  assertEq(CV.matchFeatureLevel('Combat Style', fmap), 3, 'Combat Style → L3');
  assertEq(CV.matchFeatureLevel('Improved Combat Style', fmap), 7,
    'Improved Combat Style must resolve to L7, not the L3 generic');
  assertEq(CV.matchFeatureLevel('Combat Style Mastery', fmap), 12,
    'Combat Style Mastery → L12');
  // Generic name with no exact key falls back to the earliest subset match.
  assertEq(CV.matchFeatureLevel('Favored Enemy', fmap), 2,
    'Favored Enemy → L2 (first favored enemy) via subset fallback');
  // A feature the variant doesn't get → no match.
  assertEq(CV.matchFeatureLevel('Animal Companion', fmap), null,
    'Mystic Ranger does not get Animal Companion → null');

  const fmap2 = CV.buildFeatureLevelMap(CV.getClassData('Chaos Monk'));
  assertEq(CV.matchFeatureLevel('Improved Evasion', fmap2), 9,
    'Improved Evasion → L9, not the L2 generic Evasion');
  assertEq(CV.matchFeatureLevel('Flurry of Blows', fmap2), null,
    'Chaos Monk has flailing strike, not flurry of blows → null');
});

test('class-picker: fetchClassFeatures applies variant class-feature inheritance', (db) => {
  // The variant inherits parent features it actually gets, at its level.
  const src = readSource('class-picker.js');
  assert(/function getEffectiveClassFeatures\s*\(/.test(src),
    'class-picker.js: getEffectiveClassFeatures helper is missing');
  assert(/getEffectiveClassFeatures\(classData\)/.test(src),
    'fetchClassFeatures must route through getEffectiveClassFeatures');
});

test('class-picker: class bonus-feat auto-apply data path (Ranger Track/Endurance)', (db) => {
  // syncClassBonusFeats keys on: feature name matches a feat AND its
  // description says "bonus feat". Mystic Ranger inherits Ranger's Track/
  // Endurance features, so the parent data must carry both signals.
  const cf = JSON.parse(execOne(db,
    "SELECT data FROM entry WHERE name='Ranger' AND type='class'").data).class_features;
  for (const fn of ['Track', 'Endurance']) {
    const f = cf.find(x => x.name === fn);
    assert(f && /bonus feat/i.test(f.description || ''),
      `Ranger's ${fn} feature must describe a bonus-feat grant`);
    assert(execOne(db, "SELECT 1 AS x FROM entry WHERE type='feat' AND name=?", [fn]),
      `${fn} must exist as a feat for the auto-apply to recognize it`);
  }
  assert(/function syncClassBonusFeats\s*\(/.test(readSource('class-picker.js')),
    'class-picker.js: syncClassBonusFeats is missing');
  assert(/dataset\.fromClassFeat\s*===\s*["']1["']/.test(readSource('feats.js')),
    'feats.js collectData must skip data-from-class-feat (derived) rows');
});

test('feats (phase 3): core flat-bonus feats carry structured bonuses + the sheet consumes them', (db) => {
  // DB: the ~19 core PHB feats are structured.
  const n = execOne(db, "SELECT COUNT(*) AS n FROM entry WHERE type='feat' " +
    "AND json_extract(data,'$.bonuses') IS NOT NULL").n;
  assertGE(n, 18, 'the core flat-bonus PHB feats must carry structured bonuses');
  const iw = JSON.parse(execOne(db,
    "SELECT data FROM entry WHERE type='feat' AND name='Iron Will'").data);
  assertEq(iw.bonuses[0].bonus_type, 'save');
  assertEq(iw.bonuses[0].target, 'Will');
  assertEq(iw.bonuses[0].amount, 2);
  assertEq(iw.bonuses[0].bonus_category, 'untyped',
    'feat bonuses are untyped (they stack)');
  const sf = JSON.parse(execOne(db,
    "SELECT data FROM entry WHERE type='feat' AND name='Skill Focus'").data);
  assertEq(sf.bonuses[0].target, '@choice', 'Skill Focus uses a @choice target');
  assertEq(sf.specialization, 'skill', 'Skill Focus is a skill-specialization feat');
  const al = JSON.parse(execOne(db,
    "SELECT data FROM entry WHERE type='feat' AND name='Alertness'").data);
  assertEq(al.bonuses.length, 2, 'Alertness grants two skill bonuses (Listen + Spot)');

  // Sheet wiring: Feats exposes the accessors; skills.js + app.js consume them.
  const feats = readSource('feats.js');
  for (const fn of ['getResolvedFeatBonuses', 'getActiveSkillBonuses',
                    'getActiveSaveBonuses', 'getActiveACBonuses']) {
    assert(new RegExp(fn).test(feats), `feats.js must expose ${fn}`);
  }
  assert(/@choice/.test(feats),
    'feats.js must resolve the @choice target from the parenthetical');
  const sk = readSource('skills.js');
  assert(/Feats\.getActiveSkillBonuses/.test(sk) && /featBonus/.test(sk),
    'skills.js must add feat skill bonuses to the total');
  const app = readSource('app.js');
  assert(/Feats\.getActiveSaveBonuses/.test(app) && /Feats\.getActiveACBonuses/.test(app),
    'app.js must collect feat save + AC bonuses');
  assert(/#tab-feats/.test(app),
    'app.js must recalc when a feat changes (feats now feed the aggregator)');
});

test('feats (phase 3 expansion): verified walked-book feats carry flat skill/save bonuses', (db) => {
  // Hand-verified unconditional bonuses stamped by-name in normalize_schema.
  const get = (n) => {
    const r = execOne(db,
      "SELECT data FROM entry WHERE type='feat' AND name=:n " +
      "AND json_extract(data,'$.bonuses') IS NOT NULL LIMIT 1", { ':n': n });
    return r ? JSON.parse(r.data).bonuses : null;
  };
  // Epic save feats — flat +4 to one save, untyped.
  const ew = get('Epic Will');
  assert(ew && ew.length === 1 && ew[0].bonus_type === 'save' &&
    ew[0].target === 'Will' && ew[0].amount === 4, 'Epic Will = +4 Will save');
  // Typed bonus is preserved (luck), not flattened to untyped.
  const seer = get('Seer');
  assert(seer && seer.length === 4 && seer.every(b => b.bonus_category === 'luck'),
    'Seer = +1 luck on Listen/Search/Sense Motive/Spot');
  // UA character TRAITS are a separate subsystem (benefit+drawback, stored
  // as type='feat' with a drawback field) — they must NOT be in the feat
  // bonus pipeline.
  for (const trait of ['Abrasive (Trait)', 'Hardy (Trait)', 'Detached (Trait)']) {
    const r = execOne(db, "SELECT json_extract(data,'$.bonuses') AS b FROM entry " +
      "WHERE type='feat' AND name=:n", { ':n': trait });
    assert(!r || r.b == null, `${trait} is a trait, not a feat — no feat bonuses`);
  }
  // A known conditional/activated feat must NOT be stamped FLAT (always-on).
  // Since 2026-07-01 the routable ones DO carry conditional bonuses — every
  // such bonus must keep a non-null condition so it routes to a situational
  // note, never the always-on total.
  for (const cond of ['Combat Focus', 'Inquisitor', 'True Believer', 'Run']) {
    const r = execOne(db, "SELECT json_extract(data,'$.bonuses') AS b FROM entry " +
      "WHERE type='feat' AND name=:n", { ':n': cond });
    const rows = r && r.b ? JSON.parse(r.b) : [];
    assert(rows.length > 0 && rows.every(x => x.condition != null),
      `${cond} must carry ONLY conditional bonuses (non-null condition), not flat`);
  }
});

test('feats: conditional skill bonuses route to situational (not the flat total)', () => {
  // feats.js getActiveSkillBonuses must push condition-bearing skill bonuses
  // to `situational` (mirroring the trait path) and keep summing the
  // unconditional ones into `direct`. skills.js must include
  // featSkill.situational in its per-skill note concat.
  const fsrc = readSource('feats.js');
  const body = extractFunctionBody(fsrc, 'getActiveSkillBonuses');
  assert(body, 'getActiveSkillBonuses not found');
  assert(/situational\.push\(\s*\{\s*skill:/.test(body),
    'getActiveSkillBonuses must route conditional skill bonuses to situational.');
  assert(/direct\[k\]\s*=\s*\(direct\[k\]\s*\|\|\s*0\)\s*\+\s*b\.amount/.test(body),
    'unconditional feat skill bonuses must still SUM into direct.');
  const ssrc = readSource('skills.js');
  assert(/featSkill\.situational/.test(ssrc),
    'skills.js must concat featSkill.situational into the per-skill notes.');
});

test('situational notes surface bonus TYPE + SOURCE', () => {
  // The type (what stacks) + source (which feat/race/…) must reach the note.
  // Categorizers carry category+source on situational; feats tag each bonus
  // with its feat name; the render sites show both.
  const dsrc = readSource('data.js');
  assert(/situational\.push\(\{\s*skill, amount, condition: cond,\s*\n?\s*category: b\.bonus_category, source: b\.source/.test(dsrc),
    'categorizeSkillBonuses situational must carry category + source.');
  assert(/source: b\.source, appliesAll/.test(dsrc),
    'categorizeSaveBonuses situational must pass source through.');
  const fsrc = readSource('feats.js');
  assert(/bonus\.source = featName/.test(fsrc),
    'getResolvedFeatBonuses must tag each bonus with its granting feat name.');
  const csrc = readSource('character.js');
  assert(/function _typeLabel/.test(csrc) && /_typeLabel\(s\.category\)/.test(csrc),
    'character.js save/AC render must show the bonus type via _typeLabel.');
  const sksrc = readSource('skills.js');
  assert(/sit\.source \|\| "conditional"/.test(sksrc) && /sit\.category/.test(sksrc),
    'skills.js situational render must show sit.category + sit.source.');
});

test('traits/flaws: own entry types, not feats (future picker can query type)', (db) => {
  // UA character traits + flaws were re-typed out of `feat` into their own
  // `trait` / `flaw` types (benefit+drawback / penalty-for-bonus-feat are a
  // separate creation-time subsystem).
  const traits = execOne(db, "SELECT COUNT(*) AS n FROM entry WHERE type='trait'").n;
  const flaws  = execOne(db, "SELECT COUNT(*) AS n FROM entry WHERE type='flaw'").n;
  assertGE(traits, 30, 'UA character traits are type=trait');
  assertGE(flaws, 12, 'UA flaws (all 13, incl. the unsuffixed ones) are type=flaw');
  // None left masquerading as feats.
  const leak = execOne(db, "SELECT COUNT(*) AS n FROM entry WHERE type='feat' " +
    "AND (name LIKE '%(Trait)%' OR name LIKE '%(Flaw)%' " +
    "OR json_extract(data,'$.drawback') IS NOT NULL)").n;
  assertEq(leak, 0, 'no trait/flaw still typed as feat');
  // A trait keeps its benefit AND drawback; a flaw keeps its effect.
  const ab = JSON.parse(execOne(db,
    "SELECT data FROM entry WHERE type='trait' AND name='Abrasive (Trait)'").data);
  assert(ab.benefit && ab.drawback, 'trait carries benefit + drawback');
  const shaky = execOne(db,
    "SELECT json_extract(data,'$.effect') AS e FROM entry WHERE type='flaw' AND name='Shaky'");
  assert(shaky && shaky.e, 'flaw carries its effect penalty');
  // The feat picker must NOT surface traits/flaws (it filters type = 'feat').
  const fp = readSource('feat-picker.js');
  assert(/type\s*=\s*'feat'/.test(fp) && !/['"]trait['"]/.test(fp) &&
    !/['"]flaw['"]/.test(fp), 'feat-picker query excludes trait/flaw');
  // The lookup modal renders the new types.
  const lk = readSource('lookup.js');
  assert(/trait:\s*'Trait'/.test(lk) && /flaw:\s*'Flaw'/.test(lk),
    'lookup TYPE_LABELS include trait + flaw');
  assert(/function renderTraitExtra/.test(lk) && /function renderFlawExtra/.test(lk) &&
    /type === 'trait'/.test(lk) && /type === 'flaw'/.test(lk),
    'lookup renders trait (benefit+drawback) + flaw (effect)');
});

test('feats: structured feat-entry (info box) preserves the canonical .feat-entry round-trip', () => {
  const feats = readSource('feats.js');
  // The structured row keeps a (hidden) .feat-entry as the canonical value,
  // so collectData / getResolvedFeatBonuses / the ⓘ + prereq tooling read it
  // unchanged and the save format is untouched.
  assert(/feat-structured/.test(feats) && /feat-namebox/.test(feats),
    'feats.js must render a structured info box (feat-namebox)');
  assert(/function parseFeatText/.test(feats) && /function lookupFeatInfo/.test(feats),
    'feats.js must parse the feat text + look up the DB feat (auto-detect)');
  // The structured row hides — but keeps — the canonical .feat-entry.
  assert(/ta\.style\.display\s*=\s*["']none["']/.test(feats),
    'structured rows must HIDE (not remove) the canonical .feat-entry');
  // The specialization control writes back to the canonical .feat-entry.
  assert(/feat-spec/.test(feats) &&
         /ta\.value\s*=\s*s\s*\?/.test(feats),
    'the specialization control must write the chosen value back into .feat-entry');
  // collectData + getResolvedFeatBonuses still read .feat-entry (unchanged).
  assert(/\.feat-entry/.test(feats),
    'collectData / resolver still read .feat-entry');

  // Derived bonus-feat rows (bloodline / class grants) ALSO render read-only
  // info boxes, for consistency with picker-added feats — but show the
  // granting source as a tag (feat-source-tag) instead of an editable spec
  // control. addFeat takes opts.sourceLabel and stays structured even off a
  // DB miss (`dbInfo || sourceLabel`).
  assert(/sourceLabel/.test(feats) && /feat-source-tag/.test(feats),
    'addFeat must render derived rows as read-only info boxes with a source tag');
  assert(/dbInfo\s*\|\|\s*sourceLabel/.test(feats),
    'derived rows must render structured even when the feat is not a DB match');
  assert(/sourceLabel:/.test(readSource('bloodline.js')),
    'bloodline.js derived bonus feats must pass opts.sourceLabel (read-only info box)');
  assert(/sourceLabel:/.test(readSource('class-picker.js')),
    'class-picker.js derived bonus feats must pass opts.sourceLabel (read-only info box)');
  // The source label must NOT flow through the spec-control path (it isn't a
  // specialization): the tag branch is gated on sourceLabel, spec on else.
  assert(/if\s*\(sourceLabel\)\s*\{[\s\S]*?feat-source-tag[\s\S]*?\}\s*else\s*\{/.test(feats),
    'sourceLabel must take the tag branch, not the specialization branch');
});

test('feats: choice feats carry a specialization marker (so the read-only box can record the pick)', (db) => {
  const feats = readSource('feats.js');
  // DB side — the by-name stamp in normalize_schema marks the choice feats.
  // Tracking field only (no mechanical wiring): a read-only info box needs a
  // place to record "Weapon Focus (Longsword)".
  const expect = {
    'Weapon Focus': 'weapon', 'Greater Weapon Focus': 'weapon',
    'Weapon Specialization': 'weapon', 'Improved Critical': 'weapon',
    'Exotic Weapon Proficiency': 'weapon', 'Martial Weapon Proficiency': 'weapon',
    'Spell Focus': 'school', 'Greater Spell Focus': 'school',
    'Energy Substitution': 'energy', 'Skill Focus': 'skill',
  };
  for (const [name, kind] of Object.entries(expect)) {
    const row = execOne(db,
      "SELECT data FROM entry WHERE type='feat' AND name=:n", { ':n': name });
    assert(row, `${name} present in DB`);
    assertEq(JSON.parse(row.data).specialization, kind,
      `${name} marked specialization='${kind}'`);
  }
  // At least one printing of each is marked. Printings can diverge — a feat
  // in the bare `feats/` folder is skipped by normalize_schema's by-name
  // stamp (folder isn't mapped to 'feat') — so the JS map COALESCES, below.
  const gsf = execAll(db,
    "SELECT json_extract(data,'$.specialization') AS s FROM entry " +
    "WHERE type='feat' AND name='Greater Spell Focus'");
  assert(gsf.some(r => r.s === 'school'),
    'at least one Greater Spell Focus printing carries the marker');
  // feats.js featInfoMap must prefer a marked printing when a name has
  // several (so the unmarked one can't suppress the spec control).
  assert(/existing\s*&&\s*existing\.specialization\)\s*continue/.test(feats),
    'featInfoMap must coalesce — keep the printing that carries a specialization');
  // Reference-via-prereq feats are NOT marked (they inherit the weapon from
  // a prerequisite Weapon Focus rather than taking their own selection).
  for (const name of ['Disemboweling Strike', 'Head Shot', 'Improved Weapon Familiarity']) {
    const r = execOne(db,
      "SELECT json_extract(data,'$.specialization') AS s FROM entry " +
      "WHERE type='feat' AND name=:n", { ':n': name });
    if (r) assert(r.s == null, `${name} must NOT be marked (inherits weapon from prereq)`);
  }

  // JS side — the spec control handles weapon (free text) + school/energy/skill
  // (closed-list datalists), and renders for unmarked-but-parenthetical feats.
  assert(/function ensureSpecDatalist/.test(feats) &&
         /function specDatalistOptions/.test(feats),
    'feats.js must build per-kind specialization datalists');
  assert(/SPEC_SCHOOLS/.test(feats) && /SPEC_ENERGY/.test(feats),
    'school + energy closed lists must exist');
  assert(/dbInfo\.specialization\s*\|\|\s*\(parsed\.spec\s*\?/.test(feats),
    'spec control must render for unmarked feats that already carry a parenthetical (no read-only dead-end)');
});

test('data: stackBonuses applies 3.5 typed-stacking rules', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const total = (l) => DND35.stackBonuses(l).total;
  // Same-type bonuses don't stack — highest wins.
  assertEq(total([{ amount: 2, bonus_category: 'racial' },
                  { amount: 1, bonus_category: 'racial' }]), 2,
    'two racial bonuses → only the +2 counts');
  // Dodge / circumstance / untyped stack.
  assertEq(total([{ amount: 1, bonus_category: 'dodge' },
                  { amount: 1, bonus_category: 'dodge' }]), 2, 'dodge stacks');
  assertEq(total([{ amount: 1, bonus_category: null },
                  { amount: 1, bonus_category: null }]), 2, 'untyped stacks');
  // Best bonus + worst penalty of a type both apply.
  assertEq(total([{ amount: 2, bonus_category: 'racial' },
                  { amount: -2, bonus_category: 'racial' }]), 0,
    'a same-type bonus and penalty both apply');
  // natural_armor is aliased to natural (one type).
  assertEq(total([{ amount: 2, bonus_category: 'natural' },
                  { amount: 3, bonus_category: 'natural_armor' }]), 3,
    'natural and natural_armor are the same non-stacking type');
  // Different types sum.
  assertEq(total([{ amount: 1, bonus_category: 'size' },
                  { amount: 2, bonus_category: 'morale' },
                  { amount: 1, bonus_category: 'luck' }]), 4, 'different types sum');
  // Suppressed losers are reported for legibility.
  const r = DND35.stackBonuses([{ amount: 2, bonus_category: 'racial' },
                                { amount: 1, bonus_category: 'racial' }]);
  assertEq(r.suppressed.length, 1, 'the overridden same-type bonus is reported as suppressed');
  assertEq(r.applied.length, 1, 'only the winning bonus is applied');

  // Bonuses and penalties are resolved SEPARATELY per type — a morale bonus
  // does NOT grant immunity to a morale penalty (rage +2 morale alongside
  // fear -2 morale → both apply, net 0).
  assertEq(DND35.stackBonuses([{ amount: 2, bonus_category: 'morale' },
                               { amount: -2, bonus_category: 'morale' }]).total, 0,
    'a morale bonus and morale penalty both apply (no overlap/immunity)');
  // Full typed save stack (the refactor): race racial +2, rage morale +2,
  // fear morale -2, cloak resistance +1, misc untyped +1 → +4.
  assertEq(DND35.stackBonuses([
    { amount: 2, bonus_category: 'racial' },
    { amount: 2, bonus_category: 'morale' },
    { amount: -2, bonus_category: 'morale' },
    { amount: 1, bonus_category: 'resistance' },
    { amount: 1, bonus_category: 'untyped' }]).total, 4,
    'full typed save stack resolves to +4');
});

test('full save stacking: all programmatic save sources emit a typed saveBonuses list', () => {
  // The cross-source save stacking depends on every source handing the
  // aggregator TYPED entries, not pre-summed numbers.
  const cf = readSource('class-features.js');
  assert(/saveBonuses:\s*\[\]/.test(cf) && /bonus_category:\s*"morale"/.test(cf),
    'class-features.js getActiveBonuses must emit typed saveBonuses (rage = morale)');
  const cn = readSource('conditions.js');
  // `penaltyType` (was `saveType` until the attack penalties shared it,
  // 2026-11-21): one type for the fear conditions on saves AND attacks.
  assert(/saveBonuses/.test(cn) && /penaltyType:\s*'morale'/.test(cn),
    'conditions.js must emit typed saveBonuses with fear = morale');
  const app = readSource('app.js');
  assert(/saveTyped/.test(app) && /saveBonuses/.test(app),
    'app.js collectActiveBonuses must collect typed saveBonuses into saveTyped');
  // character.js stacks the whole typed set (incl. the manual fields typed).
  const ch = readSource('character.js');
  assert(/saveTyped/.test(ch) && /bonus_category:\s*"resistance"/.test(ch),
    'character.js must stack saveTyped + the manual magic field as resistance');
  assert(!/bonuses\.saves\b/.test(ch),
    'character.js must no longer read the old untyped bonuses.saves');
});

test('data: categorizeACBonuses feeds the AC onion (excludes size/natural, splits situational)', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  // Dodge → protItem with touch=true, flatfooted=false.
  const dodge = DND35.categorizeACBonuses([
    { bonus_type: 'ac', amount: 4, bonus_category: 'dodge', condition: null }]);
  assertEq(dodge.items.length, 1, 'unconditional dodge → one AC item');
  assertEq(dodge.items[0].type, 'Dodge');
  assertEq(dodge.items[0].touch, true, 'dodge applies vs touch');
  assertEq(dodge.items[0].flatfooted, false, 'dodge is lost flat-footed');
  // size + natural are excluded (handled by #char-size / #ac-natural).
  const excl = DND35.categorizeACBonuses([
    { bonus_type: 'ac', amount: 3, bonus_category: 'natural', condition: null },
    { bonus_type: 'ac', amount: -1, bonus_category: 'size', condition: null }]);
  assertEq(excl.items.length, 0, 'natural + size are not re-fed (no double-count)');
  // Deflection touch/flat-footed.
  const def = DND35.categorizeACBonuses([
    { bonus_type: 'ac', amount: 1, bonus_category: 'deflection', condition: null }]);
  assertEq(def.items[0].touch, true, 'deflection applies vs touch');
  assertEq(def.items[0].flatfooted, true, 'deflection is kept flat-footed');
  // Conditional → situational, not an item.
  const cond = DND35.categorizeACBonuses([
    { bonus_type: 'ac', amount: 4, bonus_category: 'dodge', condition: 'against dragons' }]);
  assertEq(cond.items.length, 0, 'conditional AC is not auto-applied');
  assertEq(cond.situational.length, 1, 'conditional AC → situational list');
});

test('data: marker guard — scaling / non-self target_scope rows never feed flat consumers', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  // The walk (2026-07-02+) tags non-flat bonus rows with `scaling` (amount
  // grows with level; stored amount is null or just the STARTING value) and
  // `target_scope` (ally/enemy-directed). The first marked book (CAdv,
  // 20260704-3fb53dfb) is deployed — every flat consumer must skip these so
  // a null amount can't NaN a total, a starting amount can't understate a
  // scaled bonus, and an ally-only bonus can't land on the character's own
  // sheet. Self-including scopes (self_and_allies / self_or_ally) DO apply
  // to the character and must survive.
  const ok = DND35.flatBonusRowOk.bind(DND35);
  assert(ok({ amount: 2 }), 'unmarked row passes');
  assert(ok({ amount: 2, target_scope: 'self' }), 'explicit self passes');
  assert(ok({ amount: 1, target_scope: 'self_and_allies' }), 'self_and_allies passes');
  assert(ok({ amount: 4, target_scope: 'self_or_ally' }), 'self_or_ally passes');
  assert(!ok({ amount: 2, target_scope: 'allies' }), 'allies-only is skipped');
  assert(!ok({ amount: -4, target_scope: 'enemies' }), 'enemy-directed is skipped');
  assert(!ok({ amount: 4, target_scope: 'single_ally' }), 'single_ally is skipped');
  assert(!ok({ amount: null, target_scope: 'touched animal' }), 'other-creature scope is skipped');
  assert(!ok({ amount: null, scaling: { kind: 'per_level', per: 1, step: 1 } }),
    'scaling row (null amount) is skipped');
  assert(!ok({ amount: 1, scaling: { kind: 'stepped' } }),
    'scaling row with a numeric STARTING amount is skipped too');

  // Skill: Nightsong Enforcer Skill Teamwork shape (allies + scaling + a real
  // starting amount + a condition) — must produce NEITHER a direct bonus NOR
  // a situational note; a plain flat row alongside it still lands.
  const sk = DND35.categorizeSkillBonuses([
    { bonus_type: 'skill', target: 'Hide', amount: 2, bonus_category: 'competence',
      condition: 'allies within 30 feet who can see the enforcer',
      target_scope: 'allies', scaling: { kind: 'stepped' } },
    { bonus_type: 'skill', target: 'Ride', amount: null, bonus_category: 'competence',
      condition: null, scaling: { kind: 'per_level', per: 1, step: 1 } },
    { bonus_type: 'skill', target: 'Spot', amount: 2, bonus_category: 'racial', condition: null }]);
  assertEq(sk.direct['spot'], 2, 'plain flat skill row still lands');
  assertEq(Object.keys(sk.direct).length, 1, 'marked rows add no direct skill bonus');
  assertEq(sk.situational.length, 0, 'marked rows add no situational skill note');

  // Save: the future-shape hazard — an ally-scoped row WITHOUT a condition
  // would previously have summed straight into the character's own saves.
  const sv = DND35.categorizeSaveBonuses([
    { bonus_type: 'save', target: 'all', amount: 1, bonus_category: 'morale',
      condition: null, target_scope: 'allies' }]);
  assertEq(sv.direct.fort.length + sv.direct.ref.length + sv.direct.will.length, 0,
    'unconditional ally-scoped save bonus does not sum into own saves');
  assertEq(sv.situational.length, 0, 'and produces no note');
  // Self-including scope stays (Nightsong Infiltrator Teamwork Trap Sense).
  const svSelf = DND35.categorizeSaveBonuses([
    { bonus_type: 'save', target: 'Reflex', amount: 1, bonus_category: null,
      condition: 'saves made to avoid traps', target_scope: 'self_and_allies' }]);
  assertEq(svSelf.situational.length, 1,
    'self_and_allies save row survives (situational via its condition)');

  // AC + speed categorizers consult the same guard.
  const ac = DND35.categorizeACBonuses([
    { bonus_type: 'ac', amount: 1, bonus_category: 'dodge', condition: null,
      scaling: { kind: 'stepped' } }]);
  assertEq(ac.items.length + ac.situational.length, 0, 'scaling AC row is fully skipped');
  const sp = DND35.categorizeSpeedBonuses([
    { bonus_type: 'speed', mode: 'land', amount: 10, bonus_category: 'untyped',
      scaling: { kind: 'per_level', per: 4, step: 10 } }]);
  assertEq(sp.land.addTotal, 0, 'scaling speed row is skipped');

  // feats.js getResolvedFeatBonuses routes skill rows around the categorizer
  // (its own untyped-sum path), so it must apply the guard at the source.
  assert(/flatBonusRowOk/.test(readSource('feats.js')),
    'feats.js getResolvedFeatBonuses must consult DND35.flatBonusRowOk');
});

test('data: resolveAbilityLinkedBonus turns scaling:ability rows into flat rows', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const mods = { Wis: 3, Cha: 2, Int: -1, Dex: 4 };
  const fn = (ab) => mods[ab];
  const resolve = (b) => DND35.resolveAbilityLinkedBonus(b, fn);
  // Additive ("adds her X bonus (if any)") — amount = the mod, clamped at 0.
  const ninja = resolve({ bonus_type: 'ac', amount: null, bonus_category: 'untyped',
    condition: 'unarmored and unencumbered', scaling: { kind: 'ability', ability: 'Wis' } });
  assertEq(ninja.amount, 3, 'Ninja Wis-to-AC resolves to the Wis mod');
  assert(!('scaling' in ninja), 'resolved row strips the scaling marker');
  assert(DND35.flatBonusRowOk(ninja), 'resolved row passes the marker guard');
  const negAdd = resolve({ bonus_type: 'save', amount: null, condition: null,
    scaling: { kind: 'ability', ability: 'Int' } });
  assertEq(negAdd.amount, 0, 'additive with a negative mod grants nothing (bonus "if any")');
  // Substitution ("substitutes X modifier for Y") — raw mod, may be negative.
  const subst = resolve({ bonus_type: 'save', target: 'Reflex', amount: null,
    condition: 'substitutes Int modifier for Dex modifier',
    scaling: { kind: 'ability', ability: 'Int' } });
  assertEq(subst.amount, -1, 'substitution keeps the raw (negative) mod — the swap is mandatory');
  // Non-ability rows and missing accessors return null (caller keeps the raw row).
  assertEq(resolve({ amount: 2 }), null, 'plain flat row → null (not ability-linked)');
  assertEq(resolve({ amount: null, scaling: { kind: 'per_level', per: 1 } }), null,
    'per-level scaling row → null');
  assertEq(DND35.resolveAbilityLinkedBonus(
    { amount: null, scaling: { kind: 'ability', ability: 'Wis' } }, () => NaN), null,
    'unresolvable mod → null');
  // Both collectors resolve ability-linked rows before the guard drops them.
  assert(/resolveAbilityLinkedBonus/.test(readSource('feats.js')),
    'feats.js getResolvedFeatBonuses must try resolveAbilityLinkedBonus');
  assert(/resolveAbilityLinkedBonus/.test(readSource('class-picker.js')),
    'class-picker.js collectAcquiredFeatureBonuses must try resolveAbilityLinkedBonus');
});

test('data: categorizeInitiativeBonuses + the initiative onion wiring', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const cat = DND35.categorizeInitiativeBonuses([
    { bonus_type: 'initiative', amount: 2, bonus_category: 'untyped', condition: null },      // Quick Reconnoiter
    { bonus_type: 'initiative', amount: -6, bonus_category: 'untyped', condition: null },     // Unreactive
    { bonus_type: 'initiative', amount: 1, bonus_category: 'competence',
      condition: 'in light or no armor' },                                                    // Scout Battle Fortitude
    { bonus_type: 'initiative', amount: null, bonus_category: 'competence', condition: null,
      scaling: { kind: 'table', rows: [{ level: 1, amount: 1 }] } },                          // marked → skipped
    { bonus_type: 'save', amount: 2, condition: null },                                       // wrong type
  ]);
  assertEq(cat.direct.length, 2, 'two unconditional flat init rows → direct');
  assertEq(cat.direct[0].amount + cat.direct[1].amount, -4, 'direct keeps signed amounts');
  assertEq(cat.situational.length, 1, 'conditional init row → situational note');
  assertEq(DND35.stackBonuses(cat.direct).total, -4, 'untyped bonus + penalty both apply');
  // Consumers: the three sources expose the feed; app.js aggregates; the
  // Character tab stacks + renders the situational note.
  for (const [f, label] of [['feats.js', 'Feats'], ['class-picker.js', 'ClassPicker'],
                            ['trait-picker.js', 'TraitPicker']]) {
    assert(/getActiveInitiativeBonuses/.test(readSource(f)),
      `${label} must expose getActiveInitiativeBonuses`);
  }
  const app = readSource('app.js');
  assert(/initiativeTyped/.test(app) && /initiativeSituational/.test(app),
    'app.js collectActiveBonuses must gather initiativeTyped + initiativeSituational');
  const chr = readSource('character.js');
  assert(/stackBonuses\(initTyped\)/.test(chr),
    'character.js must stack the typed initiative list');
  assert(/renderSituationalInit/.test(chr) && /init-situational-auto/.test(chr),
    'character.js must render situational initiative notes');
  assert(/init-situational-auto/.test(readSource('index.html')),
    'index.html must carry the #init-situational-auto container');
  // The scaling map supplies the init halves the marker guard skips.
  const cp = readSource('class-picker.js');
  assert(/"Streetfighter":[\s\S]{0,120}_init\(/.test(cp),
    'Streetfighter Always Ready must emit init rows from the scaling map');
  assert(/_init\(a, "competence", cond\)/.test(cp),
    'Scout Battle Fortitude must emit its init half alongside the Fort half');
});

test('movement: parseSpeedString structures per-mode feet + fly maneuverability', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const p = DND35.parseSpeedString.bind(DND35);
  assertEq(p('30 ft.').land, 30, 'bare "N ft." → land');
  assertEq(p('30 ft. (6 squares)').land, 30, '"(N squares)" annotation ignored');
  const pixie = p('20 ft. (4 squares), fly 60 ft. (good)');
  assertEq(pixie.land, 20, 'land parsed alongside fly');
  assertEq(pixie.fly, 60, 'fly speed parsed');
  assertEq(pixie.flyManeuver, 'good', 'fly maneuverability parsed');
  const rap = p('30 ft.; glide 40 ft. (average); fly 40 ft. (average) at 5 HD');
  assertEq(rap.land, 30, 'semicolon-separated land');
  assertEq(rap.fly, 40, 'real fly supersedes glide; "at 5 HD" caveat ignored');
  const dig = p('40 ft., burrow 20 ft., climb 20 ft.');
  assertEq(dig.burrow, 20, 'burrow parsed');
  assertEq(dig.climb, 20, 'climb parsed');
  assertEq(p('10 ft., swim 60 ft.').swim, 60, 'swim parsed');
  assertEq(p('fly 90 ft. (perfect)').land, null, 'pure-fly creature has null land');
});

test('movement: sheet wires per-mode boxes + save migration', () => {
  const isrc = readSource('index.html');
  for (const id of ['speed-land', 'speed-fly', 'speed-fly-maneuver',
                    'speed-swim', 'speed-burrow', 'speed-climb',
                    'fly-encumbered-ok']) {
    assert(isrc.includes(`id="${id}"`), `index.html missing #${id}`);
  }
  const csrc = readSource('character.js');
  // Old single char-speed field is gone from the collect/load field LISTS
  // (a trailing-comma list item); the migration's data["char-speed"] read is
  // the only remaining reference.
  assert(!/"char-speed",/.test(csrc),
    'character.js should no longer collect/load the single char-speed field.');
  assert(/data\["char-speed"\][\s\S]{0,120}parseSpeedString/.test(csrc),
    'loadData must migrate a legacy char-speed via parseSpeedString.');
  // Fly-block rule: encumbered OR medium/heavy armor, unless flyOk (manual
  // checkbox OR an aggregator-granted flyEncumberedOk).
  assert(/fly-encumbered-ok[\s\S]{0,80}flyEncumberedOk/.test(csrc) &&
         /flyBlocked\s*=\s*\(encumbered\s*\|\|\s*armorRank\s*>=\s*2\)\s*&&\s*!flyOk/.test(csrc),
    'character.js must gate the fly-block (medium+ armor via armorRank, or encumbered) on the flyOk exception.');
});

test('movement P2: categorizeSpeedBonuses (add typed-stacked, set highest, legacy shapes)', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const cat = DND35.categorizeSpeedBonuses.bind(DND35);
  // Typed add: two enhancement don't stack (best=30), untyped sums.
  const land = cat([
    { bonus_type: 'speed', mode: 'land', amount: 10, bonus_category: 'enhancement' },
    { bonus_type: 'speed', mode: 'land', amount: 30, bonus_category: 'enhancement' },
    { bonus_type: 'speed', mode: 'land', amount: 10, bonus_category: 'untyped' }]).land;
  assertEq(land.addTotal, 40, 'enhancement (best 30) + untyped 10 = 40');
  // Canonical set + maneuver, highest wins.
  const fly = cat([
    { bonus_type: 'speed', mode: 'fly', set: 40, maneuver: 'average' },
    { bonus_type: 'speed', mode: 'fly', set: 60, maneuver: 'good' }]).fly;
  assertEq(fly.set, 60, 'highest set wins');
  assertEq(fly.maneuver, 'good', 'maneuver follows the winning set');
  // Legacy racial *_speed (value in condition) → set.
  const leg = cat([{ bonus_type: 'fly_speed', condition: '10 ft. (perfect)' }]);
  assertEq(leg.fly.set, 10, 'legacy fly_speed → fly set');
  assertEq(leg.fly.maneuver, 'perfect', 'legacy maneuver parsed from condition');
  assertEq(cat([{ bonus_type: 'speed', fly_encumbered_ok: true }]).flyEncumberedOk,
    true, 'fly_encumbered_ok flag surfaces');
});

test('class-feature bonuses: DB-stamped + ClassPicker consumer + aggregator wiring', (db) => {
  // DB carries the verified feature bonuses (Druid Nature Sense flat; Monk
  // Still Mind conditional).
  const druid = execOne(db,
    "SELECT json_extract(data,'$.class_features') AS cf FROM entry " +
    "WHERE type='class' AND name='Druid' LIMIT 1");
  const ns = JSON.parse(druid.cf).find(f => f.name === 'Nature Sense');
  assert(ns && Array.isArray(ns.bonuses) && ns.bonuses.some(b =>
    b.bonus_type === 'skill' && /Knowledge \(nature\)/.test(b.target) &&
    b.amount === 2 && b.condition == null),
    'Druid Nature Sense must carry a flat +2 Knowledge(nature) skill bonus.');
  const monk = execOne(db,
    "SELECT json_extract(data,'$.class_features') AS cf FROM entry " +
    "WHERE type='class' AND name='Monk' LIMIT 1");
  const sm = JSON.parse(monk.cf).find(f => f.name === 'Still Mind');
  assert(sm && sm.bonuses.some(b => b.bonus_type === 'save' && b.amount === 2 &&
    /enchantment/i.test(b.condition || '')),
    'Monk Still Mind must carry a conditional +2 save vs enchantment.');
  // ClassPicker exposes the three consumers; app + skills wire them in.
  const cp = readSource('class-picker.js');
  for (const fn of ['getActiveSkillBonuses', 'getActiveSaveBonuses',
                    'getActiveACBonuses', 'collectAcquiredFeatureBonuses']) {
    assert(cp.includes(fn), `class-picker must define ${fn}.`);
  }
  assert(/level_acquired[\s\S]{0,40}>\s*lvl[\s\S]{0,20}continue/.test(cp),
    'consumer must skip features not yet acquired (level_acquired > class level).');
  const app = readSource('app.js');
  assert(/ClassPicker[\s\S]{0,40}getActiveSaveBonuses/.test(app) &&
         /ClassPicker[\s\S]{0,40}getActiveACBonuses/.test(app),
    'app.js must gather ClassPicker save + AC bonuses.');
  assert(/classSkill\s*=\s*\([\s\S]{0,60}ClassPicker\.getActiveSkillBonuses/.test(readSource('skills.js')),
    'skills.js must pull ClassPicker skill bonuses.');
});

test('class-feature scaling: level-aware map emits scaled bonuses', () => {
  const cp = readSource('class-picker.js');
  assert(/CLASS_FEATURE_SCALING/.test(cp),
    'class-picker must define CLASS_FEATURE_SCALING.');
  // Barbarian Trap Sense = floor(level/3) on Reflex + dodge AC, vs traps.
  assert(/"Barbarian":\s*\[\{\s*feature:\s*"Trap Sense"[\s\S]{0,120}Math\.floor\(l\s*\/\s*3\)/.test(cp),
    'Barbarian Trap Sense must scale as floor(level/3).');
  // Duelist Elaborate Parry = +1 dodge per level (l) at 7th+.
  assert(/"Duelist":[\s\S]{0,140}_ac\(l,\s*"dodge"/.test(cp),
    'Duelist Elaborate Parry must be +1 dodge per duelist level.');
  // The consumer emits from the scaling map (fn gates on class level).
  assert(/CLASS_FEATURE_SCALING\[c\.className\][\s\S]{0,120}def\.fn\(lvl\)/.test(cp),
    'collectAcquiredFeatureBonuses must emit the level-scaled rows.');
});

test('class-feature scaling: CAdv batch restores the marker-guard-skipped features', () => {
  const cp = readSource('class-picker.js');
  // The marker guard skips the CAdv walk's scaling-tagged DB rows, so every
  // SELF-applying scaling feature must be re-emitted by the level map.
  for (const cls of ['Dungeon Delver', 'Highland Stalker', 'Nightsong Infiltrator',
                     'Ninja', 'Scout', 'Shadowbane Stalker', 'Spymaster', 'Tempest',
                     'Thief-Acrobat', 'Vigilante', 'Wild Plains Outrider']) {
    assert(new RegExp('"' + cls + '":\\s*\\[').test(cp),
      cls + ' must be in CLASS_FEATURE_SCALING');
  }
  // Spot-check curves against the printed text.
  assert(/"Ninja":[\s\S]{0,260}Math\.floor\(l \/ 5\)/.test(cp),
    'Ninja AC Bonus scales floor(level/5) from 5th (+1/5/10/15/20 pattern)');
  assert(/"Wild Plains Outrider":[\s\S]{0,160}_sk\("Ride", l, "competence"/.test(cp),
    'WPO Ride Bonus = +class level competence on Ride');
  assert(/"Scout":[\s\S]{0,300}l >= 19 \? 5 : l >= 15 \? 4 : l >= 11 \? 3 : l >= 7 \? 2 : 1/.test(cp),
    'Scout Skirmish AC = +1@3 +2@7 +3@11 +4@15 +5@19');
  // Allies-only features must NOT be re-emitted as self bonuses.
  const mapRegion = cp.slice(cp.indexOf('CLASS_FEATURE_SCALING'),
                             cp.indexOf('function collectAcquiredFeatureBonuses'));
  assert(!/"Nightsong Enforcer":\s*\[/.test(mapRegion),
    'Nightsong Enforcer Skill Teamwork (allies-only) stays out of the scaling map');
});

test('movement P4: class fast movement + independent armor/load caps', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  // armorCategory classifier.
  assertEq(DND35.armorCategory(''), 'none', 'blank → none');
  assertEq(DND35.armorCategory('Heavy Plate'), 'heavy', 'heavy keyword');
  assertEq(DND35.armorCategory('Medium'), 'medium', 'medium keyword');
  assertEq(DND35.armorCategory('Chain Shirt (Light)'), 'light', 'light keyword');
  assertEq(DND35.armorCategory('Breastplate'), 'light', 'bare armor name → light default');
  const csrc = readSource('class-picker.js');
  assert(/CLASS_FAST_MOVEMENT/.test(csrc) && /getActiveSpeedBonuses/.test(csrc),
    'class-picker must expose getActiveSpeedBonuses from a CLASS_FAST_MOVEMENT map.');
  // Each class declares its two caps independently.
  assert(/"Barbarian":[\s\S]{0,160}max_armor:\s*"medium"[\s\S]{0,40}max_load:\s*"medium"/.test(csrc),
    'Barbarian = {max_armor medium, max_load medium}.');
  assert(/"Monk":[\s\S]{0,240}max_armor:\s*"none"[\s\S]{0,40}max_load:\s*"light"/.test(csrc),
    'Monk = {max_armor none, max_load light}.');
  assert(/"Scout":[\s\S]{0,200}max_armor:\s*"light"[\s\S]{0,40}max_load:\s*"light"/.test(csrc),
    'Scout = {max_armor light, max_load light}.');
  // app wires ClassPicker into the speed sources.
  assert(/ClassPicker[\s\S]{0,60}getActiveSpeedBonuses/.test(readSource('app.js')) ||
         /getActiveSpeedBonuses[\s\S]*ClassPicker/.test(readSource('app.js')),
    'app.js must gather ClassPicker.getActiveSpeedBonuses.');
  // character.js gates each axis independently via ranks — two conditionals.
  const chr = readSource('character.js');
  assert(/armorRank\s*<=\s*\(DND35\.armorRank\[a\.max_armor\]/.test(chr) &&
         /loadRankNow\s*<=\s*\(DND35\.loadRank\[a\.max_load\]/.test(chr),
    'character.js gatePasses must compare armorRank vs max_armor AND loadRank vs max_load.');
});

test('movement P3: structured movement field + consumers prefer it', (db) => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  // movementListToModes maps the canonical list → the flat box shape.
  const modes = DND35.movementListToModes([
    { mode: 'land', speed_ft: 20, maneuverability: null },
    { mode: 'fly', speed_ft: 60, maneuverability: 'good' },
    { mode: 'swim', speed_ft: 30, maneuverability: null }]);
  assertEq(modes.land, 20, 'land mapped');
  assertEq(modes.fly, 60, 'fly mapped');
  assertEq(modes.flyManeuver, 'good', 'fly maneuverability mapped');
  assertEq(modes.swim, 30, 'swim mapped');
  // Live DB: a creature carries the canonical movement list.
  const row = execOne(db,
    "SELECT json_extract(data,'$.movement') AS m FROM entry " +
    "WHERE type='creature' AND name='Aboleth'");
  assert(row && row.m, 'Aboleth must carry a movement field');
  const mv = JSON.parse(row.m);
  assert(Array.isArray(mv) && mv.every(r =>
    r && 'mode' in r && 'speed_ft' in r && 'maneuverability' in r),
    'movement must be the canonical [{mode,speed_ft,maneuverability}] list');
  // Consumers prefer the field over prose.
  assert(/movementListToModes\(parsed\.movement\)/.test(readSource('race-picker.js')),
    'race-picker must prefer parsed.movement over the prose parse.');
  assert(/movementListToModes\(ac\.movement\)/.test(readSource('creature-race-picker.js')),
    'creature-race-picker must prefer ac.movement over the prose parse.');
});

test('movement P2: aggregator wired (app collects, character consumes, sources expose)', () => {
  assert(/bonuses\.speed\s*=\s*DND35\.categorizeSpeedBonuses/.test(readSource('app.js')),
    'app.js collectActiveBonuses must build bonuses.speed via categorizeSpeedBonuses.');
  assert(/getActiveSpeedBonuses/.test(readSource('app.js')),
    'app.js must gather getActiveSpeedBonuses from the sources.');
  const csrc = readSource('character.js');
  assert(/bonuses\s*&&\s*bonuses\.speed/.test(csrc) && /modeEff/.test(csrc),
    'character.js must consume bonuses.speed (modeEff = max(box+add, set)).');
  for (const f of ['race-picker.js', 'feats.js']) {
    assert(/getActiveSpeedBonuses/.test(readSource(f)),
      `${f} must expose getActiveSpeedBonuses.`);
  }
});

test('data: categorizeSaveBonuses splits unconditional vs situational + tags the save', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  // Unconditional all-saves bonus → a TYPED entry in each save's direct list.
  const u = DND35.categorizeSaveBonuses([
    { bonus_type: 'save', target: 'all', amount: 1, bonus_category: 'luck', condition: null }]);
  assertEq(u.direct.fort.length, 1, 'unconditional all-save bonus appears in Fort list');
  assertEq(u.direct.fort[0].amount, 1, 'amount carried');
  assertEq(u.direct.fort[0].bonus_category, 'luck', 'TYPE carried for cross-source stacking');
  assertEq(u.situational.length, 0, 'no condition → not situational');
  // Cross-source stacking: two same-type unconditional bonuses (e.g. race +
  // template) don't stack — the engine collapses them.
  const combined = u.direct.fort.concat([{ amount: 1, bonus_category: 'luck' }]);
  assertEq(DND35.stackBonuses(combined).total, 1,
    'two same-type (luck) unconditional save bonuses → only +1 (cross-source)');
  // Conditional ones → situational, tagged to the inferred save.
  const c = DND35.categorizeSaveBonuses([
    { bonus_type: 'save', target: 'all', amount: 2, bonus_category: 'racial', condition: 'vs enchantment spells or effects' },
    { bonus_type: 'save', target: 'all', amount: 2, bonus_category: 'racial', condition: 'vs poison' },
    { bonus_type: 'save', target: 'Fortitude', amount: 4, bonus_category: 'racial', condition: 'to resist cold weather' }]);
  assertEq(c.direct.fort.length, 0, 'conditional bonuses do not land in the direct list');
  const bySave = {};
  for (const s of c.situational) (bySave[s.save] = bySave[s.save] || []).push(s.condition);
  assert(bySave.will && /enchant/.test(bySave.will[0]), 'enchantment → Will');
  assert(bySave.fort && bySave.fort.some(x => /poison/.test(x)), 'poison → Fort');
  assert(bySave.fort && bySave.fort.some(x => /cold/.test(x)),
    'explicit Fortitude target keeps its save even when the condition is unmappable');
  // Save inference keyword table.
  assertEq(DND35.inferSaveFromCondition('vs fear effects'), 'will', 'fear → Will');
  assertEq(DND35.inferSaveFromCondition('breath weapons'), 'ref', 'breath → Reflex');
  assertEq(DND35.inferSaveFromCondition('vs disease'), 'fort', 'disease → Fort');
  assertEq(DND35.inferSaveFromCondition('vs spells'), null, 'generic spells → no specific save');
});

test('template-picker: cleanCreatureType returns null for no-change templates', (db) => {
  // Regression: a template that doesn't change type ("Same as the base
  // creature (unchanged)") must NOT stamp its prose into #char-type — it
  // returns null so recomputeCreatureType keeps the base creature's type.
  let body = extractFunctionBody(readSource('template-picker.js'), 'cleanCreatureType');
  assert(body, 'cleanCreatureType not found');
  // The Augmented/title-case branches call helpers we don't load; the
  // no-change cases return before reaching them, so stub the helper names.
  const cleanCreatureType = new Function('typeChange',
    body.replace(/titleCaseSubtype|titleCaseHead/g, 'String'));
  for (const s of ['None', 'none',  // canonical no-change sentinel
                   'Same as the base creature (unchanged).',
                   'Same as the base race (unchanged).', 'Unchanged',
                   "The base creature's type is unchanged."]) {
    assertEq(cleanCreatureType(s), null, `"${s}" must be treated as no type change`);
  }
  // Proto-creature prints "The base creature's type is unchanged." (Bestiary of
  // Krynn, corpus L8440) and Wild prints no type line at all (Dragon #306). Both
  // must read as NO type change. They held the sentinel "None" until the
  // 2026-11-21 corpus re-verification stored what the pages print, so this checks
  // the meaning rather than pinning a literal.
  for (const nm of ['Proto-creature', 'Wild']) {
    const row = execOne(db,
      "SELECT json_extract(data,'$.type_change') AS tc FROM entry " +
      "WHERE type='template' AND name=?", [nm]);
    assert(row, `${nm} template must be in the DB`);
    assertEq(row.tc == null ? null : cleanCreatureType(row.tc), null,
      `${nm} must read as no type change (type_change ${JSON.stringify(row.tc)})`);
  }
  // A real type change still passes through.
  assert(cleanCreatureType('Undead (augmented dragon).'),
    'a real type change must NOT be nulled out');
  // 2026-11-04: "The creature's type changes to X ... Size is unchanged." is an
  // UNCONDITIONAL change in the book's own words. It used to fall to the
  // `unchanged` fallback, so Alhoon re-applied onto Kell made him an aberration
  // again. Read from the DB, not a list: every template phrased this way.
  const rows = execAll(db,
    "SELECT name, json_extract(data,'$.type_change') AS tc FROM entry WHERE type='template'");
  const stated = rows.filter(r => typeof r.tc === 'string'
    && /^the (?:base )?creature['’]s\s+type changes to/i.test(r.tc));
  assertGE(stated.length, 8, 'templates stating "The creature\'s type changes to"');
  for (const r of stated) {
    assert(cleanCreatureType(r.tc), `${r.name}: its stated type change must survive (${r.tc.slice(0, 60)})`);
  }
  assertEq(cleanCreatureType(stated.find(r => r.name === 'Alhoon').tc),
    'undead (augmented aberration)', 'Alhoon keeps its subtype (helpers are stubbed here)');
  // A CONDITIONAL change ("If the base creature is an animal, its type changes
  // to magical beast...") still keeps the base type: null.
  assertEq(cleanCreatureType('If the base creature is an animal, its type changes to magical '
    + 'beast (augmented animal). Other base creature types are unchanged.'), null,
    'a conditional type change must stay null');
});

test('template/race: Wild strips racial skills + carries structured bonuses; Silverbrow Disguise is unconditional', (db) => {
  // Wild template: structured skill bonuses (so template skills are added)
  // + strip flag (so base racial skills are removed).
  const w = JSON.parse(execOne(db,
    "SELECT data FROM entry WHERE type='template' AND name='Wild'").data);
  assertEq(w.strips_racial_skill_bonuses, true,
    'Wild must flag strips_racial_skill_bonuses');
  const skillBonuses = (w.bonuses || []).filter(b => b.bonus_type === 'skill');
  assertGE(skillBonuses.length, 6, 'Wild must carry structured skill bonuses');
  assert(skillBonuses.some(b => b.target === 'Survival' && b.amount === 4),
    'Wild +4 (Wilderness Lore) must target Survival so it applies on a 3.5 sheet');

  // Silverbrow's +2 Disguise must be UNCONDITIONAL now (a non-null condition
  // routed it to situational notes instead of the total).
  const s = JSON.parse(execOne(db,
    "SELECT data FROM entry WHERE type='race' AND name LIKE '%Silverbrow%'").data);
  const dis = (s.bonuses || []).find(b => b.target === 'Disguise');
  assert(dis && (dis.condition === null || dis.condition === undefined),
    "Silverbrow's +2 Disguise must be unconditional");
  assert((s.subtypes || []).includes('dragonblood'),
    'Silverbrow must carry the dragonblood subtype');

  // Sheet wiring: the strip helper + the race-picker filter + subtype→type.
  assert(/stripsRacialSkillBonuses/.test(readSource('template-picker.js')),
    'TemplatePicker.stripsRacialSkillBonuses must exist');
  assert(/stripsRacialSkillBonuses\(\)/.test(readSource('race-picker.js')),
    'race-picker must consult the strip flag when computing race skill bonuses');
  assert(/subtypes/.test(readSource('race-picker.js')) &&
         /\(\$\{subs\.join/.test(readSource('race-picker.js')),
    'race-picker must write subtypes into #char-type');
});

test('template-picker: reads structured NA fields (change additive, set overlap-max), no prose derive', (db) => {
  // The picker must consume the DB's structured template-NA fields, NOT
  // re-derive from prose. natural_armor_change is an additive delta;
  // natural_armor_set is use-higher overlap → applied as max(0, set − the
  // CREATURE's natural armor), and the delta reverses on removal.
  // 2026-11-04 (Ryan, on Kell: field 7 = 3 mind flayer + 4 that stack): the
  // comparison is against the creature's NA, never the whole #ac-natural field,
  // which also holds enhancement bonuses. It used to be max(0, set − cur).
  const src = readSource('template-picker.js');
  assert(/natural_armor_change:\s*\n?\s*\(typeof parsed\.natural_armor_change/.test(src),
    'template-picker record must carry structured natural_armor_change.');
  assert(/natural_armor_set:\s*\n?\s*\(typeof parsed\.natural_armor_set/.test(src),
    'template-picker record must carry structured natural_armor_set.');
  assert(/Math\.max\(0,\s*full\.natural_armor_set\s*-\s*creatureNaturalArmor\(\)\)/.test(src),
    'apply must add max(0, set − creature NA), not compare against the whole field.');
  assert(!/function deriveNaturalArmor\s*\(/.test(src),
    'template-picker must no longer derive NA from prose.');
  // Live DB: additive Half-Dragon carries change, overlap Lich carries set.
  const hd = execOne(db,
    "SELECT json_extract(data,'$.natural_armor_change') AS v FROM entry " +
    "WHERE type='template' AND name='Half-Dragon' AND source='Monster Manual'");
  assertEq(hd && hd.v, 4, 'Half-Dragon must carry natural_armor_change=4');
  const lich = execOne(db,
    "SELECT json_extract(data,'$.natural_armor_set') AS v FROM entry " +
    "WHERE type='template' AND name='Lich' AND source='Monster Manual'");
  assertEq(lich && lich.v, 5, 'Lich must carry natural_armor_set=5 (overlap)');
});

// Dragonfire Adept's Scales OVERLAP natural armor: use the higher of the
// creature's NA and the class's (Ryan, 2026-06-12: "effective NA = max(base NA,
// overlap value) + enhancements"). The comparison is against the CREATURE's NA,
// never the whole #ac-natural field, which also holds stacking enhancement
// bonuses (Ryan, 2026-11-04, the same ruling as the template picker's).
// Runs the REAL applyMonsterClassExtensions body against stubbed inputs.
test('class-picker: DFA overlap NA compares against the creature, not the field', () => {
  const cpSrc = readSource('class-picker.js');
  const body = extractFunctionBody(cpSrc, 'applyMonsterClassExtensions');
  assert(body, 'applyMonsterClassExtensions not found');
  // The real inference helper, not a stub of it (it is half the behaviour).
  const inferBody = extractFunctionBody(cpSrc, 'unrecordedOverlapNA');
  const run = ({ field, others, ext, prevExt, prevLevel, naAtLevel }) => {
    const els = {};
    const el = (id) => (els[id] = els[id] || { value: '', dataset: {}, dispatchEvent() {} });
    el('ac-natural').value = String(field);
    const doc = { getElementById: el };
    const getExt = (classId, level) => ({ abilityMods: {}, size: null, spellResistance: null,
      naStacking: 'overlap', naturalArmor: naAtLevel(level) });
    const fn = new Function('document', 'Event', 'getMonsterClassExtensions',
      'creatureNaturalArmor', 'makeClassFieldSetter',
      (inferBody ? `function unrecordedOverlapNA(classId, level, others) {${inferBody}}\n` : '')
      + `return function applyMonsterClassExtensions(entry, prevExt, prevLevel) {${body}};`)(
      doc, function () {}, getExt, () => others, () => () => {});
    const entry = { classId: 4944, className: 'Dragonfire Adept', level: ext };
    fn(entry, prevExt, prevLevel);
    return { field: Number(els['ac-natural'].value), applied: entry.monsterExt.appliedNA };
  };
  const scales = (lvl) => (lvl >= 8 ? 3 : lvl >= 2 ? 2 : 0);   // DFA table: Scales +2 at L2, +3 at L8
  // 1. A kobold (racial NA 1) wearing an amulet +2 (field 3) takes DFA 2.
  //    max(1, 2) + 2 = 4. Comparing against the field (3) added nothing.
  let r = run({ field: 3, others: 1, ext: 2, prevExt: null, prevLevel: null, naAtLevel: scales });
  assertEq(r.field, 4, 'kobold + amulet + DFA 2: max(1,2) + 2');
  assertEq(r.applied, 1, 'DFA contributes the +1 over the kobold');
  // 2. Kess (saves/active/kess.json): Desert Kobold, DFA 3 with NO recorded
  //    monsterExt, field 2 = max(1, 2). Levelling to DFA 4 must leave her at 2,
  //    and record the +1 it already wrote, not count it a second time.
  r = run({ field: 2, others: 1, ext: 4, prevExt: undefined, prevLevel: 3, naAtLevel: scales });
  assertEq(r.field, 2, 'Kess DFA 3 -> 4: Scales +2 already in the field');
  assertEq(r.applied, 1, 'and the unrecorded contribution is inferred, then recorded');
  // 3. Recorded and levelling into Scales +3: +1 more, exactly.
  r = run({ field: 2, others: 1, ext: 8, prevExt: { appliedNA: 1, naturalArmor: 2 }, prevLevel: 7,
            naAtLevel: scales });
  assertEq(r.field, 3, 'DFA 7 -> 8 on a kobold: max(1,3) = 3');
  // The rule has ONE home. The template picker delegates to it.
  assert(/creatureNaturalArmor/.test(readSource('class-picker.js'))
         && /ClassPicker\.creatureNaturalArmor/.test(readSource('template-picker.js')),
    'class-picker owns creatureNaturalArmor and template-picker uses it');
});

test('class-picker: no "(Monster Class)" race carries natural armor (else it would count twice)', (db) => {
  // creatureNaturalArmor adds the race's NA AND each monster class's appliedNA.
  // A save keeps the old "Mind Flayer (Monster Class)" name in #char-race, and
  // that is now a RACE entry holding the class's starting traits. If such an
  // entry ever gained natural_armor, Kell's would be counted twice.
  const rows = execAll(db, "SELECT name FROM entry WHERE type='race' AND name LIKE '%(Monster Class)%' "
    + "AND (json_extract(data,'$.natural_armor') IS NOT NULL "
    + "OR lower(json_extract(data,'$.bonuses')) LIKE '%natural%')");
  assertEq(rows.length, 0, 'monster-class races with NA: ' + rows.map(r => r.name).join(', '));
});

// Run template-picker.js in a sandbox with a fake DOM, against the real DB, and
// drive the picker the way a player does. A source regex or a query proves what
// the code SAYS; only applying a template proves what it DOES to a sheet.
function loadTemplatePickerSandbox(db, opts) {
  const els = new Map();
  const mk = (id) => ({
    id, value: '', checked: false, dataset: {}, style: {}, innerHTML: '',
    textContent: '', title: '',
    appendChild() {}, addEventListener() {}, dispatchEvent() {},
    closest() { return null; }, querySelector() { return null; },
    querySelectorAll() { return []; }, setAttribute() {}, remove() {},
    insertBefore() {},
  });
  const el = (id) => { if (!els.has(id)) els.set(id, mk(id)); return els.get(id); };
  const doc = {
    getElementById: (id) => el(id),
    createElement: () => mk(null),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const dbStub = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => execOne(db, sql, params),
    ready: Promise.resolve(true),
  };
  const added = [];
  const win = {
    DB: dbStub,
    ClassPicker: { getState: () => opts.classes || [] },
    RacePicker: { racialNaturalArmor: () => opts.racialNA || 0 },
  };
  const feats = { addSpecialAbility: (t) => added.push(t) };
  const src = fs.readFileSync(path.join(ROOT, 'template-picker.js'), 'utf8');
  // opts.character: a {collectData, loadData} stub. With one, init() installs
  // the real persistence hooks on it, so save / New / load can be driven; without
  // one, `typeof Character` is 'undefined' and the hooks are skipped as before.
  const fn = new Function('window', 'document', 'DB', 'Feats', 'setTimeout',
    'ClassPicker', 'RacePicker', 'Character',
    src + '\n;return window.TemplatePicker;');
  const api = fn(win, doc, dbStub, feats, () => 0, win.ClassPicker, win.RacePicker,
    opts.character);
  return { api, el, added, ready: dbStub.ready.then(() => null) };
}

// Same-name templates from different books must not hide each other (Ryan, 2026-12-03:
// "axiomatic, and yeah, fix the sheet"). Planar Handbook and Bestiary of Krynn Revised each
// print a 3.5 "Axiomatic", separate adaptations of Manual of the Planes' template; the lookup
// folded them into the newest and the template picker indexed templates by name, so Planar
// Handbook's was unreachable in both. The shared groups are DERIVED from the DB (Living Spell,
// ECS / MM III, is the other); Axiomatic is the anchor, so an empty derivation fails.
test('templates: same-name templates from different books stay apart (lookup + picker)', async (db) => {
  const groups = new Map();
  for (const r of execAll(db, "SELECT e.name AS name, e.source AS source, e.version AS version, "
      + "b.abbreviation AS abbr FROM entry e LEFT JOIN book b ON b.name = e.source "
      + "WHERE e.type = 'template'")) {
    const k = r.version + '\u0000' + r.name.toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const shared = [...groups.values()].filter(rs => new Set(rs.map(r => r.source)).size > 1);
  assert(shared.some(rs => rs[0].name === 'Axiomatic' && rs[0].version === '3.5'),
    'anchor: the DB holds no 3.5 "Axiomatic" printed by two books');
  // lookup: one results row per book
  const L = loadLookupReqRenderer(db);
  for (const rs of shared) {
    const got = L.rankResults(rs[0].name).filter(e => e.type === 'template'
      && e.version === rs[0].version && e.name.toLowerCase() === rs[0].name.toLowerCase());
    assertEq(got.length, new Set(rs.map(r => r.source)).size,
      `lookup "${rs[0].name}": one row per book [${got.map(e => e.source).join(' | ')}]`);
  }
  // picker: each book's printing offered under its own label, the bare name not beside them
  const S = loadTemplatePickerSandbox(db, {});
  await S.ready; await new Promise(r => setImmediate(r));
  assert(typeof S.api.optionNames === 'function', 'TemplatePicker.optionNames must be exported');
  const opts = S.api.optionNames();
  for (const rs of shared) {
    for (const r of rs) {
      assert(opts.includes(`${r.name} (${r.abbr || r.source})`),
        `picker lacks "${r.name} (${r.abbr || r.source})"`);
    }
    assert(!opts.includes(rs[0].name), `picker offers bare "${rs[0].name}" beside its per-book labels`);
  }
  assert(opts.includes('Proto-creature'), 'a one-printing template (Proto-creature) must stay a bare option');
  S.el('char-race').value = 'Wolf';
  S.api.apply('Axiomatic (PlH)', S.el('template-info'));
  const ap = S.api.getApplied();
  assert(ap.length === 1 && ap[0].name === 'Axiomatic' && ap[0].source === 'Planar Handbook',
    `"Axiomatic (PlH)" applied ${JSON.stringify(ap.map(t => [t.name, t.source]))}`);
  // a record saved with no source resolves to the OLDEST printing: the row it resolved to
  // before Bestiary of Krynn Revised shipped its own (template-picker.js OLDEST_FIRST)
  const t = S.api.traitsOf({ owner: 'Axiomatic', version: '3.5' });
  assert(t && t.source === 'Planar Handbook', `a source-less "Axiomatic" resolved to ${t && t.source}`);
});

// An adventure's section rules from different books must not hide each other (Ryan,
// 2026-12-04: "yeah, they should definitely stay separate"). The Flow of Fresh Brains and
// Vanrakdoom each print an "Adventure Background", and the lookup folded both into the newer.
// "Adventure" is DERIVED, as lookup.js derives it: a web book whose rules key encounters (a
// rule with an encounter_level). The groups are derived too. Anchors keep it from passing
// on nothing: an FFB / Vanrakdoom heading pair must exist, Dungeonscape's different
// "Adventure Hooks" (a splat rule) keeps its own row, and a true reprint between two
// non-adventure web books (the 3.5 Accessory Update's and Epic Insights' "Epic Duelist")
// stays ONE row.
function adventureSourcesOf(db) {
  return new Set(execAll(db, "SELECT DISTINCT e.source AS source FROM entry e "
    + "JOIN book b ON b.name = e.source WHERE e.type = 'rule' AND b.book_type = 'web' "
    + "AND json_extract(e.data, '$.encounter_level') IS NOT NULL").map(r => r.source));
}

test('lookup: an adventure\'s section rules from different books stay apart', (db) => {
  const adv = adventureSourcesOf(db);
  assert(adv.has('The Flow of Fresh Brains') && adv.has('Curse of the Rusty Walrus'),
    `anchor: the adventures derived are [${[...adv].join(' | ')}]`);
  const groups = new Map();
  for (const r of execAll(db, "SELECT name, version, source FROM entry WHERE type = 'rule'")) {
    const k = (r.version || '') + '\u0000' + r.name.toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const split = [...groups.values()].filter(rs => new Set(rs.map(r => r.source)).size > 1
    && rs.some(r => adv.has(r.source)));
  assert(split.some(rs => rs[0].name.toLowerCase() === 'beginning the adventure'),
    'anchor: no "Beginning the Adventure" printed by two books');
  const L = loadLookupReqRenderer(db);
  const shown = (name, version) => L.rankResults(name).filter(e => e.type === 'rule'
    && (e.version || '') === (version || '') && e.name.toLowerCase() === name.toLowerCase());
  for (const rs of split) {
    // one row per adventure book, plus one for every other book's printing together
    const want = new Set(rs.map(r => adv.has(r.source) ? r.source : '')).size;
    const got = shown(rs[0].name, rs[0].version);
    assertEq(got.length, want, `lookup "${rs[0].name}" (${rs[0].version}): rows `
      + `[${got.map(e => e.source).join(' | ')}] for printings [${rs.map(r => r.source).join(' | ')}]`);
  }
  const reprint = shown('Epic Duelist', '3.5');
  assertEq(reprint.length, 1, `a true reprint must stay one row [${reprint.map(e => e.source).join(' | ')}]`);
});

test('template-picker: re-applying Alhoon gives Kell the lich, with provenance', async (db) => {
  // Kell (saves/active/kell.json): Mind Flayer monster class (appliedNA 3),
  // #ac-natural 7 because 4 more STACK (Ryan, 2026-11-04). The DB fills
  // Alhoon from the lich (inherits); applying it must give the lich's
  // Int/Wis/Cha +2, no Con (undead), and natural armor 3 -> 5 (+2 applied,
  // field 7 -> 9) - with each inherited value saying where it came from.
  const S = loadTemplatePickerSandbox(db, { classes: [{ monsterExt: { appliedNA: 3 } }] });
  await S.ready; await new Promise(r => setImmediate(r));
  S.el('char-race').value = 'Mind Flayer (Monster Class)';
  S.el('ac-natural').value = '7';
  const panel = S.el('template-info');
  S.api.apply('Alhoon', panel);
  const t = S.api.getApplied().find(x => x.name === 'Alhoon');
  assert(t, 'Alhoon must apply');
  // Order-independent: key order follows the DB blob, which is not a contract.
  const mods = Object.entries(t.abilityMods).sort().map(([k, v]) => `${k}${v}`).join(',');
  assertEq(mods, 'Cha2,Int2,Wis2', 'Alhoon must apply the lich ability changes');
  assertEq(S.el('int-template').value, 2, 'Int template column +2');
  assertEq(S.el('con-nonability').checked, true, 'an alhoon is undead: no Con score');
  assertEq(t.naturalArmorAdded, 2, 'NA 3 -> 5 is +2 against the CREATURE, not the field');
  assertEq(S.el('ac-natural').value, 9, 'field 7 -> 9 (the stacking 4 stay)');
  const lichTraits = S.added.filter(x => x.startsWith('[Alhoon, from Lich] '));
  assert(lichTraits.some(x => x.includes('Turn Resistance')),
    'the lich special qualities must arrive marked "from Lich": ' + S.added.slice(0, 3).join(' | '));
  assert(!S.added.some(x => x.startsWith('[Alhoon] ')),
    'Alhoon prints no special qualities of its own; none may look printed');
});

test('template-picker: a stack variant brings its base; the base takes it away', async (db) => {
  const S = loadTemplatePickerSandbox(db, {});
  await S.ready; await new Promise(r => setImmediate(r));
  S.el('char-race').value = 'Human';
  S.api.apply('Nimble Skeleton', S.el('template-info'));
  const names = S.api.getApplied().map(x => x.name);
  assertEq(names.join(','), 'Skeleton,Nimble Skeleton',
    'applying a requires-variant alone must apply its base first');
  // Dex: the skeleton's +2 and the variant's ADDITIONAL +4 - a delta, not a fill.
  assertEq(S.el('dex-template').value, 6, 'Skeleton +2 Dex plus Nimble Skeleton +4');
  S.api.remove('Skeleton');
  assertEq(S.api.getApplied().length, 0, 'removing the base removes what stacks on it');
  assertEq(S.el('dex-template').value, '', 'and reverses both exactly');
  // A vampire variant is satisfied by the Vampire Spawn creature instead
  // (LM: "applied either to the vampire template or to the vampire spawn").
  const V = loadTemplatePickerSandbox(db, {});
  await V.ready; await new Promise(r => setImmediate(r));
  V.el('char-race').value = 'Vampire Spawn (Monster Class)';
  V.api.apply('Moonbane Vampire', V.el('template-info'));
  assertEq(V.api.getApplied().map(x => x.name).join(','), 'Moonbane Vampire',
    'a vampire spawn needs no vampire template under a vampire variant');
});

test('template-picker: an inherits-template refuses to stack on its own parent', async (db) => {
  const S = loadTemplatePickerSandbox(db, {});
  await S.ready; await new Promise(r => setImmediate(r));
  S.api.apply('Lich', S.el('template-info'));
  S.api.apply('Alhoon', S.el('template-info'));
  assertEq(S.api.getApplied().map(x => x.name).join(','), 'Lich',
    'Alhoon already includes the lich template; both would count it twice');
  const T = loadTemplatePickerSandbox(db, {});
  await T.ready; await new Promise(r => setImmediate(r));
  T.api.apply('Alhoon', T.el('template-info'));
  T.api.apply('Lich', T.el('template-info'));
  assertEq(T.api.getApplied().map(x => x.name).join(','), 'Alhoon',
    'and the other way round');
});

test('class-picker: spells_per_day normalized to 10 absolute-level columns (offset always 0)', (db) => {
  // The DB now emits spells_per_day as a full 10-column array indexed by
  // ABSOLUTE spell level (0..9), dead levels = "-" (DB normalize_schema), so
  // the char-sheet offset is a constant 0 — the old SPELL_CLASS_VARIANTS
  // MIN(level) lookup + length heuristic are retired. Verify the max-level
  // shape for the three cases that used to break: a length-6 CANTRIP caster
  // (index 0 must be a real value), a 1st-start caster (index 0 dash), and a
  // no-cantrip full caster (index 0 dash).
  assert(/function getSpellLevelOffset[\s\S]{0,600}?return 0;/.test(readSource('class-picker.js')),
    'getSpellLevelOffset must be a constant 0 now that the DB is normalized.');
  const isDash = (v) => v === '-' || v === '—' || v === '–';
  const maxSpd = (name) => {
    const row = execOne(db,
      "SELECT data FROM entry WHERE name = ? AND type IN ('class','prc') LIMIT 1",
      [name]);
    if (!row) return null;
    const ct = (JSON.parse(row.data).class_table) || [];
    const withSpd = ct.filter(
      (r) => Array.isArray(r.spells_per_day) && r.spells_per_day.length);
    if (!withSpd.length) return null;
    return withSpd.reduce((a, b) => ((b.level || 0) > (a.level || 0) ? b : a)).spells_per_day;
  };
  // [name, index-0 must be a dash?]  — cantrip casters: false; no-cantrip: true.
  for (const [name, idx0Dash] of [
    ['Mystic Ranger', false], ['Magewright', false], ['Duskblade', false],
    ['Paladin', true], ['Dread Necromancer', true], ['Death Delver', true],
  ]) {
    const spd = maxSpd(name);
    assert(spd && spd.length === 10,
      `${name}: spells_per_day must be exactly 10 columns (got ${spd && spd.length})`);
    assertEq(isDash(spd[0]), idx0Dash,
      `${name}: index 0 ${idx0Dash ? 'must be a dash (no cantrips)' : 'must be a real cantrip value'}`);
  }
});

// ---- tests: special-ability-picker (skill tricks) -------------------------

test('special-ability-picker: list query (init)', (db) => {
  const rows = execAll(db,
    "SELECT id AS trick_id, name, source, version, "
    + "json_extract(data, '$.category')      AS category, "
    + "json_extract(data, '$.prerequisites') AS prerequisites, "
    + "json_extract(data, '$.benefit')       AS benefit, "
    + "json_extract(data, '$.description')   AS description "
    + "FROM entry WHERE type = 'skill_trick' "
    + "ORDER BY name COLLATE NOCASE, "
    + "         CASE version WHEN '3.5' THEN 0 ELSE 1 END");
  assertGE(rows.length, 40);
  assert(rows[0].name && rows[0].trick_id != null);
  // Category should be one of the four CScoundrel buckets.
  const cats = new Set(rows.map(r => r.category).filter(Boolean));
  for (const expected of ['Interaction', 'Manipulation', 'Mental', 'Movement']) {
    assert(cats.has(expected),
      `skill_trick.category set should include "${expected}"`);
  }
});

test('item-picker: tag filter (slotless items >= 500)', (db) => {
  const rows = execAll(db,
    "SELECT COUNT(*) AS n FROM entry e "
    + "JOIN tag t ON t.entry_id = e.id "
    + "WHERE e.type IN ('item','weapon','armor','gear') "
    + "AND t.tag = 'slotless'");
  assertGE(rows[0].n, 500);
});

test('spell-picker: tag filter (mind-affecting spells >= 100)', (db) => {
  const rows = execAll(db,
    "SELECT COUNT(*) AS n FROM entry e "
    + "JOIN tag t ON t.entry_id = e.id "
    + "WHERE e.type = 'spell' AND t.tag = 'mind-affecting'");
  assertGE(rows[0].n, 100);
});

test('spell-picker: component filter (data + wiring, 2026-06-16)', (db) => {
  // Component data is present, and the picker wires a component <select> +
  // an index + a has/lacks test.
  const withComp = execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type='spell' "
    + "AND json_extract(data,'$.components') IS NOT NULL");
  assertGE(withComp.n, 2000);
  const noVerbal = execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type='spell' "
    + "AND json_extract(data,'$.components') IS NOT NULL "
    + "AND json_extract(data,'$.components') NOT LIKE '%V%'");
  assertGE(noVerbal.n, 50);  // there ARE spells castable without Verbal
  const src = readSource('spell-picker.js');
  assert(/class="sp-component"/.test(src),
    'spell-picker.js: no component <select> in the filter bar.');
  assert(/function buildSpellComponentIndex/.test(src),
    'spell-picker.js: buildSpellComponentIndex missing.');
  assert(/spellPassesComponentFilter/.test(src),
    'spell-picker.js: component has/lacks test missing.');
});

test('power-picker: display filter (data + wiring, 2026-06-16)', (db) => {
  const withDisp = execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type='power' "
    + "AND json_extract(data,'$.display') IS NOT NULL");
  assertGE(withDisp.n, 300);
  const visual = execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type='power' "
    + "AND LOWER(json_extract(data,'$.display')) LIKE '%visual%'");
  assertGE(visual.n, 100);
  const src = readSource('power-picker.js');
  assert(/class="pp-display"/.test(src),
    'power-picker.js: no display <select> in the filter bar.');
  assert(/rec\.display/.test(src),
    'power-picker.js: refresh() does not filter on rec.display.');
});

// ---- tests: NEW capabilities (tags, errata, spell-access provenance) ------

test('tags: query feats by combat-maneuver tag', (db) => {
  const rows = execAll(db,
    'SELECT e.name, e.source FROM entry e '
    + 'JOIN tag t ON t.entry_id = e.id '
    + 'WHERE t.tag = ? AND e.type = ?',
    ['combat-maneuver', 'feat']);
  assertGE(rows.length, 60);
});

test('tags: spells by school via tag mirror', (db) => {
  const rows = execAll(db,
    'SELECT e.name FROM entry e JOIN tag t ON t.entry_id = e.id '
    + "WHERE t.tag = 'evocation' AND e.type = 'spell'");
  assertGE(rows.length, 200);
});

test('errata: applied errata count', (db) => {
  const r = execOne(db,
    'SELECT COUNT(*) AS n FROM errata WHERE applied = 1');
  assertGE(r.n, 100);
});

test('errata: lookup errata for polymorph chain', (db) => {
  const rows = execAll(db,
    'SELECT e.name, er.kind, er.field FROM entry e '
    + 'JOIN errata er ON er.entry_id = e.id '
    + 'WHERE e.name LIKE ?', ['%olymorph%']);
  assertGE(rows.length, 1);
});

test('spell-access: Spellthief derived spells', (db) => {
  const rows = execAll(db,
    'SELECT e.name, scl.level, scl.provenance '
    + 'FROM entry e JOIN spell_class_level scl ON scl.entry_id = e.id '
    + "WHERE scl.class_name = 'Spellthief' "
    + 'ORDER BY e.name LIMIT 5');
  assertNotEmpty(rows);
  for (const r of rows) {
    assert(r.provenance.startsWith('derived'));
  }
});

test('spell-access: Beguiler has both native + derived', (db) => {
  const rows = execAll(db,
    'SELECT scl.provenance, COUNT(*) AS n '
    + 'FROM entry e JOIN spell_class_level scl ON scl.entry_id = e.id '
    + "WHERE scl.class_name = 'Beguiler' "
    + 'GROUP BY scl.provenance');
  assertGE(rows.length, 1);
  const total = rows.reduce((s, r) => s + r.n, 0);
  assertGE(total, 80);
});

// ---- tests: universal lookup modal ---------------------------------------

// The lookup modal builds its index from two queries at DB.ready.
// Both are verbatim from lookup.js#buildIndex.
test('lookup: cross-type index covers all major types', (db) => {
  const rows = execAll(db,
    "SELECT id, name, type, source FROM entry WHERE name IS NOT NULL");
  // Every entry in the DB should be searchable — the modal lists
  // ~10,500 today and we expect that to keep growing.
  assertGE(rows.length, 10000);
  // At least one row for each primary type the modal shows chips for.
  const seen = new Set(rows.map(r => r.type));
  for (const t of ['spell', 'feat', 'item', 'creature', 'rule',
                   'class', 'prc', 'race']) {
    assert(seen.has(t), `expected at least one '${t}' entry in lookup index`);
  }
});

test('lookup: type counts populated for chip strip', (db) => {
  const rows = execAll(db,
    "SELECT type, COUNT(*) AS n FROM entry " +
    "WHERE name IS NOT NULL GROUP BY type");
  // Sanity-check the chip-strip primary types: each should have a
  // user-visible number of rows (spells/feats/items dominate).
  const map = new Map(rows.map(r => [r.type, r.n]));
  assertGE(map.get('spell') || 0, 1000);
  assertGE(map.get('feat')  || 0, 500);
  assertGE(map.get('rule')  || 0, 100);
});

test('lookup: tag fanout query returns rows per entry', (db) => {
  // lookup.js#buildIndex does `SELECT entry_id, tag FROM tag` to build
  // a Map<entry_id, Set<tag>>. Verify the table has columns the code
  // expects and that the join distribution is plausible.
  const rows = execAll(db,
    "SELECT entry_id, tag FROM tag LIMIT 100");
  assertNotEmpty(rows);
  for (const r of rows) {
    assert(typeof r.entry_id === 'number',
      'tag.entry_id should be an integer');
    assert(r.tag && typeof r.tag === 'string',
      'tag.tag should be a non-empty string');
  }
  // At least 200 distinct entries are tagged — this powers the
  // `tag:mind-affecting` prefix syntax.
  const distinct = execOne(db,
    "SELECT COUNT(DISTINCT entry_id) AS n FROM tag");
  assertGE(distinct.n, 200);
});

test('lookup: errata badge index covers known applied entries', (db) => {
  // The badge module's buildIndex JOINs errata to entry (it needs
  // type/version/name for the cross-printing family map). Run the
  // verbatim query, and keep the table-health + orphan-FK checks.
  const idx = execAll(db,
    "SELECT er.entry_id, er.applied, e.type, e.version, e.name "
    + "FROM errata er JOIN entry e ON e.id = er.entry_id");
  assertGE(idx.length, 100);
  const counts = execOne(db,
    "SELECT " +
    "  COUNT(*) AS total, " +
    "  SUM(CASE WHEN applied = 1 THEN 1 ELSE 0 END) AS n_applied, " +
    "  COUNT(DISTINCT entry_id) AS n_entries " +
    "FROM errata");
  assertGE(counts.total, 100);
  assertGE(counts.n_applied, 50);
  assertGE(counts.n_entries, 100);
  const orphans = execOne(db,
    "SELECT COUNT(*) AS n FROM errata " +
    "WHERE entry_id NOT IN (SELECT id FROM entry)");
  assert(orphans.n === 0,
    `errata has ${orphans.n} orphan entry_id references`);
});

test('lookup: errata popover query returns ordered records', (db) => {
  // openPopover() runs this query with a dynamic IN over the
  // same-(type, version, name) family ids. The ORDER BY puts
  // applied rows first, then groups by kind+field for readability.
  const firstEntryWithErrata = execOne(db,
    "SELECT entry_id FROM errata WHERE applied = 1 LIMIT 1");
  assert(firstEntryWithErrata, 'expected at least one applied errata');
  const records = execAll(db,
    "SELECT source, kind, field, from_text, to_text, applied, note " +
    "FROM errata WHERE entry_id IN (?) " +
    "ORDER BY applied DESC, kind, field",
    [firstEntryWithErrata.entry_id]);
  assertNotEmpty(records);
  // Applied rows must come before advisory.
  let seenAdvisory = false;
  for (const r of records) {
    if (!r.applied) seenAdvisory = true;
    if (seenAdvisory && r.applied) {
      throw new Error('applied row appeared after advisory in popover order');
    }
  }
});

// Load the REAL lookup.js render functions in Node. The module is an
// IIFE that defers init() when document.readyState === 'loading', so a
// stub document with that readyState lets us pull window.Lookup without
// a DOM. Pill resolution (renderPrereqWithPills → resolveSeeAlsoEntry)
// hits DB, so we back the stub with the real sql.js handle.
let _lookupReqCache = null;
function loadLookupReqRenderer(db) {
  if (_lookupReqCache) return _lookupReqCache;
  const dbStub = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => execOne(db, sql, params),
    ready: Promise.resolve(),
  };
  const win = { DB: dbStub };
  const doc = {
    readyState: 'loading',          // defers init() — no DOM needed
    addEventListener: () => {}, removeEventListener: () => {},
    querySelector: () => null, getElementById: () => null,
    createElement: () => ({ style: {}, classList: { add() {}, toggle() {} },
      setAttribute() {}, appendChild() {}, addEventListener() {} }),
    body: { appendChild: () => {} },
  };
  const src = fs.readFileSync(path.join(ROOT, 'lookup.js'), 'utf8');
  const fn = new Function('window', 'document', 'DB',
    src + '\n;return window.Lookup;');
  _lookupReqCache = fn(win, doc, dbStub);
  return _lookupReqCache;
}

// PrC/class entry requirements ship in several shapes (Capitalized
// dict, lowercase/snake walked dict, labeled string, a `prerequisites`
// fallback). The string shapes used to render NOTHING in both the
// lookup modal and the class-picker info panel — the "walked-book PrC
// requirements don't show up" bug (2026-06-24).
//
// The CURE was build-side: normalize_schema.py now canonicalizes
// requirements to a Cap-keyed dict DB-wide, so string/snake shapes no
// longer exist in shipped data. The read-side renderer KEEPS its shape
// tolerance as defense-in-depth (homebrew / post-build entries can
// still be strings). This test verifies BOTH: every DB requirements
// renders, AND the renderer still tolerates a synthetic string input.
test('lookup: renderEntryRequirements renders every shape', (db) => {
  const L = loadLookupReqRenderer(db);
  assert(typeof L.renderEntryRequirements === 'function',
    'Lookup.renderEntryRequirements must be exported');
  // 1. Every prc/class entry that has requirements renders a block,
  //    with no raw-object leak. (Filter in JS — SQLite json1 is
  //    stricter than JS JSON.parse and throws on a few blobs.)
  const rows = execAll(db,
    "SELECT name, data FROM entry WHERE type IN ('prc','class')");
  let nReq = 0;
  for (const r of rows) {
    let d; try { d = JSON.parse(r.data || '{}'); } catch { continue; }
    const hasReq = (d.requirements && typeof d.requirements === 'object'
        && Object.keys(d.requirements).some(k => k[0] !== '_'
            && d.requirements[k] != null && d.requirements[k] !== ''))
      || (typeof d.requirements === 'string' && d.requirements.trim())
      || (typeof d.prerequisites === 'string' && d.prerequisites.trim());
    if (!hasReq) continue;
    nReq++;
    const html = L.renderEntryRequirements(d) || '';
    assert(html.includes('lookup-class-requirements'),
      `${r.name}: requirements should render a block`);
    assert(!html.includes('[object Object]'), `${r.name}: no raw object leak`);
  }
  assertGE(nReq, 300);
  // 2. Read-side tolerance is still in place: a synthetic string and a
  //    snake-keyed dict both render (defense-in-depth for homebrew /
  //    post-build entries the build-side canon never touched).
  const fromStr = L.renderEntryRequirements(
    { requirements: 'Alignment: Any lawful. Skills: Tumble 5 ranks. '
      + 'Feats: Dodge, Mobility.' }) || '';
  assert(/<b>Skills:<\/b>/.test(fromStr) && /lookup-see-also-pill/.test(fromStr),
    'renderer must still parse a labeled string into a pilled block');
  const fromSnake = L.renderEntryRequirements(
    { requirements: { base_attack_bonus: '+5', feats: 'Iron Will' } }) || '';
  assert(/<b>Base Attack Bonus:<\/b>/.test(fromSnake),
    'renderer must still pretty-label a snake-keyed dict');
});

test('lookup: requirements never leak snake_case labels', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db,
    "SELECT name, data FROM entry WHERE type IN ('prc','class')");
  for (const r of rows) {
    let d; try { d = JSON.parse(r.data || '{}'); } catch { continue; }
    const html = L.renderEntryRequirements(d) || '';
    assert(!/<b>[a-z_]+_[a-z_]+:<\/b>/.test(html),
      `${r.name}: snake_case label leaked into output`);
  }
});

test('lookup: walked lowercase-dict requirements pretty-label + pillify feats', (db) => {
  const L = loadLookupReqRenderer(db);
  const r = execOne(db,
    "SELECT data FROM entry WHERE name='Leviathan Hunter' "
    + "AND type='prc' LIMIT 1");
  assert(r, 'Leviathan Hunter (Stormwrack walked PrC) should exist');
  const html = L.renderEntryRequirements(JSON.parse(r.data)) || '';
  assert(/<b>Base Attack Bonus:<\/b>/.test(html),
    'base_attack_bonus should render as "Base Attack Bonus:"');
  assert(/lookup-see-also-pill/.test(html), 'lowercase feats should pillify');
});

test('lookup: requirements falls back to prerequisites string field', (db) => {
  const L = loadLookupReqRenderer(db);
  const r = execOne(db,
    "SELECT data FROM entry WHERE name='Cerebrex' LIMIT 1");
  assert(r, 'Cerebrex (Dragon Compendium, prerequisites-only) should exist');
  const html = L.renderEntryRequirements(JSON.parse(r.data)) || '';
  assert(html.includes('lookup-class-requirements'),
    'prerequisites string should render when requirements is absent');
});

test('lookup: empty requirements dict renders nothing (no bare header)', (db) => {
  const L = loadLookupReqRenderer(db);
  const r = execOne(db,
    "SELECT data FROM entry WHERE name='Warlock' AND type='class' LIMIT 1");
  assert(r, 'Warlock base class should exist');
  const html = L.renderEntryRequirements(JSON.parse(r.data)) || '';
  assert(html.trim() === '',
    'base class with {} requirements must render no Requirements block');
});

// creature.spell_like_abilities canon is a structured list (2026-06-25),
// but two row shapes exist (per-ability + frequency-grouped) and a couple
// of misfiled entries are still strings. formatSLAs must render all three
// without leaking "[object Object]" (the bug the old formatValue path had).
test('lookup: formatSLAs renders both row shapes + string', (db) => {
  const L = loadLookupReqRenderer(db);
  assert(typeof L.formatSLAs === 'function', 'Lookup.formatSLAs exported');
  const perAbility = L.formatSLAs([
    { ability: 'aid', frequency: '3/day' },
    { ability: 'poison', frequency: '1/day', dc: 18 },
  ]);
  assert(/aid \(3\/day\)/.test(perAbility) && /poison \(1\/day, DC 18\)/.test(perAbility),
    'per-ability rows render ability (freq, DC)');
  const grouped = L.formatSLAs([
    { frequency: '1/day (CL 20th)', abilities: ['blasphemy (DC 23)', 'desecrate'] },
  ]);
  assert(/1\/day \(CL 20th\): blasphemy/.test(grouped),
    'grouped rows render freq: abilities');
  assert(L.formatSLAs('At will: obscuring mist') === 'At will: obscuring mist',
    'string passes through');
  // Canonical structured spell_likes keys (spell_name / save_dc_formula).
  const spellLikes = L.formatSLAs([
    { spell_name: 'confusion', frequency: '1/day', save_dc_formula: 'DC 16',
      caster_level_formula: 10 },
  ]);
  assert(/confusion \(1\/day, DC 16\)/.test(spellLikes),
    'spell_likes-shape rows render (spell_name + save_dc_formula)');
  assert(!/\[object Object\]/.test(perAbility + grouped + spellLikes),
    'no [object Object] leak');
});

// DB-wide: every structured spell_like_abilities renders cleanly.
test('lookup: DB spell_like_abilities all render without object leak', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db, "SELECT name, data FROM entry WHERE type='creature'");
  let nStruct = 0;
  for (const r of rows) {
    let d; try { d = JSON.parse(r.data || '{}'); } catch { continue; }
    if (!d.spell_like_abilities) continue;
    const out = L.formatSLAs(d.spell_like_abilities);
    assert(!/\[object Object\]/.test(out), `${r.name}: SLA render leaked object`);
    if (Array.isArray(d.spell_like_abilities)) nStruct++;
  }
  // FLOOR LOWERED 150 -> 100 on 2026-09-02, and the reason matters: the test
  // did not start failing because something broke, but because the DB it was
  // calibrated against deliberately changed. The load-bearing assertion is the
  // no-object-leak check INSIDE the loop, which still runs over every row; this
  // floor only guards against the query silently matching nothing.
  //
  // 200 -> 125 structured, and the drop is fully accounted for: Draconomicon's
  // legacy layer held 144 PER-AGE dragon entries (12 varieties x 12 age
  // categories), most carrying spell-like abilities. The v3 walk stores true
  // dragons ONE ENTRY PER VARIETY with a per-age table, matching how MM I
  // already did it, so those 144 became 12 (8 with SLAs). A further 5 sit in
  // the 131 pre-built NPCs held back pending an `npc` entry type — when those
  // land they will be type='npc', so this query will not see them again.
  assertGE(nStruct, 100);  // 125 structured today (was 200 pre-Draconomicon-walk)
});

// ---- tests: class-picker multiclass advancement metadata -----------------
//
// Failure modes these tests guard against (real bugs we hit in May 2026):
//
//   1. Sha'ir wasn't in SPELLCASTING_TYPE. A PrC that advances arcane
//      casting (e.g. Durthan) couldn't pick Sha'ir as a target, so the
//      Sha'ir's effective caster level was never bumped.
//   2. Durthan + Sand Shaper class_features describe casting advancement
//      in prose ("at each X level, gain spells per day as if leveling
//      in a previous arcane class") without the canonical "+1 level of
//      existing X spellcasting class" marker in class_table.special.
//      Source A regex in class-picker missed them, HARDCODED_ADVANCERS
//      didn't list them, so advancement was silently lost.

const CLASS_PICKER_SRC = fs.readFileSync(
  path.join(ROOT, 'class-picker.js'), 'utf8'
);
const LIVE_PUBLISH_SRC = fs.readFileSync(
  path.join(ROOT, 'live-publish.js'), 'utf8'
);

// ---- tests: schema-7 blast-rider discrimination --------------------------
//
// The one place the schema-7 publish GUESSES is BLAST_DICE_RE, which decides
// whether a special-abilities row is an additive rider on the eldritch blast.
// Everything else in that block reads the DOM.
//
// The first version of this regex accepted UNSIGNED dice, and running it over
// all 400 saved characters (rather than a fixture built from the one row that
// motivated it) showed it matching `[Warlock 9] Eldritch blast 5d6` — the
// character's BASE blast, stated in the special-abilities list. Publishing
// that as a rider means a consumer folding riders into damage computes
// 5d6 + 5d6 + 4d6 for a blast that is 9d6. Wrong, silently, mid-combat.
//
// The cases below are the real strings that broke it, kept as the guard.
test('live-publish: BLAST_DICE_RE separates additive riders from totals', () => {
  const m = /var BLAST_DICE_RE = (\/.*\/i);/.exec(LIVE_PUBLISH_SRC);
  assert(m, 'BLAST_DICE_RE not found in live-publish.js — did it get renamed?');
  const RE = eval(m[1]);

  // Must parse: a rider that ADDS, written the way the books write it.
  for (const [text, dice] of [
    ['[Hellfire Warlock 2] Hellfire blast +4d6', '+4d6'],
    ['[Hellfire Warlock 3] Hellfire blast +6d6', '+6d6'],
    ['Hellfire blast +2d6', '+2d6'],
  ]) {
    const r = RE.exec(text);
    assert(r, `expected a rider match for ${JSON.stringify(text)}`);
    assert(r[2].replace(/\s+/g, '') === dice,
      `expected dice ${dice} from ${JSON.stringify(text)}, got ${r[2]}`);
  }

  // Must NOT parse. The first four are TOTALS, not additions — the base blast
  // and unrelated "<x> blast" abilities on real saved characters.
  for (const text of [
    '[Warlock 9] Eldritch blast 5d6',
    'Eldritch Blast (1d6)',
    'Ice Blast (2d6 cold, DC 17)',
    'Mind Blast (DC 22)',
    'Sneak attack +2d6',
    '[Scout 1] Skirmish (+1d6)',
    'Hellrime Blast',
    '[Warlock 3] DR 1/cold iron',
  ]) {
    assert(!RE.exec(text),
      `${JSON.stringify(text)} must NOT parse as a blast rider, but it did`);
  }
});

// ---- tests: weapon → damage-calculator die seeding ------------------------
//
// report rmt4j1oxc-a89y. The item picker now seeds the damage calculator's die
// box when it adds a weapon. The only judgement in that path is calcDieFor,
// which decides when the DB's damage string IS a single die expression — so
// it is checked against the shapes the DB really holds, and against the DB
// itself, rather than against invented strings.
const ITEM_PICKER_SRC = fs.readFileSync(path.join(ROOT, 'item-picker.js'), 'utf8');

function loadCalcDieFor() {
  const m = /function calcDieFor\(damage\) \{[\s\S]*?\n    \}/.exec(ITEM_PICKER_SRC);
  assert(m, 'calcDieFor not found in item-picker.js — did it get renamed?');
  // Declare it inside the eval scope, then hand back the binding.
  return eval(`${m[0]}\ncalcDieFor;`);
}

test('item-picker: calcDieFor fills only unambiguous die expressions', () => {
  const calcDieFor = loadCalcDieFor();
  for (const [input, expected] of [
    ['1d8', '1d8'], ['2d4', '2d4'], ['d6', 'd6'],
    // Double weapon, both ends alike — one answer, so give it.
    ['1d6/1d6', '1d6'], ['1d8/1d8', '1d8'],
    // Double weapon, ends differ — WHICH end? Refuse rather than pick.
    ['1d8/1d6', null], ['1d6/1d4', null],
    // Not a die at all.
    ['1', null], ['', null], ['Smoke (see text)', null],
    ['2d6 (single stick; +1d6 per additional bound stick, max 10d6)', null],
  ]) {
    const got = calcDieFor(input);
    assert(got === expected,
      `calcDieFor(${JSON.stringify(input)}) = ${JSON.stringify(got)}, ` +
      `expected ${JSON.stringify(expected)}`);
  }
});

test('item-picker: calcDieFor never returns a non-die for any real weapon', (db) => {
  const calcDieFor = loadCalcDieFor();
  const rows = execAll(db,
    "SELECT name, json_extract(data, '$.damage_medium') AS dmg FROM entry " +
    "WHERE json_extract(data, '$.damage_medium') IS NOT NULL");
  assertGE(rows.length, 100, `expected 100+ weapons with damage, got ${rows.length}`);
  const bad = [];
  let filled = 0;
  for (const r of rows) {
    const got = calcDieFor(r.dmg);
    if (got == null) continue;
    filled++;
    // Whatever it returns must be a bare die expression — this is the
    // property that keeps a prose string out of a numeric box.
    if (!/^\d*d\d+$/i.test(got)) bad.push(`${r.name}: ${JSON.stringify(r.dmg)} -> ${JSON.stringify(got)}`);
  }
  assert(bad.length === 0,
    `calcDieFor returned a non-die for ${bad.length} weapon(s):\n  ` +
    bad.join('\n  '));
  assertGE(filled, rows.length * 0.8,
    `expected calcDieFor to fill 80%+ of real weapons, filled ${filled}/${rows.length}`);
});

// Pull the keys from HARDCODED_ADVANCERS and SPELLCASTING_TYPE without
// requiring class-picker.js as a module (it's an IIFE).
function extractObjectKeys(src, varName) {
  const re = new RegExp(
    `const\\s+${varName}\\s*=\\s*\\{([\\s\\S]*?)\\n\\s*\\};`, 'm'
  );
  const m = src.match(re);
  if (!m) return new Set();
  // Capture every `"Name":` or `'Name':` key. Use alternation so keys
  // containing the opposite quote character (e.g. `"Sha'ir"`) match
  // correctly — a single character class can't handle both quote
  // styles simultaneously.
  const body = m[1];
  const keys = new Set();
  const keyRe = /(?:"([^"\n]+?)"|'([^'\n]+?)')\s*:/g;
  let km;
  while ((km = keyRe.exec(body)) !== null) keys.add(km[1] || km[2]);
  return keys;
}

const HARDCODED_ADVANCERS_KEYS = extractObjectKeys(
  CLASS_PICKER_SRC, '_FALLBACK_HARDCODED_ADVANCERS'
);
const SPELLCASTING_TYPE_KEYS = extractObjectKeys(
  CLASS_PICKER_SRC, '_FALLBACK_SPELLCASTING_TYPE'
);
const CASTER_STYLE_KEYS = extractObjectKeys(
  CLASS_PICKER_SRC, '_FALLBACK_CASTER_STYLE'
);
// The non-spell advancement pillars. The wiring audit below covers these
// too — it used to check the spell pillar only, which is how Hellfire
// Warlock stayed unwired while the suite ran green (2026-08-22).
const INVOCATION_ADVANCERS_KEYS = extractObjectKeys(
  CLASS_PICKER_SRC, '_FALLBACK_INVOCATION_ADVANCERS'
);
const MYSTERY_ADVANCERS_KEYS = extractObjectKeys(
  CLASS_PICKER_SRC, '_FALLBACK_MYSTERY_ADVANCERS'
);

// Extract `KEY: 'value'` pairs from an object literal in source. Returns
// a Map<keyName, valueString>. Used to verify CASTER_STYLE values
// against the DB descriptions.
function extractObjectMap(src, varName) {
  const re = new RegExp(
    `const\\s+${varName}\\s*=\\s*\\{([\\s\\S]*?)\\n\\s*\\};`, 'm'
  );
  const m = src.match(re);
  if (!m) return new Map();
  const body = m[1];
  const map = new Map();
  // Match `"KEY": 'VALUE'` or `'KEY': "VALUE"` (single string value).
  const re2 = /(?:"([^"\n]+?)"|'([^'\n]+?)')\s*:\s*(?:"([^"\n]+?)"|'([^'\n]+?)')/g;
  let km;
  while ((km = re2.exec(body)) !== null) {
    const key = km[1] || km[2];
    const val = km[3] || km[4];
    map.set(key, val);
  }
  return map;
}

const CASTER_STYLE_MAP = extractObjectMap(CLASS_PICKER_SRC, '_FALLBACK_CASTER_STYLE');

test('class-picker: HARDCODED_ADVANCERS keys extracted from source', () => {
  // Sanity-check the extractor itself — if this fails the rest of the
  // class-picker tests are bogus.
  assertGE(HARDCODED_ADVANCERS_KEYS.size, 15,
    `expected >= 15 hardcoded advancers, got ${HARDCODED_ADVANCERS_KEYS.size}`);
  for (const known of ['Mystic Theurge', 'Archmage', 'Loremaster',
                       'Arcane Trickster', 'Durthan', 'Sand Shaper']) {
    assert(HARDCODED_ADVANCERS_KEYS.has(known),
      `HARDCODED_ADVANCERS should contain '${known}'`);
  }
});

test('class-picker: SPELLCASTING_TYPE keys extracted from source', () => {
  assertGE(SPELLCASTING_TYPE_KEYS.size, 20);
  for (const known of ['Wizard', 'Cleric', 'Psion', "Sha'ir"]) {
    assert(SPELLCASTING_TYPE_KEYS.has(known),
      `SPELLCASTING_TYPE should contain '${known}'`);
  }
});

// Test A: every PrC whose class_features prose mentions casting
// advancement language must be catchable by either the Source A regex
// (canonical marker in class_table.special) OR the HARDCODED_ADVANCERS
// list. Otherwise the picker silently drops the advancement when the
// PrC is applied alongside a spellcasting base class.
test('class-picker: every advancer PrC is wired (Source A regex or HARDCODED_ADVANCERS)', (db) => {
  const rows = execAll(db,
    "SELECT name, " +
    "json_extract(data, '$.class_features') AS features_json, " +
    "json_extract(data, '$.class_table')    AS table_json, " +
    // The DB's resolved advancement specs. Since DB build 2026-10-07 the
    // spell marker lives in the row's `spellcasting` cell, not `special`, and
    // every advancer ships a DERIVED `advancement` — so this is now the
    // primary wiring and "Source A" below is the fallback for an older blob.
    // (test_class_audit.js has accepted these fields since it was written;
    // this test had not, and would have reported ~130 classes as unwired.)
    "(json_extract(data, '$.advancement') IS NOT NULL " +
    " OR json_extract(data, '$.maneuver_advancement') IS NOT NULL " +
    " OR json_extract(data, '$.invocation_advancement') IS NOT NULL " +
    " OR json_extract(data, '$.mystery_advancement') IS NOT NULL" +
    " OR json_extract(data, '$.meldshaping_advancement') IS NOT NULL) AS has_db_spec " +
    "FROM entry WHERE type = 'prc'");

  // Match "as if [pronoun] gained a level" — historical pattern that
  // misses "as if she HAD also gained a level" (the canonical PHB
  // phrasing used by Eldritch Knight + 38 others). The stricter
  // version of this regex lives in test_class_audit.js as a separate
  // audit that REPORTS the misses without failing this smoke test;
  // wiring all 39 is a multi-commit triage effort.
  const ADVANCE_VERB = new RegExp(
    'as if (?:had |she |he |you |they )?(?:also )?gained? a level' +
    '|as if leveling in' +
    '|advances? (?:your |her |his )?(?:arcane|divine|psionic|spellcasting)' +
    '|\\+\\s*1\\s*level\\s+of\\s+(?:your\\s+|her\\s+|his\\s+)?existing',
    'i'
  );
  const SPELL_NOUN = new RegExp(
    'spells per day|caster level|spells known|spellcasting class' +
    '|spellcasting ability|manifester level|powers known|power points',
    'i'
  );
  // The canonical marker the class-picker's Source A scans for.
  const CANONICAL_MARKER = new RegExp(
    '\\+\\s*1\\s*level\\s+of\\s+existing\\s+' +
    '(?:arcane|divine|manifesting|psionic)\\s+' +
    '(?:spellcasting|manifesting)?\\s*class',
    'i'
  );

  const missed = [];
  for (const r of rows) {
    let features = [];
    try { features = JSON.parse(r.features_json || '[]'); } catch (e) {}
    const text = features.map(f =>
      (f.name || '') + ' ' + (f.description || '')
    ).join(' ');
    const looksLikeAdvancer = ADVANCE_VERB.test(text) && SPELL_NOUN.test(text);
    if (!looksLikeAdvancer) continue;

    let table = [];
    try { table = JSON.parse(r.table_json || '[]'); } catch (e) {}
    const tableSpecials = table.map(t => t.special || '').join(' ');
    const hasCanonical = CANONICAL_MARKER.test(tableSpecials);

    if (r.has_db_spec) continue;                           // DB spec (primary)
    if (hasCanonical) continue;                            // Source A catches it
    if (HARDCODED_ADVANCERS_KEYS.has(r.name)) continue;    // Source B catches it
    missed.push(r.name);
  }

  assert(missed.length === 0,
    `${missed.length} PrC(s) describe spell-advancement in their ` +
    `class_features prose but aren't wired into class-picker:\n  ` +
    missed.sort().join('\n  ') +
    `\nFix: either add the canonical "+1 level of existing X spellcasting ` +
    `class" marker to that PrC's class_table.special at the DB level ` +
    `(preferred), or register the PrC in HARDCODED_ADVANCERS in ` +
    `class-picker.js.`);
});

// The same audit for the INVOCATION and MYSTERY pillars, which the one
// above cannot see. Added 2026-08-22, after Hellfire Warlock turned out to
// be unwired while the suite ran 348-green.
//
// It needed to be a separate test rather than a widening, because the audit
// above misses this class of PrC in FOUR independent ways and each fix would
// have collateral:
//
//   1. it reads `class_table.special`; Hellfire Warlock's advancement text
//      lives in `class_table.spells_per_day`
//   2. CANONICAL_MARKER's vocabulary is arcane|divine|manifesting|psionic;
//      the text says "existing INVOKING class"
//   3. SPELL_NOUN has "spells known" but not "invocations known" /
//      "invoker level"
//   4. ADVANCE_VERB allows exactly ONE token after "as if" — so it matches
//      "as if she gained a level" but NOT "as if you HAD also gained a
//      level", which is what the Invoking feature actually says
//
// Loosening (4) in place would surface the 39-PrC spell-pillar backlog the
// test above deliberately defers, turning one real bug into a red suite
// nobody can land. So: narrow scope, correct vocabulary, real assertion.
test('class-picker: every invocation/mystery advancer PrC is wired', (db) => {
  const rows = execAll(db,
    "SELECT name, " +
    "json_extract(data, '$.class_table')            AS table_json, " +
    "json_extract(data, '$.class_features')         AS features_json, " +
    "json_extract(data, '$.invocation_advancement') AS inv_adv, " +
    "json_extract(data, '$.mystery_advancement')    AS myst_adv " +
    "FROM entry WHERE type = 'prc'");

  // Deliberately permissive about what follows "as if" — this is the
  // fix for miss (4), scoped to the two pillars so it cannot resurface
  // the spell-pillar backlog.
  const ADVANCE_VERB = new RegExp(
    'as if (?:(?:you|she|he|they|it) )?(?:had )?(?:also )?gained? a level' +
    '|as if leveling in' +
    '|\\+\\s*1\\s*level\\s+of\\s+(?:your\\s+|her\\s+|his\\s+)?existing' +
    '|advances? (?:your |her |his )?(?:invocation|mystery|shadowcast)',
    'i'
  );
  const INVOCATION_NOUN =
    /existing invoking|invoking class|invocations? known|invoker level/i;
  const MYSTERY_NOUN =
    /existing (?:shadowcasting|mystery)|mysteries known|mystery level/i;

  const missed = [];
  for (const r of rows) {
    let features = [], table = [];
    try { features = JSON.parse(r.features_json || '[]'); } catch (e) {}
    try { table = JSON.parse(r.table_json || '[]'); } catch (e) {}
    // The WHOLE table, every column — not `.special` alone. That single
    // choice is miss (1), and it is the one that would silently recur.
    const text = features.map(f => (f.name || '') + ' ' + (f.description || ''))
      .join(' ') + ' ' + JSON.stringify(table);

    if (!ADVANCE_VERB.test(text)) continue;

    if (INVOCATION_NOUN.test(text) &&
        r.inv_adv == null && !INVOCATION_ADVANCERS_KEYS.has(r.name)) {
      missed.push(`${r.name} (invocation pillar)`);
    }
    if (MYSTERY_NOUN.test(text) &&
        r.myst_adv == null && !MYSTERY_ADVANCERS_KEYS.has(r.name)) {
      missed.push(`${r.name} (mystery pillar)`);
    }
  }

  assert(missed.length === 0,
    `${missed.length} PrC(s) advance the invocation/mystery pillar but ` +
    `aren't wired:\n  ` + missed.sort().join('\n  ') +
    `\nFix: add the PrC to INVOCATION_ADVANCEMENT_METADATA / ` +
    `MYSTERY_ADVANCEMENT_METADATA in the DB project's _class_metadata.py ` +
    `and rebuild (preferred), or register it in ` +
    `_FALLBACK_INVOCATION_ADVANCERS / _FALLBACK_MYSTERY_ADVANCERS in ` +
    `class-picker.js.`);
});

// Test 2b: every arcane/divine class in SPELLCASTING_TYPE must also have
// a CASTER_STYLE classification. Ultimate Magus (and any future PrC
// that requires specific styles) keys on this. Psionic classes are
// excluded — UM doesn't advance psionics and "prepared/spontaneous"
// doesn't map cleanly onto power-point manifesting.
test('class-picker: every arcane/divine caster in SPELLCASTING_TYPE has a CASTER_STYLE', () => {
  // SPELLCASTING_TYPE values can be 'arcane' / 'divine' / 'psionic' or
  // an array. Re-extract value text from source so we can filter.
  const typeMap = extractObjectMap(CLASS_PICKER_SRC, '_FALLBACK_SPELLCASTING_TYPE');
  // Plus array-valued entries (Sha'ir = ['arcane','divine']).
  const arrRe = /(?:"([^"\n]+?)"|'([^'\n]+?)')\s*:\s*\[([^\]]*)\]/g;
  const typeMatch = CLASS_PICKER_SRC.match(
    /const\s+SPELLCASTING_TYPE\s*=\s*\{([\s\S]*?)\n\s*\};/m
  );
  const typeBody = typeMatch ? typeMatch[1] : '';
  let am;
  while ((am = arrRe.exec(typeBody)) !== null) {
    const key = am[1] || am[2];
    const arrText = am[3].toLowerCase();
    // Any of arcane/divine in the array → key is arcane/divine.
    if (/arcane|divine/.test(arrText)) typeMap.set(key, 'arcane');
  }

  const missing = [];
  for (const [className, type] of typeMap.entries()) {
    if (type === 'psionic') continue;
    if (!CASTER_STYLE_KEYS.has(className)) missing.push(className);
  }
  assert(missing.length === 0,
    `${missing.length} arcane/divine class(es) in SPELLCASTING_TYPE ` +
    `lack a CASTER_STYLE classification:\n  ` +
    missing.sort().join('\n  ') +
    `\nFix: add each to CASTER_STYLE in class-picker.js as either ` +
    `'prepared' or 'spontaneous'. Ultimate Magus (and any future PrC ` +
    `requiring specific casting styles) keys on this map to pick ` +
    `eligible targets.`);
});

// Test 2c: hand-coded CASTER_STYLE values must match what each class's
// own class_features description says. Catches drift if the DB updates
// or if a hand-edit got the wrong style. Heuristic — checks the
// "Spells" / "Spellcasting" feature text for prep/spont markers.
test('class-picker: CASTER_STYLE values match DB class_features descriptions', (db) => {
  // Some classes are intentionally hand-overridden — list here.
  const OVERRIDES = new Set([
    "Sha'ir",        // gen-fetched; rules-ambiguous, hand-pinned to prepared
    "Shugenja",      // corpus-confirmed SPONTANEOUS ("cast any spell he knows without
                     // preparing it"); the "the way a wizard or a cleric must" contrast
                     // phrasing trips the prepared-regex. CDiv walk 2026-07-11.
  ]);
  const mismatches = [];
  for (const [className, style] of CASTER_STYLE_MAP.entries()) {
    if (OVERRIDES.has(className)) continue;
    const row = execOne(db,
      "SELECT json_extract(data, '$.class_features') AS f " +
      "FROM entry WHERE name = ? AND type = 'class' LIMIT 1",
      [className]);
    if (!row || !row.f) continue;  // Class not in DB — skip
    let features = [];
    try { features = JSON.parse(row.f); } catch (e) { continue; }
    const spellFeat = features.find(f =>
      /^Spell(s|casting|book|s and )/i.test(f.name || ''));
    if (!spellFeat) continue;
    const desc = (spellFeat.description || '').toLowerCase();
    if (!desc) continue;
    // Decision tree mirroring how a player would read the rules:
    let dbStyle = null;
    if (/cast(s|ing)?\s+(\w+\s+)*spell(s)?\s+spontaneously|spontaneous(ly)?\s+(arcane|divine)/i.test(desc)) {
      dbStyle = 'spontaneous';
    } else if (/prepared|spellbook|prayerbook|prepare(d)?\s+in\s+advance/i.test(desc)) {
      dbStyle = 'prepared';
    } else if (/cast\s+any\s+spell\s+(she|he|they)\s+know(s)?\s+without\s+preparation/i.test(desc)) {
      dbStyle = 'spontaneous';
    }
    if (!dbStyle) continue;  // Description ambiguous — skip
    if (dbStyle !== style) {
      mismatches.push(`${className}: hand-coded '${style}' but DB says '${dbStyle}'`);
    }
  }
  assert(mismatches.length === 0,
    `CASTER_STYLE values disagree with DB descriptions:\n  ` +
    mismatches.join('\n  ') +
    `\nFix: either correct the hand-coded value in class-picker.js, ` +
    `or add the class to the OVERRIDES set in this test if the ` +
    `mismatch is intentional.`);
});

// Test B: every base class that looks like a spellcaster — by any of
// the data-shape heuristics — must be in SPELLCASTING_TYPE. Otherwise
// an advancing PrC applied alongside it can't pick it as a target.
test('class-picker: every base spellcaster class is in SPELLCASTING_TYPE', (db) => {
  const rows = execAll(db,
    "SELECT name, " +
    "json_extract(data, '$.class_table') AS table_json, " +
    "data AS data_json " +
    "FROM entry WHERE type = 'class'");

  // Heuristics: a class "looks like a spellcaster" if its data shape
  // shows any spell-progression evidence. Heterogeneous because the
  // manual-extraction schema isn't fully normalized — different books
  // encode it differently.
  // A "non-trivial" value: not null, not empty string / array / object,
  // not a placeholder dash. Many non-caster classes (Knight, Thug,
  // Swashbuckler, Generic Warrior) carry the schema keys with `null`
  // values — those should NOT count as evidence of spellcasting.
  function nonTrivial(v) {
    if (v == null) return false;
    if (typeof v === 'string') {
      const s = v.trim();
      return s !== '' && s !== '—' && s !== '-';
    }
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'object') return Object.keys(v).length > 0;
    return true;
  }
  function looksLikeSpellcaster(row) {
    let table = [];
    try { table = JSON.parse(row.table_json || '[]'); } catch (e) {}
    for (const t of table) {
      for (const k of ['spells_per_day', 'spells_known',
                       'power_points', 'powers_known', 'max_power_level']) {
        if (nonTrivial(t[k])) return true;
      }
    }
    let data = {};
    try { data = JSON.parse(row.data_json || '{}'); } catch (e) {}
    for (const [k, v] of Object.entries(data)) {
      if (!nonTrivial(v)) continue;
      if (/^(spell|spells)_(per_day|known)(_table)?$/i.test(k)) return true;
      if (/^(.+_)?spell_list$/i.test(k)) return true;
      if (/^power_list$|^power_points$|^manifesting/i.test(k)) return true;
      if (/^spell_access_rules$/i.test(k)) return true;
    }
    return false;
  }

  // Classes we DELIBERATELY exclude from the check — they have
  // spell-related data but aren't valid advancement targets:
  //   - "Generic Spellcaster": UA placeholder, not a real class.
  //   - "Kobold Paragon" (Races of the Dragon): its "Spells Per Day"
  //     column reads "+1 sorcerer level" — sorcerer-casting ADVANCEMENT
  //     notation, not a native spell progression. KP is an advancer, not
  //     a native caster, so it's correctly absent from SPELLCASTING_TYPE
  //     (no native panel: ensureCasterTab keys on the numeric table,
  //     which the string value doesn't produce).
  const EXCLUDE = new Set(['Generic Spellcaster', 'Kobold Paragon']);

  const missing = [];
  for (const r of rows) {
    if (EXCLUDE.has(r.name)) continue;
    if (!looksLikeSpellcaster(r)) continue;
    if (SPELLCASTING_TYPE_KEYS.has(r.name)) continue;
    missing.push(r.name);
  }

  assert(missing.length === 0,
    `${missing.length} base class(es) look like spellcasters but ` +
    `aren't in SPELLCASTING_TYPE:\n  ` +
    missing.sort().join('\n  ') +
    `\nFix: add each to SPELLCASTING_TYPE in class-picker.js with the ` +
    `right type ('arcane' / 'divine' / 'psionic'). PrCs that advance ` +
    `that type can then target the class.`);
});

// ---- tests: spell-adjacent subsystem sub-tab wiring ----------------------
//
// Beyond native spellcasting, the Spells tab hosts sub-tabs for the
// spell-adjacent subsystems: psionics, maneuvers, invocations (Warlock),
// vestige binding (Binder), and shadowcasting (Shadowcaster).
// ensureCasterTab auto-creates the right sub-tab when a class that uses
// one of these is applied; removeClass tears it down. These guards keep
// every such base class wired and the create/teardown sets in sync — a
// future book that adds a new invocation/vestige/mystery base class must
// register it, or this fails.

// Extract the string items of a `const NAME = new Set([ '…', '…' ])`
// literal from source. Parallels extractObjectKeys (which handles object
// literals); the subsystem class lists are Sets, not objects.
function extractSetItems(src, varName) {
  const re = new RegExp(
    `const\\s+${varName}\\s*=\\s*new Set\\(\\[([\\s\\S]*?)\\]\\)`, 'm');
  const m = src.match(re);
  if (!m) return new Set();
  const items = new Set();
  const itemRe = /(?:"([^"\n]+?)"|'([^'\n]+?)')/g;
  let im;
  while ((im = itemRe.exec(m[1])) !== null) items.add(im[1] || im[2]);
  return items;
}

const INVOCATION_USING_KEYS = extractSetItems(CLASS_PICKER_SRC, 'INVOCATION_USING_CLASSES');
const VESTIGE_USING_KEYS    = extractSetItems(CLASS_PICKER_SRC, 'VESTIGE_USING_CLASSES');
const MYSTERY_USING_KEYS    = extractSetItems(CLASS_PICKER_SRC, 'MYSTERY_USING_CLASSES');

test('class-picker: subsystem class sets contain the canonical base classes', () => {
  assert(INVOCATION_USING_KEYS.has('Warlock'),
    'INVOCATION_USING_CLASSES should contain Warlock');
  assert(VESTIGE_USING_KEYS.has('Binder'),
    'VESTIGE_USING_CLASSES should contain Binder');
  assert(MYSTERY_USING_KEYS.has('Shadowcaster'),
    'MYSTERY_USING_CLASSES should contain Shadowcaster');
});

test('class-picker: ensureCasterTab wires every spell-adjacent subsystem', () => {
  const src = CLASS_PICKER_SRC;
  // The three subsystems added 2026-06-07. Each must map its class-set
  // guard to an ensureSimpleCasterTab call of the right sub-tab type.
  for (const [set, type] of [
    ['INVOCATION_USING_CLASSES', 'invocations'],
    ['VESTIGE_USING_CLASSES',    'binding'],
    ['MYSTERY_USING_CLASSES',    'shadowcaster'],
  ]) {
    const re = new RegExp(
      `${set}\\.has\\(className\\)[\\s\\S]{0,260}?ensureSimpleCasterTab\\(\\s*'${type}'`);
    assert(re.test(src),
      `ensureCasterTab must route ${set} → ensureSimpleCasterTab('${type}', …)`);
  }
});

test('class-picker: removeClass tears down every auto-created sub-tab type', () => {
  // The teardown loop must list every type ensureCasterTab can create,
  // or removing the class orphans its tab (stray Invocations/Binding/
  // Shadowcasting tab). Pull the array literal that drives the teardown.
  const m = CLASS_PICKER_SRC.match(
    /Remove this class's spells tab[\s\S]*?for \(const type of \[([\s\S]*?)\]\)/);
  assert(m, 'removeClass teardown loop not found');
  const listed = new Set();
  const itemRe = /'([^']+)'/g;
  let im;
  while ((im = itemRe.exec(m[1])) !== null) listed.add(im[1]);
  for (const type of ['spellcasting', 'psionics', 'maneuvers',
                      'invocations', 'binding', 'shadowcaster']) {
    assert(listed.has(type),
      `removeClass teardown list missing '${type}' — removing such a ` +
      `class would orphan its Spells sub-tab.`);
  }
});

// DB-driven: every base class whose data signals a spell-adjacent
// subsystem must be registered in the corresponding class set. Mirrors
// the "every base spellcaster is in SPELLCASTING_TYPE" audit — catches a
// future book adding e.g. a second invocation-using base class that's
// left unwired (it would silently get no Spells sub-tab on apply).
test('class-picker: every invocation/vestige/mystery base class is wired', (db) => {
  const rows = execAll(db,
    "SELECT name, data FROM entry WHERE type = 'class'");
  const signals = [
    { set: INVOCATION_USING_KEYS, label: 'INVOCATION_USING_CLASSES',
      test: (l) => /eldritch blast|least invocation|invocations known/.test(l) },
    { set: VESTIGE_USING_KEYS, label: 'VESTIGE_USING_CLASSES',
      test: (l) => /bind a vestige|vestiges bound|max_vestige_level|soul binding/.test(l) },
    { set: MYSTERY_USING_KEYS, label: 'MYSTERY_USING_CLASSES',
      test: (l) => /mysteries known|apprentice mysteries|fundamental of shadow/.test(l) },
  ];
  const missing = [];
  for (const r of rows) {
    const low = (r.data || '').toLowerCase();
    for (const sig of signals) {
      if (sig.test(low) && !sig.set.has(r.name)) {
        missing.push(`${r.name} → ${sig.label}`);
      }
    }
  }
  assert(missing.length === 0,
    `${missing.length} base class(es) signal a spell-adjacent subsystem ` +
    `but aren't registered in the matching set:\n  ` +
    missing.sort().join('\n  ') +
    `\nFix: add each to the named Set in class-picker.js so ensureCasterTab ` +
    `creates its Spells sub-tab on apply (and removeClass tears it down).`);
});

// ---- tests: incarnum soulmeld-count auto-fill ----------------------------
//
// Incarnum meldshapers (Totemist/Incarnate/Soulborn) have no Spells
// sub-tab — soulmelds live on the Equipment tab — but applyClass copies
// their per-level {soulmelds, essentia, chakra_binds} into the Equipment
// counter fields. Guard the set + the wiring + completeness.

const INCARNUM_KEYS = extractSetItems(CLASS_PICKER_SRC, 'INCARNUM_CLASSES');

test('class-picker: INCARNUM_CLASSES contains the meldshaper base classes', () => {
  for (const known of ['Totemist', 'Incarnate', 'Soulborn']) {
    assert(INCARNUM_KEYS.has(known),
      `INCARNUM_CLASSES should contain '${known}'`);
  }
});

test('class-picker: applyClass copies incarnum counts to the Equipment tab', () => {
  const src = CLASS_PICKER_SRC;
  // applyClass must invoke populateIncarnumCounts for incarnum classes,
  // and the populator must target the three Equipment soulmeld inputs.
  assert(/INCARNUM_CLASSES\.has\([^)]*\)[\s\S]{0,120}?populateIncarnumCounts\(/.test(src),
    'applyClass must call populateIncarnumCounts for INCARNUM_CLASSES');
  for (const id of ['#sm-max-soulmelds', '#sm-max-essentia', '#sm-max-binds']) {
    assert(src.includes(id),
      `populateIncarnumCounts must write the Equipment field ${id}`);
  }
});

// DB-driven completeness: every base class whose class_table carries a
// `soulmelds` column is a meldshaper and must be registered, or its
// soulmeld numbers silently won't reach the Equipment tab on apply.
test('class-picker: every meldshaper base class is in INCARNUM_CLASSES', (db) => {
  const rows = execAll(db, "SELECT name, data FROM entry WHERE type = 'class'");
  const missing = [];
  for (const r of rows) {
    // The incarnum column key, unambiguous in the class_table JSON.
    if (/"soulmelds"\s*:/.test(r.data || '') && !INCARNUM_KEYS.has(r.name)) {
      missing.push(r.name);
    }
  }
  assert(missing.length === 0,
    `${missing.length} class(es) carry a soulmelds column but aren't in ` +
    `INCARNUM_CLASSES:\n  ` + missing.sort().join('\n  ') +
    `\nFix: add each to INCARNUM_CLASSES in class-picker.js.`);
});

// ---- tests: soulmeld granted effects + granted attacks ------------------
//
// The half of incarnum that is NOT a number (2026-08-21). Roughly half of
// every soulmeld's printed text grants an ABILITY rather than a bonus, and for
// a day those 198 authored notes were stamped onto nothing — they reached
// neither the DB nor the sheet, while every soulmeld test stayed green. These
// guard both halves of that: the data is in the blob, and the sheet routes it.

test('soulmeld granted: the data reached the deployed blob', (db) => {
  const rows = execAll(db,
    "SELECT name, json_extract(data, '$.granted_effects') AS g "
    + "FROM entry WHERE type = 'soulmeld' "
    + "AND json_extract(data, '$.granted_effects') IS NOT NULL");
  assertGE(rows.length, 85, 'granted_effects stamped on the soulmelds');
  let attacks = 0;
  for (const r of rows) {
    const items = JSON.parse(r.g || '[]');
    for (const it of items) {
      assert(it.text && it.kind,
        `${r.name}: granted item missing text/kind — ${JSON.stringify(it)}`);
      assert(it.when === 'shaped' || it.when === 'bound',
        `${r.name}: bad when ${it.when}`);
      // A bound item must name the bind it came from, or the sheet cannot
      // tell a Throat bind's breath weapon from a Totem bind's bite.
      if (it.when === 'bound') {
        assert(it.chakra, `${r.name}: bound granted item with no chakra`);
      }
      if (it.kind === 'attack') attacks++;
    }
  }
  assertGE(attacks, 30, 'granted ATTACKS are the headline case');
});

test('soulmeld granted: every attack can fill an attack row', (db) => {
  const rows = execAll(db,
    "SELECT name, json_extract(data, '$.granted_effects') AS g "
    + "FROM entry WHERE type = 'soulmeld' "
    + "AND json_extract(data, '$.granted_effects') IS NOT NULL");
  const bad = [];
  for (const r of rows) {
    for (const it of JSON.parse(r.g || '[]')) {
      if (it.kind !== 'attack') continue;
      const a = it.attack || {};
      if (!a.name) { bad.push(`${r.name}: unnamed attack`); continue; }
      // Damage in SOME form, or an explicit statement of why there is none.
      // A row the sheet cannot put a number in is worse than no row, because
      // it looks like it worked.
      const hasDamage = a.dice || a.dice_by_size || a.dice_per_essentia
        || a.damage_as || a.damage_kind;
      if (!hasDamage) bad.push(`${r.name}/${a.name}: states no damage`);
      // primary_or_secondary is the book's own either/or and its Strength
      // multiplier is not knowable until the player picks, so it must not
      // carry one.
      if (a.role === 'primary_or_secondary' && a.ability_mult != null) {
        bad.push(`${r.name}/${a.name}: either-or attack fixes ability_mult`);
      }
    }
  }
  assert(bad.length === 0, bad.slice(0, 4).join('; '));
});

test('soulmeld granted: Kruthik Claws is wired end to end', (db) => {
  // The worked example. Its totem bind grants two 1d6 claws plus Strength,
  // with 1d4 acid PER POINT of essentia on each — which exercises the count,
  // the ability term, and a per-essentia rider in one entry.
  const row = execOne(db,
    "SELECT json_extract(data, '$.granted_effects') AS g "
    + "FROM entry WHERE type = 'soulmeld' AND name = 'Kruthik Claws'");
  const items = JSON.parse(row.g || '[]');
  const claw = items.find(i => i.kind === 'attack');
  assert(claw, 'Kruthik Claws grants an attack');
  assertEq(claw.chakra, 'Totem');
  assertEq(claw.attack.dice, '1d6');
  assertEq(claw.attack.count, 2);
  assertEq(claw.attack.ability, 'Str');
  const rider = (claw.attack.riders || [])[0];
  assert(rider && rider.dice === '1d4' && rider.per_essentia === true
         && rider.damage_type === 'acid',
    `expected a per-essentia 1d4 acid rider, got ${JSON.stringify(rider)}`);
  // ...and its hands bind grants a real feat, by a name the DB resolves.
  const feat = items.find(i => i.kind === 'feat');
  assert(feat && feat.feat === 'Weapon Finesse', 'hands bind grants Weapon Finesse');
  const f = execOne(db,
    "SELECT name FROM entry WHERE type='feat' AND name = 'Weapon Finesse'");
  assert(f, 'the granted feat name resolves to a real feat');
});

test('soulmeld granted: the sheet routes each kind somewhere', () => {
  const src = readSource('soulmeld-effects.js');
  assert(/granted_effects/.test(src),
    'soulmeld-effects must read granted_effects from the DB');
  // The bind gate is SHARED with the bonus rows. Two copies would drift the
  // moment one of them learned something the other did not.
  assert(/function inForce\(/.test(src)
    && (src.match(/inForce\(/g) || []).length >= 3,
    'the shaped/bound gate must be one shared helper, used by both paths');
  for (const fn of ['grantedAttacks', 'grantedFeats', 'grantedSpecials',
                    'grantedSenses', 'grantedMovement']) {
    assert(new RegExp(`function ${fn}\\(`).test(src),
      `soulmeld-effects must expose ${fn}`);
  }
  // Each destination is actually wired, not merely computed.
  assert(/syncGrantedAttacks\(\)/.test(src) && /syncGrantedFeats\(\)/.test(src),
    'granted attacks and feats must be pushed from refreshAll');
  assert(/grantedSenses/.test(readSource('senses.js')),
    'senses.js must consume the non-numeric granted senses');
  assert(/grantedMovement\(\)/.test(src),
    'granted movement must reach getActiveSpeedBonuses');
  assert(/grantedEffects/.test(readSource('live-publish.js')),
    'the live bus must publish granted abilities');
});

test('soulmeld granted: attack rows are namespaced and never overwrite', () => {
  const src = readSource('soulmeld-effects.js');
  // The key must be namespaced, or a soulmeld row and a class row (the
  // Warlock's eldritch blast) could collide over the same managed row.
  assert(/ATTACK_PREFIX\s*=\s*'soulmeld:'/.test(src),
    'granted attack rows must use a namespaced key');
  const csrc = readSource('character.js');
  // The hand-edit handover is what makes this safe against the attack rows
  // already sitting in saved characters: one trusted edit and the row is the
  // player's forever. It MARKS the row rather than erasing its key — erasing
  // made the row unrecognisable, so the next sync saw the attack as missing
  // and created a second identical one (reported on Gorrash 2026-08-21).
  assert(/ev\.isTrusted[\s\S]{0,80}dataset\.playerOwned\s*=/.test(csrc),
    'a hand-edit must MARK a managed attack row as owned by the player');
  assert(!/ev\.isTrusted[\s\S]{0,80}delete\s+div\.dataset\.fromClass/.test(csrc),
    'the handover must not erase the key — that is what caused duplicates');
  // ...and an owned row is neither overwritten nor removed.
  assert(/if \(row\.dataset\.playerOwned\) return row;/.test(csrc),
    'an owned attack row must never have its fields rewritten');
  assert(/if \(row && !row\.dataset\.playerOwned\) row\.remove\(\);/.test(csrc),
    'losing the source must not delete a row the player has taken over');
  // The marker has to survive a reload, or the handover expires every time
  // the sheet is opened.
  assert(/playerOwned:\s*entry\.dataset\.playerOwned/.test(csrc),
    'the ownership marker must round-trip through save/load');
});

test('soulmeld: conditional attack/damage rows never reach a weapon total', () => {
  // resolve() has always marked a conditional row routed:false ("in no
  // total"), but getWeaponMods summed them anyway — so Rageclaws' "+2 morale
  // while your hit point total is below 0" was in the character's ordinary
  // attack bonus at full health, and Bloodtalons' "+1 per essentia WITH THE
  // BLOODTALONS CLAW ATTACKS" landed on every other natural weapon.
  const src = readSource('soulmeld-effects.js');
  const fn = src.slice(src.indexOf('function getWeaponMods'));
  const body = fn.slice(0, fn.indexOf('\n  }'));
  assert(/if \(e\.condition\)/.test(body),
    'getWeaponMods must skip conditional rows rather than summing them');
  assert(/situational/.test(body),
    'a skipped conditional must be surfaced, not silently dropped');
});

test('save: soulmeld-granted feat rows are derived, never persisted', () => {
  // Same contract as bloodline bonus feats. Persisting them would freeze a
  // bind the player may since have moved, and the row would outlive unshaping
  // the soulmeld entirely.
  const src = readSource('feats.js');
  const collect = src.slice(src.indexOf('data.feats = []'),
                            src.indexOf('data.languages'));
  assertEq((collect.match(/fromSoulmeld/g) || []).length, 2,
    'both the feat and special-ability collectors must skip derived '
    + 'soulmeld rows');
});

// ---- tests: DB-side class metadata merge ---------------------------------
//
// Centralized 2026-05-15 from class-picker.js hand-coded maps into
// `_class_metadata.py` (DB project), merged into `entry.data` at build
// time. These tests assert the merge actually fired on the rebuilt DB
// — the JS picker reads these fields via getClassType / getCasterStyle
// / getAdvancementSpec and falls back to the in-source maps only if
// the merge is missing.

test('class metadata: spellcasting.class_type populated for spellcaster classes', (db) => {
  // Every base class that's in the JS fallback must also have
  // spellcasting.class_type set in the DB, because the build merge
  // should have stamped it.
  const fallbackKeys = SPELLCASTING_TYPE_KEYS;
  const placeholders = [...fallbackKeys].map(() => '?').join(',');
  const rows = execAll(db,
    `SELECT name, ` +
    `json_extract(data, '$.spellcasting.class_type') AS ct ` +
    `FROM entry WHERE type = 'class' AND name IN (${placeholders})`,
    [...fallbackKeys]);
  const missing = rows.filter(r => r.ct == null).map(r => r.name);
  assert(missing.length === 0,
    `${missing.length} class(es) listed in the JS fallback have no ` +
    `spellcasting.class_type in the DB:\n  ${missing.join('\n  ')}\n` +
    `This means the build merge in _class_metadata.py didn't fire ` +
    `for those names. Check the canonical entry name in the DB ` +
    `matches the SPELLCASTING_METADATA dict key (case-sensitive).`);
});

test('class metadata: advancement spec populated for parser-missed advancer PrCs', (db) => {
  // Every PrC in the JS fallback that needs explicit advancement
  // metadata (i.e. its class_table.special doesn't contain the
  // canonical marker) should have entry.data.advancement set in the
  // DB. This catches the case where _class_metadata.ADVANCEMENT_METADATA
  // is missing an entry that the JS fallback still carries.
  const placeholders = [...HARDCODED_ADVANCERS_KEYS]
    .map(() => '?').join(',');
  const rows = execAll(db,
    `SELECT name, ` +
    `json_extract(data, '$.advancement') AS adv ` +
    `FROM entry WHERE type = 'prc' AND name IN (${placeholders})`,
    [...HARDCODED_ADVANCERS_KEYS]);
  const missing = rows.filter(r => r.adv == null).map(r => r.name);
  assert(missing.length === 0,
    `${missing.length} PrC(s) in the JS fallback have no advancement ` +
    `spec in the DB:\n  ${missing.join('\n  ')}\n` +
    `EITHER add them to ADVANCEMENT_METADATA in _class_metadata.py and ` +
    `rebuild the DB, OR - if the book says the class does NOT advance ` +
    `spellcasting (Dragon Disciple, Hierophant) - remove them from ` +
    `_FALLBACK_HARDCODED_ADVANCERS. Read the corpus to decide; re-adding a ` +
    `row the book contradicts is how the old wrong value comes back.`);
});

// The inverse guard: advancement metadata (spell / maneuver / invocation /
// mystery pillars) describes a PRESTIGE class advancing some base class's
// progression — it is PrC-only by definition. A BASE class (type='class')
// advances no one, so it must never be consumed as an advancer. The DB
// metadata generator mis-tagged three base classes with an arcane
// `advancement` block (Dragonfire Adept / Prestige Bard / Prestige Paladin),
// which made the picker warn "no <type> class to advance" the moment one was
// selected. loadDbMetadata() neutralizes this by dropping the advancement
// pillars for type='class' rows. This guards both halves: the source fix is
// wired, and no NEW base class has quietly acquired an advancement block.
test('class-picker: base-class spell advancement is an explicit allowlist (else PrC-only)', (db) => {
  const src = CLASS_PICKER_SRC;
  // (1) loadDbMetadata must pull the entry type so it can tell base from PrC.
  assert(/SELECT name,\s*type AS entry_type/.test(src),
    'loadDbMetadata must SELECT `type AS entry_type` to distinguish base ' +
    'classes from PrCs');
  // (2) Base classes never advance maneuvers/invocations/mysteries/meldshaping
  // (nor carry a meldshaper-level rule), and never advance SPELLS either —
  // EXCEPT an explicit allowlist (the UA caster-race racial paragons genuinely
  // advance the character's casting at their 2nd/3rd levels, book-verified).
  // Everything else mis-tagged onto a base class is dropped. (Meldshaping joined
  // the nulled set 2026-12-08; the regex requires it, so dropping it fails here.)
  assert(src.includes("r.entry_type === 'class'"),
    'loadDbMetadata must branch on a base-class check (r.entry_type === "class")');
  assert(/madv\s*=\s*iadv\s*=\s*mystadv\s*=\s*meldadv\s*=\s*mlRule\s*=\s*null/.test(src),
    'base classes must null the maneuver/invocation/mystery/meldshaping pillars ' +
    'and the meldshaper-level rule');
  assert(/BASE_CLASS_SPELL_ADVANCERS/.test(src) &&
         /!BASE_CLASS_SPELL_ADVANCERS\.has\(r\.name\)\)\s*adv\s*=\s*null/.test(src),
    'the base-class SPELL pillar must be nulled UNLESS the class is in the ' +
    'BASE_CLASS_SPELL_ADVANCERS allowlist');
  // (3) Every base class carrying an advancement block must be either HONORED
  // (legitimately advances casting — kept by the allowlist) or a STALE mis-tag
  // to remove from _class_metadata.py. Anything else is a NEW mis-tag to triage.
  const HONORED = new Set([   // MIRROR of BASE_CLASS_SPELL_ADVANCERS in class-picker.js
    'Drow Paragon', 'Elf Paragon', 'Gnome Paragon',
    'Half-Elf Paragon', 'Human Paragon',
  ]);
  const STALE = new Set(['Dragonfire Adept']);  // mis-tagged; neutralized, remove at source
  const offenders = execAll(db,
    "SELECT name FROM entry WHERE type = 'class' " +
    "AND json_extract(data, '$.advancement') IS NOT NULL").map(r => r.name);
  const unexpected = offenders.filter(n => !HONORED.has(n) && !STALE.has(n));
  assert(unexpected.length === 0,
    `New base class(es) with an advancement block: ${unexpected.join(', ')}. ` +
    `If it legitimately advances casting, add it to BASE_CLASS_SPELL_ADVANCERS ` +
    `in class-picker.js AND the HONORED set here; if it's a mis-tag, remove the ` +
    `advancement entry in _class_metadata.py.`);
});

// ---- tests: class progression fields are always populated ----------------
//
// Mirror of the Python TestClassMetadata test_every_class_has_progression_fields.
// We also assert here because the character sheet IS what queries these
// fields — and we want the test to fire on the loaded DB blob the picker
// actually uses, not just the source build. If a DB ships with null
// progressions, the multiclass aggregator silently contributes 0 BAB/save
// for that class (Sand Shaper / Durthan / 257 other entries did this
// before the 2026-05-16 build-time backfill in _class_metadata.py).
test('class-picker: every class/prc has non-null bab/fort/ref/will progressions', (db) => {
  const rows = execAll(db,
    "SELECT name, type, source FROM entry " +
    // A racial class has none: its BAB and saves come from the Hit Dice and levels it grants.
    "WHERE type IN ('class','prc') AND name NOT LIKE '%Racial Class%' AND (" +
    "json_extract(data, '$.bab_progression')  IS NULL OR " +
    "json_extract(data, '$.fort_progression') IS NULL OR " +
    "json_extract(data, '$.ref_progression')  IS NULL OR " +
    "json_extract(data, '$.will_progression') IS NULL)");
  assert(rows.length === 0,
    `${rows.length} class/prc entries have null progression fields. ` +
    `Sample: ${JSON.stringify(rows.slice(0, 5))}. ` +
    `Rebuild the DB — _class_metadata._infer_progressions_if_missing ` +
    `should fill these in at build time.`);
});

// ---- tests: spontaneous-caster spells_known is populated ----------------
//
// The Sorcerer/Bard/Hexblade/Favored Soul/Spirit Shaman et al. all have
// per-level Spells Known progressions in their source rules. These need
// to make it into class_table rows so class-picker.js can auto-fill the
// "Known" column on the Spellcasting panel. Before 2026-05-17 the build
// pipeline only merged spells_per_day; spells_known fell on the floor.
//
// "Knows-whole-list" casters (Beguiler / Warmage / Dread Necromancer /
// Sha'ir / Healer / Duskblade) genuinely have no per-level table — they
// know every spell on their list — and are excluded.
test('class-picker: every per-level spontaneous caster has spells_known on every row that has spells_per_day', (db) => {
  // "Knows whole list" casters — no per-level Spells Known table in source.
  // Sha'ir IS NOT in this set: Dragon Compendium Table 2-12 gives Sha'ir
  // a normal per-level Spells Known progression; the gen-retrieval
  // mechanic is just a preparation-speed bonus, not a "know everything"
  // pass like Beguiler / Warmage / etc.
  const WHOLE_LIST = new Set([
    'Beguiler', 'Warmage', 'Dread Necromancer',
    'Healer', 'Duskblade',
  ]);
  const rows = execAll(db,
    "SELECT name, data FROM entry " +
    "WHERE type = 'class' AND " +
    "json_extract(data, '$.spellcasting.style') = 'spontaneous'");
  const broken = [];
  for (const r of rows) {
    if (WHOLE_LIST.has(r.name)) continue;
    const d = JSON.parse(r.data);
    const tbl = d.class_table;
    if (!Array.isArray(tbl) || !tbl.length) continue;
    // Find the highest-level row that has spells_per_day populated.
    const lastCasting = [...tbl].reverse().find(row =>
      Array.isArray(row.spells_per_day) &&
      row.spells_per_day.some(v => v !== null && v !== undefined));
    if (!lastCasting) continue;  // never gets to cast (shouldn't happen)
    if (!Array.isArray(lastCasting.spells_known) ||
        !lastCasting.spells_known.some(v => v !== null && v !== undefined &&
          v !== '-' && v !== '—')) {
      broken.push(r.name);
    }
  }
  assert(broken.length === 0,
    `${broken.length} spontaneous caster(s) have no per-level spells_known ` +
    `merged into class_table:\n  ${broken.join('\n  ')}\n` +
    `Either add the Spells Known data to the upstream Python data file ` +
    `and re-run emit_*.py + normalize_schema.py, or — if the class is a ` +
    `"knows-whole-list" caster — add its name to the WHOLE_LIST set ` +
    `here and the KNOWS_WHOLE_LIST_NOTES map in class-picker.js.`);
});

// ---- tests: companion metadata coverage ----------------------------------
//
// Every class feature whose description mentions an animal companion,
// familiar, special mount, or cohort should EITHER have a structured
// `companion` block populated by _companion_metadata.py OR be an
// explicitly-excluded entry in the override map (signified by a None
// value — those don't get a `companion` field but ARE listed in the
// keyed overrides). When neither is true, the audit fails and the
// new class feature needs an override added.
test('companion: every relevant class feature has metadata or explicit exclusion', (db) => {
  // Mirror the keyword set from _companion_metadata.py.
  // Intentionally not the same regex — we want to catch mentions
  // the Python regex might have missed, so this is broader.
  const KEYWORDS = /\b(animal\s+companion|familiar|special\s+mount|paladin'?s?\s+mount|divine\s+mount|bonded\s+mount|telthor\s+companion|cohort|leadership)\b/i;
  // Phrases that indicate an incidental mention — Leadership listed as
  // a feat option, anti-companion abilities, transformation rules, etc.
  const INCIDENTAL = /leadership\s+score|feat\s+from:?\b[^.]*leadership|\bex-\w+|\bbecomes?\s+\w+|sever\s+bonded|except\s+(?:spellcasting\s+and\s+)?animal\s+companion|does\s+not\s+grant.*familiar|magical\s+materials/i;
  // Hand-curated set of (class, feature) pairs we explicitly excluded
  // — must match the None entries in _companion_metadata.OVERRIDES.
  // (We could DB-query for the OVERRIDES set but a Python-vs-JS mirror
  // is simpler and self-documents the intentional exclusions here.)
  const EXCLUSIONS = new Set([
    // 2026-09-17: two ORDINARY-ENGLISH collisions with KEYWORDS, both verified
    // by reading the matched sentence rather than the feature name. Mirrors the
    // None entries in _companion_metadata.OVERRIDES.
    //   Primeval Form (Frostburn): "...can be from any terrain FAMILIAR to the
    //   character" — the adjective.
    //   Second Circle (Savage Species): "abominations form the LEADERSHIP
    //   within the temple hierarchy" — the noun, not the feat.
    // A third feature was on this list as a supposed false positive and was
    // NOT one: Emancipated Spawn's "Recall Class Features" really does restore
    // a former class's familiar/companion, and now carries metadata instead.
    'Primeval/Primeval Form (Su)',
    'Yuan-Ti Cultist/Second Circle',
    // 2026-12-01: Champions of Ruin L5656-5662, "as if you had cast a locate object spell and
    // were FAMILIAR with the items" (the adjective again). Mirrors the None in OVERRIDES.
    'Shade Hunter/Locate Ancient Magic (Su)',
    // 2026-12-16: Races of Stone fitz L12345-12346, "contact a particular creature with which he is
    // FAMILIAR" (the adjective again). Mirrors the None in OVERRIDES.
    'Deepwarden/Sending (Sp)',
    // 2026-11-04 (Lords of Madness / Masters of the Wild walks), each read:
    //   Cavefighting: "so FAMILIAR with the terrain features" - the adjective.
    //   Appraise Mount: compares two mounts; grants none.
    // Tamer of Beasts/Animal Mastery and Windrider/Chosen Mount are real grants
    // and carry metadata instead.
    'Darkrunner/Cavefighting (Ex)',
    'Windrider/Appraise Mount (Ex)',
    // 2026-07-09 Races of the Wild walk: Arcane Hierophant's "Channel Animal"
    // lets you channel touch spells THROUGH your existing animal companion —
    // it names the keyword but grants no companion (the advanced druid levels
    // do). No progression to model.
    'Arcane Hierophant/Channel Animal (Sp)',
    // 2026-06-29 Dragon #336 Mystic Ranger variant class: its "Animal
    // Companion" feature explicitly TRADES AWAY the companion (for earlier/
    // deeper spellcasting) — names the keyword, grants nothing. Mirrors the
    // None entry ("Mystic Ranger", "Animal Companion") in _companion_metadata.
    'Mystic Ranger/Animal Companion',
    // 2026-07-07 Dragon #312 Despot: "Code of Conduct" names "henchmen,
    // followers, or cohorts" as an associates RESTRICTION — the cohort is
    // granted by the Leadership feat, not this feature. Mirrors the None
    // entry ("Despot", "Code of Conduct") in _companion_metadata.
    'Despot/Code of Conduct',
    // 2026-07-04 CAdv walk-v3: per-level Ride/Handle Animal skill bonus that
    // mentions the companion but grants no progression (that's the PrC's
    // Animal Companion/Special Mount feature). Mirrors the None entry.
    'Wild Plains Outrider/Ride Bonus',
    'Generic Warrior/Bonus Feats',
    'Guild Thief/Bonus Feat',
    // 2026-12-03 Epic Insights: the bonus feat list names Epic Leadership as an option
    // (L3716). Mirrors the None entry in _companion_metadata.OVERRIDES.
    'Warlord of Utterdark/Bonus Feats',
    'Guild Thief/Reputation',
    'Hexblade/Ex-Hexblades',
    'Mountebank/Infernal Escape (Su)',
    'Cerebremancer/Spells per Day/Powers Known',  // walk feature name (no spaces around slash; was "Day / Powers" pre-2026-06-02)
    'Hierophant/Power of Nature (Su)',
    'Hierophant/Power of Nature [druid-only special ability]',
    'Blighter/Unbond (Sp)',             // Sp attack that severs OTHERS' bonds, not a companion (CDiv walk 2026-07-11)
    'Spirit Shaman/Spirit Guide',       // ability-granting nature spirit, not a stat-blocked companion
    "Sha'ir/Spells",
    'Prestige Paladin/Class Features',
    'Aglarondan Griffonrider/Flyby Attack',
    'Aglarondan Griffonrider/Aerial Evasion (Ex)',
    'Aglarondan Griffonrider/Hover (Ex)',
    'Aglarondan Griffonrider/Power Dive (Ex)',
    'Aglarondan Griffonrider/Superior Flight (Ex)',
    // 2026-05-16 DComp fidelity-fix added: Flux Adept's Taste of
    // Truth uses "familiar" as a plain English adjective ("now so
    // familiar to the flux adept") — false positive on the
    // KEYWORDS regex.
    'Flux Adept/Taste of Truth (Ex)',
    // 2026-06-13 Complete Warrior v3 walk: Justiciar's "Exotic Weapon
    // Proficiency (Manacles)" opens "Intimately familiar with the capture
    // of criminals" — "familiar" as a plain adjective, not a familiar pet.
    'Justiciar/Exotic Weapon Proficiency (Manacles)',
    // 2026-06-14 Tome of Magic v3 walk: Child of Night's "Mysteries/
    // Spellcasting" is the standard PrC caster-advancement clause whose
    // boilerplate mentions "improved familiar for wizard or sorcerer" in
    // the NEGATIVE ("you do not, however, gain any other benefit...") —
    // it grants no familiar. Explicit non-grant (None in _companion_metadata).
    'Child of Night/Mysteries/Spellcasting',
    // 2026-07-25 Book of Exalted Deeds v3 walk: three caster-PrC spell-
    // advancement features whose standard boilerplate ("does not, however,
    // gain any other benefit... improved familiar/special mount, and so on")
    // names the keyword only in the NEGATIVE. Explicit non-grants (None in
    // _companion_metadata). Same shape as Child of Night above.
    'Exalted Arcanist/Spells per Day/Spells Known',
    'Fist of Raziel/Spells per Day',
    'Troubadour of Stars/Spells per Day/Spells Known',
    // 2026-11-09 Magic of Faerun v3 walk: the war wizard's spellcasting text says
    // "increased familiar powers" in the same negative clause (the pre-walk layer
    // paraphrased it out). Its name is the errata's "Spells per Day/Spells Known".
    'War Wizard of Cormyr/Spells per Day/Spells Known',
    // 2026-11-10 Faiths and Pantheons v3 walk: Horned Harbinger's bonus-feat list names
    // "Leadership (undead cohorts only)" (a feat, not a grant); Techsmith's Gondsman is a
    // construct companion no companion kind models yet (DB TODO).
    'Horned Harbinger/Bonus Feat',
    'Techsmith/Gondsman (Ex)',
    // Player's Guide to Faerun (2026-11-14): a bonus-feat LIST naming Leadership, and the
    // standard non-grant spellcasting clause. Mirrors _companion_metadata None entries.
    'Shadow Thief of Amn/Bonus Feat',
    'Yathrinshee/Spells per Day/Spells Known',
    // 2026-05-22 Dscape Dungeon Lord re-extraction (corpus-first
    // audit fix): "Dungeon Dependency" describes the PrC's
    // requirement to remain in a specific dungeon — "you can be
    // familiar with only one dungeon at a time" — uses "familiar"
    // as an adjective ("well-acquainted with"), not as the noun
    // for a familiar pet.
    'Dungeon Lord/Dungeon Dependency',
    // 2026-05-18 FaP extraction. Arachne/Familiar (Su) and
    // Arachne/Spider Mount (Sp) ARE companion-granting and have
    // metadata; the two listed below mention companion keywords but
    // don't grant or advance one.
    'Arachne/Spidereyes (Su)',           // perception through familiar's eyes
    'Dweomerkeeper/Bonus Feats',         // metamagic/item-creation picks
    // 2026-05-18 MoF extraction: Mystic Wanderer's "Familiar" is a
    // flavor reference to the wanderer's bonded animal — does not
    // grant or advance a wizard/sorcerer familiar mechanically.
    'Mystic Wanderer/Familiar',
    // 2026-05-18 HoB extraction: Legendary Leader's "To Hell and Back"
    // grants fear immunity to existing cohorts/followers — modifies,
    // doesn't grant/advance, nothing for the companion engine to do.
    'Legendary Leader/To Hell and Back (Ex)',
    // 2026-06-20 Stormwrack v3-walk REPLACE: Legendary Captain's L10
    // "Fleet Admiral" feature aids the crews of allies' ships ("crews"/
    // "fleet" trip the keyword) but grants/advances no companion. None
    // in _companion_metadata. (Legacy emitted "Leadership" here instead.)
    'Legendary Captain/Fleet Admiral',
    'Legendary Captain/Leadership',
    // 2026-05-19 Dungeonscape extraction: Beast Heart Adept's
    // "Alternative Monstrous Companion" just adds higher-HD
    // creature options to the existing bond, doesn't grant a new
    // one. "Bound to a Dungeon" is the Dungeon Lord's
    // restriction clause (PrC powers turn off outside the bound
    // dungeon), not a companion-granting feature.
    'Beast Heart Adept/Alternative Monstrous Companion',
    'Dungeon Lord/Bound to a Dungeon',
    // 2026-05-22 Diamond Soul (Homebrew): Tidecaller's "Ride the
    // Tide" lets a manifested elemental shark deliver the
    // Tidecaller's touch-range spells "as a familiar delivers a
    // touch spell" — comparative reference to the familiar
    // mechanic, not a new familiar/companion grant. The four
    // elemental sharks are bound via the "Bind Elemental Shark"
    // feature; Ride the Tide is just a delivery option for them.
    'Tidecaller/Ride the Tide (Su)',
    // 2026-06-04 Epic Level Handbook v3-walk REPLACE: two epic PrC
    // bonus-feat features mention a companion keyword only as an
    // item in the selectable epic-feat list — Cosmic Descryer's
    // "Bonus Feat (Ex)" lists a Familiar-related feat option, and
    // Divine Emissary's "Bonus Feats" lists Leadership as an option.
    // Neither grants/advances a companion. (Divine Emissary's actual
    // mount-advancer is the separate "Special Mount" feature, which
    // DOES carry companion metadata.)
    'Cosmic Descryer/Bonus Feat (Ex)',
    'Divine Emissary/Bonus Feats',
    // 2026-06-06 Eberron CS v3-walk: the Magewright NPC class's "Spell Mastery"
    // is wizard-style spell preparation without a spellbook — not a companion
    // grant. Incidental keyword match (it references the Spell Mastery feat).
    'Magewright/Spell Mastery',
    // 2026-06-07 Dragon Magic v3-walk: the Dragon Lord PrC's "Reckless Devotion"
    // is a party buff that merely mentions a "cohort or follower (as per the
    // Leadership feat)" gets double benefit — it does not grant or advance a
    // companion. (Its "Dragon Leadership" feature only modifies the Leadership
    // SCORE, also not a companion grant; the keyword filter already passes it.)
    'Dragon Lord/Reckless Devotion',
  ]);

  const rows = execAll(db,
    "SELECT name, json_extract(data, '$.class_features') AS cf " +
    "FROM entry WHERE type IN ('class','prc') " +
    "AND json_extract(data, '$.class_features') IS NOT NULL");
  const missing = [];
  for (const r of rows) {
    let cf;
    try { cf = JSON.parse(r.cf); } catch { continue; }
    if (!Array.isArray(cf)) continue;
    for (const f of cf) {
      const text = (f.name || '') + ' ' + (f.description || '');
      if (!KEYWORDS.test(text)) continue;
      if (INCIDENTAL.test(text)) continue;
      if (f.companion) continue;          // metadata present → ok
      const key = `${r.name}/${f.name}`;
      if (EXCLUSIONS.has(key)) continue;  // explicit exclusion → ok
      missing.push(key);
    }
  }
  assert(missing.length === 0,
    `${missing.length} class feature(s) mention companion keywords ` +
    `but have no companion metadata and no explicit exclusion:\n  ` +
    missing.join('\n  ') + '\n' +
    `Add an entry to _companion_metadata.py::OVERRIDES (with a ` +
    `companion dict, or None to explicitly exclude) and update the ` +
    `EXCLUSIONS set in this test.`);
});

// ---- tests: metamagic metadata coverage ----------------------------------
//
// Every feat tagged Metamagic in types_csv should have populated
// metamagic.level_adjustment after the DB build. Backstop against
// regressions in the regex extractor or manual-override map in
// _metamagic_metadata.py.
test('metamagic: every Metamagic feat has level_adjustment', (db) => {
  const rows = execAll(db,
    "SELECT name, source FROM entry " +
    "WHERE type='feat' AND types_csv LIKE '%Metamagic%' " +
    "AND json_extract(data, '$.metamagic.level_adjustment') IS NULL");
  assert(rows.length === 0,
    `${rows.length} metamagic feat(s) have no level_adjustment.\n` +
    `Sample: ${JSON.stringify(rows.slice(0, 5))}\n` +
    `Add to MANUAL_OVERRIDES in _metamagic_metadata.py or check that ` +
    `the regex extractor in extract_level_adjustment() picks them up.`);
});

test('metamagic-preparer: module exposes expected public API', () => {
  // Static smoke test — verifies the v1-followup metamagic-preparer
  // module loads, declares its window assignment, and provides the
  // expected helpers. The runtime UI behavior (popover render,
  // checkbox->level math, prepared-textarea write) is exercised by
  // the playfeel suite, not here.
  const src = readSource('metamagic-preparer.js');
  assert(/window\.MetamagicPreparer\s*=/.test(src),
    'metamagic-preparer.js must assign to window.MetamagicPreparer.');
  for (const fn of ['open', 'characterHasAnyMetamagic',
                    'readCharacterMetamagicFeats', 'adjectiveFor']) {
    assert(src.includes(`${fn}`),
      `metamagic-preparer.js missing ${fn} in public API.`);
  }
  // Sanity-check the past-participle map: every PHB metamagic feat
  // (the 8 base + Heighten) must have an adjective.
  for (const feat of ['Empower Spell', 'Maximize Spell', 'Quicken Spell',
                      'Extend Spell', 'Silent Spell', 'Still Spell',
                      'Enlarge Spell', 'Widen Spell', 'Heighten Spell']) {
    assert(src.includes(`"${feat}":`),
      `metamagic-preparer.js ADJECTIVE map missing "${feat}".`);
  }
  // Spells.js must export lookupMetamagicFromDB so the preparer can
  // share the DB-first / catalog-fallback lookup.
  const spellsSrc = readSource('spells.js');
  assert(/lookupMetamagicFromDB[\s,}]/.test(spellsSrc.split('return {').pop() || ''),
    'spells.js public API must export lookupMetamagicFromDB.');
});

test('spells: prepared-used checkboxes sync the expended-slot count + reset clears both', () => {
  const sp = readSource('spells.js');
  // Checkbox change delta-syncs the level's .sc-used input (+1/-1, not a
  // recount, so manual slot adjustments survive), floored at 0.
  const cbRegion = sp.slice(sp.indexOf('usedCb.addEventListener'),
                            sp.indexOf('usedCb.addEventListener') + 700);
  assert(/\.sc-used\[data-lvl="\$\{lvl\}"\]/.test(cbRegion),
    'sc-prep-used change must target the matching level\'s .sc-used input');
  assert(/Math\.max\(0,[\s\S]{0,80}usedCb\.checked \? 1 : -1/.test(cbRegion),
    'used-count must delta by ±1 and floor at 0');
  // Reset Expended Slots clears the per-spell used checkmarks too.
  const resetRegion = sp.slice(sp.indexOf('.sc-reset-slots'),
                               sp.indexOf('.sc-reset-slots') + 700);
  assert(/\.sc-prep-used:checked/.test(resetRegion),
    'Reset Expended Slots must uncheck every sc-prep-used checkbox');
  // Removing a still-checked row walks its expenditure back (Ryan
  // 2026-07-05: walkbacks are common; no phantom used slots).
  const rmRegion = sp.slice(sp.indexOf('rmBtn.addEventListener'),
                            sp.indexOf('rmBtn.addEventListener') + 700);
  assert(/usedCb\.checked/.test(rmRegion) && /Math\.max\(0,/.test(rmRegion),
    'removing a checked prepared row must decrement the used count (floor 0)');
});

test('metamagic-preparer: spells.js wires the ✨ button on Known rows', () => {
  // Regression guard for the v1 follow-up wiring. The button must:
  //   - exist in createKnownRow's row.innerHTML
  //   - have a click listener that calls MetamagicPreparer.open
  //   - be conditionally shown via refreshKnownRowMetamagicVis
  const src = readSource('spells.js');
  assert(src.includes('sc-known-mm'),
    'spells.js missing sc-known-mm button class.');
  assert(src.includes('MetamagicPreparer.open'),
    'spells.js must invoke MetamagicPreparer.open from the ✨ click handler.');
  assert(src.includes('refreshKnownRowMetamagicVis'),
    'spells.js missing the per-row ✨ visibility refresh helper.');
});

test('metamagic-preparer v2 Phase A: reduction-feat helpers exposed', () => {
  // computeAdjustments + readReductionFeats handle Improved Metamagic
  // (ELH), Arcane Thesis (PHB2), Easy Metamagic (PHB2/CMagic), and the
  // Sanctum Spell contextual ±1 toggle.
  const src = readSource('metamagic-preparer.js');
  for (const fn of ['readReductionFeats', 'computeAdjustments']) {
    assert(src.includes(fn),
      `metamagic-preparer.js must export ${fn} for v2 Phase A.`);
  }
  // The Sanctum-context dropdown must exist in the rendered HTML.
  assert(src.includes('sc-mm-sanctum-ctx'),
    'metamagic-preparer.js missing the Sanctum-context dropdown markup.');
  // Per-feat min of +1 (RAW for IM/Arcane Thesis/Easy MM).
  assert(/Math\.max\(1,/.test(src),
    'metamagic-preparer.js must clamp reduced cost to min +1 per RAW.');
});

test('item-familiar: module loads + exposes Companion-integration API', () => {
  // Item Familiar (UA pp.170-173) — companion-tab Type option that
  // swaps to a different panel layout. Guard the integration contract:
  //   - item-familiar.js exists + assigns window.ItemFamiliar
  //   - exposes the integration helpers (buildHTML, wirePanel,
  //     collectData, loadData) + the auto-apply hooks
  //     (getAllSkillBonuses, getAllSpellSlotBonuses, getXpMultiplier)
  //   - companion.js branches on ItemFamiliar.isItemFamiliarType()
  //   - module-loader includes item-familiar.js BEFORE companion.js
  const src = readSource('item-familiar.js');
  assert(/window\.ItemFamiliar\s*=/.test(src),
    'item-familiar.js must assign to window.ItemFamiliar.');
  for (const fn of ['isItemFamiliarType', 'buildHTML', 'wirePanel',
                    'collectData', 'loadData', 'recalc',
                    'getAllSkillBonuses', 'getAllSpellSlotBonuses',
                    'getXpMultiplier']) {
    assert(src.includes(fn),
      `item-familiar.js missing ${fn} in public API.`);
  }
  // Rules constants from UA must be present.
  assert(src.includes('SAPIENCE_LEVEL'),
    'item-familiar.js must expose SAPIENCE_LEVEL.');
  assert(src.includes('SKILL_BONUS_PER_RANKS'),
    'item-familiar.js must expose SKILL_BONUS_PER_RANKS.');

  // companion.js must branch on ItemFamiliar.isItemFamiliarType.
  const comp = readSource('companion.js');
  assert(comp.includes('ItemFamiliar.isItemFamiliarType'),
    'companion.js must branch on ItemFamiliar.isItemFamiliarType.');
  assert(/['"]item_familiar['"]/.test(comp),
    'companion.js must include the item_familiar Type option.');
  assert(comp.includes('ItemFamiliar.buildHTML'),
    'companion.js must delegate rendering to ItemFamiliar.buildHTML.');
  assert(comp.includes('ItemFamiliar.collectData'),
    'companion.js must delegate collectData to ItemFamiliar.');

  // Auto-apply hooks: skills.js, spells.js, character.js must read
  // from the item-familiar getters.
  const skills = readSource('skills.js');
  assert(skills.includes('ItemFamiliar.getAllSkillBonuses'),
    'skills.js must apply item-familiar skill bonuses.');
  const spells = readSource('spells.js');
  assert(spells.includes('ItemFamiliar.getAllSpellSlotBonuses'),
    'spells.js must apply item-familiar bonus spell slots.');
  const character = readSource('character.js');
  assert(character.includes('ItemFamiliar.getXpMultiplier'),
    'character.js must apply item-familiar XP multiplier.');
  // Weight contribution: equipment.js must include item-familiar
  // weight in carry-weight aggregation. The bonded item is still
  // a physical object the character has to carry.
  const equip = readSource('equipment.js');
  assert(equip.includes('ItemFamiliar.getTotalWeight'),
    'equipment.js recalcWeight must include item-familiar weight.');
  assert(src.includes('ifam-item-weight'),
    'item-familiar.js panel must include a weight input field.');
  assert(src.includes('getTotalWeight'),
    'item-familiar.js must expose getTotalWeight.');
  // UA p.171: invested slot must be of highest castable level. The
  // module must expose getHighestCastableLevel + auto-sync the
  // invested field on recalc.
  assert(src.includes('getHighestCastableLevel'),
    'item-familiar.js must expose getHighestCastableLevel.');
  assert(src.includes('autoHighest'),
    'item-familiar.js must track the auto-fill cookie for invested-slot rows.');
  assert(src.includes('ifam-slot-auto'),
    'item-familiar.js panel must include the ↻ re-sync button on slot rows.');

  // Regression guard for the 2026-05-19 bug: changing classes (e.g.
  // adding/removing a class level via class-picker) was silently
  // bumping the comp-type away from item_familiar back to the
  // class-default (animal/familiar/cohort) because companion.js's
  // classes-changed handler auto-defaults the dropdown when
  // `dataset.userSet` isn't stamped. The item-familiar wire path
  // must stamp `userSet="1"` to lock the choice.
  assert(/ItemFamiliar\.isItemFamiliarType[\s\S]{0,800}userSet/.test(comp),
    'companion.js item-familiar branch must stamp dataset.userSet on the comp-type select ' +
    '(otherwise classes-changed silently bumps it back to a creature companion).');

  // Module-loader order: item-familiar.js must load before companion.js
  // since companion.js's render branches on ItemFamiliar.
  const html = readSource('index.html');
  const ifIdx = html.indexOf("'item-familiar.js'");
  const compIdx = html.indexOf("'companion.js'");
  assert(ifIdx > 0 && compIdx > 0,
    'index.html module loader missing item-familiar.js or companion.js.');
  assert(ifIdx < compIdx,
    'item-familiar.js must load BEFORE companion.js in the module loader.');
});

test('metamagic-preparer v2 Phase C-a: per-class reductions table exposed', () => {
  // CLASS_REDUCTIONS table covers every PrC with a -1-to-all metamagic
  // reducer feature. The DB-driven audit below verifies completeness
  // against the live class data; this test just sanity-checks the
  // wiring exists.
  const src = readSource('metamagic-preparer.js');
  assert(src.includes('CLASS_REDUCTIONS'),
    'metamagic-preparer.js must define CLASS_REDUCTIONS table for Phase C-a.');
  for (const expected of ['Incantatrix', 'Dweomerkeeper']) {
    assert(new RegExp(`"${expected}"`).test(src),
      `metamagic-preparer.js CLASS_REDUCTIONS must include ${expected}.`);
  }
  // readReductionFeats must consult ClassPicker.getState() for the
  // applied class list — this is the canonical source.
  assert(/ClassPicker.*getState/.test(src),
    'metamagic-preparer.js readReductionFeats must read class state from ClassPicker.');
  // computeAdjustments must apply the classReductions to the per-feat
  // reduction counter (stacking with feat reductions).
  assert(src.includes('classReductions'),
    'metamagic-preparer.js computeAdjustments must apply class reductions.');
  // Dweomerkeeper exempts Heighten Spell — the schema must support
  // excludeFeats and the compute path must honor it.
  assert(/excludeFeats/.test(src),
    'metamagic-preparer.js must support per-rule excludeFeats lists ' +
    '(Dweomerkeeper exempts Heighten Spell from Cloak of Mysteries).');
});

// -- Future-proofing audit -------------------------------------------
//
// Scan the DB for PrC / class features whose description matches the
// canonical "all metamagic reduced by 1" pattern (Incantatrix-style).
// Every match must either be present in metamagic-preparer.js's
// CLASS_REDUCTIONS table OR explicitly listed in the IGNORE set below
// with a one-line justification. The audit catches NEW classes added
// by future DB extractions — if you re-run the DB build and add a PrC
// with this feature, this test will fail until you wire it up.
//
// To extract CLASS_REDUCTIONS keys, we re-use the same object-literal
// key extractor used for HARDCODED_ADVANCERS above.
const MM_REDUCER_SRC = fs.readFileSync(
  path.join(ROOT, 'metamagic-preparer.js'), 'utf8'
);
const CLASS_REDUCTIONS_KEYS = extractObjectKeys(
  MM_REDUCER_SRC, 'CLASS_REDUCTIONS'
);

// Classes whose description matches the pattern but should NOT be in
// CLASS_REDUCTIONS — usually because they require user opt-in (per-day
// counters, per-school limits, etc.) that don't fit the
// "applies to every metamagic, always" shape. Keep this list small and
// commented — each entry needs a justification.
const MM_REDUCER_IGNORE = new Set([
  // No current ignores. If a future PrC has a limited-use reducer
  // (e.g. N/day, per-school, single-spell), add it here with a
  // justification and surface it as a FEAT-side reduction config
  // instead (see Easy Metamagic / Arcane Thesis pattern).
]);

test('metamagic-preparer: CLASS_REDUCTIONS covers every DB -1-to-all reducer', (db) => {
  // Regex patterns matching the canonical RAW wording for a -1-to-all
  // metamagic reducer. Keep these tight — too loose and we false-flag
  // features that mention metamagic in unrelated context (Quickening
  // Strike, Domain Wizard bonus-slot prose, etc.).
  const REDUCER_PATTERNS = [
    // "level increase ... reduced by one/two/N" (Incantatrix shape)
    /level (?:adjustment|increase)\s+(?:upon a spell\s+)?(?:is\s+)?reduced by (?:one|two|three|\d+)/i,
    // "spell-slot adjustment by one/N" (Dweomerkeeper shape)
    /spell-?slot adjustment by (?:one|two|three|\d+)/i,
    // "metamagic feats ... cost one/N less spell-slot level" (ELH IM)
    /metamagic feat[s]?\b[^.]{0,80}cost\s+(?:one|two|three|\d+)\s+less\s+spell-?slot level/i,
  ];

  const rows = execAll(db,
    "SELECT e.name AS name, e.source AS source, " +
    "       json_extract(e.data, '$.class_features') AS feats " +
    "FROM entry e LEFT JOIN book b ON b.name = e.source " +
    "WHERE e.type IN ('class','prc') " +
    // Source-recency tiebreak: 3.5 over 3.0, then newest pub date.
    // For the canonical class level we want the same printing the
    // class-picker would pick.
    "ORDER BY e.name, CASE b.edition WHEN '3.5' THEN 0 ELSE 1 END, " +
    "b.publication_date DESC");

  // Keep only the source-recency winner per class name (the first row
  // after the ORDER BY).
  const winners = new Map();
  for (const r of rows) if (!winners.has(r.name)) winners.set(r.name, r);

  const missing = [];
  for (const [className, row] of winners) {
    const features = JSON.parse(row.feats || '[]');
    for (const f of features) {
      const desc = (f.description || f.benefit || '').toString();
      const matched = REDUCER_PATTERNS.some(re => re.test(desc));
      if (!matched) continue;
      if (CLASS_REDUCTIONS_KEYS.has(className)) continue;
      if (MM_REDUCER_IGNORE.has(className)) continue;
      missing.push({
        className,
        source: row.source,
        feature: f.name,
        level: f.level_acquired ?? f.level ?? '?',
        snippet: desc.slice(0, 180),
      });
    }
  }

  assert(missing.length === 0,
    `${missing.length} DB class feature(s) match the -1-to-all metamagic\n` +
    `reducer pattern but aren't in metamagic-preparer.js's CLASS_REDUCTIONS:\n` +
    missing.slice(0, 8).map(m =>
      `  ${m.className} ${m.feature} (L${m.level}, ${m.source})\n    "${m.snippet}"`
    ).join('\n') + '\n\nAdd each one to the CLASS_REDUCTIONS table in metamagic-preparer.js, or\n' +
    'list it in MM_REDUCER_IGNORE here with a one-line justification (e.g.\n' +
    'limited-use reducers that need feat-side config instead).');
});

test('metamagic-preparer v2 Phase C: prepared-line parse + render helpers', () => {
  // parsePreparedLine + renderPreparedLine survive from C-b — they
  // power the legacy `prepared-${i}` string migration in loadData
  // (textarea-format saves → structured rows on load).
  const src = readSource('metamagic-preparer.js');
  for (const fn of ['parsePreparedLine', 'renderPreparedLine']) {
    assert(src.includes(fn),
      `metamagic-preparer.js must export ${fn} for v2 Phase C.`);
  }
  // The preparer must accept prepopulate + onPrepare opts (the Edit
  // affordance reopens the picker pre-populated from the row's data).
  assert(/prepopulate/.test(src) && /onPrepare/.test(src),
    'metamagic-preparer.js open() must accept prepopulate + onPrepare opts.');
});

test('metamagic v2 Phase C structural restructure: Prepared is a structured row list', () => {
  // v2 Phase C (2026-05-19) replaced the per-level Prepared textarea
  // with a structured row list (mirroring the Known column). Each row
  // carries its metamagic state in data-* attributes so the ✏ button
  // can reopen the preparer pre-populated.
  const spellsSrc = readSource('spells.js');
  // No more .sc-spell-prepared textarea references.
  assert(!/\.sc-spell-prepared/.test(spellsSrc),
    'spells.js must not reference the obsolete .sc-spell-prepared ' +
    'textarea — Prepared is now a structured row list.');
  // Structured-row scaffold: list container + add button + per-row
  // builder + public addPreparedSpell API.
  for (const needle of ['sc-prepared-list', 'sc-add-prepared',
                        'sc-prepared-row', 'createPreparedRow',
                        'addPreparedSpell', 'openEditMetamagicOnRow']) {
    assert(spellsSrc.includes(needle),
      `spells.js missing v2 Phase C symbol: ${needle}`);
  }
  // Row state lives in data-* attributes — verify the names match
  // what the preparer's edit path reads back.
  for (const needle of ['data-metamagic', 'dataset.base',
                        'dataset.metamagic', 'dataset.sanctumIn',
                        'dataset.heightenTarget']) {
    assert(spellsSrc.includes(needle),
      `spells.js Prepared row missing data attribute: ${needle}`);
  }
  // Save round-trip uses preparedList-${i} arrays (new) with legacy
  // prepared-${i} string fallback in loadData.
  assert(/preparedList-\$\{i\}/.test(spellsSrc),
    'spells.js must persist Prepared as a `preparedList-${i}` array.');
  assert(/prepared-\$\{i\}/.test(spellsSrc),
    'spells.js loadData must still accept the legacy `prepared-${i}` ' +
    'string for one-shot migration.');
  // The MetamagicPreparer must call Spells.addPreparedSpell on save
  // so the structured row keeps its picker state.
  const prepSrc = readSource('metamagic-preparer.js');
  assert(/Spells\.addPreparedSpell/.test(prepSrc),
    'metamagic-preparer.js must call Spells.addPreparedSpell to ' +
    'write structured rows (not textarea lines).');
  // The dead refreshEditPreparedMMVisibility / openPreparedEditPicker
  // helpers must be gone — the ✏ button is per-row now.
  assert(!/refreshEditPreparedMMVisibility/.test(spellsSrc),
    'spells.js must drop refreshEditPreparedMMVisibility — the ' +
    '✏ Edit button now lives directly on each .sc-prepared-row.');
  assert(!/openPreparedEditPicker/.test(spellsSrc),
    'spells.js must drop openPreparedEditPicker — use ' +
    'openEditMetamagicOnRow on the structured row instead.');
});

test('metamagic-preparer v2 Phase B: Sudden* daily tracking exposed', () => {
  // resetAllDailyUses + markFeatUsed + isFeatUsedToday + the
  // [Used today] marker convention.
  const src = readSource('metamagic-preparer.js');
  for (const fn of ['isFeatUsedToday', 'markFeatUsed',
                    'unmarkFeatUsed', 'resetAllDailyUses']) {
    assert(src.includes(fn),
      `metamagic-preparer.js must export ${fn} for v2 Phase B.`);
  }
  // The [Used today] marker convention must be regex-detected
  // (not a plain string match — case-insensitive).
  assert(/\[\s*used\s+today\s*\]/i.test(src) || src.includes('used\\s+today'),
    'metamagic-preparer.js must recognize the [Used today] marker.');
  // spells.js must wire the trackers section (Quickened-this-round +
  // daily-reset button) into the Metamagic Reference details.
  const spellsSrc = readSource('spells.js');
  assert(spellsSrc.includes('sc-quickened-this-round'),
    'spells.js missing the Quickened-this-round counter element.');
  assert(spellsSrc.includes('sc-mm-reset-daily'),
    'spells.js missing the Reset Sudden* Daily Uses button.');
  assert(spellsSrc.includes('quickenedThisRound'),
    'spells.js must persist quickenedThisRound via collectData.');
});

test('metamagic: level_adjustment values are integer 0-9 or "variable"', (db) => {
  const rows = execAll(db,
    "SELECT name, " +
    "json_extract(data, '$.metamagic.level_adjustment') AS adj " +
    "FROM entry WHERE type='feat' AND types_csv LIKE '%Metamagic%' " +
    "AND json_extract(data, '$.metamagic.level_adjustment') IS NOT NULL");
  const bad = rows.filter(r => {
    const a = r.adj;
    if (a === 'variable') return false;
    if (typeof a === 'number' && a >= 0 && a <= 9 && Number.isInteger(a)) return false;
    return true;
  });
  assert(bad.length === 0,
    `${bad.length} feat(s) have non-canonical level_adjustment:\n  ` +
    bad.slice(0, 8).map(r => `${r.name}: ${JSON.stringify(r.adj)}`).join('\n  '));
});

test('class-picker: progression values are in canonical set', (db) => {
  // 'none' is Survivor: its table prints BAB +0 at every level (savage_species L9447-9454).
  // 'epic' is an epic prestige class: no progression of its own, the epic bonuses by
  // character level instead (ELH p.24; class-picker's epicSplit). Report r-elh-epic-labels.
  const VALID_BAB = new Set(['good', 'average', 'poor', 'none', 'epic']);
  const VALID_SAVE = new Set(['good', 'poor', 'epic']);
  const rows = execAll(db,
    "SELECT name, " +
    "json_extract(data, '$.bab_progression')  AS bab, " +
    "json_extract(data, '$.fort_progression') AS fort, " +
    "json_extract(data, '$.ref_progression')  AS ref, " +
    "json_extract(data, '$.will_progression') AS will " +
    "FROM entry WHERE type IN ('class','prc')");
  // UA Generic Classes (Warrior/Expert/Spellcaster) have PLAYER-DESIGNATED saves
  // (one good + two poor, assigned at creation), which _class_metadata.py emits as
  // a "varies (player-designated; ...)" progression — legitimately outside the
  // fixed good/poor model.
  const okBab  = (v) => !v || VALID_BAB.has(v)  || /^varies/i.test(v);
  const okSave = (v) => !v || VALID_SAVE.has(v) || /^varies/i.test(v);
  const bad = [];
  for (const r of rows) {
    if (!okBab(r.bab))   bad.push(`${r.name}: bab=${r.bab}`);
    if (!okSave(r.fort)) bad.push(`${r.name}: fort=${r.fort}`);
    if (!okSave(r.ref))  bad.push(`${r.name}: ref=${r.ref}`);
    if (!okSave(r.will)) bad.push(`${r.name}: will=${r.will}`);
  }
  assert(bad.length === 0,
    `${bad.length} class/prc entries have non-canonical progression ` +
    `values:\n  ${bad.slice(0, 10).join('\n  ')}\n` +
    `BAB must be one of ${[...VALID_BAB]}; saves must be one of ${[...VALID_SAVE]}.`);
});

// ---- tests: save/load collector scoping ----------------------------------
//
// Real bug from 2026-05-15: `Feats.collectData()` was using a global
// `$$('.feat-entry')` selector, which also matched <div>s in the
// Companion tab that reuse the `feat-entry` styling class. Those <div>s
// have no `.value`, so the saved `feats` array gained `null` entries
// for every companion list — round-trip lost data and exports were
// polluted. The fix scopes the selector to `#feats-container`. These
// tests guard against the bug recurring, and against similar bugs
// being introduced in other collectors that share styling classes
// across unrelated panels.

function readSource(name) {
  return fs.readFileSync(path.join(ROOT, name), 'utf8');
}

// Helper: extract a function body by name from a source string.
function extractFunctionBody(src, name) {
  // Match `function NAME(...args) {` … balanced braces … `}`.
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) return null;
  const brace = src.indexOf('{', start);
  if (brace < 0) return null;
  let depth = 1, i = brace + 1;
  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    // Skip strings/comments crudely — adequate for current sources.
    else if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') i++;
        i++;
      }
    }
    i++;
  }
  return src.slice(brace + 1, i - 1);
}

// ---- tests: CharacterHistory substrate -----------------------------------
//
// Phase 1 of #3 — pure-data module. We test it in Node by evaluating
// character-history.js directly (it has no DOM / DB dependencies in
// the public API surface tested here).

function loadCharacterHistory() {
  const src = fs.readFileSync(path.join(ROOT, 'character-history.js'), 'utf8');
  // Eval in a sandbox so the module's top-level `const` binds locally
  // and we can return the public API to the caller.
  const fn = new Function(src + '\nreturn CharacterHistory;');
  return fn();
}

test('CharacterHistory: round-trip preserves the history array', () => {
  const CH = loadCharacterHistory();
  const hist = [
    { level: 1, class_taken: 'Wizard', hp_rolled: 4,
      feats_taken: ['Combat Casting'], skills_purchased: { Concentration: 4 },
      spells_learned: ['Magic Missile'], notes: '' },
    { level: 2, class_taken: 'Wizard', hp_rolled: 3,
      feats_taken: [], skills_purchased: { Concentration: 1 },
      spells_learned: ['Fly'], notes: '' },
  ];
  CH.set(hist, { reconstructed: false });
  const dumped = CH.collectData();
  assert(Array.isArray(dumped.history), 'collectData returns .history array');
  assert(dumped.history.length === 2, 'two entries round-tripped');
  assert(dumped.history[0].class_taken === 'Wizard', 'class preserved');
  assert(!dumped.history_reconstructed, 'reconstructed flag false');

  // Load on a fresh module instance
  const CH2 = loadCharacterHistory();
  CH2.loadData(dumped);
  assert(CH2.get().length === 2, 'loaded back 2 entries');
  assert(CH2.get()[1].spells_learned[0] === 'Fly', 'nested data preserved');
});

test('CharacterHistory: missing history triggers reconstruction with opts', () => {
  const CH = loadCharacterHistory();
  CH.loadData({}, {
    classes: [{ className: 'Druid', level: 5 }, { className: 'Beastmaster', level: 3 }],
    feats: ['Power Attack', 'Cleave', 'Improved Bull Rush'],
    options: { pathfinderFeats: false },
  });
  const h = CH.get();
  assert(h.length === 8, '8 levels reconstructed (Druid 5 + Beastmaster 3)');
  assert(h[0].class_taken === 'Druid', 'L1 is Druid');
  assert(h[5].class_taken === 'Beastmaster', 'L6 is Beastmaster');
  assert(h[7].class_taken === 'Beastmaster', 'L8 is Beastmaster');
  // Feats land at L1, L3, L6 (RAW schedule).
  assert(h[0].feats_taken.includes('Power Attack'), 'L1 feat slot');
  assert(h[2].feats_taken.includes('Cleave'), 'L3 feat slot');
  assert(h[5].feats_taken.includes('Improved Bull Rush'), 'L6 feat slot');
  assert(h.every(e => e._reconstructed === true),
    'all entries flagged _reconstructed');
  assert(CH.isReconstructed(), 'top-level reconstructed flag set');
});

test('CharacterHistory: reconstructFromTotals returns empty for unbuilt characters', () => {
  const CH = loadCharacterHistory();
  const h = CH.reconstructFromTotals([], []);
  assert(Array.isArray(h) && h.length === 0,
    'no classes = empty history (no fabricated L1)');
});

test('CharacterHistory: gestalt reconstruction records class_taken_b per level', () => {
  // Phase 2: with options.classesB, each level carries a second class and
  // the gestalt level count is max(SigmaA, SigmaB). HP uses the larger die.
  const CH = loadCharacterHistory();
  const h = CH.reconstructFromTotals(
    [{ className: 'Fighter', level: 6 }, { className: 'Rogue', level: 4 }],
    [],
    { classesB: [{ className: 'Wizard', level: 10 }],
      hitDieByClass: { Fighter: 10, Rogue: 6, Wizard: 4 } });
  assert(h.length === 10, 'gestalt level count = 10');
  assert(h[0].class_taken === 'Fighter' && h[0].class_taken_b === 'Wizard',
    'L1 = Fighter // Wizard');
  assert(h[6].class_taken === 'Rogue' && h[6].class_taken_b === 'Wizard',
    'L7 = Rogue // Wizard (Side A switched, Side B continues)');
  // L1 HP = larger die maxed: max(Fighter d10, Wizard d4) = 10.
  assert(h[0].hp_rolled === 10, 'L1 gestalt HP uses the larger die (d10)');
  // L7 HP average of larger die: max(Rogue d6, Wizard d4)=6 → ceil(7/2)=4.
  assert(h[6].hp_rolled === 4, 'L7 gestalt HP averages the larger die (d6)');
});

test('CharacterHistory: non-gestalt reconstruction omits class_taken_b', () => {
  // Byte-shape guard: without classesB, no entry gains the field, so
  // single-class saves keep their exact pre-gestalt shape.
  const CH = loadCharacterHistory();
  const h = CH.reconstructFromTotals([{ className: 'Wizard', level: 3 }], []);
  assert(h.length === 3, '3 levels');
  assert(h.every(e => !('class_taken_b' in e)),
    'no class_taken_b key on any non-gestalt entry');
});

test('feat-prereqs: gestalt snapshot maxes BAB across sides (not sum)', () => {
  // Phase 2c: a gestalt history with a martial Side A and caster Side B must
  // report BAB = max(SideA, SideB), NOT the sum. Fighter 5 // Wizard 5 →
  // BAB max(5, 2) = 5, and the class set includes both for class prereqs.
  // Inject a fake DB so getClassMetadata returns real BAB progressions.
  const fakeDB = {
    isLoaded: () => true,
    queryOne: (_sql, params) => {
      const n = String((params && params[0]) || '').toLowerCase();
      const bab = { fighter: 'good', wizard: 'poor', rogue: 'average' }[n] || null;
      return { bab, flavor: n === 'wizard' ? 'arcane' : null };
    },
  };
  const FP = loadFeatPrereqs({ DB: fakeDB });
  const hist = [];
  for (let i = 1; i <= 5; i++) {
    hist.push({ level: i, class_taken: 'Fighter', class_taken_b: 'Wizard',
      feats_taken: [], skills_purchased: {}, ability_boost: null });
  }
  const snap = FP.snapshotAtLevel(6, { history: hist,
    currentAbilities: { STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 },
    currentAlignment: 'true neutral' });
  assert(snap.bab === 5,
    `gestalt BAB should be max(Fighter5=+5, Wizard5=+2)=5, got ${snap.bab}`);
  const names = snap.classes.map(c => c.name).sort();
  assert(names.join(',') === 'Fighter,Wizard',
    `class set should include both sides, got ${names.join(',')}`);
  const wiz = snap.classes.find(c => c.name === 'Wizard');
  assert(wiz && wiz.level === 5, 'Wizard recorded at level 5 (Side B)');
});

test('CharacterHistory: get() normalizes empty to [] and hasLoaded() distinguishes', () => {
  // L3 (2026-05-17 play-feel): the previous get() returned null when
  // empty, forcing every caller to write `|| []`. Now empty always
  // reads as [] and hasLoaded() returns the never-loaded signal.
  const CH = loadCharacterHistory();
  assert(Array.isArray(CH.get()), 'get() returns an array even when empty');
  assert(CH.get().length === 0, 'initial get() is []');
  assert(CH.hasLoaded() === false, 'hasLoaded() is false before any set/load');
  CH.set([{ level: 1, class_taken: 'Wizard' }]);
  assert(CH.hasLoaded() === true, 'hasLoaded() is true after set');
  assert(CH.get().length === 1, 'get() returns the set entries');
  CH.clear();
  assert(CH.hasLoaded() === false, 'hasLoaded() reset by clear()');
  assert(CH.get().length === 0 && Array.isArray(CH.get()),
    'cleared get() is still [], not null');
});

test('CharacterHistory: pathfinder feat schedule covers odd levels', () => {
  const CH = loadCharacterHistory();
  const raw = CH.featLevels(false);
  const pf  = CH.featLevels(true);
  assert(JSON.stringify(raw) === JSON.stringify([1,3,6,9,12,15,18]),
    'RAW = L1, 3, 6, 9, 12, 15, 18');
  assert(JSON.stringify(pf) === JSON.stringify([1,3,5,7,9,11,13,15,17,19]),
    'Pathfinder = every odd level');
});

test('CharacterHistory: ability boost levels are L4/8/12/16/20', () => {
  const CH = loadCharacterHistory();
  for (let lvl = 1; lvl <= 20; lvl++) {
    const expected = (lvl % 4 === 0);
    assert(CH.isAbilityBoostLevel(lvl) === expected,
      `L${lvl}: expected boost=${expected}`);
  }
});

test('CharacterHistory: explicit history wins over reconstruction', () => {
  const CH = loadCharacterHistory();
  const hist = [{ level: 1, class_taken: 'Sorcerer', hp_rolled: 4,
                  feats_taken: [], skills_purchased: {},
                  spells_learned: [], notes: '' }];
  CH.loadData({ history: hist, history_reconstructed: false }, {
    // Even with reconstruction opts available, explicit history
    // should win and NOT trigger reconstruction.
    classes: [{ className: 'Wizard', level: 5 }],
    feats: ['Power Attack'],
  });
  assert(CH.get().length === 1, 'explicit history kept (not reconstructed)');
  assert(CH.get()[0].class_taken === 'Sorcerer', 'explicit class preserved');
  assert(!CH.isReconstructed(), 'reconstructed flag stays false');
});

// ---- tests: FeatPrereqs Phase B (history-aware) --------------------------
//
// Phase A checked feat prereqs against the current sheet state (post-
// build totals). Phase B rewinds to the state AT the level the feat
// was acquired, using CharacterHistory data, so the audit can flag
// "took Cleave before Power Attack" style ordering violations on
// *every* atom kind (BAB, ability, skill, classLevel, casterLevel,
// alignment, feat) — not just feat→feat.
//
// We load feat-prereqs.js in a Node sandbox with the bare-minimum
// DOM stubs so the IIFE evaluates cleanly; the helpers we exercise
// here (parse, snapshotAtLevel, evaluateAtLevel) don't touch the DOM
// when given an explicit `history` opt.

function loadFeatPrereqs(opts) {
  opts = opts || {};
  const src = fs.readFileSync(path.join(ROOT, 'feat-prereqs.js'), 'utf8');
  // The module references `window`, `document`, `DB`. We stub all of
  // them. `getClassMetadata` is the only DB-touching helper used by
  // snapshotAtLevel, and we let tests supply a fake meta map.
  const fakeWindow = { DB: opts.DB || null };
  const fakeDocument = {
    getElementById: () => null,
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const fn = new Function('window', 'document', 'DB',
    src + '\nreturn FeatPrereqs;');
  return fn(fakeWindow, fakeDocument, opts.DB || undefined);
}

test('FeatPrereqs: parse extracts canonical atom kinds', () => {
  const FP = loadFeatPrereqs();
  const atoms = FP.parse('Str 13, BAB +1, Wizard level 5, Concentration 4 ranks, Chaotic alignment, Power Attack');
  const kinds = atoms.map(a => a.kind);
  assert(kinds.includes('ability'),     `missing ability atom: ${kinds.join(',')}`);
  assert(kinds.includes('bab'),         `missing bab atom: ${kinds.join(',')}`);
  assert(kinds.includes('classLevel'),  `missing classLevel atom: ${kinds.join(',')}`);
  assert(kinds.includes('skill'),       `missing skill atom: ${kinds.join(',')}`);
  assert(kinds.includes('alignment'),   `missing alignment atom: ${kinds.join(',')}`);
  assert(kinds.includes('feat'),        `missing feat atom: ${kinds.join(',')}`);
});

// ---- tests: FeatPrereqs parser-overreach family (2026-07-23) -------------
//
// A DB-wide audit of all 1912 feats with prereqs found the generic
// "<Name> level N" pattern swallowing 86 fragments that were never class
// levels, across 6 distinct families. Each rendered a confident, WRONG ✗
// ("no levels in Constitution"). The reported symptom was only the first
// family. These lock the whole set.

// ---- tests: class-level stacking feats (Swift Ambusher and kin) ----------
//
// Complete Scoundrel prints a worked example for each of these, which is
// real ground truth rather than my arithmetic — so the tests assert the
// book's own numbers.
function loadLevelStacking() {
  const src = readSource('class-level-stacking.js');
  return new Function(src + '\nreturn ClassLevelStacking;')();
}

test('ClassLevelStacking: reproduces the books\' worked examples', () => {
  const CLS = loadLevelStacking();
  const has = (...names) => (n) => names.includes(n);

  // Swift Ambusher — "a 4th-level scout / 7th-level rogue … as if she were
  // an 11th-level scout".
  let g = CLS.resolve([{ className: 'Scout', level: 4 }, { className: 'Rogue', level: 7 }],
                      has('Swift Ambusher'));
  assertEq(g.length, 1, 'Swift Ambusher grants exactly one boost');
  assertEq(g[0].target, 'Scout', 'targets Scout');
  assertEq(g[0].effectiveLevel, 11, 'scout 4 + rogue 7 = 11');
  assertEq(g[0].baseLevel, 4, 'base scout level is 4');

  // Swift Hunter — "a 4th-level scout / 1st-level ranger … as if she were a
  // 5th-level scout", AND favored enemies as a 5th-level ranger.
  g = CLS.resolve([{ className: 'Scout', level: 4 }, { className: 'Ranger', level: 1 }],
                  has('Swift Hunter'));
  assertEq(g.length, 2, 'Swift Hunter boosts two progressions');
  const scout = g.find(x => x.target === 'Scout');
  const ranger = g.find(x => x.target === 'Ranger');
  assertEq(scout.effectiveLevel, 5, 'skirmish as a 5th-level scout');
  assertEq(ranger.effectiveLevel, 5, 'favored enemy as a 5th-level ranger');

  // Daring Outlaw — "a 7th-level rogue / 4th-level swashbuckler … as if she
  // were an 11th-level swashbuckler", and sneak attack as an 11th-level rogue.
  g = CLS.resolve([{ className: 'Rogue', level: 7 }, { className: 'Swashbuckler', level: 4 }],
                  has('Daring Outlaw'));
  assertEq(g.length, 2, 'Daring Outlaw boosts swashbuckler AND rogue progressions');
  assertEq(g.find(x => x.target === 'Swashbuckler').effectiveLevel, 11, 'grace/dodge at 11');
  assertEq(g.find(x => x.target === 'Rogue').effectiveLevel, 11, 'sneak attack at 11');

  // Daring Warrior — "a 6th-level fighter / 5th-level swashbuckler".
  g = CLS.resolve([{ className: 'Fighter', level: 6 }, { className: 'Swashbuckler', level: 5 }],
                  has('Daring Warrior'));
  assertEq(g.length, 1, 'one boost (the fighter-prereq half isn\'t a feature tier)');
  assertEq(g[0].effectiveLevel, 11, 'as an 11th-level swashbuckler');
});

test('ClassLevelStacking: does nothing without the feat, the pair, or a gain', () => {
  const CLS = loadLevelStacking();
  const yes = () => true, no = () => false;
  const pair = [{ className: 'Scout', level: 4 }, { className: 'Rogue', level: 7 }];
  assertEq(CLS.resolve(pair, no).length, 0, 'no feat -> no boost');
  // Feat but only ONE of the two classes.
  assertEq(CLS.resolve([{ className: 'Scout', level: 4 }], yes).length, 0,
    'needs BOTH classes');
  // Level cap: class tables stop at 20.
  const capped = CLS.resolve(
    [{ className: 'Scout', level: 14 }, { className: 'Rogue', level: 14 }], yes);
  assertEq(capped.find(x => x.target === 'Scout').effectiveLevel, 20,
    'effective level is capped at 20');
  // Gestalt: the same class on both sides must not double.
  const gestalt = CLS.resolve(
    [{ className: 'Scout', level: 5 }, { className: 'Scout', level: 5 },
     { className: 'Rogue', level: 3 }], has => true);
  assertEq(gestalt.find(x => x.target === 'Scout').effectiveLevel, 8,
    'scout 5 (not 10) + rogue 3 = 8');
});

test('ClassLevelStacking: labelMatches is prefix-aligned, not substring', () => {
  const CLS = loadLevelStacking();
  assert(CLS.labelMatches('Sneak attack +6d6', ['sneak attack']), 'scaling suffix matches');
  assert(CLS.labelMatches('Skirmish (+3d6, +3 AC)', ['skirmish']), 'parenthetical matches');
  assert(CLS.labelMatches('Grace +2', ['grace']), 'grace matches');
  // The same trap the ACF matcher had: a different feature that merely
  // CONTAINS the stem must not match.
  assert(!CLS.labelMatches('Psionic sneak attack +2d6', ['sneak attack']),
    'psionic sneak attack is a DIFFERENT feature');
  assert(!CLS.labelMatches('Impromptu sneak attack 1/day', ['sneak attack']),
    'impromptu sneak attack is a different feature');
});

test('ClassLevelStacking: smite-evil feats are deliberately NOT modelled', () => {
  const CLS = loadLevelStacking();
  // The paladin class_table's `special` tracks smite evil USES/DAY, but every
  // feat that stacks levels for smite does so for the DAMAGE and explicitly
  // grants no extra uses. Substituting a higher paladin row would hand out
  // free daily smites, so these are listed as unmodelled instead.
  const names = CLS.CATALOG.map(c => c.name);
  for (const n of ['Ascetic Knight', 'Devoted Performer', 'Devoted Tracker',
                   'Initiate of Bahamut']) {
    assert(!names.includes(n), `${n} must NOT be in the substitution catalog`);
    assert(CLS.UNMODELLED.some(u => u.name === n), `${n} should be listed as unmodelled`);
  }
  // And the player is told about them rather than left guessing.
  const surfaced = CLS.unmodelledFor((n) => n === 'Devoted Tracker');
  assertEq(surfaced.length, 1, 'unmodelledFor surfaces a held feat');
  assert(/smite/i.test(surfaced[0].why), 'and explains why');
});

test('class-picker: level-stacking pairs base and boosted on the SAME feature', () => {
  // Regression: Daring Outlaw boosts grace AND the dodge bonus, and the
  // first implementation looked up the boosted row against the grant's whole
  // feature list — so "Grace +1" got paired with "Dodge bonus +2", showing
  // the right number attached to the wrong feature. The substitution must
  // resolve one stem at a time.
  const src = readSource('class-picker.js');
  const fn = src.match(/function applyLevelStacking[\s\S]*?\n  \}/);
  assert(fn, 'applyLevelStacking not found in class-picker.js');
  const body = fn[0];
  assert(/for \(const stem of g\.features\)/.test(body),
    'applyLevelStacking must iterate feature stems individually');
  // The lookups must both be scoped to the single stem, never the whole list.
  const matchCalls = body.match(/labelMatches\([^)]*\)/g) || [];
  assert(matchCalls.length >= 2, 'expected base and boosted lookups');
  for (const c of matchCalls) {
    assert(!/g\.features/.test(c),
      `labelMatches must not be called with the whole feature list: ${c}`);
  }
});

test('ClassLevelStacking: catalogued classes and features exist in the DB', (db) => {
  const CLS = loadLevelStacking();
  const problems = [];
  for (const entry of CLS.CATALOG) {
    // The feat itself must be a real feat.
    const feat = execAll(db,
      "SELECT 1 AS x FROM entry WHERE type='feat' AND name=? COLLATE NOCASE LIMIT 1",
      [entry.name]);
    if (!feat.length) problems.push(`feat "${entry.name}" not in DB`);
    for (const g of entry.grants) {
      const rows = execAll(db,
        "SELECT data FROM entry WHERE type IN ('class','prc') AND name=? " +
        "COLLATE NOCASE LIMIT 1", [g.target]);
      if (!rows.length) { problems.push(`class "${g.target}" not in DB`); continue; }
      let d; try { d = JSON.parse(rows[0].data); } catch (e) { continue; }
      const specials = (d.class_table || []).map(r => String(r.special || '').toLowerCase());
      for (const f of g.features) {
        // The feature must appear in `special` on MORE THAN ONE row —
        // a single row can't scale, so there'd be nothing to advance to.
        const n = specials.filter(s => s.includes(f)).length;
        if (n < 2) {
          problems.push(`${entry.name}: "${f}" appears on ${n} row(s) of ` +
                        `${g.target}'s table — nothing to advance`);
        }
      }
    }
  }
  assert(problems.length === 0, 'catalog / DB mismatches:\n  ' + problems.join('\n  '));
});

// ---- tests: spell-addition catalogs resolve to REAL spells ---------------
//
// The catalog is hand-typed from book text, and its own header says the
// names must match exactly or the picker datalist and the ⓘ rules lookup
// both silently miss. A typo produces a Known row that looks right and
// resolves to nothing, so check every name against the DB.
function loadSpellAdditions() {
  const src = readSource('class-spell-additions.js');
  return new Function(src + '\nreturn ClassSpellAdditions;')();
}

test('ClassSpellAdditions: Mother Cyst grants the necrotic cyst spells 1-9', () => {
  const CSA = loadSpellAdditions();
  const feats = CSA.getFeatFeatures('Mother Cyst');
  assert(feats.length === 1, `expected 1 feature, got ${feats.length}`);
  const byLevel = feats[0].spellsByLevel;
  // Libris Mortis p.26: one spell per level except 2nd, which has two.
  for (let l = 1; l <= 9; l++) {
    assert(Array.isArray(byLevel[l]) && byLevel[l].length,
      `Mother Cyst should grant a spell at level ${l}`);
  }
  assertEq(byLevel[2].length, 2, '2nd level grants two spells (cyst + scrying)');
  assertEq(byLevel[1][0], 'Necrotic Awareness', '1st is Necrotic Awareness');
  assertEq(byLevel[9][0], 'Necrotic Termination', '9th is Necrotic Termination');
  assert(CSA.featNames().includes('Mother Cyst'), 'featNames lists Mother Cyst');
});

test('ClassSpellAdditions: every catalogued spell name exists in the DB', (db) => {
  const CSA = loadSpellAdditions();
  const known = new Set(
    execAll(db, "SELECT DISTINCT LOWER(name) AS n FROM entry WHERE type='spell'")
      .map(r => r.n));
  const missing = [];
  const checkFeature = (owner, f) => {
    for (const [lvl, spells] of Object.entries(f.spellsByLevel || {})) {
      for (const s of spells) {
        if (!known.has(String(s).toLowerCase())) {
          missing.push(`${owner} L${lvl}: "${s}"`);
        }
      }
    }
  };
  // Feat catalog (new) AND the pre-existing class catalog — same failure
  // mode, so cover both rather than only the code I just added.
  for (const fn of CSA.featNames()) {
    for (const f of CSA.getFeatFeatures(fn)) checkFeature(fn, f);
  }
  for (const cls of ['Sand Shaper']) {
    for (const f of CSA.getFeatures(cls)) checkFeature(cls, f);
  }
  assert(missing.length === 0,
    `catalogued spells with no DB entry (typo?):\n  ${missing.join('\n  ')}`);
});

// ---- tests: ItemBonuses — always-on bonuses read off an item name --------
//
// The feature's value is entirely in what it DECLINES to fill. A DB-wide
// survey found 680 of 4475 items carrying a "+N <type> bonus" phrase, but
// most are situational ("+6 circumstance bonus on Escape Artist checks made
// when the wearer is bound"). Filling those silently inflates the sheet, so
// most of these tests assert null.
function loadItemBonuses(db) {
  const src = readSource('item-bonuses.js');
  const stubDB = db ? {
    isLoaded: () => true,
    queryOne: (sql, params) => {
      const rows = execAll(db, sql, params);
      return rows.length ? rows[0] : null;
    },
  } : undefined;
  const factory = new Function('window', 'DB',
    src + '\nreturn ItemBonuses;');
  return factory({}, stubDB);
}

test('ItemBonuses: name-scaled families fill the right boxes', () => {
  const IB = loadItemBonuses();
  const cloak = IB.forItem('Cloak of Resistance +2');
  assert(cloak && cloak.saves, 'Cloak of Resistance +2 should yield save bonuses');
  assertEq(cloak.saves.fort, 2, 'fort +2');
  assertEq(cloak.saves.will, 2, 'will +2');
  assertEq(cloak.saves.type, 'resistance', 'typed as resistance');

  const ring = IB.forItem('Ring of Protection +1');
  assertEq(ring.ac[0].type, 'Deflection', 'ring of protection is deflection');
  assertEq(ring.ac[0].ac, 1, '+1');
  assert(ring.ac[0].touch === true, 'deflection applies against touch attacks');

  // Natural armor must beat the bare "armor" test.
  const amulet = IB.forItem('Amulet of Natural Armor +3');
  // DMG: "an enhancement bonus to his natural armor bonus" (r7: it shares
  // Barkskin's bucket and adds on top of a race's natural armor).
  assertEq(amulet.ac[0].type, 'Natural Armor Enhancement', 'amulet is an enhancement to natural armor');
  assert(amulet.ac[0].touch === false, 'natural armor does NOT apply to touch AC');

  const bracers = IB.forItem('Bracers of Armor +4');
  assertEq(bracers.ac[0].type, 'Armor', 'bracers grant an armor bonus');

  // Abilities, including the flavour synonyms books/homebrew actually use.
  assertEq(IB.forItem('Headband of Intellect +4').abilities.INT, 4, 'INT +4');
  assertEq(IB.forItem('Circlet of Intelligence +2').abilities.INT, 2,
    'the synonym spelling should work too');
  assertEq(IB.forItem('Belt of Giant Strength +6').abilities.STR, 6, 'STR +6');
  assertEq(IB.forItem('Periapt of Wisdom +2').abilities.WIS, 2, 'WIS +2');
  assertEq(IB.forItem('Cloak of Charisma +4').abilities.CHA, 4, 'CHA +4');
  assertEq(IB.forItem('Amulet of Health +2').abilities.CON, 2, 'CON +2');
  assertEq(IB.forItem('Gloves of Dexterity +2').abilities.DEX, 2, 'DEX +2');
  // Fixed-magnitude item: the name carries no +N.
  assertEq(IB.forItem('Gauntlets of Ogre Power').abilities.STR, 2,
    'gauntlets of ogre power are a flat +2 STR');
});

test('ItemBonuses: declines anything it cannot read as always-on', () => {
  const IB = loadItemBonuses();
  const shouldBeNull = [
    '',                              // empty
    'Rope, silk (50 ft.)',           // mundane gear
    'Sharkskin Armor',               // real item, but its bonus is situational
    'Boots of Elvenkind',            // skill bonus, but conditional in text
    'Cloak of Resistance',           // family match with NO magnitude given
    'Ring of Protection',            // ditto
    'Sword of Wounding +2',          // weapon enhancement, not a worn bonus
    'Bag of Holding',
    'Ioun Stone (Dark Blue)',        // grants a FEAT, not a numeric bonus
  ];
  for (const n of shouldBeNull) {
    assertEq(IB.forItem(n), null, `"${n}" should not auto-fill`);
  }
});

test('ItemBonuses: splitPlus handles the ways players write a magnitude', () => {
  const IB = loadItemBonuses();
  assertEq(IB.splitPlus('Cloak of Resistance +2').plus, 2, 'trailing +2');
  assertEq(IB.splitPlus('Cloak of Resistance +2').base, 'Cloak of Resistance', 'base name');
  assertEq(IB.splitPlus('+1 Ring of Protection').plus, 1, 'leading +1');
  assertEq(IB.splitPlus('Cloak of Resistance, +5').plus, 5, 'comma before the +N');
  assertEq(IB.splitPlus('Bag of Holding').plus, null, 'no magnitude -> null');
});

test('ItemBonuses: parses the DMG Ioun Stone table (Pale Green)', (db) => {
  const IB = loadItemBonuses(db);
  // "+1 competence bonus on attack rolls, saves, skill checks, and ability
  // checks" — read from the structured table, not restated in the module.
  const pg = IB.forItem('Pale Green Ioun Stone');
  assert(pg, 'Pale Green Ioun Stone should resolve');
  assertEq(pg.attack, 1, '+1 to attack rolls');
  assert(pg.saves && pg.saves.fort === 1, '+1 on saves');
  assertEq(pg.saves.type, 'competence', 'competence-typed');
  assert(pg.skills.length === 1 && pg.skills[0].amount === 1, '+1 on skill checks');
  assert(/ability check/i.test(pg.notes), 'ability checks surface as a note');
  // NEGATIVE assertions — the first pass wrote a phantom "+1 Competence AC"
  // because "attack rolls" contains the letters "ac" and the target test was
  // a bare substring match. Asserting only what SHOULD be filled misses that
  // entirely, so pin what must NOT be.
  assertEq(pg.ac.length, 0, 'the pale green stone grants NO AC bonus');
  assertEq(pg.abilities, null, 'and no ability bonus');
  assert(!/\band\b/.test(pg.notes),
    `the note should not carry a leading conjunction, got "${pg.notes}"`);
  // Colour matching must prefer the LONGEST colour, so "pale green" never
  // resolves as a bare "green"-ish row, and the ability stones still work.
  assertEq(IB.forItem('Ioun Stone (Deep Red)').abilities.DEX, 2, 'deep red = +2 DEX');
  assertEq(IB.forItem('Dusty Rose Ioun Stone').ac[0].type, 'Insight',
    'dusty rose = +1 insight AC');
});

test('ItemBonuses: parseEffectPhrase reads the DMG phrasing', () => {
  const IB = loadItemBonuses();
  const e = IB.parseEffectPhrase(
    '+1 competence bonus on attack rolls, saves, skill checks, and ability checks');
  assertEq(e.amount, 1, 'amount');
  assertEq(e.type, 'competence', 'type');
  assert(e.targets.length === 4, `4 targets, got ${e.targets.length}`);
  assertEq(IB.parseEffectPhrase('Alertness (as the feat)'), null,
    'a non-numeric effect yields null');
});

// ---- tests: class-feature replacement matching (2026-07-23) --------------
//
// Two reports, two opposite failures in the same pair of functions:
//   * Scout's Dungeon Specialist replaces "fast movement", which dedups to
//     its L11 tier, sorts past the 8-item display cap, and was never checked.
//   * Kobold Rogue replaces "improved uncanny dodge" and struck the base
//     "uncanny dodge" too, because the old matcher accepted a token that
//     merely CONTAINED the label anywhere.
//
// class-picker.js is a 5k-line module that wires DOM listeners at load, so
// rather than sandbox the whole thing we lift the matcher out of the real
// source text and exercise that. It's the shipped code, not a copy.
function loadFindReplacement() {
  const src = readSource('class-picker.js');
  const grab = (re, what) => {
    const m = src.match(re);
    if (!m) throw new Error(`could not lift ${what} out of class-picker.js`);
    return m[0];
  };
  const parts = [
    grab(/function alignsAsPrefix\s*\([\s\S]*?\n  \}/, 'alignsAsPrefix'),
    grab(/const TIER_QUALIFIER\s*=[\s\S]*?;/, 'TIER_QUALIFIER'),
    grab(/function isTierUpgradeOf\s*\([\s\S]*?\n  \}/, 'isTierUpgradeOf'),
    grab(/function findReplacement\s*\([\s\S]*?\n  \}/, 'findReplacement'),
  ];
  return new Function(parts.join('\n') + '\nreturn findReplacement;')();
}

test('class-picker: a replaced feature matches its scaling tier label', () => {
  const findReplacement = loadFindReplacement();
  const map = new Map([['fast movement', { kind: 'ACF', name: 'Dungeon Specialist' }]]);
  // The cumulative list renders the DEDUPED highest tier, so the label
  // carries a numeric suffix the ACF's `replaces` text never mentions.
  for (const label of ['fast movement', 'fast movement +10 ft.', 'fast movement +20 ft.']) {
    const hit = findReplacement(label, map);
    assert(hit && hit.name === 'Dungeon Specialist',
      `"${label}" should match the "fast movement" token, got ${JSON.stringify(hit)}`);
  }
  // "Bonus feat ×2" is the other shape the dedup produces.
  const bf = new Map([['bonus feat', { kind: 'ACF', name: 'X' }]]);
  assert(findReplacement('Bonus feat ×2'.toLowerCase(), bf), 'bonus feat ×2 should match');
});

test('class-picker: an "improved X" token does NOT strike the base "X"', () => {
  const findReplacement = loadFindReplacement();
  // Kobold Rogue replaces Improved Uncanny Dodge only. The rogue KEEPS
  // plain Uncanny Dodge — striking both was the reported bug.
  const map = new Map([['improved uncanny dodge', { kind: 'Sub Level', name: 'Kobold Rogue' }]]);
  assert(findReplacement('improved uncanny dodge', map),
    'the replaced feature itself must still match');
  assert(!findReplacement('uncanny dodge', map),
    'base "uncanny dodge" must NOT be struck by an "improved uncanny dodge" token');
  assert(!findReplacement('dodge', map),
    'bare "dodge" must NOT be struck either');
});

test('class-picker: replacing a base feature DOES strike its tier upgrades', () => {
  const findReplacement = loadFindReplacement();
  // Lose Rage and you lose Greater/Mighty/Tireless Rage; lose Favored Enemy
  // and you lose the 2nd/3rd picks. A closed qualifier list, because the
  // leading word is usually what makes a feature distinct.
  const rage = new Map([['rage', { kind: 'ACF', name: 'Berserker Strength' }]]);
  for (const l of ['rage', 'greater rage', 'mighty rage', 'tireless rage']) {
    assert(findReplacement(l, rage), `"${l}" should be struck when rage is replaced`);
  }
  const fe = new Map([['favored enemy', { kind: 'ACF', name: 'Urban Ranger' }]]);
  for (const l of ['1st favored enemy', '2nd favored enemy', '5th favored enemy']) {
    assert(findReplacement(l, fe), `"${l}" should be struck when favored enemy is replaced`);
  }
});

test('class-picker: accidental substrings never count as a replacement', () => {
  const findReplacement = loadFindReplacement();
  // Every one of these was a real DB-wide false positive under the old
  // bidirectional-substring matcher.
  const cases = [
    ['rage',         'fly 50 ft. (average)'],   // "ave-RAGE-"
    ['rage',         'inspire courage +1'],     // "cou-RAGE"
    ['turn',         'returning attacks'],      // "re-TURN-ing"
    ['armor',        '+3 natural armor'],       // natural armor ≠ armor prof.
    ['weapon',       'breath weapon (4d6)'],
    ['familiar',     'weapon familiarity'],
    ['sneak attack', 'psionic sneak attack +1d6'],
    ['wild shape',   'undead wild shape 1/day'],
    ['trap sense',   'teamwork trap sense +1'],
    ['suggestion',   'mass suggestion'],
    ['uncanny dodge','armored uncanny dodge'],
  ];
  for (const [token, label] of cases) {
    const map = new Map([[token, { kind: 'ACF', name: 'T' }]]);
    assert(!findReplacement(label, map),
      `token "${token}" must NOT strike "${label}"`);
  }
});

test('class-picker: the longest matching token wins', () => {
  const findReplacement = loadFindReplacement();
  // Both tokens are live; "improved uncanny dodge" must claim its own label
  // rather than losing it to the shorter, also-present "uncanny dodge".
  const map = new Map([
    ['uncanny dodge',          { kind: 'ACF', name: 'Short' }],
    ['improved uncanny dodge', { kind: 'ACF', name: 'Long' }],
  ]);
  assertEq(findReplacement('improved uncanny dodge', map).name, 'Long',
    'the more specific token should win');
  assertEq(findReplacement('uncanny dodge', map).name, 'Short',
    'the base label still resolves to the base token');
});

// ---- Substitution-level strikes (2026-11-21, Planar Handbook `replaces`) ----
// The strike kit: the cumulative list, the replaced map and the matcher, lifted
// from the shipped source with the DB-facing globals injected.
function loadStrikeKit(customs, table) {
  const src = readSource('class-picker.js');
  const grab = (re, what) => {
    const m = src.match(re);
    if (!m) throw new Error(`could not lift ${what} out of class-picker.js`);
    return m[0];
  };
  const fn = name => grab(new RegExp(`function ${name}\\s*\\([\\s\\S]*?\\n  \\}`), name);
  const parts = ['cleanDisplay', 'stemOf', 'isJunkEntry', 'splitSpecial', 'dedupSpecials',
    'buildReplacedMap', 'alignsAsPrefix', 'isTierUpgradeOf', 'findReplacement',
    'replacementExtent', 'printedFeatureSet'].map(fn);
  parts.push(grab(/const TIER_QUALIFIER\s*=[\s\S]*?;/, 'TIER_QUALIFIER'));
  return new Function('ClassFeatures', 'ClassVariants', 'fetchClassTable', parts.join('\n') +
    '\nreturn {dedupSpecials, buildReplacedMap, findReplacement, replacementExtent, printedFeatureSet};')(
    { getCustomizations: () => customs }, undefined, () => table);
}

// What the info panel marks for `className` at `level`: label -> '~~' (struck),
// 'k of N' or 'partly'. Mirrors the render loop's three calls.
function strikeMarks(db, className, level, customs) {
  const row = execAll(db, "SELECT data FROM entry WHERE type='class' AND name = ? " +
    "AND source LIKE 'Player''s Handbook%'", [className])[0];
  const table = JSON.parse(row.data).class_table;
  const K = loadStrikeKit(customs, table);
  const map = K.buildReplacedMap(className);
  const printed = K.printedFeatureSet('x');
  const cum = K.dedupSpecials(table.filter(r => r.level <= level)
    .map(r => ({ level: r.level, special: r.special || '' })));
  const out = {};
  for (const c of cum) {
    const ext = K.replacementExtent(c, K.findReplacement(c.label, map, printed), level);
    if (ext) out[c.label] = ext.full ? '~~' : (ext.of ? `${ext.replaced} of ${ext.of}` : 'partly');
  }
  return out;
}

// A sub level's customization, built as "+ To Customizations" builds it.
function subCustom(db, CV, name) {
  const r = execAll(db, "SELECT name, json_extract(data,'$.class') AS cls, " +
    "json_extract(data,'$.level') AS level, json_extract(data,'$.replaces') AS replaces " +
    "FROM entry WHERE type='subst_level' AND name = ?", [name])[0];
  assert(r, `no subst_level ${name}`);
  const ri = CV.replaceInfo({ replaces: r.replaces, levels_json: null });
  return { kind: 'Sub Level', name: r.name, class: r.cls, level: r.level,
           replaces: ri.display, replacesFeatures: ri.features.join('|') };
}

test('class-picker: a leading article and a one-word qualifier match as printed', () => {
  const findReplacement = loadFindReplacement();
  // class-variants drops the article from its tokens; the label keeps it.
  const faces = new Map([['thousand faces', { kind: 'Sub Level', name: 'Counter Summoning' }]]);
  assert(findReplacement('a thousand faces', faces), '"A thousand faces" must be strikable');
  // "(adamantine)" picks one of three qualified labels the monk holds together.
  const ki = new Map([['ki strike (adamantine)', { kind: 'Sub Level', name: 'Ki Strike (Cold Iron)' }]]);
  assert(findReplacement('ki strike (adamantine)', ki), 'the adamantine tier is struck');
  for (const l of ['ki strike (magic)', 'ki strike (lawful)']) {
    assert(!findReplacement(l, ki), `"${l}" must not be struck by an adamantine token`);
  }
  // Against an unqualified label the qualifier is set aside (UA's "Favored Enemy (option)").
  const fe = new Map([['favored enemy (option)', { kind: 'ACF', name: 'Urban Ranger' }]]);
  assert(findReplacement('1st favored enemy', fe), 'an unqualified label still matches');
});

test('class-picker: a longer token that is itself a printed feature strikes only itself', () => {
  const findReplacement = loadFindReplacement();
  const map = new Map([['combat style mastery', { kind: 'Sub Level', name: 'Indomitable Mind' }]]);
  const printed = new Set(['combat style', 'improved combat style', 'combat style mastery']);
  assert(findReplacement('combat style mastery', map, printed), 'its own label is struck');
  assert(!findReplacement('combat style', map, printed),
    '"Combat style mastery" must not strike "Combat style"');
  // A longer PROSE token still names its label (ACF "Replaces" text).
  const prose = new Map([['special mount.', { kind: 'ACF', name: 'Charging Smite' }]]);
  assert(findReplacement('special mount', prose, new Set(['special mount'])),
    'prose after a feature name still strikes it');
});

test('class-picker: a substitution level marks only its own level\'s share', () => {
  const src = readSource('class-picker.js');
  const ext = new Function(src.match(/function replacementExtent\s*\([\s\S]*?\n  \}/)[0] +
    '\nreturn replacementExtent;')();
  const sub = (name, level) => ({ kind: 'Sub Level', name, level });
  const meta = (...all) => ({ ...all[0], all });
  const bonus = { label: 'Bonus feat ×5', levels: [1, 2, 4, 6, 8], stacking: true };
  assertEq(JSON.stringify(ext(bonus, meta(sub('Align Puissance', 8)), 8)),
    JSON.stringify({ full: false, replaced: 1, of: 5 }), 'one bonus feat of five');
  const seven = { label: 'Bonus feat ×7', levels: [1, 2, 4, 6, 8, 10, 12], stacking: true };
  assertEq(ext(seven, meta(sub('Planar Study', 4), sub('Align Puissance', 8),
    sub('Aura of Stability', 12)), 12).replaced, 3, 'three sub levels trade three');
  assertEq(ext(bonus, meta(sub('Aura of Stability', 12)), 8), null,
    'a sub level above the previewed level has traded nothing yet');
  const smite = { label: 'Smite evil 3/day', levels: [1, 5, 10], stacking: false };
  assertEq(ext(smite, meta(sub('Alignment Purity', 10)), 10).full, false,
    'the 3/day step only: 1/day and 2/day stay');
  assertEq(ext(smite, meta(sub('Bird of Prey', 1)), 20).full, true,
    'Bird of Prey (L1) takes smite evil entirely (CoV: "never gains any smite evil attacks")');
  assertEq(ext(bonus, { kind: 'ACF', name: 'X', level: 1 }, 20).full, true,
    'an ACF keeps the full strike: its extent is not in the data');
});

test('class-picker: Planar Handbook sub levels mark what they trade, on the DB', (db) => {
  const CV = loadClassVariants(db);
  const marks = (cls, level, ...names) => strikeMarks(db, cls, level, names.map(n => subCustom(db, CV, n)));
  assertEq(JSON.stringify(marks('Fighter', 8, 'Align Puissance (Fighter Planar Substitution Level 8)')),
    JSON.stringify({ 'Bonus feat ×5': '1 of 5' }), 'Fighter 8');
  assertEq(JSON.stringify(marks('Fighter', 12, 'Planar Study (Fighter Planar Substitution Level 4)',
    'Align Puissance (Fighter Planar Substitution Level 8)',
    'Aura of Stability (Fighter Planar Substitution Level 12)')),
    JSON.stringify({ 'Bonus feat ×7': '3 of 7' }), 'Fighter 12 with all three');
  assertEq(JSON.stringify(marks('Monk', 16, 'Ki Strike (Cold Iron) (Monk Planar Substitution Level 16)')),
    JSON.stringify({ 'Ki strike (adamantine)': '~~' }), 'only the adamantine tier');
  assertEq(JSON.stringify(marks('Druid', 13, 'Counter Summoning (Druid Planar Substitution Level 13)')),
    JSON.stringify({ 'A thousand faces': '~~' }), 'A thousand faces');
  assertEq(JSON.stringify(marks('Paladin', 4, 'Smite Evil Outsider (Paladin Planar Substitution Level 4)')),
    JSON.stringify({ 'Turn undead': '~~' }), 'Paladin 4');
  assertEq(JSON.stringify(marks('Paladin', 10, 'Alignment Purity (Paladin Planar Substitution Level 10)')),
    JSON.stringify({ 'Smite evil 3/day': 'partly' }), 'Paladin 10');
  assertEq(JSON.stringify(marks('Ranger', 11,
    'Indomitable Mind (Moon-Warded Ranger Substitution Level 11)')),
    JSON.stringify({ 'Combat style mastery': '~~' }), 'Combat style stays');
  // Avor's Bird of Prey (Champions of Valor, L1): smite evil, struck whole, at every level.
  assertEq(JSON.stringify(marks('Paladin', 20,
    'Bird of Prey (Claw of the Sun and the Ankh Substitution Level 1)')),
    JSON.stringify({ 'Smite evil 5/day': '~~' }), 'Bird of Prey');
});

test('class-variants: replaceInfo keeps a one-word tier qualifier, drops noise', (db) => {
  const CV = loadClassVariants(db);
  const f = s => CV.replaceInfo({ replaces: s, levels_json: null }).features;
  assertEq(JSON.stringify(f('Ki strike (adamantine)')), JSON.stringify(['ki strike (adamantine)']));
  assertEq(JSON.stringify(f('Smite evil (Su)')), JSON.stringify(['smite evil']),
    'an ability designator is not a qualifier');
  assertEq(JSON.stringify(f('Trap sense (gained by a standard barbarian at 3rd level)')),
    JSON.stringify(['trap sense']));
});

test('FeatPrereqs: "Character level 6th" is a characterLevel atom, not a class', () => {
  const FP = loadFeatPrereqs();
  for (const text of ['Character level 6th', 'character level 3rd']) {
    const atoms = FP.parse(text);
    assert(atoms.length === 1 && atoms[0].kind === 'characterLevel',
      `"${text}" should parse as characterLevel, got ` +
      atoms.map(a => a.kind).join(','));
  }
  assert(FP.parse('Character level 6th')[0].level === 6, 'level should be 6');
  // ...and it must still evaluate against the character level, not a class.
  const st = { characterLevel: 7, classes: [], abilities: {}, featNames: new Set(),
               skillRanks: new Map(), bab: 0, alignment: '',
               casterLevels: { arcane: 0, divine: 0, psionic: 0, any: 0 } };
  assert(FP.check(FP.parse('Character level 6th'), st).atoms[0].status === 'satisfied',
    'character level 7 should satisfy "Character level 6th"');
});

test('FeatPrereqs: a parenthesised prereq checks the SPECIALIZATION', () => {
  const FP = loadFeatPrereqs();
  // 51 DB feats name a parenthesised Focus as a prerequisite. Every one
  // reported "?" before, because "Spell Focus (conjuration)" is not a feat
  // name in the DB — the feat is "Spell Focus" with a specialization.
  const state = (...feats) => {
    const s = { abilities: {}, classes: [], featNames: new Set(),
                featSpecs: new Map(), skillRanks: new Map(), bab: 0,
                alignment: '', characterLevel: 5,
                casterLevels: { arcane: 0, divine: 0, psionic: 0, any: 0 } };
    for (const f of feats) FP.recordFeat(s, f);
    return s;
  };
  const check = (prereq, st) => FP.check(FP.parse(prereq), st).atoms[0];

  const right = check('Spell Focus (conjuration)', state('Spell Focus (Conjuration)'));
  assertEq(right.status, 'satisfied', 'the matching specialization satisfies it');

  // The crux: having the feat in a DIFFERENT school must NOT satisfy it.
  const wrong = check('Spell Focus (conjuration)', state('Spell Focus (Evocation)'));
  assertEq(wrong.status, 'unmet', 'a different school does not satisfy it');
  assert(/evocation/i.test(wrong.detail),
    `detail should say what they actually have, got "${wrong.detail}"`);

  // Not taken at all — reported against the real feat name, not "unknown".
  const none = check('Spell Focus (conjuration)', state('Power Attack'));
  assertEq(none.status, 'unmet', 'not taken at all is unmet');
  assert(/Spell Focus/i.test(none.detail), 'names the base feat');

  // A choice list is satisfied by ANY of its options.
  const choice = check('Weapon Focus (warhammer or light hammer)',
                       state('Weapon Focus (light hammer)'));
  assertEq(choice.status, 'satisfied', 'either option counts');

  // An unspecialized entry doesn't silently satisfy a specialized prereq.
  const bare = check('Spell Focus (conjuration)', state('Spell Focus'));
  assertEq(bare.status, 'unmet', 'no specialization chosen is not satisfied');

  // Plain (non-parenthesised) prereqs still behave as before.
  assertEq(check('Power Attack', state('Power Attack')).status, 'satisfied',
    'unspecialized prereqs unaffected');
});

// ---- tests: report queue 2026-11-19 (feat prereqs) -------------------------

const fpState = (FP, opts, ...feats) => {
  const s = { abilities: { WIS: 10 }, classes: [], featNames: new Set(),
              featSpecs: new Map(), skillRanks: new Map(), bab: 0,
              alignment: '', deity: '', characterLevel: 8,
              casterLevels: { arcane: 0, divine: 0, psionic: 0, any: 0 },
              ...opts };
  for (const f of feats) FP.recordFeat(s, f);
  return s;
};

test('FeatPrereqs: "the same choice" phrasings check the ROW\'s specialization', () => {
  // ~45 fragments across ~30 feats write "the specialization this feat is
  // for" a dozen ways. They used to render "?" (not a known feat name) or a
  // confident ✗ (the parenthesised form checked "chosen weapon" as a weapon).
  const FP = loadFeatPrereqs();
  const rowFor = (spec) => ({ rowFeat: 'Greater Weapon Focus', rowSpec: spec });
  for (const phr of ['Weapon Focus with selected weapon', 'Weapon Focus (chosen weapon)',
                     'Weapon Focus (weapon to be chosen)', 'Weapon Focus with the weapon chosen',
                     'Weapon Focus in the weapon to be chosen']) {
    const a = FP.parse(phr);
    assertEq(a.length, 1, `${phr}: one atom`);
    assertEq(a[0].kind + ':' + a[0].name + ':' + !!a[0].sameSpec,
      'feat:Weapon Focus:true', `${phr}: a same-spec Weapon Focus atom`);
    const st = fpState(FP, rowFor('longsword'), 'Weapon Focus (Longsword)');
    assertEq(FP.check(a, st).atoms[0].status, 'satisfied', `${phr}: same weapon satisfies`);
    const wrong = fpState(FP, rowFor('longsword'), 'Weapon Focus (Dagger)');
    const w = FP.check(a, wrong).atoms[0];
    assertEq(w.status, 'unmet', `${phr}: a different weapon does not`);
    assert(/dagger/i.test(w.detail) && /longsword/i.test(w.detail),
      `${phr}: detail names both, got "${w.detail}"`);
    // No choice named on the row → "?", never a guess either way.
    const noSpec = fpState(FP, { rowFeat: 'Greater Weapon Focus', rowSpec: null },
      'Weapon Focus (Dagger)');
    assertEq(FP.check(a, noSpec).atoms[0].status, 'unknown', `${phr}: no row choice is "?"`);
  }
  for (const phr of ['Spell Focus in the school selected', 'Spell Focus in chosen school']) {
    assertEq(FP.parse(phr)[0].sameSpec, true, `${phr}: same-spec`);
  }
  // "Proficiency with selected weapon" is the proficiency atom, not a feat.
  assertEq(FP.parse('Proficiency with selected weapon')[0].kind, 'weaponProficiency',
    'PHB wording routes to weaponProficiency');
  assertEq(FP.parse('Proficiency with selected piercing weapon')[0].kind, 'weaponProficiency',
    'PH2 wording too');
  // "X and Y-in-the-school-selected" is two requirements.
  const two = FP.parse('Greater Spell Focus and Spell Focus in the school selected');
  assertEq(two.map(a => a.name).join(' | '), 'Greater Spell Focus | Spell Focus',
    'the "and" pair splits into two atoms');
  // Must NOT invent a feat out of a lower-case clause or a deity's weapon.
  const deityWeapon = FP.parse('Weapon Focus with deity’s chosen weapon')[0];
  assert(!deityWeapon.sameSpec, 'a deity\'s chosen weapon is not "the same choice"');
});

test('FeatPrereqs: a Greater/Epic tier checks the SAME choice as its base feat', () => {
  // PHB Greater Spell Focus prints its prereq as plain "Spell Focus"; the
  // same-school rule is in its Benefit ("a school of magic to which you
  // already have applied the Spell Focus feat").
  const FP = loadFeatPrereqs();
  const a = FP.parse('Spell Focus');
  const st = (spec, ...f) => fpState(FP, { rowFeat: 'Greater Spell Focus', rowSpec: spec }, ...f);
  assertEq(FP.check(a, st('necromancy', 'Spell Focus (Necromancy)')).atoms[0].status,
    'satisfied', 'same school');
  assertEq(FP.check(a, st('evocation', 'Spell Focus (Necromancy)')).atoms[0].status,
    'unmet', 'different school');
  // Only that tier family: an unrelated row with a choice is unaffected.
  const other = fpState(FP, { rowFeat: 'Augment Summoning', rowSpec: 'x' },
    'Spell Focus (Necromancy)');
  assertEq(FP.check(a, other).atoms[0].status, 'satisfied', 'non-tier rows unaffected');
});

test('FeatPrereqs: patron deity prereqs read the Deity box', () => {
  const FP = loadFeatPrereqs();
  const sw = FP.parse('Wisdom 13+ or patron deity Shar.');
  assertEq(sw[0].kind, 'anyOf', 'Shadow Weave Magic is an alternation');
  const st = (deity) => fpState(FP, { deity });
  assertEq(FP.check(sw, st('')).atoms[0].status, 'unknown', 'no deity set: "?", not ✗');
  assertEq(FP.check(sw, st('Shar')).atoms[0].status, 'satisfied', 'Shar satisfies');
  assertEq(FP.check(sw, st('Mystra')).atoms[0].status, 'unmet', 'Mystra with Wis 10 does not');
  // The comma split used to shred a deity list into three fragments.
  const nature = FP.parse('Cleric or druid level 5th, patron deity Eldath, Mielikki, or Silvanus.');
  const d = nature.find(x => x.kind === 'deity');
  assertEq((d && d.names.join('|')), 'Eldath|Mielikki|Silvanus', 'the list is one atom');
  assertEq(nature.length, 2, 'and nothing else was invented from it');
  assertEq(FP.check([d], st('Mielikki')).atoms[0].status, 'satisfied', 'any listed deity');
  // …but a following non-deity requirement is never swallowed.
  const tyr = FP.parse('Cleric level 7th, patron deity Tyr, War domain.');
  assertEq(tyr.find(x => x.kind === 'deity').names.join('|'), 'Tyr', 'War domain stays out');
  // Accents, dots, and the other phrasings.
  assertEq(FP.check(FP.parse('patron deity Selûne.'), st('Selune')).atoms[0].status,
    'satisfied', 'accent-blind');
  for (const [phr, who] of [['Your patron deity must be Hleid.', 'Hleid'],
                            ['Patron deity St. Cuthbert', 'St. Cuthbert'],
                            ['deity Bahamut', 'Bahamut']]) {
    const at = FP.parse(phr)[0];
    assertEq(at.kind + ':' + at.names.join('|'), 'deity:' + who, phr);
  }
  const any = FP.parse('Patron deity.')[0];
  assertEq(any.kind + ':' + any.names.length, 'deity:0', 'bare "Patron deity" = any deity');
  assertEq(FP.check([any], st('Pelor')).atoms[0].status, 'satisfied', 'any deity satisfies');
});

test('FeatPrereqs.resolveFeat: one printing, by the sheet\'s recency rule', (db) => {
  // Report rmvtr04s9-76bx: the row badge ran `LIMIT 1` with no ORDER BY and
  // got ELH's 3.0 Greater Spell Focus ("Spell Focus in the school
  // selected"), so the badge read "?" while the ⓘ showed the PHB's.
  const FP = loadFeatPrereqs({ DB: {
    isLoaded: () => true,
    queryOne: (sql, params) => execOne(db, sql, params),
  } });
  const r = FP.resolveFeat('Greater Spell Focus (Necromancy)');
  assert(r, 'resolves');
  assertEq(r.prereq, 'Spell Focus', 'the PHB 3.5 printing');
  assertEq(r.spec, 'necromancy', 'the row\'s choice comes back with it');
  assertEq(FP.resolveFeat('Not A Real Feat (x)'), null, 'unknown stays null');
});

test('DB: every spell SLOT row lives in row-level spells_per_day (Wu Jen / Warmage)', (db) => {
  // Report rmtlm2ehk-js0. Complete Arcane's walk put Warmage's and Wu Jen's
  // per-day slots under `columns.spells`; the sheet reads `spells_per_day`,
  // so neither class ever opened a spellcasting panel. Coerced in the DB
  // (normalize_schema._coerce_spells_slot_rows); this guards that no class
  // ships a slot LIST under `spells` again. A STRING there is the PrC
  // advancement cell, a different concept, and is allowed.
  const rows = execAll(db, "SELECT name, source, data FROM entry WHERE type IN ('class','prc')");
  const bad = [];
  for (const r of rows) {
    let ct = [];
    try { ct = JSON.parse(r.data).class_table || []; } catch (e) { continue; }
    for (const row of (Array.isArray(ct) ? ct : [])) {
      if (!row || typeof row !== 'object') continue;
      const cols = row.columns && typeof row.columns === 'object' ? row.columns : {};
      if (Array.isArray(row.spells) || Array.isArray(cols.spells)) {
        bad.push(`${r.name} (${r.source}) L${row.level}`);
        break;
      }
    }
  }
  assert(!bad.length, `slot rows under "spells":\n  ${bad.join('\n  ')}`);
  for (const name of ['Wu Jen', 'Warmage']) {
    const r = execOne(db, "SELECT data FROM entry WHERE type='class' AND name = ?", [name]);
    const ct = JSON.parse(r.data).class_table;
    assert(Array.isArray(ct[0].spells_per_day), `${name} L1 has a spells_per_day list`);
  }
});

test('FeatPrereqs: every DB "selected/chosen" prereq parses without inventing a feat', (db) => {
  // DB-wide guard for the phrasing family above: no atom may carry the
  // words "selected"/"chosen" inside a FEAT NAME — that is the parser
  // mistaking a placeholder for a name.
  const FP = loadFeatPrereqs();
  const rows = execAll(db,
    "SELECT name, json_extract(data,'$.prerequisites') AS p FROM entry " +
    "WHERE type='feat' AND (json_extract(data,'$.prerequisites') LIKE '%selected%' " +
    "OR json_extract(data,'$.prerequisites') LIKE '%chosen%')");
  assertNotEmpty(rows, 'the family exists');
  // Known residuals, each a different thing and each an honest "?" today:
  const KNOWN = new Set([
    'Insidious Terror: Chosen',          // a real prereq NAME (Eberron), not a placeholder
    'Quori Dread: Chosen',               // same
    'Efficient Item Creation: Item creation feat to be selected',  // "any item creation feat"
    'Weapon Supremacy: Weapon Mastery with damage type of selected weapon',  // a damage TYPE, not the weapon
    'Chosen Weapon Specialization: Weapon Focus with deity’s chosen weapon', // the DEITY's weapon
  ]);
  const bad = [];
  const walk = (atoms, feat) => {
    for (const a of atoms) {
      if (a.kind === 'anyOf') { walk(a.options, feat); continue; }
      if (a.kind === 'feat' && /\b(selected|chosen)\b/i.test(a.name) &&
          !/specialist wizard/i.test(a.name) && !KNOWN.has(`${feat}: ${a.name}`)) {
        bad.push(`${feat}: ${a.name}`);
      }
    }
  };
  for (const r of rows) walk(FP.parse(r.p), r.name);
  assert(!bad.length, `placeholders parsed as feat names:\n  ${bad.join('\n  ')}`);
});

test('FeatPrereqs: spelled-out ability names normalize to the 3-letter key', () => {
  const FP = loadFeatPrereqs();
  const want = { Strength: 'STR', Dexterity: 'DEX', Constitution: 'CON',
                 Intelligence: 'INT', Wisdom: 'WIS', Charisma: 'CHA' };
  for (const [long, short] of Object.entries(want)) {
    const atoms = FP.parse(`${long} 13`);
    assert(atoms.length === 1 && atoms[0].kind === 'ability',
      `"${long} 13" should be an ability atom, got ${atoms.map(a => a.kind)}`);
    assert(atoms[0].ability === short,
      `"${long}" should normalize to ${short}, got ${atoms[0].ability}`);
  }
  // The abbreviation must keep working (alternation is left-biased, so the
  // long forms are listed first — "Str" must not strand "ength 13").
  assert(FP.parse('Str 13')[0].ability === 'STR', 'Str 13 still parses');
});

test('FeatPrereqs: "spellcaster level N" routes to casterLevel', () => {
  const FP = loadFeatPrereqs();
  const cases = [
    ['Caster level 5th',            'any'],
    ['Spellcaster level 11th+',     'any'],
    ['arcane spellcaster level 7th','arcane'],
    ['divine spellcaster level 3+', 'divine'],
    ['manifester level 3rd',        'any'],
  ];
  for (const [text, flavor] of cases) {
    const atoms = FP.parse(text);
    assert(atoms.length === 1 && atoms[0].kind === 'casterLevel',
      `"${text}" should be casterLevel, got ${atoms.map(a => a.kind)}`);
    assert(atoms[0].flavor === flavor,
      `"${text}" flavor should be ${flavor}, got ${atoms[0].flavor}`);
  }
});

test('FeatPrereqs: cast/manifest-spells phrasing variants all parse', () => {
  const FP = loadFeatPrereqs();
  const cases = [
    ['ability to cast 3rd-level arcane spells',              3, 'arcane'],
    ['ability to spontaneously cast 2nd-level arcane spells',2, 'arcane'],
    ['able to cast 9th-level divine spells',                 9, 'divine'],
    ['Able to cast 1st-level spells',                        1, 'any'],
    ['ability to cast 9th-level arcane or divine spells',    9, 'arcane'],
    ['ability to cast 2nd-level or higher arcane spells',    2, 'arcane'],
    ['ability to manifest 9th-level powers',                 9, 'psionic'],
    ['ability to manifest at least one 9th-level power',     9, 'psionic'],
    ['ability to manifest 2nd-level psionic powers',         2, 'psionic'],
  ];
  for (const [text, level, flavor] of cases) {
    const atoms = FP.parse(text);
    assert(atoms.length === 1 && atoms[0].kind === 'castSpells',
      `"${text}" should be castSpells, got ${atoms.map(a => a.kind)}`);
    assert(atoms[0].level === level && atoms[0].flavor === flavor,
      `"${text}" → L${atoms[0].level} ${atoms[0].flavor}, want L${level} ${flavor}`);
  }
});

test('FeatPrereqs: "A or B" alternation becomes an anyOf atom', () => {
  const FP = loadFeatPrereqs();
  const atoms = FP.parse('Spell Focus (evocation) or evoker level 1st');
  assert(atoms.length === 1 && atoms[0].kind === 'anyOf',
    `should be one anyOf atom, got ${atoms.map(a => a.kind)}`);
  assert(atoms[0].options.map(o => o.kind).join('|') === 'feat|classLevel',
    `branches should be feat|classLevel, got ` +
    atoms[0].options.map(o => o.kind).join('|'));
  // Satisfied if EITHER branch is.
  const st = { characterLevel: 1, classes: [{ name: 'Evoker', level: 1 }],
               abilities: {}, featNames: new Set(), skillRanks: new Map(),
               bab: 0, alignment: '',
               casterLevels: { arcane: 0, divine: 0, psionic: 0, any: 0 } };
  assert(FP.check(atoms, st).atoms[0].status === 'satisfied',
    'evoker 1 should satisfy the alternation via the classLevel branch');
});

test('FeatPrereqs: alternation never splits inside a parenthetical', () => {
  const FP = loadFeatPrereqs();
  // "Weapon Focus (warhammer or light hammer)" is ONE feat with a choice
  // inside it. A naive split yields the mangled pair
  // ["Weapon Focus (warhammer", "light hammer)"] — data destruction.
  const atoms = FP.parse('Weapon Focus (warhammer or light hammer)');
  assert(atoms.length === 1, `should stay one atom, got ${atoms.length}`);
  assert(atoms[0].kind === 'feat', `should be a feat atom, got ${atoms[0].kind}`);
  assert(atoms[0].raw === 'Weapon Focus (warhammer or light hammer)',
    `raw text must survive intact, got "${atoms[0].raw}"`);
});

test('FeatPrereqs: alternation is declined when a branch does not parse', () => {
  const FP = loadFeatPrereqs();
  // These "or"s are inside one requirement, not between two. Splitting
  // just doubles the "?" chips (or invents a feat name).
  for (const text of ['sneak attack +2d6 or sudden strike +2d6',
                      'size Large or larger',
                      'lay on hands or wholeness of body class feature']) {
    const atoms = FP.parse(text);
    assert(atoms.length === 1 && atoms[0].kind !== 'anyOf',
      `"${text}" should NOT split, got ${atoms.map(a => a.kind).join(',')}`);
  }
});

test('FeatPrereqs: a leading "or " is stripped from a comma-split fragment', () => {
  const FP = loadFeatPrereqs();
  // "Crusader, Swordsage, or Warblade level 1+" splits on commas, leaving
  // a third fragment that parsed as a class literally named "or Warblade".
  const atoms = FP.parse('Crusader, Swordsage, or Warblade level 1+');
  const cl = atoms.find(a => a.kind === 'classLevel');
  assert(cl, `expected a classLevel atom, got ${atoms.map(a => a.kind).join(',')}`);
  assert(cl.className === 'Warblade',
    `className should be "Warblade", got "${cl.className}"`);
});

test('FeatPrereqs: an unknown class name degrades to "?" not a wrong "✗"', () => {
  // The generic "<Name> level N" pattern also swallows "Fly speed 90",
  // "Leadership score 25", "essentia pool 2", "Meldshaper level 9th".
  // Reporting ✗ "no levels in Fly speed" is confidently wrong.
  const fakeDB = {
    isLoaded: () => true,
    query: () => [{ n: 'fighter' }, { n: 'wizard' }],
    queryOne: () => null,
  };
  const FP = loadFeatPrereqs({ DB: fakeDB });
  const st = { characterLevel: 5, classes: [], abilities: {},
               featNames: new Set(), skillRanks: new Map(), bab: 0,
               alignment: '',
               casterLevels: { arcane: 0, divine: 0, psionic: 0, any: 0 } };
  const bogus = FP.check(FP.parse('Fly speed 90'), st).atoms[0];
  assert(bogus.status === 'unknown',
    `unknown "class" should be unknown, got ${bogus.status}`);
  // A REAL class the character lacks must still report unmet.
  const real = FP.check(FP.parse('Fighter level 6th'), st).atoms[0];
  assert(real.status === 'unmet',
    `a real class with no levels should stay unmet, got ${real.status}`);
});

test('FeatPrereqs: snapshotAtLevel falls back to live snapshot when history is empty', () => {
  // Phase B contract: if no history is supplied (or it's empty),
  // snapshotAtLevel returns the present-tense snapshot — so existing
  // callers without history still work in legacy / unreconstructed
  // characters.
  const FP = loadFeatPrereqs();
  const s = FP.snapshotAtLevel(5, { history: [] });
  // Live snapshot uses our stub document → everything defaults to 0/empty.
  assert(s && typeof s === 'object', 'snapshotAtLevel returned an object');
  assert(s.abilities && typeof s.abilities === 'object',
    'has abilities map');
  assert(s.classes && Array.isArray(s.classes), 'has classes array');
  assert(s.featNames instanceof Set, 'has featNames Set');
  assert(s.skillRanks instanceof Map, 'has skillRanks Map');
  // No DOM = no caster panels = no caster levels.
  assert(s.casterLevels.any === 0, 'casterLevels.any is 0 (no DOM)');
});

test('FeatPrereqs: snapshotAtLevel cumulates classes through the target level (inclusive)', () => {
  const FP = loadFeatPrereqs();
  const history = [
    { level: 1, class_taken: 'Fighter', feats_taken: [], skills_purchased: {} },
    { level: 2, class_taken: 'Fighter', feats_taken: [], skills_purchased: {} },
    { level: 3, class_taken: 'Wizard',  feats_taken: [], skills_purchased: {} },
    { level: 4, class_taken: 'Wizard',  feats_taken: [], skills_purchased: {} },
  ];
  // At L3 the character has Fighter 2 + Wizard 1 — the Wizard taken
  // AT this level COUNTS, because class is locked in before feats.
  const s3 = FP.snapshotAtLevel(3, { history, currentAbilities: {
    STR:10,DEX:10,CON:10,INT:10,WIS:10,CHA:10 } });
  const fighter3 = s3.classes.find(c => c.name === 'Fighter');
  const wizard3  = s3.classes.find(c => c.name === 'Wizard');
  assert(fighter3 && fighter3.level === 2, `Fighter L2 expected, got ${fighter3 && fighter3.level}`);
  assert(wizard3 && wizard3.level === 1,   `Wizard L1 expected, got ${wizard3 && wizard3.level}`);
});

// The order of a new level is the PHB's (players_handbook_premium_edition.txt
// L6997-7076, pp.58-59): 4 ability score, 6 skill points, 7 feats. And p.87
// (L10704-10712): "A character can gain a feat at the same level at which he
// or she gains the prerequisite" — Krusk buys his first Ride rank and takes
// Mounted Combat at 3rd level. Until 2026-11-21 these tests pinned the
// opposite (feats before the level's boost and ranks, the level's own feats
// invisible), which is how Spell Focus + Greater Spell Focus on one level drew
// an error (report rmwq08z66-glzd).
test('FeatPrereqs: snapshotAtLevel counts the level\'s other feats, never the one checked', () => {
  const FP = loadFeatPrereqs();
  const history = [
    { level: 1, class_taken: 'Fighter', feats_taken: ['Power Attack'],
      skills_purchased: {} },
    { level: 3, class_taken: 'Fighter', feats_taken: ['Cleave', 'Improved Bull Rush'],
      skills_purchased: {} },
    { level: 6, class_taken: 'Fighter', feats_taken: ['Great Cleave'],
      skills_purchased: {} },
  ];
  const abil = { STR:14,DEX:10,CON:10,INT:10,WIS:10,CHA:10 };
  const s3 = FP.snapshotAtLevel(3, { history, currentAbilities: abil,
    excludeFeat: 'Improved Bull Rush' });
  assert(s3.featNames.has('power attack'), 'L1 Power Attack is visible at L3');
  assert(s3.featNames.has('cleave'),
    'L3 Cleave is visible to the other L3 feat (PHB p.87: same level counts)');
  assert(!s3.featNames.has('improved bull rush'),
    'the feat under check never satisfies itself');
  assert(!s3.featNames.has('great cleave'), 'L6 Great Cleave is not visible at L3');
  // Only ONE copy is excluded: a feat taken twice at a level (a specialised
  // feat with two choices) still sees its other copy.
  const twice = [{ level: 1, class_taken: 'Wizard', skills_purchased: {},
    feats_taken: ['Spell Focus (Evocation)', 'Spell Focus (Evocation)'] }];
  const st = FP.snapshotAtLevel(1, { history: twice, currentAbilities: abil,
    excludeFeat: 'Spell Focus (Evocation)' });
  assert(st.featNames.has('spell focus'), 'the second copy still counts');
});

test('FeatPrereqs: snapshotAtLevel counts skill ranks bought at the level itself', () => {
  const FP = loadFeatPrereqs();
  const history = [
    { level: 1, class_taken: 'Rogue', feats_taken: [],
      skills_purchased: { Tumble: 4, Hide: 4 } },
    { level: 2, class_taken: 'Rogue', feats_taken: [],
      skills_purchased: { Tumble: 1, Hide: 1 } },
    { level: 3, class_taken: 'Rogue', feats_taken: ['Combat Reflexes'],
      skills_purchased: { Tumble: 1 } },
    { level: 4, class_taken: 'Rogue', feats_taken: [],
      skills_purchased: { Tumble: 1 } },
  ];
  const s3 = FP.snapshotAtLevel(3, { history, currentAbilities: {
    STR:10,DEX:14,CON:10,INT:10,WIS:10,CHA:10 } });
  // L1+L2+L3: skill points (step 6) come before feats (step 7).
  assert(s3.skillRanks.get('tumble') === 6,
    `Tumble should be 6 (4+1+1), got ${s3.skillRanks.get('tumble')}`);
  assert(s3.skillRanks.get('hide') === 5,
    `Hide should be 5, got ${s3.skillRanks.get('hide')}`);
});

test('FeatPrereqs: snapshotAtLevel subtracts only the boosts from LATER levels', () => {
  const FP = loadFeatPrereqs();
  // Build: STR boost at L4 + L8. Current totals reflect both.
  const history = [
    { level: 1, class_taken: 'Fighter', feats_taken: [], skills_purchased: {} },
    { level: 4, class_taken: 'Fighter', feats_taken: [], skills_purchased: {},
      ability_boost: 'STR' },
    { level: 8, class_taken: 'Fighter', feats_taken: [], skills_purchased: {},
      ability_boost: 'STR' },
  ];
  const current = { STR: 16, DEX: 10, CON: 12, INT: 10, WIS: 10, CHA: 10 };
  const at = (lvl) => FP.snapshotAtLevel(lvl, { history, currentAbilities: current }).abilities.STR;
  assert(at(3) === 14, `STR at L3 (both boosts later): expected 14, got ${at(3)}`);
  // The L4 boost is step 4 of 4th level, before its feats (step 7).
  assert(at(4) === 15, `STR at L4 (its own boost in): expected 15, got ${at(4)}`);
  assert(at(5) === 15, `STR at L5: expected 15, got ${at(5)}`);
  assert(at(8) === 16, `STR at L8 (its own boost in): expected 16, got ${at(8)}`);
});

test('FeatPrereqs: snapshotAtLevel derives BAB from cumulative class levels', () => {
  // Without DB, getClassMetadata returns nulls and BAB comes out as 0.
  // With DB stubbed, we can drive the formula directly.
  const fakeDB = {
    isLoaded: () => true,
    queryOne: (sql, params) => {
      // The query asks for $.bab_progression and $.spellcasting.class_type.
      const name = params[0];
      const META = {
        'Fighter': { bab: 'good',    flavor: null },
        'Wizard':  { bab: 'poor',    flavor: 'arcane' },
        'Cleric':  { bab: 'average', flavor: 'divine' },
      };
      const m = META[name];
      if (!m) return null;
      return { bab: m.bab, flavor: m.flavor };
    },
  };
  const FP = loadFeatPrereqs({ DB: fakeDB });
  const history = [
    { level: 1, class_taken: 'Fighter', feats_taken: [], skills_purchased: {} },
    { level: 2, class_taken: 'Fighter', feats_taken: [], skills_purchased: {} },
    { level: 3, class_taken: 'Fighter', feats_taken: [], skills_purchased: {} },
    { level: 4, class_taken: 'Wizard',  feats_taken: [], skills_purchased: {} },
  ];
  // At L4 cumulative is Fighter 3 / Wizard 1 → BAB = 3 (full) + 0 (poor L1) = 3.
  const s4 = FP.snapshotAtLevel(4, { history, currentAbilities: {
    STR:10,DEX:10,CON:10,INT:10,WIS:10,CHA:10 } });
  assert(s4.bab === 3, `BAB at L4 expected 3, got ${s4.bab}`);
  assert(s4.casterLevels.arcane === 1,
    `arcane CL at L4 expected 1, got ${s4.casterLevels.arcane}`);
  assert(s4.casterLevels.any === 1,
    `any-flavor CL at L4 expected 1, got ${s4.casterLevels.any}`);
});

test('FeatPrereqs: evaluateAtLevel flags an unmet feat-order violation', () => {
  // End-to-end: parse + history-aware snapshot + check. Models the
  // classic "took Cleave at L1, but Power Attack wasn't taken until
  // L3" mistake.
  const FP = loadFeatPrereqs();
  const history = [
    { level: 1, class_taken: 'Fighter', feats_taken: ['Cleave', 'Weapon Focus'],
      skills_purchased: {} },
    { level: 3, class_taken: 'Fighter', feats_taken: ['Power Attack'],
      skills_purchased: {} },
  ];
  const result = FP.evaluateAtLevel('Power Attack', 1,
    { history, currentAbilities: {
      STR:13,DEX:10,CON:10,INT:10,WIS:10,CHA:10 } });
  const featAtom = result.atoms.find(a => a.kind === 'feat');
  assert(featAtom, 'parse extracted a feat atom');
  assert(featAtom.status === 'unmet',
    `expected feat prereq unmet at L1, got ${featAtom.status}`);
});

test('FeatPrereqs: evaluateAtLevel uses a level\'s own boost, and flags one taken before it', () => {
  // Current STR 15 = 14 + the L4 boost. A fighter's 4th-level bonus feat
  // may use that boost (step 4 before step 7); a 3rd-level feat may not.
  const FP = loadFeatPrereqs();
  const history = [
    { level: 1, class_taken: 'Fighter', feats_taken: ['Power Attack'], skills_purchased: {} },
    { level: 3, class_taken: 'Fighter', feats_taken: ['Improved Sunder'], skills_purchased: {} },
    { level: 4, class_taken: 'Fighter', feats_taken: ['Improved Sunder'],
      skills_purchased: {}, ability_boost: 'STR' },
  ];
  const abil = { STR:15,DEX:10,CON:10,INT:10,WIS:10,CHA:10 };
  const atL = (lvl) => FP.evaluateAtLevel('Str 15, Power Attack', lvl,
    { history, currentAbilities: abil, excludeFeat: 'Improved Sunder' });
  const str4 = atL(4).atoms.find(a => a.kind === 'ability');
  assert(str4 && str4.status === 'satisfied',
    `STR 15 is met at L4 (its own boost counts), got ${str4 && str4.status}`);
  const str3 = atL(3).atoms.find(a => a.kind === 'ability');
  assert(str3 && str3.status === 'unmet',
    `STR 15 is NOT met at L3 (the boost comes a level later), got ${str3 && str3.status}`);
  const pa = atL(4).atoms.find(a => a.kind === 'feat');
  assert(pa && pa.status === 'satisfied', `Power Attack (L1) is met at L4, got ${pa && pa.status}`);
});

test('FeatPrereqs: Spell Focus and Greater Spell Focus on the SAME level pass (rmwq08z66-glzd)', () => {
  // The report's own case, with the timeline naming the school, which is
  // what made the old name-compare miss it and raise an ERROR.
  const FP = loadFeatPrereqs();
  const abil = { STR:10,DEX:10,CON:10,INT:16,WIS:10,CHA:10 };
  const same = [{ level: 1, class_taken: 'Wizard', skills_purchased: {},
    feats_taken: ['Spell Focus (Evocation)', 'Greater Spell Focus (Evocation)'] }];
  const ok = FP.evaluateAtLevel('Spell Focus', 1,
    { history: same, currentAbilities: abil, excludeFeat: 'Greater Spell Focus (Evocation)' });
  assert(ok.atoms.find(a => a.kind === 'feat').status === 'satisfied',
    'same-level Spell Focus satisfies Greater Spell Focus');
  // Negative control: Spell Focus a level LATER still fails.
  const late = [
    { level: 1, class_taken: 'Wizard', skills_purchased: {},
      feats_taken: ['Greater Spell Focus (Evocation)'] },
    { level: 3, class_taken: 'Wizard', skills_purchased: {},
      feats_taken: ['Spell Focus (Evocation)'] },
  ];
  const bad = FP.evaluateAtLevel('Spell Focus', 1,
    { history: late, currentAbilities: abil, excludeFeat: 'Greater Spell Focus (Evocation)' });
  assert(bad.atoms.find(a => a.kind === 'feat').status === 'unmet',
    'Spell Focus taken at 3rd does not satisfy a 1st-level Greater Spell Focus');
  // And the feat never satisfies itself: Weapon Specialization with no
  // Weapon Focus anywhere is unmet even though "Weapon …" is on the level.
  const self = [{ level: 4, class_taken: 'Fighter', skills_purchased: {},
    feats_taken: ['Weapon Focus (longsword)'] }];
  const own = FP.evaluateAtLevel('Weapon Focus', 4,
    { history: self, currentAbilities: abil, excludeFeat: 'Weapon Focus (longsword)' });
  assert(own.atoms.find(a => a.kind === 'feat').status === 'unmet',
    'a feat is not its own prerequisite');
});

test('audit.js: checkFeatPrereqOrder uses FeatPrereqs.evaluateAtLevel + emits all-atom violations', () => {
  // Structural guard. The new audit code path must:
  //   (a) Call FeatPrereqs.evaluateAtLevel (not the legacy iteration).
  //   (b) Emit issues for non-feat atom kinds — ability, bab, skill,
  //       classLevel, casterLevel, castSpells, alignment.
  //   (c) Hand the snapshot the feat under check, so the level's OTHER
  //       feats count for it and it never counts for itself (PHB p.87;
  //       report rmwq08z66-glzd). The old 'info' downgrade for same-level
  //       prereqs is gone: the snapshot settles them.
  const src = readSource('audit.js');
  // The old path was `if (taken_at[need] > e.level)` — pure feat-only.
  // The new path delegates to FeatPrereqs.evaluateAtLevel.
  assert(/FeatPrereqs\.evaluateAtLevel/.test(src),
    'audit.js: checkFeatPrereqOrder does not call ' +
    'FeatPrereqs.evaluateAtLevel — Phase B (history-aware checking) ' +
    'is not wired.');
  // We should look at every atom kind, not just feat.
  const KINDS = ['ability', 'bab', 'skill', 'classLevel',
                 'casterLevel', 'castSpells', 'alignment'];
  for (const k of KINDS) {
    assert(new RegExp(`['"]${k}['"]`).test(src),
      `audit.js: no mention of atom kind '${k}' — non-feat prereq ` +
      `violations won't surface in the audit panel.`);
  }
  assert(/excludeFeat:\s*featName/.test(src),
    'audit.js: evaluateAtLevel is not told which feat it is checking — ' +
    'the level\'s own feats would either not count or count for themselves.');
  assert(!/prereq-same-level/.test(src),
    'audit.js: the same-level downgrade is back; the snapshot already counts ' +
    'a level\'s own feats, so it can only report a legal build.');
});

// ---- tests: window.X guard pattern ---------------------------------------
//
// Top-level `const Foo = (function(){...})()` creates a script-scope
// binding, NOT a property of `window`. Cross-module guards that use
// `if (window.Foo)` silently early-return because Foo is undefined on
// window — same bug fixed three separate times in feats.js,
// feat-picker.js, and companion.js. The audit walks every JS file and
// flags any `window.X` reference where X is a known top-level module
// that doesn't explicitly assign to window.
test('audit: no window.X guards on top-level const modules', () => {
  // Modules confirmed to assign to window (these are safe to reference
  // as window.X). Add any new explicit-window-assignment modules here.
  const ON_WINDOW = new Set([
    'DB', 'ClassPicker', 'ErrataBadge', 'Lookup', 'MetamagicCatalog',
    'MetamagicPreparer', 'ItemFamiliar',
    // Built-in / non-module references that should never trigger:
    'document', 'requestAnimationFrame', 'localStorage', 'location',
  ]);
  // Top-level `const` modules that are NOT on window — referencing
  // these via window.X is the bug we're guarding against.
  const TOP_LEVEL_CONSTS = [
    'DND35', 'Skills', 'Character', 'Equipment', 'Spells', 'Feats',
    'Companion', 'ClassFeatures', 'Conditions', 'Audit', 'FeatPrereqs',
    'Shadowcaster',
  ];
  const rx = new RegExp(`\\bwindow\\.(${TOP_LEVEL_CONSTS.join('|')})\\b`, 'g');
  const offenders = [];
  for (const file of fs.readdirSync(ROOT)) {
    if (!file.endsWith('.js')) continue;
    if (file.startsWith('.')) continue;
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    let m;
    while ((m = rx.exec(src)) !== null) {
      // Skip explicit `window.X = ...` assignments (we already vetted
      // the assignment list above).
      const lineStart = src.lastIndexOf('\n', m.index) + 1;
      const lineEnd = src.indexOf('\n', m.index);
      const line = src.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
      if (/window\.\w+\s*=\s*[^=]/.test(line)) continue;
      offenders.push(`${file}: ${line.trim()}`);
    }
  }
  assert(offenders.length === 0,
    `${offenders.length} window.<topLevelConst> reference(s) found ` +
    `(these always evaluate to undefined and silently fail):\n  ` +
    offenders.join('\n  ') + '\n' +
    `Replace with \`typeof X !== 'undefined'\` guard or move the ` +
    `module to explicit window assignment (and add to ON_WINDOW set).`);
});

test('save: Feats.collectData scopes .feat-entry to its container', () => {
  const src = readSource('feats.js');
  const body = extractFunctionBody(src, 'collectData');
  assert(body, "Couldn't extract Feats.collectData body");
  // Disallow the unscoped global pattern.
  assert(!/\$\$\(\s*['"]\.feat-entry['"]\s*\)/.test(body),
    "Feats.collectData uses a global `$$('.feat-entry')` selector. " +
    "That accidentally matches the companion tab's `.feat-entry` " +
    "styling <div>s and pollutes the saved `feats` array with nulls. " +
    "Scope to #feats-container instead.");
  // Disallow the same for special abilities.
  assert(!/\$\$\(\s*['"]\.special-ability-entry['"]\s*\)/.test(body),
    "Feats.collectData uses a global `$$('.special-ability-entry')` " +
    "selector. Scope to #special-abilities-container.");
  // Require evidence of scoping — either a container query or the
  // querySelector('#feats-container') pattern.
  assert(
    /#feats-container/.test(body) || /featsRoot/.test(body),
    "Feats.collectData should reference #feats-container to scope its " +
    "`.feat-entry` query."
  );
});

test('save: Character ability-to-AC list is scoped, RAW-typed, and migrates legacy keys', () => {
  const src = readSource('character.js');

  // --- collectData: new array key, scoped to its container -------------
  const collect = extractFunctionBody(src, 'collectData');
  assert(collect, "Couldn't extract Character.collectData body");
  assert(/ability-ac-bonuses/.test(collect),
    "Character.collectData must persist ability-to-AC rows under the " +
    "'ability-ac-bonuses' array key.");
  assert(/#ability-ac-list\s+\.ability-ac-row/.test(collect),
    "Character.collectData must scope its ability-ac row query to " +
    "#ability-ac-list (an unscoped global `.ability-ac-row` is brittle).");

  // --- loadData: forward-migrate the pre-2026-06-20 fixed toggle keys ---
  // Old saves stored con/int/wis/cha-to-ac booleans + -to-ac-type strings
  // (e.g. bean_uisce's cha-to-ac:true / Deflection). Dropping the
  // migration would silently wipe an in-play character's bonus.
  const load = extractFunctionBody(src, 'loadData');
  assert(load, "Couldn't extract Character.loadData body");
  assert(/ability-ac-bonuses/.test(load) && /-to-ac-type/.test(load) &&
         /-to-ac\b/.test(load),
    "Character.loadData must migrate the legacy con/int/wis/cha-to-ac " +
    "toggle keys into the dynamic ability-ac list.");

  // --- recalc: reads the list, gives Natural Armor RAW touch semantics -
  // (recalc has a `bonuses = {}` default param, which defeats the brace-
  // matched body extractor, so these patterns are asserted against the
  // full source — they're unique to the recalc area regardless.)
  assert(/#ability-ac-list\s+\.ability-ac-row/.test(src),
    "Character.recalc must read ability-to-AC bonuses from the dynamic " +
    "#ability-ac-list rows (not the removed con/int/wis/cha-to-ac checkboxes).");
  assert(/touch:\s*!isNatural/.test(src),
    "Character.recalc must treat 'Natural Armor' ability-to-AC bonuses as " +
    "touch:false (natural armor never applies against touch attacks).");
  // The removed per-ability checkbox read must be gone.
  assert(!/-to-ac['"`]\s*\)\s*\?\.checked/.test(src),
    "Character.recalc still reads the removed `#<ab>-to-ac` checkboxes.");
  // Natural-armor ability bonuses set to STACK must route through the
  // additive accumulators (an "increase to natural armor"), not just the
  // highest-applies bucket. Guards the stack toggle's whole point.
  assert(/STACKING_TYPES\.includes\(item\.type\)\s*\|\|\s*item\.stacks/.test(src),
    "Character.recalc must sum `item.stacks` natural-armor bonuses (the " +
    "stack toggle) alongside the always-stacking dodge/circumstance/untyped types.");
  assert(/stacks\s*=\s*isNatural\s*&&/.test(src),
    "Character.recalc must only let Natural Armor rows stack (stacks flag " +
    "gated on isNatural).");
});

test('save: Spells invocation collector saves invoList rows + migrates legacy', () => {
  const src = readSource('spells.js');
  const collect = extractFunctionBody(src, 'collectData');
  assert(collect, "Couldn't extract Spells.collectData body");
  // Known invocations are structured rows now (mirroring Spells Known):
  // the collector must read .invo-known-list rows into invoList-<grade>
  // arrays + persist invoClass. A stale .invo-text textarea collector
  // would silently drop every known invocation (the textareas are gone).
  assert(/invoList-/.test(collect) && /invo-known-list/.test(collect),
    "Spells.collectData must save invocation rows as invoList-<grade> arrays.");
  assert(!/invo-text/.test(collect),
    "Spells.collectData still references the removed .invo-text textareas.");
  assert(/invoClass/.test(collect),
    "Spells.collectData must persist invoClass (per-class picker filter).");
  // Pre-Phase-3 saves: buildInvocationLists must migrate the legacy
  // invo-<grade> textarea string (split per line) when no invoList array.
  const build = extractFunctionBody(src, 'buildInvocationLists');
  assert(build && /invoList-/.test(build) && /split\(/.test(build),
    "buildInvocationLists must migrate the legacy invo-<grade> textarea string.");
});

test('save: companion.js still uses .feat-entry as a styling class', () => {
  // Sanity check that this collision still exists — the companion
  // module reuses the styling. If someone renames it the test above
  // becomes less interesting (and we can simplify); flag the rename.
  const src = readSource('companion.js');
  assert(
    /feat-entry/.test(src),
    "companion.js no longer references `feat-entry` — the Feats " +
    "collector scoping is no longer needed for the documented reason. " +
    "Update the comment in feats.js#collectData."
  );
});

test('save: Equipment gear readers scope to .gear-row (skip rules panels)', () => {
  // The Possessions ⓘ button inserts a collapsible item-rules panel as
  // a sibling <tr class="gear-rules-row"> that carries NO .gear-* inputs.
  // If the gear collector iterates an unscoped `#gear-body tr`, an open
  // panel row matches and `row.querySelector('.gear-name').value` throws
  // mid-save — crashing collectData and losing the character. The
  // collector must scope to `tr.gear-row`.
  const eq = readSource('equipment.js');
  const body = extractFunctionBody(eq, 'collectData');
  assert(body, "Couldn't extract Equipment.collectData body");
  assert(!/\$\$\(\s*['"]#gear-body tr['"]\s*\)/.test(body),
    "Equipment.collectData iterates an unscoped `$$('#gear-body tr')`. " +
    "An open item-rules panel row (tr.gear-rules-row) has no .gear-name " +
    "input, so `.gear-name.value` throws during save. Scope to " +
    "`#gear-body tr.gear-row`.");
  assert(/#gear-body tr\.gear-row/.test(body),
    "Equipment.collectData should iterate `#gear-body tr.gear-row` so " +
    "the collapsible rules-panel rows are skipped.");
  // The weight readers (equipment.js recalcWeight + character.js
  // encumbrance) use optional chaining so they're crash-safe, but are
  // also scoped to .gear-row for clarity + future-proofing.
  assert(/#gear-body tr\.gear-row/.test(eq),
    "equipment.js recalcWeight should scope its gear-weight scan to " +
    "`#gear-body tr.gear-row`.");
  // character.js no longer scans gear at all (2026-08-22): encumbrance reads
  // Equipment.carriedWeight(), so the scoping requirement applies to the one
  // scan that remains. Asserted as an ABSENCE here, and as a positive in
  // 'rebuild-killer: the load category and the displayed total are ONE calc'.
  const ch = readSource('character.js');
  assert(!/\$\$\(\s*['"]#gear-body tr['"]\s*\)/.test(ch),
    "character.js must not iterate gear rows — an unscoped scan would " +
    "match the rules-panel rows, and it should not be scanning at all.");
});

test('feats: Special Abilities ⓘ resolves creature abilities (renderCreatureAbilityRules)', () => {
  // The Special Abilities ⓘ dispatcher must include the creature
  // resolver. The creature-race-picker writes the creature's name into
  // #char-race (its canonical Race field, which persists), so both the
  // racial and creature resolvers key off #char-race. Racial runs FIRST
  // (real races are the common case); pure monsters aren't in the `race`
  // table, so racial returns null and the creature resolver takes over.
  const f = readSource('feats.js');
  assert(/function renderCreatureAbilityRules/.test(f),
    "feats.js must define renderCreatureAbilityRules.");
  const creatureBody = extractFunctionBody(f, 'renderCreatureAbilityRules');
  // Since round 6 it reads the race through currentRaceName(), the one reader
  // of #char-race the resolvers share.
  const raceReader = extractFunctionBody(f, 'currentRaceName') || '';
  assert(creatureBody && /currentRaceName\(\)/.test(creatureBody) &&
      /char-race/.test(raceReader) && !/char-creature-race/.test(creatureBody + raceReader),
    "renderCreatureAbilityRules must key off #char-race (not the transient " +
    "#char-creature-race input, which the picker clears after apply).");
  assert(/type IN \('creature', 'npc'\)/.test(creatureBody) &&
      /special_abilities/.test(creatureBody),
    "renderCreatureAbilityRules must query the creature's (and npc's) special_abilities.");
  const dispatch = extractFunctionBody(f, 'renderAbilityRules');
  assert(dispatch, "Couldn't extract renderAbilityRules body");
  const creatureAt = dispatch.indexOf('renderCreatureAbilityRules');
  const racialAt = dispatch.indexOf('renderRacialTraitRules');
  assert(creatureAt !== -1 && racialAt !== -1,
    "renderAbilityRules must call both the creature and racial resolvers.");
  assert(racialAt < creatureAt,
    "renderAbilityRules must try the racial resolver BEFORE the creature " +
    "resolver (real races are the common case; pure-monster names fall " +
    "through to the creature resolver).");
});

test('save: every UI module exposes collectData + loadData', () => {
  // DERIVED from app.js, not hand-listed. The previous version carried a
  // literal array of seven filenames and a comment promising to "catch the case
  // where a new module is added without persistence" — which it could not do,
  // because catching a NEW module required somebody to remember to add it to
  // the list. conditions.js, bloodline.js and defense-riders.js were all wired
  // into app.js and none of them were ever covered.
  //
  // Same failure shape as a schema field that is required and read by nothing:
  // the check exists, it passes, and it is not looking at the thing it names.
  // Deriving the list from app.js's own collectData/loadData bodies makes it
  // self-maintaining — wiring a module in is what puts it under the guard.
  const src = readSource('app.js');
  const collectBody = extractFunctionBody(src, 'collectData');
  const loadBody = extractFunctionBody(src, 'loadData');
  assert(collectBody && loadBody, "Couldn't extract app.js collectData/loadData");

  // PascalCase module global -> kebab-case filename (ClassFeatures ->
  // class-features.js). Holds for every module in the project.
  const fileFor = (name) =>
    name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase() + '.js';

  const wired = new Set();
  for (const body of [collectBody, loadBody]) {
    for (const m of body.matchAll(/\b([A-Z][A-Za-z0-9]+)\.(?:collect|load)[A-Za-z]*\s*\(/g)) {
      wired.add(m[1]);
    }
  }
  assertGE(wired.size, 10, `expected app.js to wire 10+ modules, found ${wired.size}`);

  const missing = [];
  for (const mod of wired) {
    const file = fileFor(mod);
    if (!fs.existsSync(path.join(ROOT, file))) {
      missing.push(`${mod}: no ${file} (naming convention broken?)`);
      continue;
    }
    const modSrc = readSource(file);
    if (!/function collectData\s*\(/.test(modSrc)) missing.push(`${file}: collectData`);
    if (!/function loadData\s*\(/.test(modSrc)) missing.push(`${file}: loadData`);
  }
  assert(missing.length === 0,
    `Missing persistence functions:\n  ${missing.join('\n  ')}`);
});

test('save: companion compType options have explicit value= attrs', () => {
  // Regression guard for the 2026-05-17 round-trip bug. Pre-fix,
  // the <option>s had no `value` attribute, so `.value` returned the
  // option's display text ("Animal Companion"), while the build
  // template compared against lowercase keys ("animal"). Saved
  // Familiars/Cohorts/Psicrystals reloaded silently as Animal
  // Companion. The fix: explicit `value="animal"` etc. on each
  // option. This test guards against accidental removal.
  const src = readSource('companion.js');
  for (const key of ['animal', 'familiar', 'cohort', 'psicrystal', 'other']) {
    assert(
      new RegExp(`<option value="${key}"`).test(src),
      `companion.js: <option value="${key}"...> is missing. Without ` +
      `explicit value attrs, saved companion types reload as the ` +
      `first option (silent data loss). See normalizeCompType for ` +
      `the migration path.`
    );
  }
  // Also guard that the migration helper exists — old saves with
  // display-text compType need normalization.
  assert(/function normalizeCompType\s*\(/.test(src),
    'companion.js: normalizeCompType migration helper is missing. ' +
    'Without it, old saves with display-text compType silently ' +
    'reload as Animal Companion.');
});

test('save: character attack calculator persists calc fields', () => {
  // Regression guard for the 2026-06-27 weapon attack-bonus calculator.
  // Each attack row's BAB+size+ability+other calculator stores three
  // fields (calcAbility / calcMisc / calcAuto). They must round-trip via
  // collectData, and the build template (addAttack) must read them back —
  // else a saved auto-filled attack reloads with the wrong ability or
  // silently loses its fill-bonus toggle (regressing to a free-text bonus).
  const src = readSource('character.js');
  for (const f of ['calcAbility', 'calcMisc', 'calcAuto']) {
    assert(new RegExp(`${f}:\\s*entry\\.querySelector`).test(src),
      `character.js: collectData does not persist attack ${f} ` +
      `(expected "${f}: entry.querySelector(...)").`);
  }
  assert(/data\.calcAbility/.test(src) && /data\.calcMisc/.test(src) &&
         /data\.calcAuto/.test(src),
    'character.js: addAttack template does not restore ' +
    'calcAbility/calcMisc/calcAuto from the saved blob — collected ' +
    'fields would be silently dropped on load.');
});

test('save: skills load by name with a frozen legacy-index fallback', () => {
  // 2026-07-01: DND35.skills was alphabetized + 9 supplemental skills added.
  // Saves historically key skills by ARRAY INDEX, so the load path switched
  // to NAME-based resolution with LEGACY_SKILL_ORDER as an index fallback for
  // pre-existing (nameless) saves. A regression here silently corrupts every
  // saved character's skill ranks.
  const sk = readSource('skills.js');
  const dat = readSource('data.js');

  // collectData must emit name (regular) + baseName (subtype) so NEW saves
  // are order-independent.
  assert(/entry\.name\s*=\s*getRowSkillName/.test(sk),
    'skills.js collectData no longer emits `name` on skill entries — new ' +
    'saves would fall back to brittle index resolution.');
  assert(/entry\.baseName\s*=\s*row\.dataset\.subtypeOf/.test(sk),
    'skills.js collectData no longer emits `baseName` on subtype entries — ' +
    'Craft/Perform/Profession subtypes would misgroup after a reorder.');

  // loadData must fall back to LEGACY_SKILL_ORDER[index] for old saves.
  assert(/LEGACY_SKILL_ORDER\[[^\]]*index[^\]]*\]/.test(sk),
    'skills.js loadData no longer falls back to LEGACY_SKILL_ORDER[index] — ' +
    'old index-only saves would not migrate onto the reordered array.');

  // LEGACY_SKILL_ORDER must stay FROZEN in the OLD index order (supplements
  // at the END), NOT re-sorted to match the now-alphabetical live array. If
  // someone regenerates it from DND35.skills, every legacy save corrupts.
  const legMatch = sk.match(/const\s+LEGACY_SKILL_ORDER\s*=\s*\[([\s\S]*?)\]/);
  assert(legMatch, 'skills.js: LEGACY_SKILL_ORDER constant not found.');
  const legNames = legMatch[1].match(/"([^"]+)"/g).map(s => s.slice(1, -1));
  assert(legNames.length === 54,
    `LEGACY_SKILL_ORDER has ${legNames.length} entries, expected 54 ` +
    '(45 original + 9 supplemental). Do not shrink or re-sort it.');
  const iUseRope = legNames.indexOf('Use Rope');
  const iAuto = legNames.indexOf('Autohypnosis');
  assert(iUseRope > -1 && iAuto > iUseRope,
    'LEGACY_SKILL_ORDER must stay in ORIGINAL index order (Use Rope before ' +
    'the appended Autohypnosis). It appears re-sorted to the alphabetical ' +
    'live order — this silently corrupts every legacy save. It is a frozen ' +
    'historical key, never the live order.');

  // Sanity: the live array IS alphabetical (Autohypnosis precedes Use Rope) —
  // i.e. genuinely distinct from the frozen legacy order.
  assert(dat.indexOf('name: "Autohypnosis"') < dat.indexOf('name: "Use Rope"'),
    'data.js DND35.skills is no longer alphabetical (Autohypnosis should ' +
    'precede Use Rope).');
});

test('skills: structured bonuses auto-create Craft/Perform/Profession subtypes', () => {
  // 2026-07-01: a race/feat/template bonus to a SPECIFIC Craft/Perform/
  // Profession subtype (Gnome "+2 Craft (alchemy)") only lands if a matching
  // subtype row exists. skills.js.recalc calls syncBonusSubtypes to create the
  // row on demand and reconcile it away when the source is gone; class-picker
  // ticks a matching specific subtype as a class skill. Guard both hooks.
  const sk = readSource('skills.js');
  assert(/function syncBonusSubtypes\s*\(/.test(sk),
    'skills.js: syncBonusSubtypes helper missing — specific Craft/Perform/' +
    'Profession bonuses would have no row to land on.');
  assert(/function ensureBonusSubtypeRow\s*\(/.test(sk),
    'skills.js: ensureBonusSubtypeRow helper missing.');
  assert(/syncBonusSubtypes\(directBonusKeys\)/.test(sk),
    'skills.js: recalc no longer calls syncBonusSubtypes(directBonusKeys) — ' +
    'auto subtype rows would never be created/reconciled.');
  assert(/data-auto-bonus-subtype|autoBonusSubtype/.test(sk),
    'skills.js: auto-created subtype rows are no longer tagged, so reconcile ' +
    'cannot distinguish them from user rows (would delete user data or leak).');

  const cp = readSource('class-picker.js');
  assert(/\^\(Craft\|Perform\|Profession\)\\s\*\\\(/.test(cp),
    'class-picker.js: findSkillCheckboxesForSpec lost its specific ' +
    'Craft/Perform/Profession subtype branch — a class granting ' +
    '"Craft (alchemy)" would not tick the matching subtype row.');
});

test('traits: DB carries structured bonuses + the sheet consumes them', (db) => {
  // 2026-07-01: UA traits/flaws gained hand-verified structured `bonuses`
  // (skill/save/ac/initiative) in the DB; trait-picker.js applies them via the
  // shared categorizers, wired into skills/app/character. Guard all layers.
  // (a) DB: trait/flaw rows carry bonuses.
  const r = execOne(db,
    "SELECT COUNT(*) AS n FROM entry WHERE type IN ('trait','flaw') "
    + "AND json_extract(data,'$.bonuses') IS NOT NULL");
  assert(r.n >= 30, `expected >=30 trait/flaw entries with structured bonuses, got ${r.n}`);
  // (b) picker exposes the four aggregator feeds.
  const tp = readSource('trait-picker.js');
  for (const m of ['getActiveSkillBonuses', 'getActiveSaveBonuses',
                   'getActiveACBonuses', 'getActiveInitiativeBonuses']) {
    assert(new RegExp(m).test(tp), `trait-picker.js missing ${m}`);
  }
  assert(/return api/.test(tp) && /window\.TraitPicker = api/.test(tp),
    'trait-picker.js: the IIFE must RETURN its api (const TraitPicker = IIFE) — '
    + 'otherwise the const shadows window.TraitPicker as undefined and every '
    + 'consumer silently skips it.');
  // (c) consumers wire TraitPicker in.
  assert(/traitSkill/.test(readSource('skills.js')),
    'skills.js no longer folds in TraitPicker.getActiveSkillBonuses (traitSkill).');
  const app = readSource('app.js');
  assert(/TraitPicker.*getActiveSaveBonuses/.test(app) && /TraitPicker.*getActiveACBonuses/.test(app),
    'app.js collectActiveBonuses no longer aggregates TraitPicker save/AC bonuses.');
  assert(/window\.recalcAll = recalcAll/.test(app),
    'app.js no longer exposes window.recalcAll — external pickers (trait/template) '
    + 'call it to trigger a recalc; without it their apply() does nothing.');
  // 2026-07-05: the trait init scalar was upgraded to the typed initiative
  // onion — app.js aggregates TraitPicker.getActiveInitiativeBonuses into
  // bonuses.initiativeTyped and character.js stacks the whole list.
  assert(/TraitPicker.*getActiveInitiativeBonuses/.test(app),
    'app.js collectActiveBonuses no longer aggregates TraitPicker initiative bonuses.');
  assert(/initiativeTyped/.test(readSource('character.js')),
    'character.js initiative no longer stacks bonuses.initiativeTyped.');
});

test('item-picker: base armors classify as equip-able under the canonical category', (db) => {
  // 2026-06-23 category canonicalization collapsed "Light/Medium/Heavy
  // Armor" to plain "Armor" (weight class moved to tags) — classifyItem's
  // old regex stopped matching, so every base armor lost its + Equip Armor
  // button (H3 playfeel red, found 2026-07-05). Pin both layers.
  const r = execOne(db,
    "SELECT json_extract(data,'$.category') AS cat, "
    + "type AS kind "
    + "FROM entry WHERE name='Chainmail' AND type='armor'");
  assertEq(r.kind, 'armor', 'Chainmail routes off the type column (entry_kind retired 2026-08-05)');
  assertEq(r.cat, 'Armor', 'canonical category is plain "Armor"');
  const ip = readSource('item-picker.js');
  assert(/cat === 'armor'\s*\|\|\s*\/light armor\|medium armor\|heavy armor\//.test(ip),
    "classifyItem must accept the canonical 'Armor' category alongside the legacy spellings");
});

test('class-picker: Binder max-vestige seeds from the walk-reshaped special column', (db) => {
  // The ToM re-walk dropped the legacy top-level `max_vestige_level` row
  // field — the ordinal now lives verbatim inside `special` ("…; Maximum
  // Vestige Level 3rd"). SA2 playfeel red (found 2026-07-05). Pin the DB
  // shape + the parser fallback.
  const r = execOne(db,
    "SELECT json_extract(data,'$.class_table[4].special') AS sp, "
    + "json_extract(data,'$.class_table[4].max_vestige_level') AS legacy "
    + "FROM entry WHERE name='Binder' AND type='class'");
  assert(/maximum vestige level\s+3/i.test(r.sp),
    'Binder L5 special must carry "Maximum Vestige Level 3rd"');
  assertEq(r.legacy, null, 'legacy top-level field is gone (walk reshape)');
  const cp = readSource('class-picker.js');
  assert(/maximum vestige level\\s\+\(\\d\+\)/.test(cp),
    'populateBinderPanelCounts must parse the special-column fallback');
});

test('pickers: spell-adjacent tag-filter parity', () => {
  // 2026-06-27 parity pass: the spell-adjacent pickers gain the spell-picker's
  // multi-tag chip filter (via the shared PickerTagFilter helper) + a
  // VersionBadge in their info panel. The shared helper must be registered in
  // the load order (before the pickers) and export attach + parseLevel.
  const idx = readSource('index.html');
  assert(/picker-tag-filter\.js/.test(idx),
    'index.html: picker-tag-filter.js is not in the script load list.');
  const helper = readSource('picker-tag-filter.js');
  assert(/window\.PickerTagFilter\s*=\s*\{[\s\S]*attach[\s\S]*parseLevel/.test(helper),
    'picker-tag-filter.js: must export { attach, parseLevel }.');
  // Each picker that has reached parity wires the tag filter + VersionBadge.
  // Extend this list as each picker is upgraded.
  const DONE = ['vestige-picker.js', 'invocation-picker.js', 'mystery-picker.js',
                'maneuver-picker.js', 'power-picker.js'];
  for (const f of DONE) {
    const src = readSource(f);
    assert(/PickerTagFilter\.attach\(/.test(src),
      `${f}: no PickerTagFilter.attach call — tag filter missing.`);
    assert(/VersionBadge/.test(src),
      `${f}: info panel does not render a VersionBadge.`);
  }
  // Regression for the silent-injection bug found 2026-06-27: mystery groups
  // are nested in .shadowcaster-2col (NOT direct panel children), so
  // `panel.insertBefore(wrap, firstGroup)` threw NotFoundError and the
  // MutationObserver swallowed it — the picker never appeared. It must insert
  // relative to the group's actual parent.
  const myp = readSource('mystery-picker.js');
  assert(!/panel\.insertBefore\(\s*wrap\s*,\s*firstGroup\s*\)/.test(myp),
    'mystery-picker.js: reverted to panel.insertBefore(wrap, firstGroup) — '
    + 'firstGroup is inside .shadowcaster-2col, not a panel child, so this '
    + 'throws and the picker silently never injects.');
  assert(/anchorParent\.insertBefore/.test(myp),
    'mystery-picker.js: lost the anchorParent-relative insert.');
});

test('sla: ⓘ panel renders spell rules via Spells.renderSpellRules', () => {
  // The SLA sub-tab's per-row ⓘ panel reuses the Spells-Known rules formatter
  // so the two stay identical. No persisted state (the panel is transient) so
  // no save guard — but the cross-module contract is fragile: if spells.js
  // stops exporting renderSpellRules the panel silently degrades to
  // "unavailable". Guard the export + the call + the wiring.
  const spells = readSource('spells.js');
  assert(/^\s*renderSpellRules,\s*$/m.test(spells),
    'spells.js: renderSpellRules is no longer in the exports object — the ' +
    'SLA ⓘ panel falls back to "Spell rules unavailable".');
  const sla = readSource('sla.js');
  assert(/Spells\.renderSpellRules\(/.test(sla),
    'sla.js: the ⓘ panel no longer calls Spells.renderSpellRules.');
  assert(/sla-info/.test(sla) && /toggleSlaRules/.test(sla),
    'sla.js: the ⓘ button (.sla-info) or its toggle (toggleSlaRules) is gone.');
});

test('save: feats special-ability class-origin marker round-trips', () => {
  // Regression guard for the 2026-06-27 "applying a class re-adds ALL its
  // features" duplication bug. class-picker stamps auto-added class features
  // with data-from-class so a later level-up dedupes its own entries; but
  // Feats.collectData saved only input.value, dropping the marker — so loaded
  // class features lost the tag and the next apply re-added the cumulative set
  // on top. Fix: persist { text, fromClass } + restore the marker, plus a
  // text-prefix dedup backstop in class-picker for pre-fix saves.
  const feats = readSource('feats.js');
  // Round 6 generalised the collector to every owner marker (SA_MARKS); the
  // fromClass one must still be among them and still be written.
  const collect = extractFunctionBody(feats, 'collectData') || '';
  assert(/dataset\.fromClass/.test(feats) && /fromClass: "data-from-class"/.test(feats)
      && /Object\.entries\(SA_MARKS\)/.test(collect) && /\{ text: input\.value \}/.test(collect),
    'feats.js: collectData no longer persists the special-ability fromClass ' +
    'marker ({ text, fromClass }) — class features will duplicate on re-apply ' +
    'after a save/load.');
  assert(/addSpecialAbility\(\s*a\.text[^)]*a\.fromClass/.test(feats),
    'feats.js: loadData does not pass fromClass back into addSpecialAbility.');
  assert(/function addSpecialAbility\(\s*text\s*=\s*""\s*,\s*fromClass/.test(feats),
    'feats.js: addSpecialAbility no longer accepts a fromClass argument.');
  const cp = readSource('class-picker.js');
  assert(/startsWith\(prefix\)/.test(cp) &&
         /const prefix = `\[\$\{className\} `/.test(cp),
    'class-picker.js: populateSpecialAbilities lost the "[<Class> " text-' +
    'prefix dedup backstop — legacy saves (no marker) will still duplicate.');
});

test('save: class-picker persists data-from-class markers', () => {
  // Regression guard for the 2026-05-17 fix. setIfEmpty stamps a
  // `data-from-class="<className>"` marker on auto-filled fields
  // (turn-per-day, rage-rounds, etc.). Pre-fix, the marker was
  // dropped on save, so a class removed after a save/load cycle
  // couldn't clean its auto-fills. The fix: collectData emits
  // `_fromClassMarkers: {fieldId: className}`; loadData restores.
  const src = readSource('class-picker.js');
  assert(/_fromClassMarkers/.test(src),
    'class-picker.js: _fromClassMarkers field is missing from the ' +
    'Character.collectData/loadData hook. Without it, fields ' +
    'auto-filled by class-picker survive save/load but lose their ' +
    'origin tag, so a future class-remove leaves them as stale data.');
  // Specifically check both directions.
  const hook = src.slice(src.indexOf('installPersistenceHooks'));
  assert(/markers\s*\[\s*el\.id\s*\]\s*=\s*el\.dataset\.fromClass/.test(hook),
    'class-picker.js: collectData hook does not iterate ' +
    '[data-from-class] elements to populate _fromClassMarkers.');
  assert(/el\.dataset\.fromClass\s*=\s*className/.test(hook),
    'class-picker.js: loadData hook does not restore _fromClassMarkers ' +
    'onto the matching elements after class-state rehydration.');
  // 2026-10-31: markers used to leak between characters in one tab, and 8 of the
  // 9 saves carrying markers named a class they did not have.
  assert(/ownClasses\.has\(className\)/.test(hook),
    'class-picker.js: loadData must skip a marker naming a class this ' +
    'character does not have, so leaked markers heal on the next save.');
});

test('save: a load starts from the page defaults, not the previous character', () => {
  // Regression guard for the 2026-10-31 fix. Loaders skip a key the save lacks, so
  // every field an older save didn't mention kept the previous character's value,
  // and the next Save wrote it in. Runtime half: playfeel SS24.
  const src = readSource('app.js');
  const body = src.slice(src.indexOf('function loadData(data)'));
  const reset = body.indexOf('resetSavedFields()');
  const marks = body.indexOf('clearFieldOwnership()');
  const load = body.indexOf('Character.loadData(data');
  assert(reset !== -1 && marks !== -1 && load !== -1 && reset < load && marks < load,
    'app.js loadData must call resetSavedFields() and clearFieldOwnership() BEFORE ' +
    'Character.loadData. Without them the previous character leaks into this one.');
  assert(!/data\s*=\s*Object\.assign\(\s*\{\}\s*,\s*[a-zA-Z_]*[Bb]lank/.test(body),
    'Do not fill absent keys into `data`: many loaders read a missing key as ' +
    '"old save, migrate". Reset the fields, not the data.');
});

test('save: an old monster class name is migrated, but never on the race field', () => {
  // Regression guard for the 2026-10-31 fix. "Ogre (Monster Class)" became the class
  // "Ogre" and the old name went to a race entry, so saves lost their link to the
  // class. Runtime half: playfeel SS30.
  const src = readSource('app.js');
  const i = src.indexOf('function renameMonsterClasses');
  assert(i !== -1, 'app.js must migrate old monster class names on load.');
  const body = src.slice(i, src.indexOf('function loadData(data)', i));
  assert(!/char-race/.test(body.replace(/\/\/.*$/gm, '')),
    'renameMonsterClasses must not rewrite #char-race: there the old name is correct, ' +
    'because it IS the race entry.');
  const load = src.slice(src.indexOf('function loadData(data)'));
  assert(load.indexOf('renameMonsterClasses(data)') < load.indexOf('Character.loadData(data'),
    'The migration must run before the loaders read the save.');
});

test('save: New Character resets every module loadData does', () => {
  // Regression guard for the 2026-10-31 fix. New keeps its own list of module
  // resets beside loadData's, and the two had drifted: audit dismissals, senses,
  // DR rows, staff charges and soulmeld edits all carried into a "new" character.
  const src = readSource('app.js');
  const between = (from, to) => { const i = src.indexOf(from); return src.slice(i, src.indexOf(to, i)); };
  const modulesIn = text => new Set([...text.matchAll(/\b([A-Z][A-Za-z]+)\.loadData\(/g)].map(m => m[1]));
  const onLoad = modulesIn(between('function loadData(data)', 'function collectHitDiceFromDB'));
  const onNew = modulesIn(between('function newCharacter()', 'function showNotification'));
  // Filters are campaign scope on purpose. CharacterHistory has clear(); Skills has build().
  const exempt = new Set(['BookFilter', 'HomebrewFilter', 'CharacterHistory', 'Skills']);
  const missing = [...onLoad].filter(m => !onNew.has(m) && !exempt.has(m));
  assertEq(missing.join(', '), '', 'newCharacter() is missing these modules that loadData() resets');
  assert(onLoad.size >= 10, `only found ${onLoad.size} modules in loadData: is this guard still reading the right function?`);
});

test('save: importing a character clears the loaded-character pointer', () => {
  // Regression guard for the 2026-10-31 fix. Save writes to the pointer, so an
  // import that kept it overwrote the previously loaded character's file.
  const src = readSource('app.js');
  const i = src.indexOf('function importCharacter');
  const body = src.slice(i, src.indexOf('reader.readAsText', i));
  assert(body.indexOf('currentQualifiedName = null') !== -1 &&
         body.indexOf('currentQualifiedName = null') < body.indexOf('loadData(data)'),
    'importCharacter must clear currentQualifiedName before loading, or Save overwrites the previous file.');
});

test('save: absent _hide_30_mode means off', () => {
  // Regression guard for the 2026-10-31 fix. collectData omits the key when off,
  // so a load that leaves it alone hands this character the previous one's mode.
  const src = readSource('book-filter.js');
  const body = src.slice(src.indexOf('function loadData(data)'));
  assert(/else\s*\{\s*setHide30Mode\('off'\);?\s*\}/.test(body),
    "book-filter.js loadData must setHide30Mode('off') when neither key is present.");
});

// ---- tests: "hide 3.0 with a 3.5 counterpart" knows about renames --------
// Vaire's ECL 7 build rule (2026-12-10): 3.0 content is legal unless a 3.5
// version of the same element exists, enforced by the book filter's
// 'counterpart' mode. That mode matched (type, name) only, so a 3.0 element 3.5
// RENAMED stayed visible: Snilloc's Snowball Swarm beside Snowball Swarm. The DB
// records the old names on the 3.5 entry (`also_known_as` for a rename,
// `incorporates` for a fold), so the counterpart index reads them too.

function loadBookFilterModule(db) {
  const dbStub = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => execOne(db, sql, params),
    ready: Promise.resolve(),
  };
  const win = { DB: dbStub };
  const doc = {
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => true,
  };
  function CustomEventStub(name) { this.type = name; }
  const src = fs.readFileSync(path.join(ROOT, 'book-filter.js'), 'utf8');
  const fn = new Function('window', 'document', 'CustomEvent',
    src + '\n;return window.BookFilter;');
  return fn(win, doc, CustomEventStub);
}

test('book-filter: counterpart mode hides a 3.0 entry that 3.5 renamed or folded', async (db) => {
  const BF = loadBookFilterModule(db);
  await BF.ready;
  BF.setHide30Mode('counterpart');
  const entry = (type, name, source) => {
    const r = execOne(db, "SELECT type, name, source, version FROM entry "
      + "WHERE type = ? AND name = ? AND source = ?", [type, name, source]);
    assert(r, `fixture missing: ${type} ${name} (${source})`);
    assertEq(r.version, '3.0', `${name} (${source}) must be a 3.0 entry`);
    return r;
  };
  // A rename (also_known_as), a fold (incorporates), and a creature.
  for (const [type, name, source] of [
    ['spell', "Snilloc's Snowball Swarm", 'Forgotten Realms Campaign Setting'],
    ['spell', 'Great Shout', 'Forgotten Realms Campaign Setting'],
    ['creature', 'Spinagon', 'Manual of the Planes'],
  ]) {
    assert(!BF.allowsEntry(entry(type, name, source)),
      `${name} (${source}) has a 3.5 version under another name and must be hidden`);
  }
  // Census: every 3.0 entry whose (type, name) a 3.5 entry records as an old
  // name is hidden. Derived from the DB, so a new rename extends it.
  const oldNames = "SELECT e.type AS type, LOWER(j.value) AS lname FROM entry e, "
    + "json_each(e.data, '$.also_known_as') j WHERE e.version = '3.5' "
    + "UNION SELECT e.type, LOWER(j.value) FROM entry e, "
    + "json_each(e.data, '$.incorporates') j WHERE e.version = '3.5'";
  const renamed = execAll(db,
    "SELECT DISTINCT o.type, o.name, o.source, o.version FROM entry o "
    + `JOIN (${oldNames}) a ON a.type = o.type AND a.lname = LOWER(o.name) `
    + "WHERE o.version = '3.0'");
  assert(renamed.length >= 30, `census found only ${renamed.length} renamed 3.0 entries`);
  const shown = renamed.filter(r => BF.allowsEntry(r));
  assertEq(shown.length, 0,
    `renamed 3.0 entries still shown: ${shown.slice(0, 5).map(r => r.name).join(', ')}`);
  // Control: a 3.0 spell with no 3.5 version under any name stays visible.
  const keep = execOne(db,
    "SELECT o.type, o.name, o.source, o.version FROM entry o "
    + "WHERE o.version = '3.0' AND o.type = 'spell' "
    + "AND NOT EXISTS (SELECT 1 FROM entry n WHERE n.version = '3.5' "
    + "  AND n.type = o.type AND LOWER(n.name) = LOWER(o.name)) "
    + `AND NOT EXISTS (SELECT 1 FROM (${oldNames}) a `
    + "  WHERE a.type = o.type AND a.lname = LOWER(o.name)) "
    + "ORDER BY o.name LIMIT 1");
  assert(keep, 'no 3.0 spell without a 3.5 version found for the control');
  assert(BF.allowsEntry(keep), `${keep.name} has no 3.5 version and must stay visible`);
  BF.setHide30Mode('off');
});

test('save: turn resistance is in both of Character\'s field lists', () => {
  // Regression guard for the 2026-10-31 fix. It was in neither: lost on every
  // reload, and left behind for the next character.
  const src = readSource('character.js');
  assert(/data\["turn-resistance"\]\s*=/.test(src), 'character.js collectData must save turn-resistance.');
  assert(/"turn-resistance",/.test(src.slice(src.indexOf('function loadData(data, getAbilityMod)'))),
    'character.js loadData must restore turn-resistance.');
});

test('save: class-picker resolves _multiclass by name (not brittle id)', () => {
  // Regression guard for the 2026-05-18 fix. entry.id renumbers on
  // every full DB rebuild (auto-increment shifts when new entries
  // land), so saves done before a rebuild had classId values that
  // either resolved to the WRONG class (silent prog swap, e.g.
  // id 2404 was Sha'ir before the Gen+template rebuild, became
  // Mountebank after) OR failed the type filter and silently
  // dropped the entry entirely (PrCs vanishing from the chip list
  // while remaining in the Build Timeline). The fix: collectData
  // also saves `source`, and loadData looks up by name+source FIRST,
  // falling back to id only when name-based resolution fails.
  const src = readSource('class-picker.js');
  // collectData side: the stub is built by the shared mapEntryToStub helper
  // (refactored 2026-06-28 for gestalt so both sides reuse it). The helper
  // must write `source: e.source`.
  const collectIdx = src.indexOf('out._multiclass = pickedClasses.map(mapEntryToStub)');
  assert(collectIdx > 0,
    'class-picker.js: `out._multiclass = pickedClasses.map(mapEntryToStub)` ' +
    'site is missing; collectData refactored without updating this test.');
  const mapIdx = src.indexOf('function mapEntryToStub');
  assert(mapIdx > 0, 'class-picker.js: mapEntryToStub helper is missing.');
  const mapBlock = src.slice(mapIdx, mapIdx + 1500);
  assert(/source:\s*e\.source/.test(mapBlock),
    'class-picker.js: mapEntryToStub does not write `source: e.source` ' +
    'into the stub. Without source, name lookup on load cannot ' +
    'disambiguate same-name classes across books, and a DB rebuild that ' +
    'shifts entry.id will silently swap or drop classes.');
  // Gestalt Side B persists through the SAME helper, so it inherits the
  // name+source resolution. Guard the parallel _multiclassB emit.
  assert(/out\._multiclassB\s*=\s*pickedClassesB\.map\(mapEntryToStub\)/.test(src),
    'class-picker.js: Side B (_multiclassB) is not emitted via mapEntryToStub ' +
    '— gestalt Side B would lose the name+source save-stability guarantee.');
  // applyToSheet side: the in-memory entry must carry source for
  // collectData to spread.
  assert(/source:\s*cls\.source/.test(src),
    'class-picker.js: applyToSheet does not stash cls.source on the ' +
    'pickedClasses entry. Without it, e.source is undefined and ' +
    'collectData writes a useless null source field.');
  // loadData side: a name-based resolver must run BEFORE the id-only
  // path. Look for the resolver function + a name+source+version query.
  assert(/function resolveMulticlassStub\s*\(/.test(src),
    'class-picker.js: resolveMulticlassStub helper is missing — the ' +
    'name-first resolution path was reverted.');
  assert(/WHERE name = \?\s*COLLATE NOCASE\s+AND source = \?/.test(src),
    'class-picker.js: resolveMulticlassStub does not query by ' +
    'name+source. Brittle-id-only resolution would re-introduce the ' +
    'silent class drop / wrong-class swap bug.');
  // Stub preservation: when resolution fails entirely (DB not ready
  // OR unknown homebrew name), the entry must still be pushed so a
  // subsequent save round-trips the data forward. Without this, the
  // PrC silently vanishes on first load and is gone forever once the
  // user re-saves.
  assert(/_unhydrated:\s*true/.test(src),
    'class-picker.js: loadData does not preserve unresolved stubs as ' +
    '_unhydrated entries. Without this, race-loading before DB.ready ' +
    'OR a stale id permanently wipes the class on the next save.');
  // Re-hydration: a DB.ready handler must retry resolution.
  assert(/function rehydrateUnhydratedClasses\s*\(/.test(src),
    'class-picker.js: rehydrateUnhydratedClasses is missing — the ' +
    'DB.ready re-resolution path is not wired, so race-loaded ' +
    'classes never get their prog filled in.');
  assert(/rehydrateUnhydratedClasses\(\)/.test(src.slice(src.indexOf('DB.ready'))),
    'class-picker.js: DB.ready handler does not call ' +
    'rehydrateUnhydratedClasses — race-loaded classes never recover.');
});

test("save: resolveMulticlassStub LEFT-JOIN queries qualify `e.` columns", (db) => {
  // Regression guard for the 2026-05-18 bug. The name+version and
  // name-only fallback queries in resolveMulticlassStub use
  // `FROM entry e LEFT JOIN book b ON b.name = e.source`. Both
  // tables have a `name` column; the original brittle-id fix wrote
  // a bare `WHERE name = ?` which is ambiguous and throws
  // "ambiguous column name: name" at the SQL layer. The exception
  // propagated through Character.loadData and aborted the rest of
  // the load mid-iteration — the user sees "most of the sheet is
  // blank" after loading any character that has a `_multiclass`
  // stub. This guard asserts the queries qualify both `name` AND
  // `version` with the `e.` table alias.
  const src = readSource('class-picker.js');
  // Pull out the resolveMulticlassStub function body.
  const body = extractFunctionBody(src, 'resolveMulticlassStub');
  assert(body, "Couldn't extract resolveMulticlassStub body");
  // For each LEFT JOIN block, the WHERE / ORDER BY must qualify
  // `name` and `version` with `e.` — bare references throw at the
  // SQL layer.
  const leftJoinSegments = [];
  let idx = 0;
  while ((idx = body.indexOf('LEFT JOIN book', idx)) !== -1) {
    // Capture the next ~400 chars after this LEFT JOIN as one query.
    leftJoinSegments.push(body.slice(idx, idx + 500));
    idx += 1;
  }
  assert(leftJoinSegments.length >= 2,
    'resolveMulticlassStub should have AT LEAST 2 LEFT JOIN queries ' +
    '(name+version and name-only fallbacks); found ' +
    leftJoinSegments.length);
  for (let i = 0; i < leftJoinSegments.length; i++) {
    const seg = leftJoinSegments[i];
    // Disallow bare `WHERE name` (the bug).
    assert(!/WHERE\s+name\s+=/.test(seg),
      `LEFT JOIN query #${i+1} in resolveMulticlassStub has a bare ` +
      "`WHERE name = ?` which is ambiguous (both entry and book " +
      "tables have a `name` column). Qualify as `e.name = ?` to " +
      "avoid the 2026-05-18 \"ambiguous column name: name\" " +
      "exception that blanks out the rest of the load. " +
      "Segment: " + seg.replace(/\s+/g, ' ').slice(0, 200));
    // Also disallow bare `AND version` for symmetry (book has no
    // version column today, but if it ever does we'd hit the same
    // class of bug).
    assert(!/AND\s+version\s+=/.test(seg),
      `LEFT JOIN query #${i+1}: bare \`AND version = ?\` should be ` +
      "qualified `e.version = ?` for future-proofing against book-" +
      "table schema additions.");
  }

  // Live SQL exec: actually run an analogous query against the DB
  // and verify it doesn't throw. Uses a known class name + version.
  // This catches the failure mode even if the regex above misses
  // some clever new ambiguity.
  const liveRows = execAll(db,
    "SELECT e.id AS class_id, e.name AS class, e.version, e.source, " +
    "json_extract(e.data, '$.bab_progression') AS bab_progression " +
    "FROM entry e LEFT JOIN book b ON b.name = e.source " +
    "WHERE e.name = ? COLLATE NOCASE AND e.version = ? " +
    "AND e.type IN ('class','prc') " +
    "ORDER BY b.publication_date DESC LIMIT 1",
    ['Wizard', '3.5']);
  assert(liveRows.length >= 1,
    "Live SQL exec of the resolveMulticlassStub name+version query " +
    "shape should return at least the PHB Wizard row");
});

test('save: template-picker resolves _templates by name (not brittle id)', (db) => {
  // Regression guard for the 2026-08-13 template bleed. entry.id
  // renumbers on every full DB rebuild, so a saved
  // `_templates[*].templateId` can resolve to a DIFFERENT template
  // after a rebuild. The real hit: a character saved with Unseelie Fey
  // (Intimidate +4) whose stored id (3593) later pointed at Seelie
  // Court Fey (Diplomacy +4, Listen -4, Spot -4), its sibling in the
  // same book — so the sheet showed the WRONG template's skill bonuses
  // "from a template" on a character that never had it. The bonus/query
  // functions used to query `WHERE id = ?` FIRST; because the stale id
  // still hit a valid template row, the name fallback never fired. Fix:
  // resolve by name (+ source + version) first via resolveTemplateRow,
  // with the stored id only as a last-resort fallback; persist `source`
  // for cross-book disambiguation.
  const src = readSource('template-picker.js');

  // 1. The name-first resolver exists.
  assert(/function resolveTemplateRow\s*\(/.test(src),
    'template-picker.js: resolveTemplateRow helper is missing — the ' +
    'name-first resolution path was reverted, re-introducing the ' +
    'stale-id template bleed.');
  const body = extractFunctionBody(src, 'resolveTemplateRow');
  assert(body, "Couldn't extract resolveTemplateRow body");
  // Flatten string-concatenation + quotes so the split SQL literals
  // match as one string.
  const flat = body.replace(/"\s*\+\s*"/g, '').replace(/"/g, '').replace(/\s+/g, ' ');

  // 2. It resolves by name+source+version, and the brittle id lookup is
  //    the LAST resort (the name query must appear BEFORE `WHERE id`).
  assert(/name=\? AND source=\? AND version=\?/.test(flat),
    'template-picker.js: resolveTemplateRow does not query by ' +
    'name+source+version first. Brittle-id-first resolution would ' +
    're-introduce the wrong-template bleed.');
  const nameIdx = flat.indexOf('name=?');
  const idIdx = flat.indexOf('WHERE id = ?');
  assert(nameIdx !== -1 && idIdx !== -1 && nameIdx < idIdx,
    'template-picker.js: resolveTemplateRow must resolve by name ' +
    'BEFORE falling back to the stored id (id-first is exactly the bug).');

  // 3. Every bonus/query function routes through the resolver — no
  //    lingering id-first block in getActiveSkill/Save/ACBonuses or
  //    stripsRacialSkillBonuses.
  const uses = (src.match(/resolveTemplateRow\(t\)/g) || []).length;
  assert(uses >= 4,
    'template-picker.js: expected >=4 resolveTemplateRow(t) call sites ' +
    '(getActiveSkillBonuses / getActiveSaveBonuses / getActiveACBonuses ' +
    '/ stripsRacialSkillBonuses); found ' + uses + '. A bonus function ' +
    'still resolves the template by brittle id.');

  // 4. `source` is persisted (apply + collectData + loadData) so name
  //    resolution can disambiguate a template reprinted across books.
  assert(/source:\s*t\.source/.test(src),
    'template-picker.js: collectData/loadData no longer persist ' +
    '`source` — cross-book same-name templates can mis-resolve.');
  assert(/source:\s*full\.source/.test(src),
    'template-picker.js: apply-time reversal no longer captures ' +
    '`source`, so freshly-applied templates save without it.');

  // 5. Live SQL: the sibling collision the bug rode on is real, and
  //    name-based resolution returns the RIGHT one. Unseelie Fey's
  //    skill bonus targets Intimidate; if a rebuild ever makes name
  //    resolution return Seelie Court Fey instead, this trips.
  const uf = execAll(db,
    "SELECT data FROM entry WHERE type='template' AND name='Unseelie Fey' " +
    "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1", []);
  if (uf.length) {
    const bonuses = JSON.parse(uf[0].data || '{}').bonuses || [];
    const skill = bonuses.find(b => b.bonus_type === 'skill');
    assert(skill && /intimidate/i.test(skill.target || ''),
      'DB: Unseelie Fey should carry an Intimidate skill bonus; the ' +
      'name-resolution guard depends on it. Got: ' + JSON.stringify(bonuses));
  }
});

test('save: power-picker class filter (pp-class) round-trips (rmsnd87u6)', () => {
  // The power-picker Class dropdown is injected async into psionics panels and
  // isn't a native panel field, so it needs an explicit persist + restore path.
  // spells.js saves caster.ppClass and stamps panel.dataset.ppClass on build;
  // power-picker restores from that dataset when it wires the bar (the restore
  // has to live in power-picker because injection races spells.js's build).
  const sp = readSource('spells.js');
  const pp = readSource('power-picker.js');
  assert(/caster\.ppClass\s*=\s*panel\.querySelector\(["']\.power-picker \.pp-class["']\)/.test(sp),
    'spells.js: psionics collectData does not save caster.ppClass from the ' +
    'power-picker bar — the chosen class filter would reset on reload.');
  assert(/data\.ppClass[\s\S]{0,80}panel\.dataset\.ppClass\s*=\s*data\.ppClass/.test(sp),
    'spells.js: psionics build does not stamp panel.dataset.ppClass — the ' +
    'async power-picker injector has nothing to restore from.');
  assert(/panel\.dataset\.ppClass/.test(pp) && /matchPickerClass\(\s*classSel/.test(pp),
    'power-picker.js: wirePicker does not restore the saved class from ' +
    'panel.dataset.ppClass — the persisted filter is ignored on load.');
});

test('item-picker: magic items auto-fill the body slot (rmsnu5814)', () => {
  // The + Magic Item path infers a worn slot from the DB body_slot (mostly
  // NULL) or the item name, and passes it to Equipment.addMagicItem (which
  // pre-selects the .mi-slot dropdown). Unworn items resolve to '' (None).
  const src = readSource('item-picker.js');
  assert(/function inferItemSlot\s*\(/.test(src),
    'item-picker.js: inferItemSlot helper is missing — magic items no longer ' +
    'auto-slot on pick.');
  assert(/slot:\s*inferItemSlot\(/.test(src),
    'item-picker.js: resolveTyped no longer computes a slot via inferItemSlot.');
  assert(/addMagicItem\(\{[\s\S]{0,140}slot:\s*it\.slot/.test(src),
    'item-picker.js: the + Magic Item handler no longer passes slot to ' +
    'Equipment.addMagicItem.');
});

test('skills: 📌 pin keeps a skill a class skill through class churn (rmsny857o)', () => {
  // The pin lives as dataset.pinned on the .skill-class-check checkbox; skills.js
  // renders the toggle + persists the flag, and class-picker's untick/re-point
  // reconciliation must skip pinned boxes so a pin survives class add/remove.
  const sk = readSource('skills.js');
  const cp = readSource('class-picker.js');
  assert(/function setSkillPin\s*\(/.test(sk),
    'skills.js: setSkillPin helper is missing.');
  assert(/class="skill-pin"/.test(sk),
    'skills.js: the 📌 .skill-pin toggle is not rendered in the skill rows.');
  assert(/pinned:[\s\S]{0,90}dataset\.pinned === "1"/.test(sk),
    'skills.js: collectData no longer persists the pin (`pinned`).');
  assert(/data\.pinned\)?\s*setSkillPin/.test(sk) || /if \(data\.pinned\) setSkillPin/.test(sk),
    'skills.js: the load path no longer restores pinned skills via setSkillPin.');
  assert(/cb\.checked && cb\.dataset\.pinned !== '1'/.test(cp),
    "class-picker.js: removeClassSkills no longer guards pinned boxes — a pin " +
    "would untick when the granting class is removed.");
  assert(/cb\.dataset\.pinned === '1'[\s\S]{0,240}return;/.test(cp),
    'class-picker.js: reconcileCurrentClassSkills no longer skips pinned boxes.');
});

test('build-timeline: feats-taken is a list, not a textarea (rmso7nk4t)', () => {
  const src = readSource('build-timeline.js');
  assert(/function featRowHtml\s*\(/.test(src),
    'build-timeline.js: featRowHtml helper is missing — the feats list was reverted.');
  assert(/class="bt-feats-list"/.test(src) && /class="bt-feat-input"/.test(src),
    'build-timeline.js: the feats-taken list markup (.bt-feats-list / .bt-feat-input) is missing.');
  assert(!/class="bt-edit-feats"/.test(src),
    'build-timeline.js: the old one-per-line textarea (.bt-edit-feats) is back — ' +
    'feats-taken should be an add/remove list.');
  assert(/updateEntry\([^)]*feats_taken:\s*feats/.test(src),
    'build-timeline.js: the list no longer syncs feats_taken to the history entry.');
});

test('build-timeline: bonus feats land at their granting level (rmso7oje3)', () => {
  // Each auto-added bonus feat carries data-feat-level (stamped by the granting
  // module via addFeat); the timeline collector splits regular vs bonus feats,
  // and reconstructFromTotals places bonus feats at their level.
  const ch = readSource('character-history.js');
  const ap = readSource('app.js');
  const cp = readSource('class-picker.js');
  const bl = readSource('bloodline.js');
  const ft = readSource('feats.js');
  assert(/options\.bonusFeats/.test(ch),
    'character-history.js: reconstructFromTotals no longer honors options.bonusFeats.');
  assert(/function collectFeatsForTimeline\s*\(/.test(ap) && /bonusFeats:\s*tlFeats\.bonus/.test(ap),
    'app.js: collectFeatsForTimeline / bonusFeats wiring is missing.');
  assert(/dataset\.featLevel/.test(ap),
    'app.js: the timeline collector no longer reads data-feat-level.');
  assert(/dataset\.featLevel = String\(opts\.featLevel\)/.test(ft),
    'feats.js: addFeat no longer stamps data-feat-level from opts.featLevel.');
  assert(/featLevel:\s*w\.level/.test(cp),
    'class-picker.js: class bonus feats no longer pass featLevel to addFeat.');
  assert(/featLevel:\s*w\.level/.test(bl),
    'bloodline.js: bloodline bonus feats no longer pass featLevel to addFeat.');
  assert(/addEventListener\("bloodline-changed",\s*reconstructTimelineFromState\)/.test(ap),
    'app.js: the timeline no longer reconstructs on bloodline-changed — bloodline ' +
    'bonus feats would not reach an auto timeline.');
});

test('save: class-picker installs persistence hooks at module load', () => {
  // Regression guard for the 2026-05-18 race-condition fix. Pre-fix,
  // installPersistenceHooks() was called from inside init(), which
  // ran on DB.ready. A user clicking Load BEFORE DB.ready resolved
  // would hit the ORIGINAL Character.loadData (no monkey-patch),
  // which ignores _multiclass entirely. The next save would then
  // permanently wipe the saved multiclass array.
  //
  // The fix moves the install OUT of init() to module-load time
  // (character.js is loaded before class-picker.js in index.html,
  // so `Character` is defined when this IIFE runs).
  const src = readSource('class-picker.js');
  // The bottom-of-file installPersistenceHooks() call (after the IIFE
  // body, alongside the DB.ready handler) must exist.
  const dbReadyIdx = src.lastIndexOf('DB.ready.then');
  assert(dbReadyIdx > 0, 'class-picker.js: DB.ready handler missing');
  const tail = src.slice(0, dbReadyIdx);
  // installPersistenceHooks must appear outside any function definition
  // — i.e., as a bare call at module scope. The simplest check is
  // that the SECOND-TO-LAST installPersistenceHooks() invocation
  // (skipping the init-internal "already-installed safe call")
  // appears at module level above the IIFE close.
  const installCount = (tail.match(/installPersistenceHooks\(\)/g) || []).length;
  // Definitions don't count — `function installPersistenceHooks(`.
  // We expect AT LEAST 2 invocations: the early-install at module
  // scope + the (safe re-call) inside init(). Used to be just 1
  // (only inside init).
  assert(installCount >= 2,
    `class-picker.js: installPersistenceHooks() must be called at ` +
    `module load (not only inside init() after DB.ready) so the ` +
    `Character.loadData monkey-patch is in place even if the user ` +
    `loads a character before DB.ready resolves. Found only ` +
    `${installCount} invocation(s).`);
});

test('save: class-skill checkbox tracks current class + prior markers (2026-06-16)', () => {
  // Regression guard for the current-vs-prior class-skill split (Ryan's
  // Option B). The class-skill checkbox reflects the CURRENT (last-in-
  // timeline) class; skills that are class skills only via a PRIOR class get
  // a separate marker (so they still count toward max ranks). Derived from
  // classSkillSources + the build timeline — wired on apply/remove/load and
  // on build-timeline-changed.
  const cp = readSource('class-picker.js');
  assert(/function reconcileCurrentClassSkills\b/.test(cp),
    'class-picker.js: reconcileCurrentClassSkills missing.');
  assert(/function getCurrentClassName\b/.test(cp),
    'class-picker.js: getCurrentClassName missing.');
  // current class is sourced from the build timeline (CharacterHistory).
  assert(/CharacterHistory\.get/.test(cp),
    'class-picker.js: getCurrentClassName must read the build timeline.');
  // reconcile must run after apply, remove, load, and on timeline change.
  assert(/addEventListener\(\s*'build-timeline-changed'\s*,\s*reconcileCurrentClassSkills/.test(cp),
    'class-picker.js: reconcile not wired to build-timeline-changed.');
  // the prior marker is stamped, not persisted as its own field.
  assert(/priorClassSkill/.test(cp),
    'class-picker.js: prior-class marker (priorClassSkill) missing.');
  // the timeline broadcasts the change.
  const bt = readSource('build-timeline.js');
  assert(/build-timeline-changed/.test(bt),
    'build-timeline.js: does not dispatch build-timeline-changed.');
});

test('rebuild-killer: the load category and the displayed total are ONE calc', () => {
  // Pre-2026-05-17 character.js summed gear + armor + shield but skipped
  // money: equipment.js wrote the money-inclusive total to #total-weight and
  // character.js computed the load tier from a money-less one. Pre-2026-05-18
  // neither counted magic items. Both were patched in two places at once,
  // which is not a fix — it is a coincidence with an expiry date, and
  // extradimensional containers (2026-08-22) were about to be the third
  // divergence. There is now ONE implementation and character.js calls it.
  const ch = readSource('character.js');
  assert(/Equipment\.carriedWeight\(\)/.test(ch),
    'character.js: the load category must read Equipment.carriedWeight(), ' +
    'not re-sum the rows.');
  assert(!/coinCount\s*\/\s*50/.test(ch),
    'character.js: a second coin-weight term is back — that is the ' +
    'duplicate this guard exists to keep out.');
  assert(!/#gear-body tr\.gear-row[^]{0,200}gear-weight/.test(ch),
    'character.js: a second gear-weight sum is back.');
  // …and the one implementation still counts everything it used to.
  const eq = readSource('equipment.js');
  assert(/function carriedWeight\(\)/.test(eq),
    'equipment.js must expose the single carriedWeight() calculation');
  assert(/money-cp/.test(eq) && /coinCount\s*\/\s*50/.test(eq),
    'equipment.js: coin weight missing — PHB, 50 coins of any type = 1 lb.');
  assert(/armor-weight/.test(eq) && /shield-weight/.test(eq),
    'equipment.js: armor / shield weight missing from the one calc.');
  assert(/carriedWeight,/.test(eq),
    'equipment.js: carriedWeight must be exported for character.js to call.');
});

test('containers: a stowed row leaves the carried total, and only that', () => {
  const eq = readSource('equipment.js');
  const co = readSource('containers.js');
  // "Regardless of what is put into the bag, it weighs a fixed amount" — the
  // contents leave the character's load, the BAG does not.
  assert(/holder\.contents \+= w;/.test(eq) && /return;/.test(eq),
    'equipment.js: a stowed row must add to the container and skip the total');
  assert(/!Containers\.sameContainer\(name, c\.name\)/.test(eq),
    'a container listed as being inside itself would zero its own weight — ' +
    'that guard must stay');
  // The type matters: an unlabelled bag must read as the SMALLEST, so it
  // warns early rather than silently permitting a Type IV load.
  assert(/c\.types\[0\]/.test(co),
    'containers.js: an untyped bag of holding must fall back to Type I');
  // Capacity comes from the DB's own table, not from memory.
  assert(/bag of holding types/i.test(co) && /json_extract\(data, '\$\.tables'\)/.test(co),
    'containers.js: bag capacities must be read from the DMG table in the DB');
  // Volume is NOT modelled and must say so rather than implying it is fine.
  assert(/not tracked/.test(eq),
    'the readout must say the volume limit is not tracked');
});

test('containers: roman-numeral bag types must not match each other', () => {
  // Report rmtd59njx, second cause. Container matching was raw substring
  // containment on the normalised names, and "bag of holding type iv"
  // literally CONTAINS "bag of holding type i". Gorrash carries both, so his
  // 500 lb of coin in the Type IV was attributed to the Type I — the first
  // match won — pushing a 250 lb bag to 738 and warning that it would RUPTURE,
  // while the big bag read empty.
  //
  // Behavioural, not a source grep: containers.js is an IIFE that assigns to
  // `window`, so it is evaluated here against a stub. Worth the setup — the
  // source-text assertion above did catch a real edit, but only a real call
  // can tell "i" from "iv".
  const src = readSource('containers.js');
  const sandbox = { window: {}, DB: undefined };
  new Function('window', 'DB', src)(sandbox.window, undefined);
  const C = sandbox.window.Containers;
  assert(C && typeof C.sameContainer === 'function',
    'containers.js must expose sameContainer');

  // The bug, both directions.
  assert(!C.sameContainer('Bag of Holding Type IV', 'Bag of Holding Type I'),
    'a Type IV location must NOT match the Type I container');
  assert(!C.sameContainer('Bag of Holding Type I', 'Bag of Holding Type IV'),
    'a Type I location must NOT match the Type IV container');
  assert(!C.sameContainer('Bag of Holding III', 'Bag of Holding II'),
    'III must not match II — the same prefix trap one numeral down');

  // …without losing the loose match the free-text Location column depends on.
  assert(C.sameContainer('bag of holding', 'Bag of Holding (Type II)'),
    'a bare "bag of holding" must still match a typed bag');
  assert(C.sameContainer('Bag of Holding I', 'Bag of Holding (Type I)'),
    'the same bag written two ways must still match');
  assert(C.sameContainer('Bag of Holding Type I', 'Bag of Holding Type I'),
    'an exact name must match itself');
  assert(!C.sameContainer('Handy Haversack', 'Bag of Holding Type I'),
    'different containers must not match at all');

  // Distance is what lets the caller pick the CLOSEST container rather than
  // whichever was found first — an exact name must beat a vague one.
  assert(C.matchDistance('Bag of Holding Type I', 'Bag of Holding Type I') === 0,
    'an exact match is distance 0');
  assert(C.matchDistance('bag of holding', 'Bag of Holding Type I')
       > C.matchDistance('Bag of Holding Type I', 'Bag of Holding Type I'),
    'a vaguer location must rank further away than an exact one');

  // The caller must actually USE the ranking; `find` returns the first match.
  const eq = readSource('equipment.js');
  assert(/matchDistance/.test(eq) && /\.sort\(/.test(eq),
    'equipment.js must rank containers by match distance, not take the first');
});

test('advancement: each small fallback registry mirrors what the DB carries', (db) => {
  // Report rmtbqw7ib. An advancing PrC resolves from a DB field, with a
  // hand-coded _FALLBACK_* map used when that lookup yields nothing. A class
  // missing from BOTH advances nothing — SILENTLY — and the symptom reads as a
  // completely different bug: the pillar's panel and any damage row driven off
  // it drop to the BASE class's progression, as though the prestige levels
  // were not there.
  //
  // Hellfire Warlock was in the DB and absent from the invocation fallback.
  // Derived from the DB rather than hand-listed here, because every
  // hand-maintained registry in these two projects has rotted at least once.
  //
  // ⚠ SCOPE: only the three SMALL, CLOSED pillars. The spell-advancement
  // fallback is deliberately NOT checked — the DB carries 161 advancing
  // class/prc entries against its 58, and mirroring those would be the
  // hand-maintained-registry anti-pattern this test exists to catch. That
  // fallback is a defensive floor for old blobs, not a mirror.
  const PILLARS = [
    ['invocation_advancement', '_FALLBACK_INVOCATION_ADVANCERS', 4],
    ['mystery_advancement',    '_FALLBACK_MYSTERY_ADVANCERS',    2],
    ['maneuver_advancement',   '_FALLBACK_MANEUVER_ADVANCERS',   3],
    // Magic of Incarnum + Soul Manifester (2026-12-08). Necrocarnate's
    // meldshaper_level_rule is a rule, like caster_level_rule, with no fallback.
    ['meldshaping_advancement', '_FALLBACK_MELDSHAPING_ADVANCERS', 6],
  ];
  const cp = readSource('class-picker.js');
  for (const [field, mapName, atLeast] of PILLARS) {
    const rows = execAll(db,
      `SELECT name FROM entry WHERE json_extract(data, '$.${field}') IS NOT NULL`);
    assert(rows.length >= atLeast,
      `expected the DB to carry ${atLeast}+ ${field} entries, got ${rows.length}`);
    // Anchor on the DECLARATION, not the first mention: each of these map
    // names also appears in a comment ("Parallels `_FALLBACK_MANEUVER_
    // ADVANCERS` but tracks…") EARLIER in the file, and slicing from there
    // read a neighbouring map instead — which failed on a class that was
    // present. Caught by this test failing on data that was fine.
    const decl = cp.indexOf(`const ${mapName} = {`);
    assert(decl !== -1, `${mapName} declaration not found in class-picker.js`);
    const block = cp.slice(decl);
    // Terminate on the map's closing brace at its own indent level. Written
    // as a character class rather than an escape sequence so a scripted edit
    // cannot turn it into a real line break — which is precisely what happened
    // writing this line the first time.
    const endRe = /[\r\n]\s{0,2}\};/;
    const m = endRe.exec(block);
    const fallback = block.slice(0, m ? m.index : block.length);
    for (const r of rows) {
      assert(fallback.includes(`'${r.name}'`),
        `${r.name} carries ${field} in the DB but is missing from ${mapName} — `
        + `if the DB lookup ever fails it advances nothing, silently, and the `
        + `pillar shows the base class's progression instead`);
    }
  }
});

// ---- tests: the meldshaping pillar (Magic of Incarnum, 2026-12-08) ---------
//
// `meldshaping_advancement` ({advancing_levels}) on the six FULL advancers: each
// passed level counts as a level of the base meldshaper for its meldshaper level
// AND its soulmelds / essentia / chakra binds. `meldshaper_level_rule` on
// Necrocarnate: meldshaper LEVEL only. Every level below was read in the corpus.
const MELD_SPECS = {
  // magic_of_incarnum_oef.txt L13418-13429, table L13485-13498
  'Ironsoul Forgemaster': [2, 3, 4, 5, 6, 7, 8, 9, 10],
  // magic_of_incarnum_oef.txt L14567-14578, table L14606-14630
  'Sapphire Hierarch': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  // magic_of_incarnum_oef.txt L15244-15255, table L15284-15307
  'Soulcaster': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  // magic_of_incarnum_oef.txt L16422-16433 ("except 1st and 6th"), table L16442-16455
  'Totem Rager': [2, 3, 4, 5, 7, 8, 9, 10],
  // magic_of_incarnum_oef.txt L17532-17544, table L17591-17605
  'Witchborn Binder': [1, 3, 5, 7, 9, 10],
  // psionics_of_incarnum.txt L93-100, table L134-168
  'Soul Manifester': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
};

test('meldshaping pillar: the DB ships the corpus-read specs, and only those', (db) => {
  const rows = execAll(db,
    "SELECT name, type, json_extract(data, '$.meldshaping_advancement') AS adv " +
    "FROM entry WHERE json_extract(data, '$.meldshaping_advancement') IS NOT NULL");
  const got = {};
  for (const r of rows) {
    assertEq(r.type, 'prc', `${r.name}: only a prestige class advances a meldshaper`);
    got[r.name] = JSON.parse(r.adv).advancing_levels;
  }
  assertEq(Object.keys(got).sort().join('|'), Object.keys(MELD_SPECS).sort().join('|'),
    'the DB carriers of meldshaping_advancement');
  for (const [name, levels] of Object.entries(MELD_SPECS)) {
    assertEq(JSON.stringify(got[name]), JSON.stringify(levels), `${name} advancing levels`);
  }
  // Necrocarnate: magic_of_incarnum_oef.txt L14045-14051, every level, level only.
  const rule = execAll(db,
    "SELECT name, json_extract(data, '$.meldshaper_level_rule') AS rule, " +
    "json_extract(data, '$.meldshaping_advancement') AS adv FROM entry " +
    "WHERE json_extract(data, '$.meldshaper_level_rule') IS NOT NULL");
  assertEq(rule.map(r => r.name).join('|'), 'Necrocarnate', 'meldshaper_level_rule carriers');
  const r0 = JSON.parse(rule[0].rule);
  assertEq(`${r0.mode}/${r0.counts}/${r0.scope}`, 'full_of_base/class_levels/meldshaping',
    'Necrocarnate rule');
  assert(rule[0].adv == null, 'Necrocarnate must not also carry a full advance');
});

// The functions are lifted out of the real class-picker.js (as loadAdvancement
// does), the counts path included: populateIncarnumCounts, classTableRowAt,
// levelsUpTo, fetchClassTable and the Necrocarnate matcher all run as shipped.
// Stubs: classPool, DB.query (the metadata rows), DB.queryOne (each class's REAL
// blob row, by its real id, from `index`), and a document holding the four
// Equipment fields. classTableRowAt is wrapped to record which row was read.
// opts (2026-12-08, the counters as TOTALS): `feats` (feat-row names, one per
// copy), `race` (#char-race), and `grants` {feats, races}: what the two DB
// queries for "You gain 1 point of essentia." / "essentia pool is permanently
// increased by 1" return.
function loadMeldshaping(rows, pool, index = {}, opts = {}) {
  const src = readSource('class-picker.js');
  const grab = (re, what) => {
    const m = src.match(re);
    if (!m) throw new Error(`could not lift ${what} out of class-picker.js`);
    return m[0];
  };
  const fn = (name) =>
    grab(new RegExp(`function ${name}\\s*\\([\\s\\S]*?[\\r\\n]  \\}`), name);
  const parts = [
    'const _dbMetaCache = new Map(); let _dbMetaLoaded = false;',
    'const classTableCache = new Map();',
    grab(/const _ABILITY_TO_CODE\s*=[\s\S]*?[\r\n]  \};/, '_ABILITY_TO_CODE'),
    grab(/const INCARNUM_CLASSES\s*=[\s\S]*?[\r\n]  \]\);/, 'INCARNUM_CLASSES'),
    grab(/const _FALLBACK_MELDSHAPING_ADVANCERS\s*=[\s\S]*?[\r\n]  \};/,
      '_FALLBACK_MELDSHAPING_ADVANCERS'),
    grab(/const EXTRA_SOULMELD_RE\s*=[^\r\n]*/, 'EXTRA_SOULMELD_RE'),
    grab(/const EXTRA_CHAKRA_BIND_RE\s*=[^\r\n]*/, 'EXTRA_CHAKRA_BIND_RE'),
    grab(/const ESSENTIA_FEAT_SENTENCE\s*=[^\r\n]*/, 'ESSENTIA_FEAT_SENTENCE'),
    grab(/const ESSENTIA_RACE_PHRASE\s*=[^\r\n]*/, 'ESSENTIA_RACE_PHRASE'),
    grab(/const INCARNUM_COUNT_FEATS\s*=[\s\S]*?[\r\n]  \};/, 'INCARNUM_COUNT_FEATS'),
    'let _essentiaNames = null;',
    grab(/const CHAKRA_NAMES\s*=[\s\S]*?\]\);/, 'CHAKRA_NAMES'),
    grab(/const CHAKRA_CELL_RE\s*=[^\r\n]*/, 'CHAKRA_CELL_RE'),
    ...['_normalizeAbility', 'loadDbMetadata', 'getMeldshapingAdvancementSpec',
        'getMeldshaperLevelRule', 'detectMeldshapingAdvancement',
        'pickMeldshapingAdvanceTarget', 'meldshaperLevelOnlyLevels',
        'effectiveMeldshapingClassLevel', 'meldshaperLevelOf',
        'meldshapingIncrementsOf', 'refreshMeldshapingAdvanceTarget',
        'refreshMeldshapingWholeTarget', 'meldshapingFullLevelsTo', 'seedMeldshapingSlots',
        'essentiaGrantNames', 'takenFeatCounts', 'characterRaceName',
        'incarnumGrantCounts', 'incarnumClassCounts', 'writeIncarnumTotals', 'openChakras',
        'refreshAllMeldshaping', 'renderMeldshaperLevel', 'populateIncarnumCounts',
        'classTableRowAt', 'levelsUpTo', 'fetchClassTable'].map(fn),
    // Records the COUNT rows read (a row carrying count columns). The totals
    // writer also reads non-count rows (Totem Rager's, Soulcaster's) to find which
    // classes are count sources; those are not "the counts row".
    'const dormantHeld = () => [];   // no class here is dormant',
    'const __rowCalls = []; const __rowAt = classTableRowAt;',
    'classTableRowAt = function (id, lvl) { const r = __rowAt(id, lvl);',
    '  if (r && r.columns) __rowCalls.push([id, lvl]); return r; };',
    'return { getMeldshapingAdvancementSpec, getMeldshaperLevelRule,',
    '         detectMeldshapingAdvancement, refreshMeldshapingAdvanceTarget,',
    '         effectiveMeldshapingClassLevel, meldshaperLevelOf, refreshAllMeldshaping,',
    '         meldshapingIncrementsOf, openChakras, rowCalls: __rowCalls };',
  ];
  const byId = new Map(Object.values(index).map(r => [r.id, r]));
  const grants = opts.grants || { feats: [], races: [] };
  const DB = {
    isLoaded: () => true,
    query: (sql) => /type = 'feat'/.test(sql) ? grants.feats.map(name => ({ name }))
      : /type = 'race'/.test(sql) ? grants.races.map(name => ({ name })) : rows,
    queryOne: (sql, params) => {
      const r = byId.get(params && params[0]);
      return r && /class_table/.test(sql)
        ? { class_table: r.class_table, variant_of: r.variant_of, source: r.source } : null;
    },
  };
  const field = () => ({ value: '0', title: '', textContent: '', dataset: {},
    addEventListener() {}, dispatchEvent() {} });
  const els = { '#sm-meldshaper-level': field(), '#sm-max-soulmelds': field(),
    '#sm-max-essentia': field(), '#sm-max-binds': field(),
    '#char-race': Object.assign(field(), { value: opts.race || '' }) };
  const featRows = (opts.feats || []).map(value => ({ value }));
  const document = { querySelector: (sel) => els[sel] || null,
    querySelectorAll: (sel) => sel === '#feats-container .feat-entry' ? featRows : [] };
  const A = new Function('window', 'DB', 'classPool', 'document', 'Event',
    parts.join('\n'))({ DB }, DB, () => pool, document, function Event() {});
  return Object.assign(A, { el: els['#sm-meldshaper-level'], els, index });
}

// name -> the class's REAL blob row {id, class_table, variant_of, source}.
function meldIndex(db) {
  const out = {};
  for (const r of execAll(db,
    "SELECT id, name, source, json_extract(data, '$.class_table') AS class_table, " +
    "json_extract(data, '$.variant_of') AS variant_of FROM entry " +
    "WHERE type IN ('class','prc')")) {
    if (!out[r.name]) out[r.name] = r;
  }
  return out;
}

// The real DB rows, in the columns loadDbMetadata reads for this pillar.
function meldRows(db) {
  return execAll(db,
    "SELECT name, type AS entry_type, " +
    "json_extract(data, '$.meldshaping_advancement') AS meldshaping_advancement, " +
    "json_extract(data, '$.meldshaper_level_rule') AS meldshaper_level_rule " +
    "FROM entry WHERE type IN ('class','prc')");
}

// A pool built the way applyClass stamps it: base classes first, then each
// advancer with its detected levels, then the targets refreshed.
function meldPool(A, pool, members) {
  for (const [className, level] of members) {
    // The class's real id when the blob has it (so its real table is read).
    const known = A.index[className];
    const e = { className, classId: known ? known.id : 900000 + pool.length, level };
    const adv = A.detectMeldshapingAdvancement(className, e.classId, level);
    if (adv) {
      e.meldshapingAdvancesLevels = adv.levels;
      e.meldshapingAdvancingLevels = adv.advancingLevels;
    }
    pool.push(e);
  }
  for (const e of pool) A.refreshMeldshapingAdvanceTarget(e);
  A.refreshAllMeldshaping();
  return pool;
}

test('meldshaping pillar: counts row and meldshaper level, on the shipped specs', (db) => {
  const rows = meldRows(db);
  const index = meldIndex(db);
  const run = (members) => {
    const pool = [];
    const A = loadMeldshaping(rows, pool, index);
    meldPool(A, pool, members);
    const nameOf = (id) => (pool.find(e => e.classId === id) || {}).className;
    return { A, pool, row: A.rowCalls.map(c => `${nameOf(c[0])} ${c[1]}`).join(', '),
             ml: A.el.textContent };
  };
  // Totem Rager 6 has passed 2, 3, 4, 5 (it skips 1st and 6th): Totemist 5 counts as 9.
  let r = run([['Totemist', 5], ['Totem Rager', 6]]);
  assertEq(r.row, 'Totemist 9', 'TR 6 raises the Totemist row by four');
  assertEq(r.ml, '9', 'and its meldshaper level');
  assert(/Totemist 5/.test(r.A.el.title) && /Totem Rager \+4/.test(r.A.el.title),
    `the tooltip names its parts: ${r.A.el.title}`);
  // A soulborn's meldshaper level is one-half, rounded down; the row is not halved.
  r = run([['Soulborn', 10], ['Sapphire Hierarch', 4]]);
  assertEq(r.row, 'Soulborn 14', 'the Soulborn row counts every advance');
  assertEq(r.ml, '7', 'meldshaper level (10 + 4) / 2');
  r = run([['Soulborn', 10], ['Sapphire Hierarch', 5]]);
  assertEq(r.ml, '7', '(10 + 5) / 2 rounds down');
  // Necrocarnate: meldshaper LEVEL only, every level; the counts row does not move.
  r = run([['Incarnate', 8], ['Necrocarnate', 3]]);
  assertEq(r.row, 'Incarnate 8', 'Necrocarnate must not raise soulmelds / essentia / binds');
  assertEq(r.ml, '11', 'but it raises meldshaper level by its class level');
  // Epic: counts stop at the table's 20th row, meldshaper level does not.
  r = run([['Totemist', 18], ['Totem Rager', 10]]);
  assertEq(r.row, 'Totemist 20', 'the counts row caps at 20');
  assertEq(r.ml, '26', 'meldshaper level keeps rising (18 + 8)');
  // Witchborn Binder 4 has passed 1 and 3.
  r = run([['Incarnate', 6], ['Witchborn Binder', 4]]);
  assertEq(`${r.row} / ${r.ml}`, 'Incarnate 8 / 8', 'odd-level schedule');
  // No base meldshaper: nothing to advance, no counts written, no level shown.
  r = run([['Wizard', 5], ['Soulcaster', 3]]);
  assertEq(r.row, '', 'no meldshaping class, no counts');
  assertEq(r.ml, '—', 'and no meldshaper level');
  assert(r.pool[1].meldshapingAdvancesTarget == null, 'and no target');
  // Two base meldshapers: one auto-picked target (the first), distinct levels.
  r = run([['Incarnate', 6], ['Totemist', 4], ['Soulcaster', 2]]);
  assertEq(r.pool[2].meldshapingAdvancesTarget, 'Incarnate', 'the first base meldshaper');
  assertEq(r.ml, 'Incarnate 8 / Totemist 4', 'each class keeps its own meldshaper level');
});

test('meldshaping pillar: a base class never advances; a level-only rule never counts', (db) => {
  // Constructed rows: a spec mis-tagged onto a BASE class is dropped, as for
  // every other pillar.
  const A = loadMeldshaping([
    { name: 'Totemist', entry_type: 'class',
      meldshaping_advancement: JSON.stringify({ advancing_levels: [1, 2] }) },
    { name: 'Level Only PrC', entry_type: 'prc',
      meldshaper_level_rule: JSON.stringify({ mode: 'full_of_base', counts: 'class_levels' }) },
    { name: 'Other Mode PrC', entry_type: 'prc',
      meldshaper_level_rule: JSON.stringify({ mode: 'half_of_all_other', counts: 'class_levels' }) },
  ], []);
  assert(A.getMeldshapingAdvancementSpec('Totemist') == null,
    'a base class carries no meldshaping advancement');
  assert(A.getMeldshaperLevelRule('Level Only PrC') != null, 'the rule maps');
  const pool = [];
  const B = loadMeldshaping([
    { name: 'Level Only PrC', entry_type: 'prc',
      meldshaper_level_rule: JSON.stringify({ mode: 'full_of_base', counts: 'class_levels' }) },
    { name: 'Other Mode PrC', entry_type: 'prc',
      meldshaper_level_rule: JSON.stringify({ mode: 'half_of_all_other', counts: 'class_levels' }) },
  ], pool, meldIndex(db));
  meldPool(B, pool, [['Totemist', 4], ['Level Only PrC', 3], ['Other Mode PrC', 5]]);
  assertEq(B.rowCalls.map(c => c[1]).join(','), '4', 'a level-only rule never raises the counts row');
  assertEq(B.el.textContent, '7', 'full_of_base adds its 3 levels; an unread mode adds none');
});

// Necrocarnate's OWN increments (Ryan, 2026-12-08), read from its printed Special
// column by the REAL matcher on the SHIPPED table (the seventh seat: two matchers
// of one cell, test_db's and this one, must each be checked on the real data, or
// they drift with both sides green). Printed: "Extra soulmeld" at 4 / 7 / 10 / 13,
// "Extra chakra bind" at 4 / 8 / 12 (magic_of_incarnum_oef.txt L14057-14083,
// L14109-14114); no essentia (L14023).
test('meldshaping pillar: Necrocarnate adds its printed soulmelds and binds, nothing more', (db) => {
  const rows = meldRows(db);
  const index = meldIndex(db);
  const inc8 = JSON.parse(index['Incarnate'].class_table)
    .find(r => Number(r.level) === 8).columns;
  assert(inc8 && inc8.soulmelds != null && inc8.chakra_binds != null && inc8.essentia != null,
    'Incarnate row 8 prints soulmelds / essentia / chakra binds');
  const run = (n) => {
    const pool = [];
    const A = loadMeldshaping(rows, pool, index);
    meldPool(A, pool, [['Incarnate', 8], ['Necrocarnate', n]]);
    return { rows: A.rowCalls.map(c => c[1]).join(','),
             melds: A.els['#sm-max-soulmelds'].value,
             ess: A.els['#sm-max-essentia'].value,
             binds: A.els['#sm-max-binds'].value };
  };
  const want = { 3: [0, 0], 4: [1, 1], 7: [2, 1], 8: [2, 2], 12: [3, 3], 13: [4, 3] };
  for (const [n, [m, b]] of Object.entries(want)) {
    const r = run(Number(n));
    assertEq(r.rows, '8', `Necrocarnate ${n}: the counts row stays Incarnate 8`);
    assertEq(r.melds, String(Number(inc8.soulmelds) + m), `Necrocarnate ${n}: soulmelds +${m}`);
    assertEq(r.binds, String(Number(inc8.chakra_binds) + b), `Necrocarnate ${n}: binds +${b}`);
    assertEq(r.ess, String(inc8.essentia), `Necrocarnate ${n}: essentia unchanged`);
  }
  // The matcher itself, on the shipped table: once per PHRASE per row (row 4 prints
  // both), and the tier rows ("Chakra bind(s) (...)" at 3 / 8 / 11 / 13) add nothing.
  const A = loadMeldshaping(rows, [], index);
  const at = (name, level) => {
    const inc = A.meldshapingIncrementsOf({ className: name, classId: index[name].id, level });
    return `${inc.soulmelds}/${inc.chakra_binds}`;
  };
  assertEq(at('Necrocarnate', 3), '0/0', 'row 3 is a tier row only');
  assertEq(at('Necrocarnate', 4), '1/1', 'row 4 counts once for EACH phrase');
  assertEq(at('Necrocarnate', 13), '4/3', 'all thirteen rows');
  assertEq(at('Totem Rager', 10), '0/0', 'a full advancer prints neither phrase');
});

// ---- The counters as TOTALS (2026-12-08; Ryan's rulings, ml-LEADS-DESIGN.md C1 / F1) ----
// magic_of_incarnum_oef.txt is the source of every count below; the class rows are
// the blob's own.
// The whole `function NAME(...) { ... }` of a two-space-indented module function.
function extractFunctionSource(src, name) {
  const m = src.match(new RegExp(`function ${name}\\s*\\([\\s\\S]*?[\\r\\n]  \\}`));
  if (!m) throw new Error(`could not lift ${name}`);
  return m[0];
}
function essentiaGrantRows(db) {
  return {
    feats: execAll(db, "SELECT name FROM entry WHERE type = 'feat' AND " +
      "json_extract(data, '$.benefit') LIKE '%You gain 1 point of essentia.%'").map(r => r.name),
    races: execAll(db, "SELECT name FROM entry WHERE type = 'race' AND " +
      "data LIKE '%\"name\": \"Essentia Pool\"%'").map(r => r.name),
  };
}
function meldTotals(db, members, opts = {}) {
  const pool = [];
  const A = loadMeldshaping(meldRows(db), pool, meldIndex(db),
    Object.assign({ grants: essentiaGrantRows(db) }, opts));
  if (opts.preset) for (const [sel, v] of Object.entries(opts.preset)) A.els[sel].value = v;
  meldPool(A, pool, members);
  return { A, melds: A.els['#sm-max-soulmelds'].value, ess: A.els['#sm-max-essentia'].value,
           binds: A.els['#sm-max-binds'].value, ml: A.el.textContent };
}

test('meldshaping totals: the Multiclass Meldshapers example sums every class', (db) => {
  // L1837-1846: a 6th-level incarnate / 6th-level totemist has "a total essentia pool
  // of 10 (6 from your incarnate levels and 4 from your totemist levels)", can "shape
  // four incarnate soulmelds and four totemist soulmelds", and binds "two of your
  // incarnate soulmelds" and "two of your totemist soulmelds".
  const r = meldTotals(db, [['Incarnate', 6], ['Totemist', 6]]);
  assertEq(`${r.melds}/${r.ess}/${r.binds}`, '8/10/4', 'soulmelds / essentia / binds summed');
  assertEq(r.ml, 'Incarnate 6 / Totemist 6', 'meldshaper levels stay distinct (L5118-5122)');
});

test('meldshaping totals: Spinemeld Warrior is a count source and a meldshaper of its own', (db) => {
  // Table 6-7, 7th row "Chakra bind (arms) 2 5 1" (L15871); "Your meldshaper level
  // for these soulmelds equals your spinemeld warrior level" (L15798-15799).
  const r = meldTotals(db, [['Spinemeld Warrior', 7]]);
  assertEq(`${r.melds}/${r.ess}/${r.binds}`, '2/5/1', 'its own row');
  assertEq(r.ml, '7', 'its meldshaper level is its class level');
  const s = meldTotals(db, [['Soulborn', 8], ['Spinemeld Warrior', 7]]);
  assertEq(s.ml, 'Soulborn 4 / Spinemeld Warrior 7', 'distinct from a soulborn\'s half');
});

test('meldshaping totals: essentia-only PrC columns join the pool', (db) => {
  // Umbral Disciple: "Your essentia pool increases in size as you progress in the
  // umbral disciple prestige class, as given on Table 6-9" (L16978-16982); the pool is
  // one sum (L1824-1826). Incandescent Champion prints the column only (L12145-12161).
  const idx = meldIndex(db);
  const col = (n, lv) => JSON.parse(idx[n].class_table).find(x => x.level === lv).columns.essentia;
  const want = col('Soulborn', 8) + col('Umbral Disciple', 3) + col('Incandescent Champion', 2);
  const r = meldTotals(db, [['Soulborn', 8], ['Umbral Disciple', 3], ['Incandescent Champion', 2]]);
  assertEq(r.ess, String(want), 'essentia is the sum of all three rows');
  assert(want > col('Soulborn', 8), 'and the PrCs add something');
});

test('meldshaping totals: feats add their printed counts, per copy', (db) => {
  const g = essentiaGrantRows(db);
  // 28 feats end "You gain 1 point of essentia." (Azure Toughness L3477, ...).
  assertEq(g.feats.length, 28, 'the essentia-line feats');
  const base = meldTotals(db, [['Totemist', 5]]);
  const r = meldTotals(db, [['Totemist', 5]], { feats: ['Azure Toughness', 'Bonus Essentia',
    'Epic Essentia', 'Epic Essentia', 'Bonus Soulmeld (Totemist)', 'Extra Chakra Bind'] });
  // +1 Azure Toughness (L3477); +2 Bonus Essentia, "If you are capable of shaping
  // soulmelds, you instead gain 2" (L3510-3511); +3 per Epic Essentia (L22927).
  assertEq(Number(r.ess) - Number(base.ess), 1 + 2 + 6, 'essentia from the feats');
  // Bonus Soulmeld: "increases by one" (L22919-22920); Extra Chakra Bind: "increases
  // by one" (L22937-22938).
  assertEq(Number(r.melds) - Number(base.melds), 1, 'Bonus Soulmeld +1');
  assertEq(Number(r.binds) - Number(base.binds), 1, 'Extra Chakra Bind +1');
});

test('meldshaping totals: a non-meldshaper\'s feats still make a pool, Bonus Essentia at +1', (db) => {
  // Bonus Essentia "You gain 1 point of essentia" without a soulmeld (L3510).
  const r = meldTotals(db, [['Fighter', 6]], { feats: ['Azure Toughness', 'Bonus Essentia'] });
  assertEq(`${r.melds}/${r.ess}/${r.binds}`, '0/2/0', 'two feats, one point each');
});

test('meldshaping totals: Azurin adds one; a typed value wins', (db) => {
  // "An azurin's essentia pool is permanently increased by 1" (L690-692).
  const base = meldTotals(db, [['Totemist', 5]]);
  const r = meldTotals(db, [['Totemist', 5]], { race: 'Azurin' });
  assertEq(Number(r.ess) - Number(base.ess), 1, 'Azurin +1');
  const t = meldTotals(db, [['Totemist', 5]], { preset: { '#sm-max-essentia': '7' } });
  assertEq(t.ess, '7', 'a value the player typed is not overwritten');
});

test('soulmeld cap: Con - 10 bounds the total; persistent Con only (Ryan, 2026-12-08)', () => {
  // L1858-1864: "Your maximum number of simultaneously shaped soulmelds is equal to
  // your Constitution score -10, or the number indicated in your class table,
  // whichever is less." On the TOTAL: 4 + 4 needs "at least an 18 Constitution"
  // (L1840-1841).
  const eq = readSource('equipment.js');
  const limit = new Function(extractFunctionSource(eq, 'soulmeldLimit') + '; return soulmeldLimit;')();
  assertEq(limit(8, 18), 8, 'Con 18 shapes all eight');
  assertEq(limit(4, 18), 4, 'the class count binds when it is the lesser');
  assertEq(limit(8, 16), 6, 'Con 16 caps the eight at six');
  assertEq(limit(8, 9), 0, 'Con 9 shapes none');
  assertEq(limit(8, null), 8, 'no Con read: the count stands');
  // The score: base + racial + template + persistent rows, no Buff Stack, no Temp.
  const app = readSource('app.js');
  const vals = { 'con-score': '18', 'con-race': '0', 'con-template': '0', 'con-temp': '0' };
  const $ = (sel) => { const k = sel.replace('#', ''); return k in vals ? { value: vals[k] } : null; };
  const score = new Function('$', 'DND35', extractFunctionSource(app, 'getAbilityScore') +
    '; return getAbilityScore;')($, { abilityModifier: s => Math.floor((s - 10) / 2) });
  const noBuffs = { CON: 2 };                 // an item +2
  const cap = () => limit(99, score('CON', noBuffs, { includeTemp: false }));
  assertEq(cap(), 10, 'Con 18 + an item +2 -> cap 10');
  assertEq(limit(99, score('CON', { CON: 6 }, { includeTemp: false })), 14,
    'control: the buffed stack would give 14, so the no-buff stack is what makes 10');
  vals['con-temp'] = '4';
  assertEq(cap(), 10, 'a +4 Temp does not raise it');
  vals['con-temp'] = '-2';
  assertEq(cap(), 10, 'a -2 Temp does not lower it');
  assertEq(score('CON', noBuffs), 18, 'the default (getAbilityMod\'s) still adds Temp');
  assert(/getAbilityScore\("CON", bonuses\.abilitiesNoBuffs,\s*\{ includeTemp: false \}\)/.test(app),
    'recalcAll reads the cap from the no-buff stack without Temp');
});

// ---- Chakra access (lead 5, 2026-12-08: warn, never gate) ----
function openSet(db, members, opts = {}) {
  const pool = [];
  const A = loadMeldshaping(meldRows(db), pool, meldIndex(db), opts);
  meldPool(A, pool, members);
  const o = A.openChakras();
  return o ? [...o].sort().join(',') : null;
}

test('chakra access: each class\'s printed cells, at its OWN level; upgrades are not chakras', (db) => {
  // Totemist: "Totem chakra bind (+1 capacity)" at 2nd, "Chakra binds (crown, feet,
  // hands)" at 5th, "Totem chakra bind (+1 meldshaper level)" at 6th (its table).
  assertEq(openSet(db, [['Totemist', 4]]), 'totem', 'the totem chakra from 2nd');
  assertEq(openSet(db, [['Totemist', 6]]), 'crown,feet,hands,totem',
    'least chakras at 5th; "+1 capacity" / "+1 meldshaper level" open nothing');
  // Ironsoul Forgemaster opens single chakras: "Chakra bind (arms)" 4th, "(waist)" 6th.
  // A full advancer gains no new tiers of the class it advances, so Incarnate 1's
  // own level (crown only at 2nd) decides the incarnate's tiers, not its effective 7.
  assertEq(openSet(db, [['Incarnate', 1], ['Ironsoul Forgemaster', 6]]), 'arms,waist',
    'the advancer\'s own cells; the base class by its own level');
  assertEq(openSet(db, [['Spinemeld Warrior', 7]]), 'arms', 'Spinemeld Warrior: arms at 7th');
  assertEq(openSet(db, [['Fighter', 5]]), null, 'nothing opens a chakra: no warnings at all');
  // No shipped cell prints an upgrade WITHOUT the "Totem" prefix, so a constructed one
  // proves the name filter: "(+1 capacity)" opens nothing, "(crown)" opens the crown.
  const idx = meldIndex(db);
  idx['Upgrade Test PrC'] = { id: 990001, variant_of: null, source: 'test',
    class_table: JSON.stringify([{ level: 1, special: 'Chakra bind (+1 capacity), chakra bind (crown)' }]) };
  const pool = [];
  const U = loadMeldshaping(meldRows(db), pool, idx);
  meldPool(U, pool, [['Upgrade Test PrC', 1]]);
  assertEq([...U.openChakras()].join(','), 'crown', 'an upgrade parenthetical is not a chakra');
  // Open Lesser Chakra: "choose one of the following chakras" (header L3978); Open
  // Heart Chakra [Epic] (header L22940).
  assertEq(openSet(db, [['Fighter', 5]], { feats: ['Open Lesser Chakra (Arms)', 'Open Heart Chakra'] }),
    'arms,heart', 'the feats open their chakras');
});

test('chakra access: a Bound slot warns only when none of its chakras is open', () => {
  const eq = readSource('equipment.js');
  const map = { head: ['Crown', 'Brow'], neck: ['Throat'], totem: ['Totem'] };
  const closed = new Function('SoulmeldEffects',
    extractFunctionSource(eq, 'slotChakras') + '\n' + extractFunctionSource(eq, 'chakraClosed') +
    '; return chakraClosed;')({ chakrasForSlot: (s) => map[s] || [] });
  assert(!closed('head', new Set(['brow'])), 'the head slot is crown OR brow');
  assert(closed('neck', new Set(['crown', 'feet', 'hands'])), 'throat not open: warns');
  assert(!closed('totem', new Set(['totem'])), 'the totem is open');
  assert(!closed('neck', null), 'nothing in the build opens chakras: no warning');
  assert(!closed('ring', new Set(['crown'])), 'a slot with no chakra never warns');
});

// ---- Per-level allocation between two base meldshapers (lead 6, Ryan: A2) ----
// "you must decide to which class to add each level for the purpose of determining
// your essentia pool, meldshaper level, and the number of soulmelds and chakra binds
// available" (Ironsoul Forgemaster, magic_of_incarnum_oef.txt L13425-13429; every
// full advancer prints it).
test('meldshaping per-level slots: two base meldshapers split an advancer by level', (db) => {
  const idx = meldIndex(db);
  const col = (n, lv, k) => JSON.parse(idx[n].class_table).find(x => x.level === lv).columns[k];
  // One base meldshaper: no slots, the whole PrC to its one target (as before).
  let pool = [];
  let A = loadMeldshaping(meldRows(db), pool, idx);
  meldPool(A, pool, [['Totemist', 5], ['Totem Rager', 6]]);
  assert(pool[1].meldshapingSlots === undefined, 'one meldshaper: no per-level slots');
  // Two: Totem Rager 6 has passed 2, 3, 4, 5; each is a slot, defaulting to its target.
  pool = [];
  A = loadMeldshaping(meldRows(db), pool, idx);
  meldPool(A, pool, [['Totemist', 5], ['Incarnate', 4], ['Totem Rager', 6]]);
  const tr = pool[2];
  assertEq((tr.meldshapingSlots || []).map(s => `${s.prcLevel}:${s.targets[0]}`).join(','),
    '2:Totemist,3:Totemist,4:Totemist,5:Totemist', 'seeded to the whole-PrC target');
  assertEq(A.el.textContent, 'Totemist 9 / Incarnate 4', 'all four levels to the totemist');
  // The player gives 4th and 5th to the incarnate.
  tr.meldshapingSlots[2].targets = ['Incarnate'];
  tr.meldshapingSlots[3].targets = ['Incarnate'];
  A.refreshMeldshapingAdvanceTarget(tr);
  assertEq(tr.meldshapingSlots.map(s => s.targets[0]).join(','),
    'Totemist,Totemist,Incarnate,Incarnate', 'the picks survive a reseed');
  A.refreshAllMeldshaping();
  assertEq(A.el.textContent, 'Totemist 7 / Incarnate 6', 'each class counts its own levels');
  const want = col('Totemist', 7, 'essentia') + col('Incarnate', 6, 'essentia');
  assertEq(A.els['#sm-max-essentia'].value, String(want), 'the pool sums the two allocated rows');
  // A slot above the PrC's level does not count.
  tr.level = 4;
  assertEq(String(A.effectiveMeldshapingClassLevel(pool[1])), '5', 'the 5th-level slot needs 5th level');
  tr.level = 6;
  // Remove the incarnate: no second meldshaper, no slots, everything back to the totemist.
  pool.splice(1, 1);
  A.refreshMeldshapingAdvanceTarget(tr);
  assert(tr.meldshapingSlots === undefined, 'one meldshaper left: slots dropped');
  assertEq(String(A.effectiveMeldshapingClassLevel(pool[0])), '9', 'the whole PrC to the totemist');
});

test('meldshaping per-level slots: saved, loaded, kept, merged and drawn', () => {
  const src = readSource('class-picker.js');
  assert(/meldshapingSlots:\s+e\.meldshapingSlots,/.test(src), 'collectData saves the slots');
  assert((src.match(/meldshapingSlots:\s+stub\.meldshapingSlots\s+\|\| undefined,/g) || []).length === 2,
    'both load stubs restore them');
  assert(/'meldshapingAdvancesTarget',\s*'meldshapingSlots',/.test(src), 'a stamp key');
  assert(/entry\.meldshapingSlots = kept\.meldshapingSlots\.map/.test(src), 'kept on re-apply');
  assert(/out\.meldshapingSlots = other\.meldshapingSlots\.slice\(\)/.test(src), 'the gestalt merge');
  const choosers = extractFunctionBody(src, 'renderAdvancerChoosers');
  assert(choosers.indexOf('renderMeldshapingChooser') >= 0 &&
         choosers.indexOf('renderMeldshapingChooser') < choosers.indexOf('if (!advancers.length) return;'),
    'the meld chooser is drawn even with no spell advancer');
  const slot = extractFunctionBody(src, 'renderChoiceSlot');
  assert(/opts && opts\.group/.test(slot) && /opts && opts\.onChange/.test(slot),
    'renderChoiceSlot is reused (group suffix, change hook), not copied');
  assert(/renderChoiceSlot\(slotRow, adv, slot, candidates, null, \{ group: 'meld', onChange \}\)/
    .test(extractFunctionBody(src, 'renderMeldshapingChooser')), 'the meld chooser calls it');
});

test('meldshaping pillar: wired at every site the mystery pillar is', () => {
  const cp = readSource('class-picker.js');
  const need = [
    // remove-class reset, save stub, both load stubs, stamp keys, stamp, kept target,
    // the gestalt merge, the refresh chain and the post-load reconcile.
    [/e\.meldshapingAdvancesTarget = null;/, 'remove-class resets the target'],
    [/meldshapingAdvancesLevels:\s+e\.meldshapingAdvancesLevels,/, 'the save stub'],
    [/meldshapingAdvancesTarget:\s+stub\.meldshapingAdvancesTarget\s+\|\| undefined,[\s\S]*meldshapingAdvancesTarget:\s+stub\.meldshapingAdvancesTarget\s+\|\| undefined,/,
      'both load stubs'],
    [/'meldshapingAdvancesLevels', 'meldshapingAdvancingLevels', 'meldshapingAdvancesTarget'/,
      'ADVANCEMENT_STAMP_KEYS'],
    [/entry\.meldshapingAdvancesLevels = meldadv\.levels;/, 'stampAdvancement'],
    [/meldshapingAdvancesTarget: prev\.meldshapingAdvancesTarget,/, 'the kept target'],
    [/out\.meldshapingAdvancesTarget = other\.meldshapingAdvancesTarget;/, 'the gestalt merge'],
    [/function refreshAllSpellTabs\(\)[\s\S]*?refreshMeldshapingAdvanceTarget\(e\)[\s\S]*?refreshAllMeldshaping\(\);/,
      'refreshAllSpellTabs'],
    [/function reconcileClassPillars\(\)[\s\S]*?refreshAllMeldshaping\(\);/, 'reconcileClassPillars'],
  ];
  for (const [re, what] of need) assert(re.test(cp), `meldshaping pillar not wired: ${what}`);
  const eq = readSource('equipment.js');
  assert(/id="sm-meldshaper-level"/.test(eq), 'the Equipment tab has no Meldshaper Level span');
});

// ---- tests: "one of" spell advancement (advancement.choice = 'one') ------
//
// Two entries in an advancement spec's `types` mean DUAL-track: one class of
// EACH type, every level (Mystic Theurge). Sanctified Mind (Lords of Madness)
// prints "+1 level of existing divine spellcasting class or manifesting
// class" — ONE class, divine OR psionic — and there was no way to say that.
// The DB marks such a spec `choice: "one"`; the picker runs it down the
// single-track path 'any' already uses, narrowed to the listed types.
//
// No entry in the blob carries `choice` yet, so every spec here is
// CONSTRUCTED and fed through a stub DB — these tests must not start passing
// or failing because of what the database happens to ship.
//
// Same approach as loadFindReplacement: the functions are lifted out of the
// real source text, so this is the shipped code, not a copy. Only the leaves
// that reach the DOM or the class table (classPool, levelsUpTo, …) are stubs.
function loadAdvancement(specs, pool, opts = {}) {
  // opts.noSlots: class names with no spell slots at their level (Spellthief 1,
  // Paladin 3). opts.virtualPool: the target pool also holds these virtual
  // members (hand-added panels) after the classes, as advanceTargetPool does.
  const noSlots = new Set(opts.noSlots || []);
  const virtualPool = opts.virtualPool || [];
  const src = readSource('class-picker.js');
  const grab = (re, what) => {
    const m = src.match(re);
    if (!m) throw new Error(`could not lift ${what} out of class-picker.js`);
    return m[0];
  };
  const fn = (name) =>
    grab(new RegExp(`function ${name}\\s*\\([\\s\\S]*?[\\r\\n]  \\}`), name);
  // The per-track helpers (Dragon #313's Mind Mage, 2026-12-01), lifted when the
  // picker has them. The functions above call them, so one going missing still
  // fails loudly, as a ReferenceError naming it; lifting them optionally is what
  // lets the per-track tests below be run against a picker that predates them
  // and fail there for the behaviour, not for the harness.
  const fnIfPresent = (name) =>
    (new RegExp(`function ${name}\\s*\\(`).test(src) ? fn(name) : '');
  const parts = [
    'const _dbMetaCache = new Map(); let _dbMetaLoaded = false;',
    'const _FALLBACK_SPELLCASTING_TYPE = {}, _FALLBACK_CASTER_STYLE = {},',
    '      _FALLBACK_HARDCODED_ADVANCERS = {};',
    grab(/const _ABILITY_TO_CODE\s*=[\s\S]*?[\r\n]  \};/, '_ABILITY_TO_CODE'),
    grab(/const INVOCATION_STACKING_SPELL_TYPES\s*=[^\r\n]*/, 'INVOCATION_STACKING_SPELL_TYPES'),
    ...['_normalizeAbility', 'loadDbMetadata', 'getClassType', 'getCasterStyle',
        'getAdvancementSpec', 'classHasOwnSpellsPerDay',
        'detectSpellAdvancement', 'pickAdvanceTarget', 'seedAdvancementSlots',
        'eligibleTargetsForType', 'advanceTypeMatches', 'advancerIsAmbiguous',
        'promoteAdvancerIfAmbiguous', 'refreshAdvanceTargets', 'targetTypes',
        'canCastNow', 'effectiveSpellLevel', 'effectiveInvocationLevel'].map(fn),
    ...['advanceLevelsFor', 'typesAdvancingAt', 'slotTargetAdvancesAt',
        'lacksPerTrackStamp'].map(fnIfPresent),
    // The non-class casting sources (virtualCasters) read the DOM; this harness
    // stands them in as plain members (opts.virtualPool), after the classes.
    'const advanceTargetPool = () => classPool().concat(virtualPool);',
    // No class here is dormant (dormant classes have their own tests).
    'const dormantHeld = () => [];',
    // Racial / monster casting that stacks into a class reads the DOM too.
    'const stackedCasterLevels = () => 0;',
    'return { getAdvancementSpec, detectSpellAdvancement,',
    '         eligibleTargetsForType, refreshAdvanceTargets, canCastNow,',
    '         effectiveSpellLevel, effectiveInvocationLevel,',
    '         lacksPerTrackStamp: typeof lacksPerTrackStamp === "function"',
    '           ? lacksPerTrackStamp : undefined };',
  ];
  // One row per class, in the column shape loadDbMetadata SELECTs.
  const rows = Object.entries(specs).map(([name, s]) => ({
    name, entry_type: s.entry_type || 'prc',
    class_type: s.class_type || null,
    advancement: s.advancement ? JSON.stringify(s.advancement) : null,
  }));
  const DB = { isLoaded: () => true, query: () => rows };
  const levelsUpTo = (id, level) =>
    Array.from({ length: level }, (_, i) => ({ level: i + 1, special: '' }));
  // A manifester has no spells_per_day row, so the has-slots test plain 'any'
  // auto-picks by is false for it — as it is against the real table.
  const getSpellcastingDataAtLevel = (id) =>
    pool.some(e => e.classId === id && e.className !== 'Psion'
                   && !noSlots.has(e.className)) ? {} : null;
  return new Function('window', 'DB', 'classPool', 'fetchClassTable',
    'levelsUpTo', 'getSpellcastingDataAtLevel', 'virtualPool', parts.join('\n'))(
    { DB }, DB, () => pool, () => [], levelsUpTo, getSpellcastingDataAtLevel, virtualPool);
}

const ONE_OF_SPECS = {
  Cleric: { entry_type: 'class', class_type: 'divine' },
  Psion:  { entry_type: 'class', class_type: 'psionic' },
  Wizard: { entry_type: 'class', class_type: 'arcane' },
  'One-Of PrC': { advancement: {
    types: ['divine', 'psionic'], advances_all_levels: true, choice: 'one' } },
  'Dual PrC': { advancement: {
    types: ['divine', 'psionic'], advances_all_levels: true } },
  'Any PrC': { advancement: { types: ['any'], advances_all_levels: true } },
};

// Stand up an advancer entry the way applyClass does, from the real
// detectSpellAdvancement result, and append it to the pool.
function addAdvancer(A, pool, className, level) {
  const adv = A.detectSpellAdvancement(className, 900, level);
  assert(adv, `${className} should resolve as a spell advancer`);
  const entry = { className, classId: 900, level,
    advancesTypes: adv.types, advancesLevels: adv.levels,
    advancingLevels: adv.advancingLevels };
  if (adv.oneOf) entry.advancesOneOf = adv.oneOf;
  // As stampAdvancement copies it (asserted in the per-track tests below).
  if (adv.advancingLevelsByType) entry.advancingLevelsByType = adv.advancingLevelsByType;
  pool.push(entry);
  return entry;
}

test('advancement choice: the spec mapping carries `choice` through', () => {
  const A = loadAdvancement(ONE_OF_SPECS, []);
  const one = A.getAdvancementSpec('One-Of PrC');
  assertEq(one.choice, 'one', 'choice must survive the snake→camel mapping');
  assertEq(one.types.join(','), 'divine,psionic', 'types are left as shipped');
  assert(one.advancesAllLevels === true, 'the rest of the spec still maps');
  assert(A.getAdvancementSpec('Dual PrC').choice === undefined,
    'a spec without `choice` must not grow one');
  // The entry-side half: applyClass stamps it and the save stub keeps it —
  // without the stub line a reloaded one-of reverts to an unrestricted 'any'.
  const cp = readSource('class-picker.js');
  assert(/if \(adv\.oneOf\) entry\.advancesOneOf = adv\.oneOf;/.test(cp),
    'applyClass must copy the detected oneOf onto the entry');
  assertEq((cp.match(/advancesOneOf:\s+(?:e|stub)\.advancesOneOf/g) || []).length,
    3, 'advancesOneOf must be in mapEntryToStub and both hydrateStub branches');
});

test('advancement choice: one-of is ONE track with every listed type eligible', () => {
  const pool = [
    { className: 'Cleric', classId: 1, level: 5 },
    { className: 'Psion',  classId: 2, level: 5 },
  ];
  const A = loadAdvancement(ONE_OF_SPECS, pool);
  const e = addAdvancer(A, pool, 'One-Of PrC', 4);
  assertEq(e.advancesTypes.length, 1, 'one track, not one per listed type');
  assertEq(e.advancesLevels, 4, 'still +1 per PrC level');
  const eligible = e.advancesTypes.map(
    t => A.eligibleTargetsForType(e, t).map(x => x.className).join(','));
  assertEq(eligible.join('|'), 'Cleric,Psion',
    'the single track offers both the divine caster and the manifester');
  // Two eligible targets promote it to per-level allocation, exactly like an
  // ambiguous 'any' advancer — and each level advances ONE class. Dual-track
  // would have seeded two targets per slot.
  A.refreshAdvanceTargets(e);
  assert(e.perLevelChoice === true, 'two eligible targets => per-level choice');
  assertEq(e.advancementSlots.length, 4, 'one slot per advancing level');
  for (const s of e.advancementSlots) {
    assertEq(s.targets.join(','), 'Cleric',
      `L${s.prcLevel} must advance exactly one class`);
  }
});

test('advancement choice: one-of rejects a class outside the listed types', () => {
  const pool = [{ className: 'Wizard', classId: 3, level: 5 }];
  const A = loadAdvancement(ONE_OF_SPECS, pool);
  const e = addAdvancer(A, pool, 'One-Of PrC', 4);
  assertEq(A.eligibleTargetsForType(e, e.advancesTypes[0]).length, 0,
    'an arcane caster is not a divine-or-psionic target');
  A.refreshAdvanceTargets(e);
  assert(e.advancesTargets.length === 1 && e.advancesTargets[0] === null,
    `no target should be picked, got ${JSON.stringify(e.advancesTargets)}`);
  // The filter is the ONLY difference from 'any': the same wizard IS a
  // target for an unrestricted 'any' advancer.
  const pool2 = [{ className: 'Wizard', classId: 3, level: 5 }];
  const A2 = loadAdvancement(ONE_OF_SPECS, pool2);
  const any = addAdvancer(A2, pool2, 'Any PrC', 4);
  A2.refreshAdvanceTargets(any);
  assertEq(any.advancesTargets.join(','), 'Wizard', "plain 'any' is unchanged");
  // And a lone manifester is picked, though it has no spell slots — the
  // has-slots test plain 'any' auto-picks by would have skipped it.
  const pool3 = [{ className: 'Psion', classId: 2, level: 5 }];
  const A3 = loadAdvancement(ONE_OF_SPECS, pool3);
  const p = addAdvancer(A3, pool3, 'One-Of PrC', 4);
  A3.refreshAdvanceTargets(p);
  assertEq(p.advancesTargets.join(','), 'Psion', 'a lone manifester is a target');
});

test('advancement choice: two types WITHOUT `choice` are still dual-track', () => {
  const pool = [
    { className: 'Cleric', classId: 1, level: 5 },
    { className: 'Psion',  classId: 2, level: 5 },
  ];
  const A = loadAdvancement(ONE_OF_SPECS, pool);
  const e = addAdvancer(A, pool, 'Dual PrC', 4);
  assertEq(e.advancesTypes.join(','), 'divine,psionic', 'one track per type');
  assert(e.advancesOneOf === undefined, 'no one-of restriction without `choice`');
  A.refreshAdvanceTargets(e);
  assertEq(e.advancesTargets.join(','), 'Cleric,Psion',
    'each type advances its own class');
  assert(!e.perLevelChoice, 'one candidate per type leaves nothing to choose');
});

// ---- Per-track advancement (Dragon #313's Mind Mage, 2026-12-01) ----------
// The Mind Mage advances its two tracks on DIFFERENT levels. Its printed table
// (_corpus_cache/dragon_magazine_313_img.txt L57-68) puts "+1 level of existing
// class" in the spells column at 1st, 3rd and 5th-10th, and in the power points
// column at 2nd and 4th-10th. One shared non_advancing_levels list cannot hold
// that, so the DB ships one list per track (Ryan: "Add a per-type spec now").
const MIND_MAGE_ADVANCEMENT = {
  types: ['arcane', 'psionic'], advances_all_levels: true,
  non_advancing_levels: [],
  non_advancing_levels_by_type: { arcane: [2, 4], psionic: [1, 3] },
};
const PER_TRACK_SPECS = {
  Wizard:   { entry_type: 'class', class_type: 'arcane' },
  Sorcerer: { entry_type: 'class', class_type: 'arcane' },
  Psion:    { entry_type: 'class', class_type: 'psionic' },
  'Mind Mage': { advancement: MIND_MAGE_ADVANCEMENT },
  // The same two tracks on one shared schedule: what every other advancer is.
  'Dual PrC': { advancement: { types: ['arcane', 'psionic'], advances_all_levels: true } },
};
// Key order is not data; compare the lists by track.
const byTrack = (o) => JSON.stringify(Object.keys(o || {}).sort().map(k => [k, o[k]]));

test('advancement per-track: both Mind Mages ship the per-track schedule', (db) => {
  const rows = execAll(db,
    "SELECT source, json_extract(data, '$.advancement') AS adv FROM entry " +
    "WHERE type = 'prc' AND name = 'Mind Mage' ORDER BY source");
  assertEq(rows.map(r => r.source).join(' | '), 'Dragon Magazine #313 | Homebrew',
    'the printing and the 3.5 conversion are both in the DB, kept apart');
  for (const r of rows) {
    const a = JSON.parse(r.adv || 'null') || {};
    assertEq(byTrack(a.non_advancing_levels_by_type),
      byTrack(MIND_MAGE_ADVANCEMENT.non_advancing_levels_by_type),
      `${r.source}: arcane skips 2nd and 4th, psionic skips 1st and 3rd`);
    assertEq(JSON.stringify(a.non_advancing_levels), '[]',
      `${r.source}: no level advances neither track`);
    assertEq((a.types || []).join(','), 'arcane,psionic', `${r.source}: two tracks`);
  }
});

test('advancement per-track: each target takes its own track\'s count', () => {
  // [Mind Mage level, arcane credit, psionic credit], read off the printed table.
  const EXPECT = [[1, 1, 0], [2, 1, 1], [3, 2, 1], [4, 2, 2], [5, 3, 3], [10, 8, 8]];
  for (const [ml, arc, psi] of EXPECT) {
    const pool = [
      { className: 'Wizard', classId: 1, level: 5 },
      { className: 'Psion',  classId: 2, level: 5 },
    ];
    const A = loadAdvancement(PER_TRACK_SPECS, pool);
    const e = addAdvancer(A, pool, 'Mind Mage', ml);
    A.refreshAdvanceTargets(e);
    assertEq(e.advancesTargets.join(','), 'Wizard,Psion', `ML ${ml}: one target per track`);
    assert(!e.perLevelChoice, `ML ${ml}: one candidate per track leaves nothing to allocate`);
    assertEq(A.effectiveSpellLevel(pool[0]) - 5, arc,
      `ML ${ml}: the wizard gains the arcane track's levels`);
    assertEq(A.effectiveSpellLevel(pool[1]) - 5, psi,
      `ML ${ml}: the psion gains the psionic track's levels`);
  }
});

test('advancement per-track: Quellthik manifests at 8th, as Dragon #313 prints', () => {
  // dragon_magazine_313_img.txt L90: the 5th-level wizard / 5th-level psion /
  // 5th-level mind mage Quellthik's "manifester level is 8th": psion 5 plus
  // the three Mind Mage levels on the psionic track (2nd, 4th, 5th).
  const pool = [
    { className: 'Wizard', classId: 1, level: 5 },
    { className: 'Psion',  classId: 2, level: 5 },
  ];
  const A = loadAdvancement(PER_TRACK_SPECS, pool);
  const e = addAdvancer(A, pool, 'Mind Mage', 5);
  A.refreshAdvanceTargets(e);
  assertEq(A.effectiveSpellLevel(pool[1]), 8, 'Quellthik\'s manifester level');
  assertEq(A.effectiveSpellLevel(pool[0]), 8, 'and his wizard has its three (1st, 3rd, 5th)');
});

test('advancement per-track: per-level slots hold only the tracks that advance there', () => {
  const pool = [
    { className: 'Wizard', classId: 1, level: 5 },
    { className: 'Psion',  classId: 2, level: 5 },
  ];
  const A = loadAdvancement(PER_TRACK_SPECS, pool);
  const e = addAdvancer(A, pool, 'Mind Mage', 5);
  A.refreshAdvanceTargets(e);
  assertEq(e.advancesTargets.join(','), 'Wizard,Psion', 'classic first: one target per track');
  // A second arcane class makes the arcane track a choice: the entry is promoted
  // to per-level allocation, and the whole-PrC picks are carried into the slots.
  const sorc = { className: 'Sorcerer', classId: 3, level: 5 };
  pool.splice(1, 0, sorc);
  A.refreshAdvanceTargets(e);
  assert(e.perLevelChoice === true, 'two arcane classes => per-level allocation');
  const slots = () => e.advancementSlots
    .map(s => `${s.prcLevel}:${(s.targets || []).join('+')}`).join(' ');
  assertEq(slots(), '1:Wizard 2:Psion 3:Wizard 4:Psion 5:Wizard+Psion',
    'the 1st and 3rd advance only arcane, the 2nd and 4th only psionic');
  const eff = (n) => A.effectiveSpellLevel(pool.find(p => p.className === n)) - 5;
  assertEq(`${eff('Wizard')}/${eff('Sorcerer')}/${eff('Psion')}`, '3/0/3', 'credits at ML 5');
  // A pick on the right track survives a refresh.
  e.advancementSlots[2].targets = ['Sorcerer'];
  A.refreshAdvanceTargets(e);
  assertEq(slots(), '1:Wizard 2:Psion 3:Sorcerer 4:Psion 5:Wizard+Psion',
    'the 3rd level moved to the sorcerer');
  assertEq(`${eff('Wizard')}/${eff('Sorcerer')}/${eff('Psion')}`, '2/1/3', 'and the credit with it');
  // A save from before the sheet read per-track lists can hold the psion in an
  // arcane-only slot; it is not a pick the book allows, and a refresh drops it.
  e.advancementSlots[0].targets = ['Wizard', 'Psion'];
  A.refreshAdvanceTargets(e);
  assertEq(e.advancementSlots[0].targets.join('+'), 'Wizard', 'the psion is not a 1st-level pick');
  assertEq(eff('Psion'), 3, 'and gains nothing from it');
});

test('advancement per-track: only the arcane track stacks with a warlock (CArc p.18)', () => {
  // A warlock's blast and invocations count "+1 level of existing arcane
  // spellcasting class" levels (effectiveInvocationLevel). A Mind Mage's
  // psionic-only levels are not those. No class_type: the warlock is no target.
  const run = (prc, lvl) => {
    const pool = [
      { className: 'Wizard',  classId: 1, level: 5 },
      { className: 'Psion',   classId: 2, level: 5 },
      { className: 'Warlock', classId: 4, level: 5 },
    ];
    const A = loadAdvancement(PER_TRACK_SPECS, pool);
    const e = addAdvancer(A, pool, prc, lvl);
    A.refreshAdvanceTargets(e);
    return A.effectiveInvocationLevel(pool[2]);
  };
  assertEq(run('Mind Mage', 2), 6, 'ML 2: the 1st advanced arcane, the 2nd psionic');
  assertEq(run('Mind Mage', 10), 13, 'ML 10: the eight arcane levels');
  assertEq(run('Dual PrC', 4), 9, 'a shared schedule still stacks every level');
});

test('advancement per-track: stamped, saved and re-stamped with the entry', () => {
  const cp = readSource('class-picker.js');
  assert(/if \(adv\.advancingLevelsByType\) entry\.advancingLevelsByType = adv\.advancingLevelsByType;/
    .test(cp), 'stampAdvancement must copy the per-track lists onto the entry');
  const keys = (cp.match(/const ADVANCEMENT_STAMP_KEYS = \[[\s\S]*?\];/) || [''])[0];
  assert(keys.includes("'advancingLevelsByType'"),
    'ADVANCEMENT_STAMP_KEYS must clear the lists a re-stamp replaces');
  // A load does not re-stamp, so the lists ride in the save stub.
  assertEq((cp.match(/advancingLevelsByType:\s+(?:e|stub)\.advancingLevelsByType/g) || []).length,
    3, 'advancingLevelsByType must be in mapEntryToStub and both hydrateStub branches');
  // A save made before the sheet read per-track lists credits both tracks the
  // one shared count; syncClassStamps re-stamps such an entry once.
  assert(/have === s\.total && !lacksPerTrackStamp\(raw\)/.test(cp),
    'syncClassStamps must re-stamp an entry saved without its per-track lists');
  const A = loadAdvancement(PER_TRACK_SPECS, []);
  assert(typeof A.lacksPerTrackStamp === 'function', 'class-picker must define lacksPerTrackStamp');
  const old = { className: 'Mind Mage', advancesTypes: ['arcane', 'psionic'], advancesLevels: 5 };
  assert(A.lacksPerTrackStamp(old) === true, 'an old Mind Mage save is re-stamped');
  assert(A.lacksPerTrackStamp(Object.assign({}, old,
    { advancingLevelsByType: { arcane: [1, 3, 5], psionic: [2, 4, 5] } })) === false,
    'once stamped, it is not re-stamped again');
  assert(A.lacksPerTrackStamp({ className: 'Dual PrC', advancesTypes: ['arcane', 'psionic'],
    advancesLevels: 5 }) === false, 'no other advancer is ever re-stamped by it');
});

test('advancement per-track: only a declared schedule makes per-track lists (DB-wide)', (db) => {
  // Every advancer in the DB, through the real detector: the per-track lists
  // appear exactly where a spec declares them, and every other advancer keeps
  // one shared count equal to its advancing levels (the shape the rest of the
  // picker assumed before per-track schedules existed).
  const rows = execAll(db,
    "SELECT name, json_extract(data, '$.advancement') AS adv FROM entry " +
    "WHERE type = 'prc' AND json_extract(data, '$.advancement') IS NOT NULL");
  const specs = {};
  for (const r of rows) specs[r.name] = { advancement: JSON.parse(r.adv) };
  const A = loadAdvancement(specs, []);
  let checked = 0;
  const made = new Set();
  for (const name of Object.keys(specs)) {
    for (let lvl = 1; lvl <= 10; lvl++) {
      const d = A.detectSpellAdvancement(name, 900, lvl);
      if (!d) continue;
      checked++;
      if (d.advancingLevelsByType) { made.add(name); continue; }
      assertEq(d.levels, (d.advancingLevels || []).length,
        `${name} ${lvl}: one shared count, equal to its advancing levels`);
    }
  }
  const declared = Object.keys(specs)
    .filter(n => specs[n].advancement.non_advancing_levels_by_type).sort();
  assertEq([...made].sort().join(', '), declared.join(', '),
    'per-track lists come only from a declared per-track schedule');
  assertGE(checked, 500, 'the detector resolved the DB\'s advancers');
});

test('containers: identical bags are PACKED, and never split an item', () => {
  const src = readSource('containers.js');
  const w = {};
  new Function('window', 'DB', src)(w, undefined);
  const C = w.Containers;
  assert(typeof C.pack === 'function', 'containers.js must expose pack()');

  const bags = (n, limit) => Array.from({ length: n }, () =>
    ({ limit, contents: 0, items: [], overflow: [] }));
  const items = (pairs) => pairs.map(([name, wt]) => ({ name, w: wt }));

  // 400 lb across two 250 lb bags. Pooled into one this was 400/250 and
  // reported a rupture; distributed it fits with room to spare.
  let b = bags(2, 250);
  C.pack(b, items([['Anvil', 150], ['Ingots', 120], ['Ore', 80], ['Statue', 50]]));
  assert(b.every(x => x.contents <= 250),
    `both bags must stay within limit, got ${b.map(x => x.contents)}`);
  assert(b[0].contents + b[1].contents === 400, 'all 400 lb must be placed');
  assert(b.every(x => x.overflow.length === 0), 'nothing should overflow here');

  // NO ITEM IS SPLIT: every item appears exactly once, whole.
  const placed = b.flatMap(x => x.items).sort();
  assert(placed.length === 4 && new Set(placed).size === 4,
    `each item must land in exactly one bag, got ${JSON.stringify(placed)}`);

  // 600 lb into 500 lb of capacity. One bag must absorb the excess — NOT all
  // of them. The naive "put it in whichever is emptiest right now" ruptured
  // both (280 / 320); a bag of holding rupturing destroys its contents, so
  // this distinction is the point of the test.
  b = bags(2, 250);
  C.pack(b, items([['Marble', 200], ['Anvil', 150], ['Ingots', 120],
                   ['Ore', 80], ['Statue', 50]]));
  const over = b.filter(x => x.contents > 250);
  assert(over.length === 1,
    `exactly one bag may exceed its limit, got ${b.map(x => x.contents)}`);
  assert(b.reduce((n, x) => n + x.contents, 0) === 600,
    'no weight may be lost — everything is still being carried');
  assert(over[0].overflow.length > 0 && over[0].overflow.every(n => typeof n === 'string'),
    'the over-capacity bag must NAME what would not fit');
  // The bag that is not over should be packed tight rather than half empty.
  const under = b.find(x => x.contents <= 250);
  assert(under.contents >= 230,
    `the in-limit bag should be well filled, got ${under.contents}`);

  // A limitless container (portable hole) swallows everything.
  const hole = bags(1, null);
  C.pack(hole, items([['Siege Engine', 5000]]));
  assert(hole[0].contents === 5000 && hole[0].overflow.length === 0,
    'a null limit is unbounded');
});

test('containers: the DB still carries the Bag of Holding capacity table', (db) => {
  const row = execOne(db,
    "SELECT json_extract(data, '$.tables') AS t FROM entry "
    + "WHERE type IN ('item','gear') AND name = 'Bag of Holding' LIMIT 1");
  assert(row && row.t, 'Bag of Holding must carry its types table');
  const tbl = (JSON.parse(row.t) || []).find(
    x => /bag of holding types/i.test(x.caption || ''));
  assert(tbl, 'the "Bag of Holding Types" table is what containers.js reads');
  assert(tbl.rows.length === 4, `expected 4 bag types, got ${tbl.rows.length}`);
  // The columns containers.js keys off, by the names it matches on.
  for (const want of ['bag type', 'bag weight', 'contents weight', 'contents volume']) {
    assert(tbl.columns.some(c => new RegExp(want, 'i').test(c)),
      `column matching "${want}" missing — containers.js reads it by name`);
  }
  // Type I is the fallback for an unlabelled bag; its limit is the one a
  // player is most likely to be warned against.
  assert(/250/.test(tbl.rows[0].join(' ')),
    'Type I should carry a 250 lb. contents limit');
});

test('rebuild-killer: magic-item weight counted in both weight calcs', () => {
  // Pre-2026-05-18, equipment.js#recalcWeight + character.js's
  // mirror summed gear + armor + shield + coins but skipped the
  // .mi-weight inputs on .magic-item-entry rows. A +5 plate cloak
  // (5 lb) or other worn magic items silently dropped off the load
  // — the displayed Total Weight + the load-category penalty BOTH
  // ignored them. Both calcs must scan #magic-items-container.
  // Since 2026-08-22 there is ONE calc (equipment.js#carriedWeight) and
  // character.js calls it — so the magic-item term only has to exist once,
  // and the guard above proves character.js does not sum anything itself.
  {
    const src = readSource('equipment.js');
    assert(/#magic-items-container.*\.magic-item-entry/.test(src) ||
           /magic-items-container[^]*magic-item-entry/.test(src),
      `equipment.js: weight calc does not sum .mi-weight inputs from ` +
      `#magic-items-container — magic-item weight silently drops off ` +
      `encumbrance.`);
    assert(/\.mi-weight/.test(src),
      `equipment.js: no .mi-weight selector in source — magic-item ` +
      `weight column is not consulted by the weight calc.`);
  }
  // Live recalc trigger on edit: the .mi-weight input listener must
  // be wired so editing weight live-updates Total Weight (matches
  // the .gear-weight pattern).
  const eq = readSource('equipment.js');
  assert(/\.mi-weight[^]{0,80}addEventListener\(['"]input['"]\s*,\s*recalcWeight/
         .test(eq),
    'equipment.js: .mi-weight input is not wired to recalcWeight — ' +
    'editing weight requires a manual recalc to update Total Weight.');
  // Remove path: removeMagicItem AND removeGearRow must call
  // recalcWeightAndCascade — a weight recalc for the display PLUS the global
  // recalcAll that recomputes the load tier (Light/Medium/Heavy). A bare
  // recalcWeight() updates the total but leaves the load category (and the
  // max-Dex / check-penalty / speed it drives) stale until a weight field is
  // edited (reported rmsnu3gdx, 2026-08-13). Runtime guard: playfeel
  // "LOAD: removing an item recomputes the load tier".
  assert(/entry\.remove\(\);[\s\S]{0,200}recalcWeightAndCascade\(\)/.test(eq),
    'equipment.js: removeMagicItem must call recalcWeightAndCascade after ' +
    'removing the entry — bare recalcWeight leaves the deleted weight on the ' +
    'total AND the load tier stale.');
  assert(/tr\.remove\(\);[\s\S]{0,120}recalcWeightAndCascade\(\)/.test(eq),
    'equipment.js: removeGearRow must call recalcWeightAndCascade after ' +
    'removing the row — otherwise the load tier goes stale on gear removal.');
  // The cascade helper itself must trigger the global recalcAll (which owns the
  // load-category math), not just the weight display.
  assert(/function recalcWeightAndCascade\s*\([\s\S]{0,220}recalcAll/.test(eq),
    'equipment.js: recalcWeightAndCascade must call window.recalcAll so the ' +
    'load category / max-Dex / check-penalty recompute, not just the total.');
});

test('rebuild-killer: spellcasting panel has Extra Slots column', () => {
  // Editable per-level column for slots granted by feats / items /
  // irregular PrCs. Distinct from `bonus` (auto-filled from ability
  // mod). Must be in the slot-table SELECT, the dynamic-add row,
  // collectData, and recalc's totalSlots sum.
  const src = readSource('spells.js');
  assert(/<th[^>]*>Extra<\/th>/.test(src),
    'spells.js: slot table is missing the Extra column header.');
  assert(/class="sc-extra"/.test(src),
    'spells.js: per-level row is missing the .sc-extra input.');
  assert(/extra-\$\{i\}/.test(src),
    'spells.js: collectData / loadData does not key the extra slot ' +
    'value by `extra-${i}` — value would not survive save/load.');
  assert(/\+\s*extra\b/.test(src) || /\+\s*specialist\s*\+\s*extra\b/.test(src),
    'spells.js: recalc does not add `extra` into totalSlots.');
});

test('rebuild-killer: class-picker auto-fills XP on apply', () => {
  // After applying a class for total level N, char-xp should hold
  // the minimum XP for level N (PHB Table 3-2: L*(L-1)/2 * 1000).
  // Only when XP is currently blank — never overwrite an explicit
  // entry. Guard the formula + the empty-check.
  const src = readSource('class-picker.js');
  const body = extractFunctionBody(src, 'applyAggregatesToSheet');
  assert(body, "Couldn't extract applyAggregatesToSheet body");
  assert(/char-xp/.test(body),
    'class-picker.js: applyAggregatesToSheet does not touch #char-xp.');
  assert(/lvl\s*\*\s*\(\s*totals\.lvl\s*-\s*1\s*\)|totals\.lvl\s*\*\s*\(\s*totals\.lvl\s*-\s*1\s*\)/.test(body),
    'class-picker.js: XP fill formula does not match L*(L-1)/2 * 1000.');
});

// ---- tests: companion HD scaling (Session B) ------------------------------

function loadData() {
  // data.js declares `const DND35 = {...}` at top level — eval and
  // return the binding.
  const src = fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8');
  return (new Function(src + '\nreturn DND35;'))();
}

test('companion HD scaling: creatureBABAtHD matches SRD progressions', () => {
  const D = loadData();
  // Animal (3/4 BAB): Wolf at 2 HD → +1; at 4 HD → +3; at 8 HD → +6
  assert(D.creatureBABAtHD('Animal', 2) === 1, 'Animal 2HD = +1');
  assert(D.creatureBABAtHD('Animal', 4) === 3, 'Animal 4HD = +3');
  assert(D.creatureBABAtHD('Animal', 8) === 6, 'Animal 8HD = +6');
  // Magical Beast (full BAB): 4 HD → +4
  assert(D.creatureBABAtHD('Magical Beast', 4) === 4, 'Magical Beast 4HD = +4');
  // Undead (1/2 BAB): 6 HD → +3
  assert(D.creatureBABAtHD('Undead', 6) === 3, 'Undead 6HD = +3');
  // Dragon (full BAB): 10 HD → +10
  assert(D.creatureBABAtHD('Dragon', 10) === 10, 'Dragon 10HD = +10');
});

test('companion HD scaling: creatureSaveAtHD applies good/poor formulas', () => {
  const D = loadData();
  // Animal has good Fort + Ref, poor Will. At 4 HD:
  //   good = floor(4/2)+2 = 4; poor = floor(4/3) = 1
  assert(D.creatureSaveAtHD('Animal', 4, 'Fort') === 4, 'Animal 4HD Fort = +4 (good)');
  assert(D.creatureSaveAtHD('Animal', 4, 'Ref') === 4, 'Animal 4HD Ref = +4 (good)');
  assert(D.creatureSaveAtHD('Animal', 4, 'Will') === 1, 'Animal 4HD Will = +1 (poor)');
  // Dragon — all three good. 10 HD: floor(10/2)+2 = 7
  assert(D.creatureSaveAtHD('Dragon', 10, 'Fort') === 7);
  assert(D.creatureSaveAtHD('Dragon', 10, 'Ref') === 7);
  assert(D.creatureSaveAtHD('Dragon', 10, 'Will') === 7);
  // Construct — no good saves. 6 HD: all = floor(6/3) = 2
  assert(D.creatureSaveAtHD('Construct', 6, 'Fort') === 2);
});

test('companion HD scaling: skill points + feat count match MM advancement', () => {
  const D = loadData();
  // Animal (skillBase 2), Wolf base INT 2 → mod -4 → max(1, 2 + -4) = 1
  // perHd. 1 HD: 1*4 = 4. 4 HD: 4 (first) + 3*1 = 7.
  assert(D.creatureSkillPoints('Animal', 1, -4) === 4, 'Wolf 1HD skill pts = 4');
  assert(D.creatureSkillPoints('Animal', 4, -4) === 7, 'Wolf+2bonus skill pts = 7');
  // Outsider (skillBase 8) at INT 12 mod +1: perHd = 9. 4 HD: 9*4 + 9*3 = 63.
  assert(D.creatureSkillPoints('Outsider', 4, 1) === 63, 'Outsider 4HD INT 12');
  // Feat count: HD 1 → 1; HD 3 → 2; HD 6 → 3; HD 8 → 3; HD 9 → 4
  assert(D.creatureFeatCount(1) === 1);
  assert(D.creatureFeatCount(3) === 2);
  assert(D.creatureFeatCount(6) === 3);
  assert(D.creatureFeatCount(8) === 3);
  assert(D.creatureFeatCount(9) === 4);
});

test('companion HD scaling: parseCreatureType normalizes subtype parentheticals', () => {
  const D = loadData();
  assert(D.parseCreatureType('Animal') === 'Animal');
  assert(D.parseCreatureType('Animal (Aquatic)') === 'Animal',
    'subtype list stripped');
  assert(D.parseCreatureType('Magical Beast (Shapechanger)') === 'Magical Beast');
  // Unrecognized → null (e.g. weird MM3 compound types)
  assert(D.parseCreatureType('unique celestial paragon') === null);
  assert(D.parseCreatureType(null) === null);
  assert(D.parseCreatureType('') === null);
});

test('companion HD scaling: parseHitDieCount handles common shapes', () => {
  const D = loadData();
  assert(D.parseHitDieCount('2d8+4 (13 hp)') === 2);
  assert(D.parseHitDieCount('1d10') === 1);
  assert(D.parseHitDieCount('1/2 d8') === 1, 'half-HD clamped to 1');
  assert(D.parseHitDieCount('12d12+24') === 12);
  assert(D.parseHitDieCount('') === null);
  assert(D.parseHitDieCount(null) === null);
  assert(D.parseHitDieCount('garbage') === null);
});

test('companion HD scaling: parseCreatureSkills handles compound clauses', () => {
  const D = loadData();
  // Plain skills.
  const wolf = D.parseCreatureSkills(
    'Hide +2, Listen +3, Move Silently +3, Spot +3, Survival +1*');
  assert(wolf.length === 5, 'Wolf has 5 skills');
  assert(wolf[0].name === 'Hide' && wolf[0].modifier === '+2');
  assert(wolf[4].name === 'Survival' && wolf[4].notes === '*',
    'Asterisk preserved as notes');
  // Compound clauses with parens.
  const mage = D.parseCreatureSkills('Disguise +2 (+4 acting), Listen +5');
  assert(mage.length === 2, 'paren-aware split: 2 skills');
  assert(mage[0].name === 'Disguise' && mage[0].notes === '(+4 acting)',
    'paren clause preserved as notes');
  // Edge cases.
  assert(D.parseCreatureSkills('').length === 0);
  assert(D.parseCreatureSkills(null).length === 0);
});

test('companion HD scaling: parseCreatureFeats marks bonus feats', () => {
  const D = loadData();
  // (B) marker variants.
  const a = D.parseCreatureFeats('Track(B), Weapon Focus (bite)');
  assert(a.length === 2, 'two feats');
  assert(a[0].name === 'Track' && a[0].bonus === true, 'Track is bonus');
  assert(a[1].name === 'Weapon Focus (bite)' && a[1].bonus === false,
    'parenthetical kept on Weapon Focus; not bonus');
  // Spaced "(B)" suffix.
  const b = D.parseCreatureFeats('Improved Initiative (B), Weapon Finesse (B)');
  assert(b.length === 2);
  assert(b[0].bonus === true && b[1].bonus === true);
  // Plain comma list.
  const c = D.parseCreatureFeats('Dodge, Mobility, Spring Attack');
  assert(c.length === 3 && c.every(f => !f.bonus));
});

test('companion HD scaling: creatureAbilityBoostsEarned subtracts base HD boosts', () => {
  const D = loadData();
  // Base creature already has its own boosts baked in for ITS base HD;
  // the player only allocates boosts EARNED above that.
  // Wolf (2 base) → 4 total HD: earned 1, baked 0 → user 1.
  assert(D.creatureAbilityBoostsEarned(2, 4) === 1, 'Wolf at 4HD: 1');
  // Wolf (2 base) → 8 total HD: earned 2, baked 0 → user 2.
  assert(D.creatureAbilityBoostsEarned(2, 8) === 2, 'Wolf at 8HD: 2');
  // 4 HD base creature at total 4 HD: boost already in stat block.
  assert(D.creatureAbilityBoostsEarned(4, 4) === 0,
    'a 4-HD base creature at total 4 HD allocates 0 (boost baked in)');
  // 4 HD base at total 8 HD: HD 8 boost is new.
  assert(D.creatureAbilityBoostsEarned(4, 8) === 1, '4HD base at 8HD: 1');
  // 6 HD base at total 12 HD: HD 8 + HD 12 are new (2 boosts above base).
  assert(D.creatureAbilityBoostsEarned(6, 12) === 2, '6HD base at 12HD: 2');
  // Pre-threshold cases.
  assert(D.creatureAbilityBoostsEarned(2, 3) === 0, 'no boost before HD 4');
  assert(D.creatureAbilityBoostsEarned(2, 7) === 1, '2HD base at 7HD: 1');
  // Negative / nonsense → 0 (never negative).
  assert(D.creatureAbilityBoostsEarned(8, 4) === 0, 'shrinking is 0, not negative');
  assert(D.creatureAbilityBoostsEarned(0, 0) === 0);
});

test('companion HD scaling: cumulativeSizeDelta sums per-step MM Table 4-2', () => {
  const D = loadData();
  // Same size → all zeros.
  const same = D.cumulativeSizeDelta('Medium', 'Medium');
  assert(same.str === 0 && same.dex === 0 && same.con === 0 && same.na === 0,
    'same size returns zero deltas');
  // M → L: single step, MM row "Medium → Large".
  //   Str +8, Dex -2, Con +4, NA +2
  const ml = D.cumulativeSizeDelta('Medium', 'Large');
  assert(ml.str === 8 && ml.dex === -2 && ml.con === 4 && ml.na === 2,
    `M→L expected +8/-2/+4/+2 got ${JSON.stringify(ml)}`);
  // M → H: two steps (M→L + L→H).
  //   Str +8+8 = +16, Dex -2+0 = -2, Con +4+4 = +8, NA +2+3 = +5
  const mh = D.cumulativeSizeDelta('Medium', 'Huge');
  assert(mh.str === 16 && mh.dex === -2 && mh.con === 8 && mh.na === 5,
    `M→H expected +16/-2/+8/+5 got ${JSON.stringify(mh)}`);
  // S → H: three steps.
  //   Str +4+8+8 = +20, Dex -2-2+0 = -4, Con +2+4+4 = +10, NA 0+2+3 = +5
  const sh = D.cumulativeSizeDelta('Small', 'Huge');
  assert(sh.str === 20 && sh.dex === -4 && sh.con === 10 && sh.na === 5,
    `S→H expected +20/-4/+10/+5 got ${JSON.stringify(sh)}`);
  // Shrinking: L → M is the negation of M → L.
  const lm = D.cumulativeSizeDelta('Large', 'Medium');
  assert(lm.str === -8 && lm.dex === 2 && lm.con === -4 && lm.na === -2,
    `L→M expected -8/+2/-4/-2 got ${JSON.stringify(lm)}`);
  // Unknown size returns null.
  assert(D.cumulativeSizeDelta('Bogus', 'Medium') === null);
});

test('companion HD scaling: parseCreatureAdvancement reads HD bands', () => {
  const D = loadData();
  // Multi-band semicolon-separated.
  const aboleth = D.parseCreatureAdvancement('9-16 HD (Huge); 17-24 HD (Gargantuan)');
  assert(Array.isArray(aboleth) && aboleth.length === 2);
  assert(aboleth[0].minHD === 9 && aboleth[0].maxHD === 16 && aboleth[0].size === 'Huge');
  assert(aboleth[1].minHD === 17 && aboleth[1].maxHD === 24);
  // Single-step (minHD == maxHD).
  const adam = D.parseCreatureAdvancement('5 HD (Small); 6-8 HD (Medium)');
  assert(adam.length === 2 && adam[0].minHD === 5 && adam[0].maxHD === 5);
  // "By character class" → null (not a stat-block advancement).
  assert(D.parseCreatureAdvancement('By character class') === null);
  assert(D.parseCreatureAdvancement('') === null);
  // advancementSizeAtHD: pick the right band.
  assert(D.advancementSizeAtHD(aboleth, 10) === 'Huge', '10 HD → Huge');
  assert(D.advancementSizeAtHD(aboleth, 20) === 'Gargantuan');
  // Below lowest → null (clamp to base size in the caller).
  assert(D.advancementSizeAtHD(aboleth, 4) === null);
  // Above highest → clamp to last band per MM rules.
  assert(D.advancementSizeAtHD(aboleth, 99) === 'Gargantuan');
});

test('companion HD scaling: AUTO mode wired into autoFillFromBaseCreature', () => {
  // Guard the wiring so the companion AUTO path actually invokes the
  // new HD-derived calculation. Without this hook the BAB/save fields
  // stay blank even after a base creature is picked.
  const src = readSource('companion.js');
  assert(/autoFillHDDerivedStats\s*\(/.test(src),
    'companion.js: autoFillFromBaseCreature does not call ' +
    'autoFillHDDerivedStats — bonus HD never becomes BAB/saves.');
  assert(/DND35\.creatureBABAtHD/.test(src),
    'companion.js: no reference to DND35.creatureBABAtHD — ' +
    'BAB recomputation is not wired.');
  assert(/comp-hd-summary/.test(src),
    'companion.js: HD summary line is not rendered — players have ' +
    'no visibility into the computed skill / feat budget.');
  // Familiar special-case (inherits from master) should explicitly
  // be carved out so we don't write wrong numbers to it.
  assert(/matchType\s*===\s*['"]familiar['"]/.test(src),
    'companion.js: familiar case is not carved out of HD recompute.');
  // Familiar inherit: must read master's BAB + saves from main sheet.
  assert(/bab-1/.test(src) && /fort-base/.test(src) && /ref-base/.test(src) && /will-base/.test(src),
    'companion.js: familiar inherit does not read master BAB + saves ' +
    'from the main sheet (#bab-1 / #fort-base / etc.).');
  // Auto-populate hooks should call into the data.js parsers.
  assert(/DND35\.parseCreatureSkills/.test(src),
    'companion.js: AUTO mode does not call parseCreatureSkills — ' +
    'skill rows would stay blank after picking a creature.');
  assert(/DND35\.parseCreatureFeats/.test(src),
    'companion.js: AUTO mode does not call parseCreatureFeats.');
  assert(/DND35\.parseCreatureAdvancement/.test(src),
    'companion.js: AUTO mode does not call parseCreatureAdvancement ' +
    '— size escalation has no source.');
  assert(/comp-size/.test(src),
    'companion.js: no .comp-size selector references — size field ' +
    'either missing from the panel or not auto-filled.');
  // Ability boosts (every 4 total HD over base) must be wired into
  // AUTO recompute and round-trip via collectData.
  assert(/comp-ability-boost/.test(src),
    'companion.js: no .comp-ability-boost references — user-allocated ' +
    'ability boosts have no UI.');
  assert(/DND35\.creatureAbilityBoostsEarned/.test(src),
    'companion.js: AUTO recompute does not call ' +
    'creatureAbilityBoostsEarned — the HD summary would not show the ' +
    'earned-vs-allocated count.');
  assert(/comp-\$\{ab\.toLowerCase\(\)\}-boost/.test(src),
    'companion.js: collectData does not round-trip the per-ability ' +
    'boost values — user allocations would be lost on save/load.');
});

// ---- tests: companion Session C (template apply in AUTO mode) -----------
//
// Session C layers "apply template T to base creature C" on top of
// the existing AUTO-mode pipeline (Session B). When AUTO has BOTH a
// base creature AND a template selected, the template's deltas
// (ability changes, NA bonus, type/size/speed override, SA/SQ
// concatenation) layer in BEFORE the existing companion-progression
// math runs against the mutated blob. Round-trips compTemplate via
// collectData/loadData. A type-restricted template narrows the Base
// Creature autocomplete via a lazily-built per-type datalist.

test('companion Session C: template input wired into panel + listeners', () => {
  const src = readSource('companion.js');
  // UI: template input lives next to the base-creature input.
  assert(/class="comp-template"/.test(src),
    'companion.js: panel template has no .comp-template input. ' +
    'Without it, users have no way to apply a template via AUTO mode.');
  assert(/list="template-options"/.test(src),
    'companion.js: .comp-template input is not wired to the ' +
    '#template-options datalist (autocomplete will be empty).');
  // The global template datalist must actually be built somewhere.
  assert(/function buildGlobalTemplateDatalist\s*\(/.test(src),
    'companion.js: buildGlobalTemplateDatalist is missing — the ' +
    '#template-options datalist will never be populated.');
  // The DB.ready handler must invoke both creature + template builds.
  assert(/buildGlobalCreatureDatalist\(\);\s*\n\s*buildGlobalTemplateDatalist\(\)/
         .test(src),
    'companion.js: _scheduleCreatureDatalistBuild does not also call ' +
    'buildGlobalTemplateDatalist on DB ready — template autocomplete ' +
    'will be empty until a manual reload.');
});

test('companion Session C: autoFillFromBaseCreature applies template before progression', () => {
  const src = readSource('companion.js');
  // applyTemplateToCreature is the apply engine; must run inside
  // autoFillFromBaseCreature and BEFORE the progression / stats math.
  assert(/function applyTemplateToCreature\s*\(/.test(src),
    'companion.js: applyTemplateToCreature helper is missing.');
  // Verify call ordering *inside* autoFillFromBaseCreature's body
  // (extractFunctionBody scopes us to the right function — a naive
  // file-wide search would catch the helper definitions / unrelated
  // computeCompanionLevels callers further down the file).
  const body = extractFunctionBody(src, 'autoFillFromBaseCreature');
  assert(body, "Couldn't extract autoFillFromBaseCreature body");
  const applyIdx = body.search(/creature\s*=\s*applyTemplateToCreature\(/);
  const progIdx  = body.search(/computeCompanionLevels\(\)/);
  assert(applyIdx >= 0 && progIdx >= 0 && applyIdx < progIdx,
    'companion.js: applyTemplateToCreature call must precede the ' +
    'progression math (so template deltas are folded in before ' +
    'companion-class adjustments). Found order inside ' +
    'autoFillFromBaseCreature: applyIdx=' + applyIdx +
    ', progIdx=' + progIdx);
});

test('companion Session C: applyTemplateToCreature handles dict + free-text ability_changes', () => {
  const src = readSource('companion.js');
  // Both shapes are real DB occurrences: Bodak Creature → dict,
  // Anarchic/Blightspawned/etc. → free-text.
  const body = extractFunctionBody(src, 'parseTemplateAbilityChanges');
  assert(body, "Couldn't extract parseTemplateAbilityChanges body");
  assert(/typeof\s+raw\s*===\s*['"]object['"]/.test(body),
    'companion.js: parseTemplateAbilityChanges does not handle the ' +
    'dict shape ({Str:"+4", Dex:"+2"}) — Bodak Creature and friends ' +
    'would silently no-op.');
  assert(/typeof\s+raw\s*===\s*['"]string['"]/.test(body),
    'companion.js: parseTemplateAbilityChanges does not handle the ' +
    'free-text shape ("Str +2, Con +4, Int -2") — Anarchic / ' +
    'Blightspawned / Blooded One etc. would silently no-op.');
  // Em-dash ("—") for ability loss must map to null (not 0).
  assert(/===\s*['"]—['"]/.test(body),
    'companion.js: parseTemplateAbilityChanges does not map em-dash ' +
    '("—") to null — templates that strip an ability (e.g. Telthor ' +
    'incorporeal: Str —) would treat the loss as a no-op.');
});

test('companion Session C: template NA from STRUCTURED fields (change/set), not prose', () => {
  const src = readSource('companion.js');
  // The sheet must read the template's structured natural-armor fields, NOT
  // re-derive from prose (the DB owns derivation). natural_armor_change is
  // additive; natural_armor_set is use-higher overlap → max(setVal, base).
  assert(src.includes('tpl.natural_armor_change'),
    'companion.js must consume the structured natural_armor_change delta.');
  assert(src.includes('tpl.natural_armor_set') &&
         /Math\.max\(baseFieldNa,\s*tpl\.natural_armor_set\)/.test(src),
    'companion.js must apply natural_armor_set as max(setVal, base NA).');
  // The prose deriver is gone — the AC text is only kept in sync (absolute).
  assert(!/function deriveTemplateNaturalArmor\s*\(/.test(src),
    'companion.js should no longer derive template NA from prose.');
  assert(/function setAcNaturalToken\s*\(/.test(src),
    'companion.js: setAcNaturalToken (absolute token rewrite) is missing.');
});

test('companion Session C: SA/SQ concatenation preserves base creature trait list', () => {
  const src = readSource('companion.js');
  const body = extractFunctionBody(src, 'appendTraits');
  assert(body, "Couldn't extract appendTraits body");
  // Both shapes appear in the DB: string ("Bound to Land: ...") and
  // {name, description} objects (older templates).
  assert(/typeof\s+raw\s*===\s*['"]string['"]/.test(body) &&
         /raw\.name/.test(body),
    'companion.js: appendTraits does not handle both string and ' +
    'object trait shapes — half of templates will silently drop ' +
    'their special_qualities_added entries.');
  // Must not blow away the existing string.
  assert(/return\s+existing/.test(body),
    'companion.js: appendTraits has no early-return path that keeps ' +
    'the existing string when the template adds nothing.');
});

test('companion Session C: type_change cleans down to a bare type string', () => {
  const src = readSource('companion.js');
  const body = extractFunctionBody(src, 'cleanTemplateTypeChange');
  assert(body, "Couldn't extract cleanTemplateTypeChange body");
  // We need at least two patterns: "Augmented (X)" + "type changes to X".
  assert(/Augmented/.test(body),
    'companion.js: cleanTemplateTypeChange does not handle the ' +
    'Augmented (X) form — half-celestials / half-dragons would ' +
    'fail to clean down.');
  assert(/type\\s\+changes/i.test(body) || /type\s+changes/i.test(body) ||
         /changes\?\s\+to/.test(body),
    'companion.js: cleanTemplateTypeChange does not handle the ' +
    '"type changes to X" form — verbose SRD type_change strings ' +
    'will leak into the displayed type field.');
});

test('companion Session C: source-type mismatch warns instead of blocking', () => {
  const src = readSource('companion.js');
  // The warning span exists in the panel template AND the apply
  // function writes to it when source_creature_type doesn't match.
  assert(/comp-template-warning/.test(src),
    'companion.js: panel has no .comp-template-warning span — ' +
    'users get no signal when applying a Fey-only template to a ' +
    'Construct base.');
  assert(/source_creature_type/.test(src),
    'companion.js: applyTemplateToCreature does not read ' +
    'source_creature_type — it cannot warn about base-type mismatch.');
  // The warning must be advisory, not blocking — the apply still runs.
  assert(/warnEl\.style\.display\s*=\s*['"]['"]/.test(src) ||
         /warnEl\.style\.display\s*=\s*['"]block['"]/.test(src),
    'companion.js: applyTemplateToCreature does not display the ' +
    'warning span. Mismatch goes silently — defeats the purpose of ' +
    'the per-panel warning.');
});

test('companion Session C: template-restricted base autocomplete narrows by type', () => {
  const src = readSource('companion.js');
  // Per-type datalists are built lazily and the input is swapped via
  // syncBaseCreatureDatalist. The list= attribute swap is the key
  // mechanic — without it the picker would still show every creature.
  assert(/function buildTypedCreatureDatalist\s*\(/.test(src),
    'companion.js: buildTypedCreatureDatalist is missing — ' +
    'template-aware filtering of the base-creature autocomplete is ' +
    'not wired.');
  assert(/function syncBaseCreatureDatalist\s*\(/.test(src),
    'companion.js: syncBaseCreatureDatalist is missing — the ' +
    'list= attribute on .comp-base-creature is never swapped to a ' +
    'type-narrowed datalist.');
  // The SQL must filter by creature_type LIKE 'Animal%' (prefix
  // match) so subtypes like "Animal (Aquatic)" still match.
  assert(/creature_type\s+LIKE\s+:pfx/.test(src),
    'companion.js: buildTypedCreatureDatalist does not filter by ' +
    'creature_type with a LIKE prefix — subtyped creatures would ' +
    'fall out of the narrowed list.');
  // Wired to both input + change events on the template input AND
  // to a deferred initial sync (for loadData round-trips).
  const idx = src.indexOf('tplInput.addEventListener');
  assert(idx > 0 && src.substring(idx, idx + 500).includes('syncBaseCreatureDatalist'),
    'companion.js: template input listeners do not call ' +
    'syncBaseCreatureDatalist — user typing a template name will ' +
    'not narrow the picker.');
});

test('companion Session C: compTemplate round-trips through collectData/loadData', () => {
  const src = readSource('companion.js');
  // collectData must persist the template name.
  const collectBody = extractFunctionBody(src, 'collectData');
  assert(collectBody, "Couldn't extract collectData body");
  assert(/compTemplate/.test(collectBody),
    'companion.js: collectData does not persist .comp-template — ' +
    'saved characters would lose their template selection on reload.');
  // And the panel template (build) must read d.compTemplate back.
  assert(/d\.compTemplate/.test(src),
    'companion.js: panel template build does not read d.compTemplate ' +
    '— round-trip is broken even if collect writes it.');
});

// ---- tests: deity-picker --------------------------------------------------

test('deity-picker: list query (init)', (db) => {
  // Same source-recency ORDER BY as the other pickers. 121 deities
  // in the DB today, all from FRCS.
  const rows = execAll(db,
    "SELECT e.id AS deity_id, e.name, e.version, e.source "
    + "FROM entry e "
    + "LEFT JOIN book b ON b.name = e.source "
    + "WHERE e.type = 'deity' "
    + "ORDER BY e.name COLLATE NOCASE, "
    + "         CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, "
    + "         b.publication_date DESC");
  assertGE(rows.length, 100);
  assert(rows[0].name && rows[0].deity_id != null);
});

test('deity-picker: detail query returns full record with domains', (db) => {
  // Pick any deity and verify the JSON shape has the fields the
  // info panel consumes.
  const list = execAll(db,
    "SELECT id AS deity_id FROM entry WHERE type='deity' LIMIT 1");
  const detail = execOne(db,
    "SELECT name, source, version, data FROM entry WHERE id = ?",
    [list[0].deity_id]);
  assert(detail && detail.data);
  const d = JSON.parse(detail.data);
  // Required fields the info panel renders.
  assert(d.name, 'deity has name');
  assert(d.alignment, 'deity has alignment');
  assert(Array.isArray(d.domains), 'deity domains is an array');
  assert(d.favored_weapon, 'deity has favored_weapon');
});

test('deity-picker: book-filter + alignment-auto-fill wiring present', () => {
  // Structural guards for the picker. Tested via static grep because
  // the runtime behavior depends on the Character tab DOM + DB.
  const src = readSource('deity-picker.js');
  assert(/BookFilter\.(allowsSource|allowsEntry)/.test(src),
    'deity-picker.js: not BookFilter-aware.');
  assert(/['"]book-filter-changed['"]/.test(src),
    'deity-picker.js: does not listen for book-filter-changed.');
  assert(/ALIGNMENT_BY_CODE/.test(src),
    'deity-picker.js: alignment-code → dropdown-value map missing.');
  assert(/data-from-deity|fromDeity/.test(src),
    'deity-picker.js: no data-from-deity marker on auto-filled ' +
    'alignment — user edits could be overwritten on re-render.');
});

test('deity-picker: every deity alignment resolves to a dropdown value', (db) => {
  // The auto-fill looks `d.alignment` up in ALIGNMENT_BY_CODE and silently
  // does nothing on a miss — which is how 233 of 354 deities never filled
  // while their alignment was spelled out ("Neutral good"). The DB now
  // canonizes it to a code (2026-10-26); this proves the two halves meet.
  const src = readSource('deity-picker.js');
  const block = (src.match(/ALIGNMENT_BY_CODE\s*=\s*\{([\s\S]*?)\};/) || [])[1];
  assert(block, 'deity-picker.js: ALIGNMENT_BY_CODE literal not found');
  const map = {};
  for (const m of block.matchAll(/\b([A-Z]{1,2}):\s*'([^']+)'/g)) map[m[1]] = m[2];
  // every target must be a real option of the alignment dropdown, or
  // `sel.value = target` is a silent no-op too
  const options = (readSource('data.js').match(/alignments:\s*\[([\s\S]*?)\]/) || [])[1] || '';
  for (const [code, words] of Object.entries(map)) {
    assert(options.includes(`"${words}"`),
      `ALIGNMENT_BY_CODE.${code} -> "${words}" is not an alignment dropdown option`);
  }
  const rows = execAll(db,
    "SELECT name, source, json_extract(data, '$.alignment') AS a " +
    "FROM entry WHERE type = 'deity'");
  assertGE(rows.length, 300);
  const miss = rows.filter(r => r.a != null && !map[String(r.a).toUpperCase()]);
  assert(miss.length === 0,
    `${miss.length} deity alignments miss ALIGNMENT_BY_CODE: ` +
    miss.slice(0, 5).map(r => `${r.name} (${r.source}): ${r.a}`).join('; '));
});

test('deity-picker: domain chips wire into Spells-tab .sc-domain-name', () => {
  // The clickable-chip flow: chip click → find an empty
  // .sc-domain-name in a Domain-Access panel → fill via dispatch
  // (or click +Add Domain when no empty slot). Static grep:
  const src = readSource('deity-picker.js');
  assert(/deity-domain-chip/.test(src),
    'deity-picker.js: domain chips not rendered as ' +
    '.deity-domain-chip elements.');
  assert(/insertDomainIntoSpellsTab/.test(src),
    'deity-picker.js: missing insertDomainIntoSpellsTab handler.');
  assert(/sc-domain-toggle/.test(src),
    'deity-picker.js: chip handler does not filter to panels with ' +
    'Domain Access enabled (would no-op on Wizard-only sheets).');
  assert(/sc-add-domain/.test(src),
    'deity-picker.js: chip handler has no fallback to create a row ' +
    'via the panel\'s "+ Add Domain" button when all slots are full.');
});

// ---- tests: monster-class extensions (SS) -----------------------------

test('monster-class: SS monster classes have the extended class_table fields', (db) => {
  // The class-picker treats a class as "monster" when its class_table
  // rows carry size / natural_armor / racial_hd / ability_changes
  // fields. SS classes all have these. Guard at the DB layer.
  const rows = execAll(db,
    "SELECT name, json_extract(data, '$.class_table') AS ct "
    + "FROM entry WHERE type='class' AND source='Savage Species' LIMIT 5");
  assertGE(rows.length, 5,
    'expected at least 5 monster classes in the DB');
  for (const row of rows) {
    const table = JSON.parse(row.ct || '[]');
    assert(table.length > 0, `${row.name} has empty class_table`);
    const hasExtensions = table.some(r =>
      r.natural_armor != null || r.size != null ||
      r.racial_hd != null ||
      (Array.isArray(r.ability_changes) && r.ability_changes.length));
    assert(hasExtensions,
      `${row.name} class_table lacks SS extension fields — picker ` +
      `would treat it as non-monster.`);
  }
});

test('monster-class: Ogre L3 aggregates the right ability bumps', (db) => {
  // The picker aggregates ability_changes from L1 to applied level.
  // Per the DB: Ogre L2 grants +2 Str / +2 Con; L1 and L3 grant 0.
  // So at L3 the aggregate is STR +2, CON +2.
  const row = execOne(db,
    "SELECT json_extract(data, '$.class_table') AS ct FROM entry "
    + "WHERE type='class' AND source='Savage Species' AND name='Ogre'");
  const table = JSON.parse(row.ct || '[]');
  const acc = {};
  for (const r of table) {
    if (Number(r.level) > 3) continue;
    for (const ch of (r.ability_changes || [])) {
      const ab = String(ch.ability).toUpperCase().slice(0, 3);
      acc[ab] = (acc[ab] || 0) + (ch.modifier || 0);
    }
  }
  assert(acc.STR === 2, `Ogre L3 STR aggregate expected +2, got ${acc.STR}`);
  assert(acc.CON === 2, `Ogre L3 CON aggregate expected +2, got ${acc.CON}`);
});

test('monster-class: every Hit Dice table reads as the ordinary formulas counted in Hit Dice', (db) => {
  // The sheet pools a monster class by its Hit Dice, on a progression read from its
  // printed table. A wrong row, a wrong Hit Die count or a table that stopped fitting
  // would still PRINT right on its own (the offset makes up any gap) and only surface
  // once the class is multiclassed, so pin it here, where a rebuild gets caught.
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  // Every cell off the formula, each read from its book. Nothing else may join them.
  const OFF_FORMULA = new Map([
    ['Minotaur 2 fort', 1],     // savage_species L2740: Fort +1 at 2d8
    ['Minotaur 3 fort', 1],     // savage_species L2742
    ['Ghoul/Ghast 6 bab', 1],   // libris_mortis L3814: BAB +2 at 3d12
    ['Ghoul/Ghast 7 bab', 1],   // libris_mortis L3815
    ['Mohrg 11 bab', -1],       // libris_mortis L3911: BAB +3 at 8d12
  ]);
  const rows = execAll(db,
    "SELECT name, source, json_extract(data, '$.creature_type') AS creatureType, "
    + "json_extract(data, '$.bab_progression') AS babLabel, "
    + "json_extract(data, '$.class_table') AS ct FROM entry "
    + "WHERE type IN ('class','prc') AND json_extract(data, '$.class_table') IS NOT NULL");
  let classes = 0, cells = 0;
  const seen = new Set();
  for (const r of rows) {
    const table = JSON.parse(r.ct);
    const pool = DND35.monsterClassPool(table, r);
    // A racial class prints no numbers to pin: see the next test.
    if (!pool || /\bracial class\b/i.test(r.name)) continue;
    classes++;
    for (const stat of ['bab', 'fort', 'ref', 'will']) {
      assert(pool.prog[stat], `${r.name} (${r.source}): no progression fits its printed ${stat}`);
    }
    let prevHD = 0;
    for (const row of table) {
      const L = Number(row.level);
      const at = pool.at(L);
      assert(at.hd - prevHD <= 1 && at.hd >= prevHD,
        `${r.name} ${L}: Hit Dice go ${prevHD} -> ${at.hd}; the gestalt walk tallies one per level`);
      assert(at.gained === (at.hd > prevHD), `${r.name} ${L}: gained disagrees with the Hit Dice column`);
      prevHD = at.hd;
      for (const stat of ['bab', 'fort', 'ref', 'will']) {
        cells++;
        const key = `${r.name} ${L} ${stat}`;
        if (at.offset[stat] !== 0) seen.add(key);
        const expected = OFF_FORMULA.has(key) ? OFF_FORMULA.get(key) : 0;
        assert(at.offset[stat] === expected,
          `${key}: printed ${at.printed[stat]} is ${at.offset[stat]} off the formula, expected ${expected}`);
      }
    }
  }
  assertGE(classes, 67, 'expected the monster classes');
  assertGE(cells, 3068, 'expected their cells');
  // Both ways, or a stale name in the list would pass silently.
  assert(seen.size === OFF_FORMULA.size,
    `off-formula cells seen: ${[...seen].join(', ')}; listed: ${[...OFF_FORMULA.keys()].join(', ')}`);
});

test('monster-class: DND35.monsterClassPool reads a table', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const row = (level, hit_dice, bab, fort, ref, will) => ({ level, hit_dice, bab, fort, ref, will });
  assert(DND35.monsterClassPool([{ level: 1, bab: '+1', fort: '+2', natural_armor: 1 }]) === null,
    'natural armor without a Hit Dice column is not a monster class');
  assert(DND35.monsterClassPool(null) === null, 'no table, no pool');

  // Mind Flayer's first and last rows, savage_species L19955 and L19973.
  const mf = DND35.monsterClassPool([
    row(1, '1d8', '+0', '+0', '+0', '+2'), row(2, '1d8', '+0', '+0', '+0', '+2'),
    row(3, '2d8', '+1', '+0', '+0', '+3'), row(4, '2d8', '+1', '+0', '+0', '+3'),
    row(5, '8d8', '+6/+1', '+2', '+2', '+6'),
  ], { creatureType: 'Aberration', babLabel: 'poor' });
  assert(JSON.stringify(mf.prog) === '{"bab":"average","fort":"poor","ref":"poor","will":"good"}',
    `the table beats the label: ${JSON.stringify(mf.prog)}`);
  assert(mf.at(5).printed.bab === 6, '"+6/+1" reads as +6');
  assert(mf.at(1).gained === true && mf.at(2).gained === false, 'gained follows the Hit Dice column');
  assert(mf.fractional === false, 'whole dice are not fractional');
  const past = mf.at(9);
  assert(past.hd === 8 && past.printed.will === 6 && past.gained === false,
    'past the table the final numbers hold and nothing new is gained');
  assert(mf.at(0).hd === 0 && mf.at(0).printed.bab === 0, 'below 1st level there is nothing');

  // Grig, savage_species L18968.
  const grig = DND35.monsterClassPool([row(1, '1/2 d6', '+0', '+0', '+2', '+2')],
    { creatureType: 'Fey', babLabel: 'poor' });
  assert(grig.fractional === true && grig.at(1).hd === 1 && grig.at(1).offset.ref === 0,
    'a fractional Hit Die counts as one and fits the formula');

  // BAB +1 at 2 HD fits average and poor. Type settles it, then the label.
  const tie = (hints) => DND35.monsterClassPool([row(1, '2d8', '+1', '+0', '+3', '+0')], hints).prog.bab;
  assert(tie({ creatureType: 'Elemental (Fire)', babLabel: 'poor' }) === 'average', 'type before label');
  assert(tie({ babLabel: 'average' }) === 'average', 'label when there is no type');
  assert(tie({ babLabel: 'good' }) === 'poor', 'a label that does not fit is ignored');
  assert(tie(null) === 'poor', 'no hints at all');
});

test('monster-class: the DB label and the sheet read the same progression from a table', (db) => {
  // Two implementations of one rule, _class_metadata._reconcile_labels_with_table and
  // DND35.monsterClassPool, so compare them. The lookup card prints one; totals use the other.
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const rows = execAll(db,
    "SELECT name, source, json_extract(data, '$.creature_type') AS creatureType, "
    + "json_extract(data, '$.bab_progression') AS babLabel, "
    + "json_extract(data, '$.fort_progression') AS fort, json_extract(data, '$.ref_progression') AS ref, "
    + "json_extract(data, '$.will_progression') AS will, json_extract(data, '$.class_table') AS ct "
    + "FROM entry WHERE type IN ('class','prc') AND json_extract(data, '$.class_table') IS NOT NULL");
  let n = 0;
  for (const r of rows) {
    if (/\bracial class\b/i.test(r.name)) continue;
    const pool = DND35.monsterClassPool(JSON.parse(r.ct), r);
    if (!pool) continue;
    n++;
    const want = `${r.babLabel}/${r.fort}/${r.ref}/${r.will}`;
    const got = `${pool.prog.bab}/${pool.prog.fort}/${pool.prog.ref}/${pool.prog.will}`;
    assert(got === want, `${r.name} (${r.source}): the sheet reads ${got}, the DB says ${want}`);
  }
  assertGE(n, 67, 'expected the monster classes');
});

test('printed cells: a class prints off its label only where the book really does', (db) => {
  // Each cell below was read on the page on 2026-10-31. A new one means a rebuild changed a
  // table, and the sheet would now show that number, so it has to be looked at.
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const OFF = {
    'Disciple of Baalzebul 9 bab': 1, 'Disciple of Baalzebul 10 bab': 1,   // book_of_vile_darkness L6325-6326
    'Disciple of Mammon 1 bab': 1, 'Disciple of Mammon 2 bab': 1, 'Disciple of Mammon 3 bab': 1,
    'Disciple of Mammon 5 bab': 1, 'Disciple of Mammon 6 bab': 1, 'Disciple of Mammon 7 bab': 1,
    'Disciple of Mammon 9 bab': 1, 'Disciple of Mammon 10 bab': 1,         // L6474-6483
    'Holy Liberator 9 will': -1,                                           // complete_divine L4707
    'Anarchic Initiate 9 will': 1,                                         // complete_psionic L2080
    'Warshaper 2 ref': 1, 'Warshaper 2 will': 1,                           // complete_warrior L9695
    'Dragonstalker 10 fort': 1,                                            // draconomicon L13033
    'Dreadmaster 2 fort': -1, 'Dreadmaster 2 will': -1,                    // faiths_pantheons L26951
    'Stormlord 4 fort': -1, 'Stormlord 4 will': -1,                        // faiths_pantheons L28589
    'Divine Agent 8 fort': 1, 'Divine Agent 8 ref': 1,                     // manual_of_the_planes L2538
    'Illithid Savant 10 fort': 1,                                          // savage_species L8292
    'Master of Flies 10 fort': 1,                                          // L8477
    'Siren 10 fort': 1,                                                    // L9037
    'Sybil 10 fort': 1,                                                    // L9648
    'Legendary Captain 9 fort': 1, 'Legendary Captain 9 will': 1,          // stormwrack L5802
    'Stormcaster 2 will': 1, 'Stormcaster 5 will': 1, 'Stormcaster 8 will': 1, // L7576-7582
    'Swordsage 13 bab': 1, 'Swordsage 17 bab': 1,                          // tome_of_battle L1559, L1563
    'Swift Scion 2 fort': 1,                                               // unearthed_arcana L18874
    'Scourge of Chaos 2 ref': 1,                                           // bestiary_of_krynn_revised L13300 (PDF p.127, Ref column)
    'Constructor 8 fort': 1, 'Constructor 8 ref': 1,                       // constructor_prestige_class_fitz L211-215 (Mind's Eye: Constructor)
    'Body Leech 5 bab': 1,                                                 // the_body_leech_prestige_class L137 (Mind's Eye: The Body Leech)
    'Ruby Disciple 8 ref': 1,                                              // ruby_disciple_prestige_class_fitz L149-154 (Mind's Eye: The Ruby Disciple)
    'Shadow Mind 8 fort': 1, 'Shadow Mind 8 ref': 1,                       // shadow_mind_prestige_class_fitz L194-198 (Mind's Eye: Shadow Mind)
    'Shadow Mind 9 bab': 1,                                                // shadow_mind_prestige_class_fitz L202-206 (Mind's Eye: Shadow Mind)
    // champions_of_ruin L4580-4589 (Table 3-2, read on the page 2026-12-01): Fort and Ref
    // print one above good at every odd level, Will one above poor at 2nd
    'Justice of Weald and Woe 1 fort': 1, 'Justice of Weald and Woe 3 fort': 1,
    'Justice of Weald and Woe 5 fort': 1, 'Justice of Weald and Woe 7 fort': 1,
    'Justice of Weald and Woe 9 fort': 1,
    'Justice of Weald and Woe 1 ref': 1, 'Justice of Weald and Woe 3 ref': 1,
    'Justice of Weald and Woe 5 ref': 1, 'Justice of Weald and Woe 7 ref': 1,
    'Justice of Weald and Woe 9 ref': 1,
    'Justice of Weald and Woe 2 will': 1,
    // deities_and_demigods_fitz Tables 7-1 (p.205) and 7-2 (p.208), page images checked
    // 2026-12-06: both print the 10th-level Fort and Ref cells swapped against their columns
    // (value = printed - formula: poor +3 / good +7 at 10th)
    'Justiciar of Taiia 10 fort': 4, 'Justiciar of Taiia 10 ref': -4,
    'Soldier of Light 10 fort': -4, 'Soldier of Light 10 ref': 4, 'Soldier of Light 10 will': 4,
  };
  const rows = execAll(db,
    "SELECT name, json_extract(data, '$.bab_progression') AS bab, json_extract(data, '$.fort_progression') AS fort, "
    + "json_extract(data, '$.ref_progression') AS ref, json_extract(data, '$.will_progression') AS will, "
    + "json_extract(data, '$.class_table') AS ct FROM entry "
    + "WHERE type IN ('class','prc') AND json_extract(data, '$.class_table') IS NOT NULL");
  const seen = new Set(), wrong = [];
  for (const r of rows) {
    const table = JSON.parse(r.ct);
    if (!Array.isArray(table) || table.some(x => x && x.hit_dice != null)) continue;
    for (const row of table) {
      if (!row || !(Number(row.level) >= 1)) continue;
      const off = DND35.printedOffset(row, row.level, r);
      for (const stat of ['bab', 'fort', 'ref', 'will']) {
        if (!off[stat]) continue;
        const key = `${r.name} ${row.level} ${stat}`;
        seen.add(key);
        if (OFF[key] !== off[stat]) wrong.push(`${key}: ${off[stat]}`);
      }
    }
  }
  assert(!wrong.length, `off the label and not on the list: ${wrong.slice(0, 12).join('; ')}`);
  const stale = Object.keys(OFF).filter(k => !seen.has(k));
  assert(!stale.length, `listed but no longer off: ${stale.join('; ')}`);
});

test('racial class: BAB and saves come only from the racial Hit Dice its table names', (db) => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const rows = execAll(db,
    "SELECT name, source, json_extract(data, '$.class_table') AS ct FROM entry "
    + "WHERE type = 'class' AND name LIKE '%Racial Class%'");
  assertGE(rows.length, 8, 'expected the racial classes');
  // Which grant a Hit Die, and the race's type: complete_psionic L18379-18381 and
  // monster_manual_iv L18028, then the race entries. A rebuild that drops the "Racial Hit
  // Die" wording would make these quietly add nothing, so pin the count.
  const GRANTS = {
    'Thri-Kreen Racial Class': ['Monstrous Humanoid', 2],
    'Varag Racial Class': ['Humanoid', 3],
  };
  for (const r of rows) {
    const want = GRANTS[r.name];
    const pool = DND35.monsterClassPool(JSON.parse(r.ct),
      { name: r.name, creatureType: want && want[0] });
    assert(pool, `${r.name}: not read as a racial class`);
    assert(pool.at(99).hd === (want ? want[1] : 0),
      `${r.name}: final Hit Dice ${pool.at(99).hd}, expected ${want ? want[1] : 0}`);
    if (!want) {
      assert(pool.prog.bab === null && pool.at(1).printed.fort === 0,
        `${r.name}: grants no Hit Die, so it adds nothing`);
    }
  }
  assert(DND35.monsterClassPool([{ level: 1, special: 'Feat' }], { name: 'Fighter' }) === null,
    'an ordinary class with no numbers is not a racial class');
});

test('racial class: the printed Class Level column is in the table (report r-racial-class-levels)', (db) => {
  // class-picker folds these standard levels into character level, and race-picker's
  // "11 + class level" SR reads them. Spot values from the books.
  const col = (name) => {
    const r = execAll(db, "SELECT json_extract(data, '$.class_table') AS ct FROM entry "
      + "WHERE type = 'class' AND name = ?", [name])[0];
    assert(r, `${name}: missing`);
    return Object.fromEntries(JSON.parse(r.ct).map(row => [row.level, row.class_level]));
  };
  const SPOT = [
    ['Thri-Kreen Racial Class', 1, 0], ['Thri-Kreen Racial Class', 5, 2],  // complete_psionic L18379, L18387
    ['Duergar Racial Class', 20, 19],                                     // L17806
    ['Drow Racial Class', 4, 2],                                          // drow_of_the_underdark L23937
    ['Varag Racial Class', 5, 0], ['Varag Racial Class', 6, 1],           // monster_manual_iv L18036-18038
  ];
  for (const [name, level, want] of SPOT) {
    assert(col(name)[level] === want, `${name} ${level}: class_level ${col(name)[level]}, want ${want}`);
  }
  // Races of the Dragon's draconic variant prints no such column.
  assert(Object.values(col('Variant: Draconic Racial Class')).every(v => v == null),
    'the Draconic Racial Class has no Class Level column to carry');
});

test('epic prestige classes are labelled epic, not poor (report r-elh-epic-labels)', (db) => {
  // ELH p.24 (epic_level_handbook L2590-2594): their BAB and saves are the epic bonuses
  // by character level, which class-picker's epicSplit computes. Nine in ELH, two in
  // the Player's Guide to Faerun, four in Epic Insights (2026-12-03; its tables print only
  // Level and Special, epic_insights L3162 / L3293 / L3621 / L3722).
  const rows = execAll(db, "SELECT name, source FROM entry WHERE type = 'prc' AND "
    + "json_extract(data, '$.bab_progression') = 'epic' AND "
    + "json_extract(data, '$.fort_progression') = 'epic' AND "
    + "json_extract(data, '$.ref_progression') = 'epic' AND "
    + "json_extract(data, '$.will_progression') = 'epic'");
  const names = rows.map(r => r.name).sort();
  assert(names.length === 15, `expected 15 epic prestige classes, got ${names.length}: ${names}`);
  for (const n of ['Legendary Dreadnought', 'Netherese Arcanist', 'Spellfire Hierophant',
                   'Celestial Paragon', 'Master Arcane Artisan', 'Void Incarnate',
                   'Warlord of Utterdark']) {
    assert(names.includes(n), `${n} is not labelled epic`);
  }
});

test('race-picker: natural armor and size are a recorded share, not the whole field', () => {
  // Report r-mc-race-swap-na: the race wrote and cleared #ac-natural WHOLE, so a race
  // change wiped a monster class's share. Its share is recorded, saved, and taken back
  // exactly; the hooks are installed at module load (save-stability rule 8).
  const src = readSource('race-picker.js');
  assert(!/raceSetOwned\('ac-natural'/.test(src) && !/raceClearOwned\('ac-natural'/.test(src),
    'race-picker writes or clears #ac-natural wholesale again');
  assert(/_raceContribution/.test(src), 'the race\'s share is not saved');
  const hook = src.indexOf('installContributionHooks');
  const ready = src.indexOf('DB.ready.then');
  assert(hook > 0 && ready > hook, 'the persistence hooks must install before DB.ready, at module load');
  const cp = readSource('class-picker.js');
  assert(/function claimMonsterSize/.test(cp) && /RacePicker\.reapplySize/.test(cp),
    'a monster class no longer takes the race\'s size, or no longer gives it back');
});

test('printed cells: DND35.printedOffset is what a row prints beyond its labels', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const prog = { bab: 'poor', fort: 'poor', ref: 'poor', will: 'good' };
  const off = (row, level) => JSON.stringify(DND35.printedOffset(row, level, prog));
  const ZERO = '{"bab":0,"fort":0,"ref":0,"will":0}';
  // Illithid Savant 10th, savage_species table at L8280: Fort +4 where poor is +3.
  assert(off({ bab: '+5', fort: '+4', ref: '+3', will: '+7' }, 10)
    === '{"bab":0,"fort":1,"ref":0,"will":0}', 'one cell off');
  assert(off({ bab: '+5', fort: '+3', ref: '+3', will: '+7' }, 10) === ZERO, 'on the formula');
  assert(off({ bab: '+6/+1', fort: '+3', ref: '+3', will: '+7' }, 10)
    === '{"bab":1,"fort":0,"ref":0,"will":0}', '"+6/+1" reads as +6');
  assert(off({ level: 10 }, 10) === ZERO, 'an empty row says nothing');
  assert(off(null, 10) === ZERO, 'no row says nothing');
  assert(JSON.stringify(DND35.printedOffset({ bab: '+5' }, 10, {})) === ZERO, 'no label, no gap to measure');
});

test('monster-class: every spell resistance a monster class names can be read', (db) => {
  // This broke silently once: a re-walk changed the wording from "SR equal to" to "spell
  // resistance equal to", the parser matched nothing, and 22 classes lost the number with
  // no error anywhere. A rebuild has to fail here rather than ship a blank field.
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const rows = execAll(db,
    "SELECT name, source, json_extract(data, '$.class_table') AS ct, "
    + "json_extract(data, '$.class_features') AS cf FROM entry "
    + "WHERE type IN ('class','prc') AND json_extract(data, '$.class_table') IS NOT NULL");
  const names = [];
  for (const r of rows) {
    const table = JSON.parse(r.ct);
    if (!table.some(x => x && x.hit_dice != null)) continue;
    const srRows = table.filter(x => /spell resistance|\bSR\b/i.test((x && x.special) || ''));
    if (!srRows.length) continue;
    names.push(r.name);
    const feats = JSON.parse(r.cf || '[]');
    const feat = (Array.isArray(feats) ? feats : [])
      .find(f => /spell resistance/i.test((f && f.name) || ''));
    for (const row of srRows) {
      assert(DND35.parseSpellResistance(row.special)
          || (feat && DND35.parseSpellResistance(feat.description)),
        `${r.name} (${r.source}) ${row.level}: cannot read a value from "${row.special}"`
        + ` or its feature text`);
    }
  }
  assertGE(names.length, 22, `expected the SR-granting monster classes, got ${names.join(', ')}`);
});

test('monster-class: DND35.parseSpellResistance reads the printed shapes', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const read = (t) => JSON.stringify(DND35.parseSpellResistance(t));
  const LEVEL = (base) => JSON.stringify({ base, per: 'level' });
  const HD = (base) => JSON.stringify({ base, per: 'hd' });
  const FLAT = (base) => JSON.stringify({ base, per: null });
  // Each is the book's wording: savage_species unless marked.
  assert(read('has spell resistance equal to 7 + class level.') === LEVEL(7), 'L16625');
  assert(read('gains spell resistance equal to its class level + 10.') === LEVEL(10), 'L18298');
  assert(read('gains spell resistance equal to its class level +8.') === LEVEL(8), 'Ghaele');
  assert(read('gains spell resistance is equal to 5 + class level.') === LEVEL(5), 'L19227');
  assert(read('has spell resistance equal to 4 + its class level.') === LEVEL(4), 'L18729');
  assert(read('has spell resistance equal to 9 + Hit Dice from class level.') === HD(9), 'L19526');
  assert(read('has spell resistance equal to 11 + its HD from class levels.') === HD(11), 'L20639');
  assert(read('+2 Cha, spell resistance 5 + Hit Dice') === HD(5), 'planar_handbook L2119');
  assert(read('natural weapons, spell resistance 10 + class level, wings') === LEVEL(10), 'planar_handbook L1820');
  assert(read('SR 13, +2 Dex') === FLAT(13), 'L17279');
  assert(read('Dancing chains (4), spell resistance 17') === FLAT(17), 'planar_handbook L2127');
  assert(read('Cha +2, spell-like abilities (charm person 3/day), SR 16') === FLAT(16), 'L20159');
  // Names the ability and gives no number: the caller falls back to the feature text.
  assert(read('+2 Str, spell resistance') === 'null', 'L18331');
  assert(read('Spell resistance, evil eye 1/day, +2 Str') === 'null', 'L20656');
  assert(read('Like spell resistance, a rakshasa may suppress this ability') === 'null', 'Rakshasa');
  assert(read('') === 'null' && read(null) === 'null', 'nothing to read');
});

test('monster-class: a class with no table of its own points at one that has it', (db) => {
  // Scrag prints no table: "Scrags use all information from the troll class"
  // (savage_species L21180). fetchClassTable resolves that through variant_of, so any
  // table-less class has to resolve, or its numbers quietly fall back to a label.
  const empty = execAll(db,
    "SELECT name, source, json_extract(data, '$.variant_of') AS parent FROM entry "
    + "WHERE type IN ('class','prc') AND json_extract(data, '$.class_table') IS NULL");
  for (const e of empty) {
    assert(e.parent, `${e.name} (${e.source}) has no table and no variant_of`);
    const p = execOne(db,
      "SELECT json_extract(data, '$.class_table') AS ct FROM entry "
      + "WHERE type IN ('class','prc') AND name = ? AND source = ?", [e.parent, e.source]);
    assert(p && p.ct, `${e.name}: variant_of "${e.parent}" has no table in ${e.source}`);
  }
});

test('monster-class: class-picker wiring is present + persists monsterExt', () => {
  // Static guard for the apply/remove path and the save-stability
  // round-trip via the _multiclass stub.
  const src = readSource('class-picker.js');
  assert(/function getMonsterClassExtensions\s*\(/.test(src),
    'class-picker.js: getMonsterClassExtensions aggregator missing.');
  assert(/function applyMonsterClassExtensions\s*\(/.test(src),
    'class-picker.js: applyMonsterClassExtensions hook missing.');
  assert(/function removeMonsterClassExtensions\s*\(/.test(src),
    'class-picker.js: removeMonsterClassExtensions hook missing.');
  // applyToSheet must capture the previous ext BEFORE the entry is
  // replaced — otherwise re-apply would diff against the new (not
  // the old) extensions and apply zero delta.
  assert(/prevMonsterExt/.test(src),
    'class-picker.js: applyToSheet does not capture prevMonsterExt; ' +
    're-apply of monster classes would double-add ability bumps.');
  // _multiclass save shape must include monsterExt so removeClass
  // after a save/load can subtract the right delta.
  assert(/monsterExt:\s*e\.monsterExt/.test(src),
    'class-picker.js: collectData does not persist monsterExt on the ' +
    '_multiclass stub. After save/load, removeClass would not subtract ' +
    'the racial bumps that AUTO mode applied.');
  assert(/monsterExt:\s*stub\.monsterExt/.test(src),
    'class-picker.js: loadData does not restore monsterExt onto ' +
    'pickedClasses entries.');
});

test('monster-class: overlap NA stacking (DFA) uses max, not add (2026-06-16)', (db) => {
  // Regression for the kobold-DFA bug: an `overlap`-stacking class NA (DFA
  // "Scales") must take max(base NA, class value), not add. Kobold base NA 1 +
  // DFA Scales 2 should be max(1,2)=2, not 3.
  // DB: DFA is overlap, Dragon Shaman is additive (no flag).
  const dfa = execOne(db, "SELECT json_extract(data,'$.natural_armor_stacking') AS s "
    + "FROM entry WHERE name='Dragonfire Adept' AND type IN ('class','prc') LIMIT 1");
  assert(dfa && dfa.s === 'overlap',
    `Dragonfire Adept should be natural_armor_stacking='overlap', got ${dfa && dfa.s}`);
  const ds = execOne(db, "SELECT json_extract(data,'$.natural_armor_stacking') AS s "
    + "FROM entry WHERE name='Dragon Shaman' AND type IN ('class','prc') LIMIT 1");
  assert(!ds || ds.s == null,
    `Dragon Shaman should be additive (no overlap flag), got ${ds && ds.s}`);
  // Source: the apply path reads the flag + applies max(), tracking appliedNA.
  const src = readSource('class-picker.js');
  assert(/fetchNaStacking\s*\(/.test(src),
    'class-picker.js: fetchNaStacking helper missing.');
  assert(/naStacking\s*===\s*'overlap'/.test(src),
    'class-picker.js: applyMonsterClassExtensions does not branch on overlap.');
  // 2026-11-04: "everything else" is the CREATURE's NA (creatureNaturalArmor,
  // excluding this class), no longer the field minus this class - the field also
  // holds enhancements (Ryan). Behaviour is pinned by "DFA overlap NA compares
  // against the creature, not the field"; this keeps the source shape.
  assert(/Math\.max\(0,\s*ext\.naturalArmor\s*-\s*others\)/.test(src)
         && /creatureNaturalArmor\(\{\s*exclude:\s*entry\s*\}\)/.test(src),
    'class-picker.js: overlap NA is not computed as max(0, value - creature NA excluding this class).');
  assert(/appliedNA/.test(src),
    'class-picker.js: net applied NA not tracked (removal would be wrong).');
});

test('rebuild-killer: textarea auto-expand has details/visibility fallback', () => {
  // The pre-2026-05-17 autoExpand wrote scrollHeight unconditionally;
  // textareas in closed <details> or inactive tabs report 0 → showed
  // as a single line on load. Guard:
  //   1. autoExpand has a requestAnimationFrame retry when h <= 0
  //   2. document listens for `toggle` events to re-expand textareas
  //      inside the opened <details>
  const src = readSource('app.js');
  assert(/requestAnimationFrame/.test(src),
    'app.js: autoExpand has no requestAnimationFrame fallback — ' +
    'textareas in hidden tabs / closed <details> would collapse to ' +
    '1 line on load.');
  assert(/['"]toggle['"]/.test(src),
    'app.js: no toggle listener — textareas in <details> stay ' +
    'collapsed when the user opens the section.');
});

test('save: app.js#collectData wires every UI module', () => {
  // Catch the case where collectData/loadData is added to a module but
  // not plumbed through app.js.
  const src = readSource('app.js');
  const body = extractFunctionBody(src, 'collectData');
  assert(body, "Couldn't extract app.js#collectData body");
  for (const mod of ['Character', 'Equipment', 'Spells', 'Feats',
                     'Companion', 'ClassFeatures', 'Skills']) {
    assert(
      new RegExp(`${mod}\\.collect(Data|CustomSkills)?\\s*\\(`).test(body),
      `app.js#collectData does not call ${mod}.collectData() — saves ` +
      `will silently drop this module's state.`
    );
  }
  const loadBody = extractFunctionBody(src, 'loadData');
  assert(loadBody, "Couldn't extract app.js#loadData body");
  for (const mod of ['Character', 'Equipment', 'Spells', 'Feats',
                     'Companion', 'ClassFeatures', 'Skills']) {
    assert(
      new RegExp(`${mod}\\.load(Data|CustomSkills)?\\s*\\(`).test(loadBody),
      `app.js#loadData does not call ${mod}.loadData() — imports ` +
      `will silently drop this module's state.`
    );
  }
});

// ---- tests: creature-race-picker.js (creature as playable race) ----------
//
// A creature with an `as_character` block can be picked as a playable race.
// Two parts: a racial-adjustment layer (mirrors race-picker) + a synthetic
// racial-HD class row injected into class-picker's multiclass aggregate.
// These guards cover the DB query shape, the data.js type→progression mapping
// (load-bearing: wrong labels mean wrong BAB/saves on every monster PC), the
// synthetic-row save round-trip, and the double-count guard.
//
// MIGRATION NOTE (2026-06-03): the v3 walk emits a book's "X as Characters"
// sidebars as standalone type=race entries (which the MAIN race-picker
// surfaces) rather than as_character blocks on the creature. The MM I REPLACE
// migrated all of Monster Manual I this way, so the legacy as_character path
// below now serves only NOT-yet-walked books (MM III/IV/V, Frostburn,
// Sandstorm, Draconomicon, Drow of the Underdark — 24 creatures). Ryan's
// call: race-shaped entries go in the main picker now; the creature-race-
// picker is reserved for the full derived stat blocks later. The two shape
// tests below assert the INVARIANT contract, not specific (migratable) names.

// Eval data.js (a bare `const DND35 = {...}` with no exports) so the pure
// helpers can be exercised in Node.
function loadDND35() {
  const src = readSource('data.js');
  return new Function(src + '\nreturn DND35;')();
}

test('creature-race-picker: the as_character migration to type=race is COMPLETE', (db) => {
  // 2026-06-27: every creature "[X] as Characters" writeup is now a standalone
  // type=race entry (the last 24 — MM III + the legacy structured ones — were
  // promoted; the block is stripped from the creature by
  // apply_monster_aschar_races.py). The creature-race picker is now reserved for
  // the harder stat-block INFERENCE. So NO creature should still carry an
  // as_character / as_characters block.
  const rows = execAll(db,
    "SELECT e.name, e.source FROM entry e "
    + "WHERE e.type = 'creature' "
    + "  AND (json_extract(e.data, '$.as_character')  IS NOT NULL "
    + "    OR json_extract(e.data, '$.as_characters') IS NOT NULL) "
    + "ORDER BY e.name");
  assert(rows.length === 0,
    `${rows.length} creature(s) still carry an as_character/as_characters block — `
    + `they should be migrated to type=race (see _monster_aschar_races_data.py): `
    + rows.slice(0, 8).map(r => `${r.name} [${r.source}]`).join(', '));
});

test('race-picker: migrated monster-as-characters races carry the picker shape', (db) => {
  // Shape-CONTRACT test for the promoted "[X] as Characters" race entries
  // (2026-06-27). These are now stable type=race rows, so naming them is fine.
  // Contract: ability_mods [{ability,modifier}], int level_adjustment, int
  // racial_hd (+ racial_hd_type when HD>0) — the shape the race-picker consumes.
  for (const nm of ['Sand Giant', 'Crystalline Troll', 'Kenku', 'Windscythe', 'Crucian']) {
    const r = execOne(db,
      "SELECT json_extract(data,'$.ability_mods')     AS am, "
      + "json_extract(data,'$.level_adjustment') AS la, "
      + "json_extract(data,'$.racial_hd')        AS hd, "
      + "json_extract(data,'$.racial_hd_type')   AS hdt "
      + "FROM entry WHERE type='race' AND name=? LIMIT 1", [nm]);
    assert(r, `migrated race "${nm}" should exist as type=race`);
    const am = r.am ? JSON.parse(r.am) : null;
    assert(Array.isArray(am) && am.length && 'ability' in am[0] && 'modifier' in am[0],
      `${nm}: ability_mods [{ability,modifier}] present`);
    assert(typeof r.la === 'number', `${nm}: level_adjustment int`);
    assert(typeof r.hd === 'number', `${nm}: racial_hd int`);
    if (r.hd > 0) assert(typeof r.hdt === 'string' && r.hdt,
      `${nm}: racial_hd_type present when HD>0`);
  }
});

test('race-picker: MM "as characters" sidebars surface as type=race with LA', (db) => {
  // The v3 walk emits the MM "X as Characters" sidebars as standalone
  // type=race entries; the main race-picker's `WHERE type='race'` query picks
  // them up automatically and shows "LA: +N". Guard that the migrated set is
  // present, includes the races that USED to be creature-as_character blocks
  // (Bugbear/Goblin/Gnoll/Kobold/Ogre), and carries a picker-usable shape.
  const rows = execAll(db,
    "SELECT name, data FROM entry "
    + "WHERE type='race' AND source='Monster Manual' ORDER BY name");
  assertGE(rows.length, 26);
  const names = rows.map(r => r.name);
  for (const n of ['Bugbear', 'Goblin', 'Gnoll', 'Kobold', 'Ogre']) {
    assert(names.includes(n),
      `MM "as characters" race "${n}" should surface in the main race-picker`);
  }
  // Every MM race carries a picker-usable shape: ability_mods list + an
  // integer level_adjustment (the picker renders "LA: +N" from it).
  for (const r of rows) {
    const d = JSON.parse(r.data);
    assert(Array.isArray(d.ability_mods),
      `${r.name}: ability_mods must be a list`);
    assert(typeof d.level_adjustment === 'number',
      `${r.name}: level_adjustment must be an int`);
  }
});

test('race-picker: MM monster races carry racial_hd (int); 1-HD races are 0', (db) => {
  // racial_hd is a canonical race field (2026-06-03). A monster race's racial HD =
  // its creature stat block's base HD, EXCEPT a 1-HD creature has that HD replaced by
  // its first class level (racial_hd 0) — validated against the "X as Characters"
  // sidebars (multi-HD = "—Racial Hit Dice: Nd8"; 1-HD = "feats per class level", incl.
  // the non-humanoid Aasimar/Tiefling/Pixie). racial_hd>0 carries type+die for the
  // char sheet's BAB/save/HP derivation.
  const rows = execAll(db,
    "SELECT name, data FROM entry WHERE type='race' AND source='Monster Manual'");
  const byName = {};
  let withHd = 0;
  for (const r of rows) {
    const d = JSON.parse(r.data);
    byName[r.name] = d;
    assert(typeof d.racial_hd === 'number',
      `${r.name}: racial_hd must be an int (canonical race field, default 0)`);
    if (d.racial_hd > 0) {
      withHd++;
      assert(typeof d.racial_hd_die === 'number',
        `${r.name}: racial_hd>0 must carry racial_hd_die`);
      assert(typeof d.racial_hd_type === 'string' && d.racial_hd_type,
        `${r.name}: racial_hd>0 must carry racial_hd_type`);
    } else {
      assert(d.racial_hd_die === null || d.racial_hd_die === undefined,
        `${r.name}: racial_hd 0 must have null racial_hd_die`);
    }
  }
  assertGE(withHd, 18);  // ~21 of 31 MM races are monster races with racial HD
  assert(byName['Ogre'] && byName['Ogre'].racial_hd === 4 &&
         byName['Ogre'].racial_hd_die === 8 &&
         byName['Ogre'].racial_hd_type === 'Giant', 'Ogre = 4d8 Giant racial HD');
  for (const n of ['Aasimar', 'Tiefling', 'Pixie', 'Goblin', 'Kobold']) {
    assert(byName[n] && byName[n].racial_hd === 0,
      `${n} racial_hd = 0 (1-HD race: racial HD replaced by class per the sidebar)`);
  }
});

test('data.js: creatureTypeToProg maps creature types to BAB/save labels', () => {
  const D = loadDND35();
  assert(typeof D.creatureTypeToProg === 'function',
    'data.js missing creatureTypeToProg');
  // Humanoid: 3/4 BAB (average), good Ref only.
  const h = D.creatureTypeToProg('Humanoid (Goblinoid)');
  assert(h.bab === 'average', 'Humanoid BAB should be average (3/4)');
  assert(h.fort === 'poor' && h.ref === 'good' && h.will === 'poor',
    'Humanoid good save = Ref only');
  // Monstrous Humanoid: full BAB, good Ref + Will.
  const mh = D.creatureTypeToProg('Monstrous Humanoid');
  assert(mh.bab === 'good' && mh.ref === 'good' && mh.will === 'good' &&
         mh.fort === 'poor', 'Monstrous Humanoid: full BAB, good Ref+Will');
  // Outsider: full BAB, all three good.
  const o = D.creatureTypeToProg('Outsider');
  assert(o.bab === 'good' && o.fort === 'good' && o.ref === 'good' &&
         o.will === 'good', 'Outsider: full BAB, all good saves');
  // Fey: 1/2 BAB (poor), good Ref + Will.
  const f = D.creatureTypeToProg('Fey');
  assert(f.bab === 'poor' && f.ref === 'good' && f.will === 'good' &&
         f.fort === 'poor', 'Fey: poor BAB, good Ref+Will');
  assert(D.creatureTypeToProg('Bogusoid') === null,
    'unknown type returns null');
});

test('data.js: creatureTypeToProg labels reproduce creatureBABAtHD/SaveAtHD', () => {
  // The synthetic racial-HD row uses the prog LABELS; for a single block
  // of N HD the pooled aggregate must reproduce the direct per-type
  // formulas (creatureBABAtHD / creatureSaveAtHD) exactly, else a
  // monster PC's BAB/saves drift from RAW.
  const D = loadDND35();
  // Bugbear: 3 Humanoid HD → BAB +2 (avg), Fort +1 (poor), Ref +3 (good).
  assert(D.creatureBABAtHD('Humanoid', 3) === 2, 'Humanoid 3HD BAB = 2');
  assert(D.creatureSaveAtHD('Humanoid', 3, 'Fort') === 1, 'poor Fort = 1');
  assert(D.creatureSaveAtHD('Humanoid', 3, 'Ref') === 3, 'good Ref = 3');
  const prog = D.creatureTypeToProg('Humanoid');
  assert(prog.bab === 'average' && prog.fort === 'poor' && prog.ref === 'good',
    'prog labels encode the same progressions');
});

test('creature-race-picker: queries creatures filtered by as_character', () => {
  const src = readSource('creature-race-picker.js');
  assert(/type\s*=\s*'creature'/.test(src),
    'creature-race-picker.js does not query type=creature');
  assert(/json_extract\([^)]*'\$\.as_character'\)\s+IS NOT NULL/.test(src),
    'creature-race-picker.js does not filter on as_character presence');
});

test('creature-race-picker: injects synthetic HD + uses creatureTypeToProg', () => {
  const src = readSource('creature-race-picker.js');
  assert(/ClassPicker\.addRacialHD\s*\(/.test(src),
    'creature-race-picker.js does not call ClassPicker.addRacialHD — ' +
    'racial Hit Dice would not reach BAB/saves.');
  assert(/creatureTypeToProg\s*\(/.test(src),
    'creature-race-picker.js does not derive prog via creatureTypeToProg.');
  assert(/ClassPicker\.removeRacialHD\s*\(/.test(src),
    'creature-race-picker.js does not call removeRacialHD — clearing / ' +
    're-picking would leave a stale synthetic HD row.');
});

test('creature-race-picker: double-count guard against Savage Species class', () => {
  const src = readSource('creature-race-picker.js');
  assert(/ClassPicker\.hasMonsterClassFor\s*\(/.test(src),
    'creature-race-picker.js does not consult hasMonsterClassFor — a ' +
    'creature-race layered on its own Savage Species monster class would ' +
    'double-count HD/abilities with no warning.');
});

test('save: class-picker round-trips synthetic racialHD rows', () => {
  // Synthetic racial-HD rows (creature-as-race) are NOT DB classes, so
  // their prog can't be rehydrated from the class table. collectData must
  // persist racialHD + creatureRace + prog directly, and loadData must
  // reconstruct from the stub BEFORE attempting a DB class lookup.
  const src = readSource('class-picker.js');
  assert(/addRacialHD/.test(src) && /removeRacialHD/.test(src) &&
         /hasMonsterClassFor/.test(src),
    'class-picker.js does not expose the racial-HD API.');
  // collectData persists the synthetic-row fields.
  assert(/racialHD:\s*e\.racialHD/.test(src),
    'class-picker.js collectData does not persist e.racialHD.');
  assert(/creatureRace:\s*e\.creatureRace/.test(src),
    'class-picker.js collectData does not persist e.creatureRace.');
  assert(/prog:\s*e\.racialHD\s*\?\s*e\.prog/.test(src),
    'class-picker.js collectData does not persist prog for synthetic rows ' +
    '(it would be lost — synthetic rows have no DB class to rehydrate from).');
  // loadData reconstructs synthetic rows directly.
  assert(/if\s*\(\s*stub\.racialHD\s*\)/.test(src),
    'class-picker.js loadData has no `if (stub.racialHD)` branch — ' +
    'synthetic rows would fail DB resolution and lose their prog.');
  // The window export includes the new API.
  assert(/window\.ClassPicker\s*=\s*\{[^}]*addRacialHD[^}]*\}/.test(src),
    'window.ClassPicker does not export addRacialHD.');
});

test('save: gestalt flag + Side B emit/omit and hydrate symmetrically', () => {
  // Gestalt persists Side B as `_multiclassB` + a `_gestalt: true` flag,
  // omitting both when they'd be empty/false so non-gestalt saves are
  // byte-identical to the pre-gestalt format. Both sides hydrate through
  // the shared hydrateStub helper.
  const src = readSource('class-picker.js');
  // Emit: flag only when gestalt; Side B only when non-empty.
  assert(/if\s*\(\s*gestalt\s*\)\s*out\._gestalt\s*=\s*true/.test(src),
    'collectData does not emit `_gestalt` only when gestalt is on.');
  assert(/if\s*\(\s*pickedClassesB\.length\s*\)\s*\{[\s\S]{0,120}out\._multiclassB/.test(src),
    'collectData does not gate `_multiclassB` on pickedClassesB.length ' +
    '(a non-gestalt save would gain an empty key, breaking byte-identity).');
  // Load: gestalt flag restored; Side B hydrated via hydrateStub.
  assert(/gestalt\s*=\s*!!\(\s*data\s*&&\s*data\._gestalt\s*\)/.test(src),
    'loadData does not restore the gestalt flag from data._gestalt.');
  assert(/data\._multiclassB[\s\S]{0,160}hydrateStub\(stub\)/.test(src),
    'loadData does not hydrate _multiclassB through hydrateStub.');
});

test('gestalt: synthesis ranks none below poor (monster dead-level safety)', () => {
  // The per-level synthesizer must treat a no-progression category (null,
  // e.g. a Savage-Species monster class dead level) as ranking BELOW poor,
  // so max(present, null) = present and max(null, null) = 0-contribution.
  // This is what lets Phase 3 monster classes slot in without an engine
  // rewrite (Ryan's max(N, null) = N).
  const src = readSource('class-picker.js');
  assert(/BAB_RANK\s*=\s*\{\s*good:\s*3,\s*avg:\s*2,\s*poor:\s*1\s*\}/.test(src),
    'BAB_RANK is missing or not good>avg>poor (none implicitly 0).');
  assert(/SAVE_RANK\s*=\s*\{\s*good:\s*2,\s*poor:\s*1\s*\}/.test(src),
    'SAVE_RANK is missing or not good>poor (none implicitly 0).');
  assert(/function\s+betterCat[\s\S]{0,200}if\s*\(\s*ra\s*===\s*0\s*&&\s*rb\s*===\s*0\s*\)\s*return\s+null/.test(src),
    'betterCat does not return null when both categories are absent — a ' +
    'dead level on both sides would wrongly contribute.');
  // gestaltTotals takes lvl = max(ΣA, ΣB), never the sum. Each side may first fold in
  // the standard levels a racial class granted (racialClassStandingOf, 2026-11-19).
  assert(/lvl:\s*Math\.max\(ea\.length(\s*-\s*\(foldA \? foldA\.folded : 0\))?,\s*eb\.length(\s*-\s*\(foldB \? foldB\.folded : 0\))?\)/.test(src),
    'gestaltTotals does not set lvl = max(ΣA, ΣB) — gestalt level must not ' +
    'be the sum of the two sides.');
});

// ---- tests: book filter --------------------------------------------------
//
// The book filter is a global picker scope. These tests assert the
// infrastructure exists (state + persistence + wiring) and verify that
// each picker's row loop consults BookFilter so a filter actually
// reaches the autocomplete suggestions.

// ---- tests: bloodline.js (UA Bloodlines subsystem) ------------------------

test('bloodline: DB has the Fireclaw bloodline with parseable strengths', (db) => {
  const r = execOne(db,
    "SELECT name, source, data FROM entry WHERE type='bloodline' "
    + "AND name='Fireclaw'");
  assert(r, 'Fireclaw bloodline missing from DB (type=bloodline)');
  assert(/Diamond Soul/.test(r.source),
    `Fireclaw should be sourced from Diamond Soul homebrew, got ${r.source}`);
  const d = JSON.parse(r.data);
  assert(d.strengths && d.strengths.major,
    'Fireclaw should carry a strengths.major column');
  const traits = d.strengths.major.traits;
  assertNotEmpty(traits, 'Fireclaw Major column has no traits');
  // The ability bumps are the ONLY field bloodline.js auto-applies.
  const bumps = {};
  for (const t of traits) {
    if (t.ability && typeof t.ability === 'object') bumps[t.level] = t.ability;
  }
  assert(JSON.stringify(bumps[3]) === '{"CHA":1}', 'L3 should bump CHA +1');
  assert(JSON.stringify(bumps[6]) === '{"DEX":1}', 'L6 should bump DEX +1');
  assert(JSON.stringify(bumps[8]) === '{"CON":1}', 'L8 should bump CON +1');
  assert(JSON.stringify(d.strengths.major.bloodline_levels_required)
    === '[3,6,12]', 'Major slot schedule should be [3,6,12]');
});

test('bloodline: catalog query is filter-shape compatible', (db) => {
  // The exact SELECT bloodline.js#buildCatalog issues (LEFT JOIN book
  // for the source-recency tiebreak; e.source surfaced for the filter).
  const rows = execAll(db,
    "SELECT e.id AS bl_id, e.name, e.version, e.source, "
    + "       b.publication_date "
    + "FROM entry e LEFT JOIN book b ON b.name = e.source "
    + "WHERE e.type = 'bloodline' "
    + "ORDER BY e.name COLLATE NOCASE, "
    + "         CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, "
    + "         b.publication_date DESC");
  assertNotEmpty(rows, 'bloodline catalog query returned no rows');
  assert(rows.every(r => 'source' in r && 'name' in r && 'bl_id' in r),
    'catalog rows must expose name/source/bl_id for the BookFilter gate');
});

test('bloodline: module exposes the persistence + bonus API', () => {
  const src = readSource('bloodline.js');
  for (const sym of ['getActiveBonuses', 'getClassLevelLabel',
                     'collectData', 'loadData']) {
    assert(new RegExp(`\\b${sym}\\b`).test(src),
      `bloodline.js does not export ${sym}`);
  }
  assert(/window\.Bloodline\s*=/.test(src),
    'bloodline.js does not assign window.Bloodline');
});

test('bloodline: consults BookFilter + listens for both filter events', () => {
  // BookFilter.allowsEntry delegates to HomebrewFilter, so the single
  // gate covers both campaign-scope and the per-entry homebrew toggle.
  // The module must also re-run on BOTH filter events so toggling
  // Diamond Soul homebrew surfaces/hides the catalog live.
  const src = readSource('bloodline.js');
  assert(/BookFilter\.allowsEntry\s*\(/.test(src),
    'bloodline.js does not consult BookFilter.allowsEntry — homebrew ' +
    'bloodlines would show even when their source is filtered out.');
  assert(/['"]book-filter-changed['"]/.test(src),
    'bloodline.js does not listen for book-filter-changed.');
  assert(/['"]homebrew-filter-changed['"]/.test(src),
    'bloodline.js does not listen for homebrew-filter-changed — ' +
    'enabling Diamond Soul homebrew would not surface Fireclaw until reload.');
});

test('bloodline: app.js wires save/load + the ability-bump bonus layer', () => {
  const src = readSource('app.js');
  const collectBody = extractFunctionBody(src, 'collectData');
  const loadBody = extractFunctionBody(src, 'loadData');
  const bonusBody = extractFunctionBody(src, 'collectActiveBonuses');
  assert(/Bloodline\.collectData\s*\(/.test(collectBody),
    'app.js#collectData does not call Bloodline.collectData — saved ' +
    'sheets silently drop the bloodline selection.');
  assert(/Bloodline\.loadData\s*\(/.test(loadBody),
    'app.js#loadData does not call Bloodline.loadData.');
  assert(/Bloodline\.getActiveBonuses\s*\(/.test(bonusBody),
    'app.js#collectActiveBonuses does not fold in Bloodline.getActiveBonuses ' +
    '— bloodline ability bumps would never reach the ability modifiers.');
});

test('bloodline: _bloodlines persists name+source per entry, not a brittle DB id', () => {
  // Save-stability rule #7: entry ids renumber on every DB rebuild, so
  // the save must resolve by a human-meaningful identifier. (Multi-bloodline
  // 2026-06-09: collectData now maps over a stack, so the per-entry loop var
  // is the subject — assert the invariant shape-agnostically, not pinned to
  // the old single `state.*`.)
  const src = readSource('bloodline.js');
  const collectBody = extractFunctionBody(src, 'collectData');
  assert(/name:\s*\w+\.name/.test(collectBody)
      && /source:\s*\w+\.source/.test(collectBody),
    'bloodline.js#collectData must persist name + source per bloodline.');
  assert(!/\bid:\s*\w+\.id\b/.test(collectBody),
    'bloodline.js#collectData must NOT persist a DB id (renumbers on rebuild).');
  assert(/resolveSelection/.test(src),
    'bloodline.js must resolve the saved selection against the catalog ' +
    'by name/source (resolveSelection).');
});

test('bloodline: multi-stack save shape — _bloodlines array + legacy _bloodline migration', () => {
  // Multi-bloodline (2026-06-09): the canonical save key is the `_bloodlines`
  // ARRAY; loadData must still accept a legacy single `_bloodline` object and
  // migrate it forward to a one-element stack so pre-existing saves survive.
  const src = readSource('bloodline.js');
  const collectBody = extractFunctionBody(src, 'collectData');
  const loadBody = extractFunctionBody(src, 'loadData');
  assert(/_bloodlines/.test(collectBody),
    'bloodline.js#collectData must emit the _bloodlines array.');
  assert(/_bloodlines/.test(loadBody) && /_bloodline\b/.test(loadBody),
    'bloodline.js#loadData must read _bloodlines AND migrate legacy _bloodline.');
});

test('save: bloodline.js syncSlots preserves slotsPaid when unresolved (load-before-DB-ready)', () => {
  // Save-stability rule #4: a saved character can load BEFORE DB.ready has
  // built the bloodline catalog. If syncSlots() unconditionally rewrites
  // state.slotsPaid from the (empty) resolved threshold list, the saved
  // bloodline-level checkboxes are wiped for good — the DB.ready re-render
  // has nothing left to restore. The guard must early-return when the
  // strength can't resolve, leaving the saved flags intact. (Bug fixed
  // 2026-06-05: checked bloodline-level slots vanished on reload.)
  const src = readSource('bloodline.js');
  const body = extractFunctionBody(src, 'syncSlots');
  assert(body, 'syncSlots not found in bloodline.js');
  const retIdx = body.search(/\breturn\b/);
  // Multi-bloodline: syncSlots now operates on a per-bloodline state arg, so
  // the subject is `<var>.slotsPaid =` rather than the old single `state.`.
  const assignIdx = body.search(/\w+\.slotsPaid\s*=/);
  assert(retIdx !== -1,
    'bloodline.js#syncSlots has no early-return guard — a load-before-DB-' +
    'ready wipes slotsPaid (bloodline-level checkboxes do not survive reload).');
  assert(assignIdx !== -1 && retIdx < assignIdx,
    'bloodline.js#syncSlots must guard (return) BEFORE overwriting ' +
    'slotsPaid, so an unresolved strength preserves the saved flags.');
});

test('bloodline: skill bonuses — direct folds into total, affinity is a note', () => {
  // UA bloodlines grant two kinds of skill bonus: unconditional "+N on
  // <Skill> checks" (direct → skill TOTAL) and situational "<X> affinity
  // +2/+4/+6" (the 5 social skills vs creatures of the bloodline → a NOTE,
  // never the total). bloodline.js parses its own regular trait names;
  // skills.js#recalc consumes them.
  const bl = readSource('bloodline.js');
  assert(/\bgetActiveSkillBonuses\b/.test(bl),
    'bloodline.js does not expose getActiveSkillBonuses.');
  assert(/window\.Bloodline\s*=[\s\S]*getActiveSkillBonuses/.test(bl)
      || /getActiveSkillBonuses,/.test(bl),
    'getActiveSkillBonuses is not exported on window.Bloodline.');
  assert(/\bdirect\b/.test(bl) && /\baffinities\b/.test(bl),
    'getActiveSkillBonuses must return a {direct, affinities[]} split ' +
    '(one affinity per bloodline — every UA bloodline grants one).');
  const sk = readSource('skills.js');
  assert(/Bloodline\.getActiveSkillBonuses\s*\(/.test(sk),
    'skills.js#recalc does not consult Bloodline.getActiveSkillBonuses — ' +
    'bloodline skill bonuses never reach the skills tab.');
  assert(/\+\s*bloodlineBonus\b/.test(sk),
    'skills.js must add the DIRECT bloodline bonus to the skill total.');
  assert(/bloodline affinity/.test(sk),
    'skills.js must surface the AFFINITY bonus as a situational note ' +
    '(never added to the total).');
});

test('bloodline: ability bumps render in the Template/Bloodline column, not Item', () => {
  // Bloodline ability bumps must surface in the read-only Template /
  // Bloodline column (which hides when empty), not lumped into Item Bonus.
  const html = readSource('index.html');
  assert(/type="hidden"\s+id="str-template"/.test(html),
    'index.html: #str-template should be a hidden backing input (picker-' +
    'written + persisted), with the visible value in the Template/Bloodline span.');
  assert(/id="str-tplbl"/.test(html) && /id="cha-tplbl"/.test(html),
    'index.html: missing the per-ability Template/Bloodline display spans (#x-tplbl).');
  assert(/Template\s*\/\s*Bloodline/.test(html),
    'index.html: the ability column header should read "Template / Bloodline".');
  assert(/ability-table hide-tplbl-col/.test(html),
    'index.html: ability table should start with hide-tplbl-col (hidden when empty).');

  const app = readSource('app.js');
  assert(/bloodlineAbilities/.test(app),
    'app.js#collectActiveBonuses must expose the bloodline portion separately ' +
    '(bloodlineAbilities) so it can show in its own column, not Item Bonus.');

  const ch = readSource('character.js');
  assert(/bloodlineBonus(es)?\b/.test(ch) && /\bmiscBonus\b/.test(ch),
    'character.js#recalc must split the merged active bonus into misc vs bloodline.');
  assert(/-tplbl`?\)/.test(ch) || /-tplbl"/.test(ch) || /\$\(`#\$\{lower\}-tplbl`\)/.test(ch),
    'character.js must write the Template/Bloodline span (#x-tplbl).');
  assert(/hide-tplbl-col/.test(ch),
    'character.js must toggle hide-tplbl-col when the column is empty.');
});

test('ability table: Misc (catch-all, hides empty) + Temp delta column; no Temp Score/Mod', () => {
  // Item Bonus → Misc (read-only catch-all of items/rage/conditions, hides
  // when empty). The two redundant Temp Score / Temp Mod columns are replaced
  // by a single writable Temp ADJUSTMENT (delta) right before Modifier.
  const html = readSource('index.html');
  assert(/<th class="ability-col-misc">Misc<\/th>/.test(html),
    'index.html: the catch-all column header should be "Misc".');
  assert(/id="str-misc"/.test(html) && /id="cha-misc"/.test(html),
    'index.html: per-ability Misc spans (#x-misc) missing.');
  assert(/hide-misc-col/.test(html),
    'index.html: ability table should start with hide-misc-col (hidden when empty).');
  assert(/<th>Temp<\/th>/.test(html) && /class="ability-score ability-temp"/.test(html),
    'index.html: a writable Temp column should exist.');
  // The ability-table Temp Score / Temp Mod columns are gone (the saves
  // table keeps its own "Temp Mod" column, so check the ability-specific ids).
  assert(!/id="str-tempmod"/.test(html) && !/id="cha-tempmod"/.test(html),
    'index.html: the old ability Temp Mod spans (#x-tempmod) must be removed.');

  const app = readSource('app.js');
  // The score assembly moved into getAbilityScore (2026-12-08, the soulmeld
  // cap needs the SCORE); getAbilityMod is its modifier.
  const body = extractFunctionBody(app, 'getAbilityScore');
  assert(/-temp`?\)?\.value|#\$\{ab\}-temp/.test(body) && /score\s*\+=/.test(body),
    'app.js#getAbilityScore must add the Temp value to the score as a delta ' +
    '(not replace the base score).');
  assert(!/active\s*=\s*temp/.test(body),
    'app.js#getAbilityScore must NOT use the old temp-replaces-base logic.');
  assert(/getAbilityScore\(ability, abilityBonuses\)/.test(extractFunctionBody(app, 'getAbilityMod')),
    'app.js#getAbilityMod must read its score from getAbilityScore (Temp included).');

  const ch = readSource('character.js');
  assert(/-temp-adj/.test(ch),
    'character.js must persist Temp under the new `-temp-adj` key (the meaning ' +
    'changed from a full alternate score to a delta).');
  assert(/hide-misc-col/.test(ch),
    'character.js must toggle hide-misc-col when the Misc column is empty.');
});

test('bloodline: registered in the index.html module load order', () => {
  const html = readSource('index.html');
  assert(/['"]bloodline\.js['"]/.test(html),
    'index.html does not load bloodline.js in the document.write module list.');
});

test('bloodline: picker on Character tab, panel on Feats & Abilities tab', () => {
  // Relocation (2026-06-03): the picker (#bloodline-picker) sits with the
  // Template Lookup on the Character tab; the trait panel
  // (#bloodline-section) moved into #tab-feats. Assert both anchors
  // exist and the panel is inside the feats tab, not class-features.
  const html = readSource('index.html');
  assert(/id="bloodline-picker"/.test(html),
    'index.html missing the #bloodline-picker (Character-tab Bloodline Lookup).');
  assert(/id="bloodline-name"/.test(html) && /id="bloodline-options"/.test(html),
    'index.html missing the bloodline name input / datalist.');
  const featsTab = html.slice(html.indexOf('id="tab-feats"'),
    html.indexOf('id="tab-equipment"'));
  assert(/id="bloodline-section"/.test(featsTab),
    'bloodline panel (#bloodline-section) is not inside the Feats & Abilities tab.');
  const cfTab = html.slice(html.indexOf('id="tab-class-features"'),
    html.indexOf('id="tab-notes"'));
  assert(!/id="bloodline-section"/.test(cfTab),
    'bloodline panel should have moved OUT of the Class Features tab.');
});

test('bloodline: class-picker appends the bloodline level to Class & Level', () => {
  // (b) The Class & Level box rebuild includes the bloodline segment via
  // Bloodline.getClassLevelLabel, and class-picker re-runs on
  // bloodline-changed so the count refreshes.
  const src = readSource('class-picker.js');
  assert(/Bloodline\.getClassLevelLabel\s*\(/.test(src),
    'class-picker does not append Bloodline.getClassLevelLabel to #char-class.');
  assert(/['"]bloodline-changed['"]/.test(src),
    'class-picker does not listen for bloodline-changed (Class & Level box ' +
    'would not refresh when the bloodline / its slot count changes).');
});

test('bloodline: injected bonus-feat rows are excluded from Feats save', () => {
  // (c) Bloodline-injected feat rows are DERIVED (data-from-bloodline),
  // re-synced from the selection — Feats.collectData must skip them so
  // they do not double-persist + duplicate on reload.
  const feats = readSource('feats.js');
  const collectBody = extractFunctionBody(feats, 'collectData');
  assert(/fromBloodline/.test(collectBody),
    'feats.js#collectData does not skip data-from-bloodline rows — injected ' +
    'bonus feats would persist as user feats and duplicate on reload.');
  const bl = readSource('bloodline.js');
  assert(/syncBonusFeats/.test(bl) && /Feats\.addFeat\s*\(/.test(bl),
    'bloodline.js does not inject bonus feats via Feats.addFeat (syncBonusFeats).');
  assert(/data-from-bloodline|fromBloodline/.test(bl),
    'bloodline.js does not mark its injected feat rows as data-from-bloodline.');
});

test('layout: rarely-used pickers consolidated into #character-lookups', () => {
  // 2026-06-03 UX pass: the browse walls + Template/Bloodline/Class
  // lookups + Build Timeline fold into one collapsed disclosure to free
  // vertical space. Each picker injects into a host div (with a fallback
  // to its old in-grid placement). The Class & Level box stays visible.
  const html = readSource('index.html');
  assert(/id="character-lookups"/.test(html),
    'missing the consolidated #character-lookups disclosure');
  for (const host of ['race-browse-host', 'creature-race-browse-host',
                      'deity-browse-host', 'template-lookup-host']) {
    assert(new RegExp(`id="${host}"`).test(html),
      `missing host div #${host} in the consolidated area`);
  }
  // Class & Level box stays OUTSIDE / above the consolidated area.
  assert(html.indexOf('id="char-class"') < html.indexOf('id="character-lookups"'),
    'Class & Level box (#char-class) should stay above the consolidated lookups.');
  // Each picker reroutes into its host div.
  assert(/race-browse-host/.test(readSource('race-picker.js')),
    'race-picker not rerouted to #race-browse-host.');
  assert(/creature-race-browse-host/.test(readSource('creature-race-picker.js')),
    'creature-race-picker not rerouted.');
  assert(/deity-browse-host/.test(readSource('deity-picker.js')),
    'deity-picker not rerouted.');
  assert(/template-lookup-host/.test(readSource('template-picker.js')),
    'template-picker not rerouted.');
  // Feat Lookup is now a collapsible <details>.
  assert(/createElement\(['"]details['"]\)/.test(readSource('feat-picker.js')),
    'feat-picker Feat Lookup is not a collapsible <details>.');
});

test('race-unify: single Race field + coordinator + picker hooks', () => {
  // 2026-06-03: "Creature as Race" merged into #char-race. race-unify.js
  // routes a typed name to the right picker (collision chooser for
  // Centaur/Gnoll) and runs a shared teardown so switching race<->monster
  // starts from a clean slate (else stale ability mods / racial HD linger).
  const html = readSource('index.html');
  assert(!/id="char-creature-race"/.test(html),
    'the separate #char-creature-race input should be gone (unified into #char-race).');
  assert(/['"]race-unify\.js['"]/.test(html),
    'index.html does not load race-unify.js.');
  const ru = readSource('race-unify.js');
  for (const sym of ['claim', 'resolve', 'teardownAll', 'reset']) {
    assert(new RegExp(`\\b${sym}\\b`).test(ru), `race-unify.js missing ${sym}`);
  }
  assert(/window\.RaceUnify\s*=/.test(ru), 'race-unify.js does not assign window.RaceUnify');
  const rp = readSource('race-picker.js');
  const cp = readSource('creature-race-picker.js');
  assert(/window\.RacePicker\s*=/.test(rp) && /resetWrites/.test(rp) && /applyByName/.test(rp),
    'race-picker.js must expose window.RacePicker { resetWrites, applyByName }.');
  assert(/window\.CreatureRacePicker\s*=/.test(cp) && /resetWrites/.test(cp) && /applyByName/.test(cp),
    'creature-race-picker.js must expose window.CreatureRacePicker { resetWrites, applyByName }.');
  assert(/getElementById\(['"]char-race['"]\)/.test(cp),
    'creature-race-picker.js should bind to the unified #char-race input.');
  assert(/RaceUnify\.claim/.test(rp) && /RaceUnify\.claim/.test(cp),
    'both pickers must gate auto-apply through RaceUnify.claim (collision routing).');
  assert(/RaceUnify\.teardownAll/.test(rp) && /RaceUnify\.teardownAll/.test(cp),
    'both pickers must call RaceUnify.teardownAll for clean race<->monster switching.');
});

test('book-filter: module exposes the expected public API', () => {
  const src = readSource('book-filter.js');
  for (const sym of ['getActiveAbbrevs', 'setActiveAbbrevs',
                     'allowsSource', 'allowsAbbrev', 'collectData',
                     'loadData', 'isActive', 'getBooks']) {
    assert(new RegExp(`\\b${sym}\\b`).test(src),
      `book-filter.js does not export ${sym}`);
  }
  // window.BookFilter is the global handle used by every picker.
  assert(/window\.BookFilter\s*=/.test(src),
    'book-filter.js does not assign window.BookFilter');
});

test('book-filter: app.js wires collectData + loadData', () => {
  const src = readSource('app.js');
  const collectBody = extractFunctionBody(src, 'collectData');
  const loadBody = extractFunctionBody(src, 'loadData');
  assert(/BookFilter\.collectData\s*\(/.test(collectBody),
    'app.js#collectData does not call BookFilter.collectData — saved ' +
    'sheets will silently drop the campaign book filter.');
  assert(/BookFilter\.loadData\s*\(/.test(loadBody),
    'app.js#loadData does not call BookFilter.loadData — imports will ' +
    'silently drop the campaign book filter.');
});

test('book-filter: every picker consults BookFilter in its row loop', () => {
  // The picker-integration contract: each picker queries `entry` with
  // `e.source` (or just `source`) in the SELECT and skips rows that
  // the BookFilter rejects. Catches the common regression of adding a
  // new picker without wiring the global filter. Accepts either
  // `allowsSource` (legacy, source-only) or `allowsEntry` (preferred,
  // entry-aware with name+type+version — supports the counterpart
  // hide-3.0 mode added 2026-05-20).
  const pickers = [
    'feat-picker.js', 'item-picker.js', 'spell-picker.js',
    'race-picker.js', 'template-picker.js', 'class-picker.js',
    'domain-picker.js', 'maneuver-picker.js', 'power-picker.js',
    'mystery-picker.js', 'soulmeld-picker.js', 'vestige-picker.js',
    'invocation-picker.js', 'special-ability-picker.js',
    'creature-race-picker.js',
  ];
  const missing = [];
  for (const p of pickers) {
    const src = readSource(p);
    if (!/BookFilter\.(allowsSource|allowsEntry)\s*\(/.test(src)) {
      missing.push(p);
    }
  }
  assert(missing.length === 0,
    `${missing.length} pickers do not consult BookFilter:\n  ` +
    missing.join('\n  '));
});

test('book-filter: every picker re-runs on book-filter-changed', () => {
  // Without the event listener, changing the filter would only take
  // effect on next page reload.
  const pickers = [
    'feat-picker.js', 'item-picker.js', 'spell-picker.js',
    'race-picker.js', 'template-picker.js', 'class-picker.js',
    'domain-picker.js', 'maneuver-picker.js', 'power-picker.js',
    'mystery-picker.js', 'soulmeld-picker.js', 'vestige-picker.js',
    'invocation-picker.js', 'special-ability-picker.js',
    'creature-race-picker.js',
  ];
  const missing = [];
  for (const p of pickers) {
    const src = readSource(p);
    if (!/['"]book-filter-changed['"]/.test(src)) missing.push(p);
  }
  assert(missing.length === 0,
    `${missing.length} pickers do not listen for book-filter-changed:\n  ` +
    missing.join('\n  '));
});

test('book-filter: lookup modal also consults BookFilter', () => {
  const src = readSource('lookup.js');
  assert(/BookFilter\.(allowsSource|allowsEntry)\s*\(/.test(src),
    'lookup.js does not consult BookFilter — the universal search ' +
    'returns out-of-scope entries.');
  assert(/['"]book-filter-changed['"]/.test(src),
    'lookup.js does not listen for book-filter-changed — type chip ' +
    'counts go stale after a filter change.');
});

test('book-filter: state round-trips through collectData/loadData', () => {
  // Eval book-filter.js in a sandbox (it has no DOM dependencies for
  // the persistence path — DB.ready resolves to null and getBooks
  // returns []).
  const src = readSource('book-filter.js');
  const sandbox = {
    DB: { ready: Promise.resolve(null), isLoaded: () => false },
    document: {
      dispatchEvent: () => {},
      addEventListener: () => {},
      readyState: 'complete',
    },
    console: { log: () => {}, warn: () => {} },
  };
  // Provide a window stand-in shared with sandbox.
  sandbox.window = sandbox;
  const fn = new Function('window', 'document', 'console', 'DB',
    src + '\nreturn window.BookFilter;');
  const BF = fn(sandbox, sandbox.document, sandbox.console, sandbox.DB);

  // Default: no filter, isActive false, collectData stores null.
  assert(!BF.isActive(), 'default filter should be inactive');
  assert(BF.collectData()._book_filter === null,
    `default collectData should be null, got ${JSON.stringify(BF.collectData())}`);
  assert(BF.allowsSource('Player\'s Handbook') === true,
    'with no filter, all sources are allowed');

  // Set a filter, verify allowsSource (sourceToAbbrev is empty since
  // there's no DB — unknown sources always allowed per design).
  BF.setActiveAbbrevs(new Set(['PHB', 'DMG']));
  assert(BF.isActive(), 'should be active after set');
  const saved = BF.collectData();
  assert(Array.isArray(saved._book_filter)
    && saved._book_filter.length === 2
    && saved._book_filter.includes('PHB')
    && saved._book_filter.includes('DMG'),
    `expected ['PHB','DMG'] in collected data, got ${JSON.stringify(saved)}`);
  // Unknown sources are always allowed (homebrew / future additions).
  assert(BF.allowsSource('Player\'s Handbook') === true,
    'unknown source (no abbrev map) must still be allowed');
  // allowsAbbrev consults the active set directly.
  assert(BF.allowsAbbrev('PHB') === true, 'PHB should be allowed');
  assert(BF.allowsAbbrev('FRCS') === false, 'FRCS should be filtered out');

  // loadData with empty filter clears the active set.
  BF.loadData({ _book_filter: [] });
  assert(!BF.isActive(), 'empty filter should clear the active set');

  // loadData with absent field is a no-op (old saves keep current state).
  BF.setActiveAbbrevs(new Set(['MIC']));
  BF.loadData({});  // no _book_filter key — should leave MIC intact
  assert(BF.getActiveAbbrevs().has('MIC'),
    'loadData on an object without _book_filter must not wipe state');

  // Hide-3.0 3-state migration (added 2026-05-20). The legacy
  // `_hide_30: true` boolean maps forward to mode='all'; the new
  // `_hide_30_mode` field overrides the legacy boolean when both
  // are present.
  BF.setHide30Mode('off');
  assert(BF.getHide30Mode() === 'off', 'default hide-30 mode is off');
  BF.loadData({ _hide_30: true });
  assert(BF.getHide30Mode() === 'all',
    'legacy _hide_30: true must migrate to mode=all, ' +
    `got ${BF.getHide30Mode()}`);
  BF.loadData({ _hide_30_mode: 'counterpart' });
  assert(BF.getHide30Mode() === 'counterpart',
    'mode=counterpart should round-trip');
  // Save format: mode-aware, omits when off.
  BF.setHide30Mode('off');
  const off = BF.collectData();
  assert(!('_hide_30_mode' in off),
    `mode=off should not write _hide_30_mode, got ${JSON.stringify(off)}`);
  BF.setHide30Mode('counterpart');
  const cp = BF.collectData();
  assert(cp._hide_30_mode === 'counterpart',
    `mode=counterpart should serialize, got ${JSON.stringify(cp)}`);
  // Legacy boolean accessors continue to work — false ↔ 'off', true ↔ 'all'.
  BF.setHide30(true);
  assert(BF.getHide30Mode() === 'all',
    'setHide30(true) must map to mode=all (legacy boolean compat)');
  BF.setHide30(false);
  assert(BF.getHide30Mode() === 'off',
    'setHide30(false) must map to mode=off');

  // Counterpart-aware allowsEntry. Without a DB the counterpart index
  // is empty, so 'counterpart' mode never filters anything out (fails
  // open — same posture as unknown-source handling). Only 'all' mode
  // and the explicit source-edition check can drop rows here.
  BF.setHide30Mode('counterpart');
  assert(BF.allowsEntry({ source: 'Magic of Faerun', version: '3.0',
    name: 'Dimensional Lock', type: 'spell' }) === true,
    'with no counterpart index loaded, counterpart mode must fail open');
  // In 'all' mode, an entry with version='3.0' is dropped regardless
  // of counterpart status.
  BF.setHide30Mode('all');
  assert(BF.allowsEntry({ source: 'Magic of Faerun', version: '3.0',
    name: 'Dimensional Lock', type: 'spell' }) === false,
    'mode=all must drop a 3.0 entry');
  // A 3.5 entry is never dropped by hide-3.0 regardless of mode.
  assert(BF.allowsEntry({ source: 'Player\'s Handbook', version: '3.5',
    name: 'Magic Missile', type: 'spell' }) === true,
    'mode=all must not drop a 3.5 entry');
});

test('book-filter: SQL query against entry table is filter-shape compatible', (db) => {
  // Smoke test: the kind of SQL each picker now runs (`SELECT ... e.source
  // FROM entry e WHERE type = ...`) still returns rows of the right
  // shape, with source values that match the book table.
  const rows = execAll(db,
    "SELECT e.id, e.name, e.source FROM entry e "
    + "LEFT JOIN book b ON b.name = e.source "
    + "WHERE e.type = 'race' LIMIT 5");
  assertNotEmpty(rows);
  for (const r of rows) {
    assert(typeof r.source === 'string' && r.source.length > 0,
      `race row ${r.id} has empty source`);
  }
});

// ---- tests: racial / template skill bonuses (2026-06-09) ------------------
// Races (and, once the DB reshape lands, templates) auto-apply their
// structured `bonuses` skill rows to the Skills tab. The categorizer lives
// in data.js (DND35.categorizeSkillBonuses); RacePicker.getActiveSkillBonuses
// layers variant-base inheritance + free-text negation on top; skills.js
// folds the result into per-skill totals + situational notes.

test('skillbonus: categorizeSkillBonuses sorts direct / global / situational', () => {
  const D = loadData();
  const cat = D.categorizeSkillBonuses([
    { bonus_type: 'skill', target: 'Listen', amount: 2, condition: null },
    { bonus_type: 'skill', target: 'Listen', amount: 2, condition: null },            // dup → first-wins
    { bonus_type: 'skill', target: 'Knowledge (nature)', amount: 2, condition: null },// subtype → direct
    { bonus_type: 'skill', target: 'Hide (sandy area)', amount: 4, condition: null }, // cond-in-target
    { bonus_type: 'skill', target: 'Craft', amount: 2, condition: 'related to stone or metal' },
    { bonus_type: 'skill', target: 'all skill checks', amount: 10, condition: null }, // global
    { bonus_type: 'ac', target: 'natural armor', amount: 3, condition: null },        // not a skill → ignored
  ]);
  assert(cat.direct['listen'] === 2, 'plain skill → direct');
  assert(cat.direct['knowledge (nature)'] === 2, 'subtype target → direct (full key)');
  assert(!('hide (sandy area)' in cat.direct), 'condition-in-target is NOT a direct key');
  assert(cat.global === 10, 'all-skills → global');
  assert(Object.keys(cat.direct).length === 2, 'only the 2 unconditional non-global rows are direct');
  const hideSit = cat.situational.find(s => s.skill === 'Hide');
  assert(hideSit && hideSit.amount === 4 && /sandy area/.test(hideSit.condition),
    'Hide (sandy area) → situational keyed to skill "Hide"');
  const craftSit = cat.situational.find(s => s.skill === 'Craft');
  assert(craftSit && /stone or metal/.test(craftSit.condition), 'conditioned Craft → situational');
});

test('skillbonus: categorizeSkillBonuses tolerates junk / non-arrays', () => {
  const D = loadData();
  const empty = D.categorizeSkillBonuses(null);
  assert(empty && empty.direct && empty.global === 0 && Array.isArray(empty.situational),
    'null input → empty shape');
  const c = D.categorizeSkillBonuses([
    { bonus_type: 'skill', target: '', amount: 2 },      // no target → skip
    { bonus_type: 'skill', target: 'Spot', amount: 0 },  // 0 amount → skip
    { bonus_type: 'skill', target: 'Spot' },             // no amount → skip
  ]);
  assert(Object.keys(c.direct).length === 0 && c.situational.length === 0, 'junk rows skipped');
});

test('skillbonus: DB — Elf carries structured Listen/Search/Spot skill bonuses', (db) => {
  const row = execAll(db,
    "SELECT data FROM entry WHERE type='race' AND name='Elf' "
    + "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1")[0];
  assert(row, 'Elf race entry exists');
  const skills = (JSON.parse(row.data).bonuses || [])
    .filter(b => b.bonus_type === 'skill').map(b => String(b.target).toLowerCase());
  for (const s of ['listen', 'search', 'spot']) {
    assert(skills.includes(s), `Elf has a structured ${s} skill bonus (got: ${skills.join(', ')})`);
  }
});

test('skillbonus: DB — a UA variant still carries a "No racial bonus" negation trait', (db) => {
  // Arctic Elf negates Elf's inherited Search bonus via free text. If that
  // negation phrasing changes, RacePicker.parseSkillNegations needs a look.
  const row = execAll(db,
    "SELECT data FROM entry WHERE type='race' AND name='Arctic Elf' LIMIT 1")[0];
  assert(row, 'Arctic Elf entry exists');
  const blob = JSON.stringify(JSON.parse(row.data).traits || []);
  assert(/no\s+racial bonus on/i.test(blob),
    'Arctic Elf still has a "No racial bonus on …" negation trait');
});

test('skillbonus: data.js exposes categorizeSkillBonuses', () => {
  assert(/categorizeSkillBonuses\s*\(/.test(readSource('data.js')),
    'DND35.categorizeSkillBonuses defined');
});

test('skillbonus: race-picker exposes getActiveSkillBonuses + dispatches race-changed', () => {
  const src = readSource('race-picker.js');
  assert(/window\.RacePicker\s*=\s*\{[\s\S]*getActiveSkillBonuses/.test(src),
    'race-picker exports getActiveSkillBonuses');
  assert(/new CustomEvent\(['"]race-changed['"]\)/.test(src),
    'race-picker dispatches race-changed');
  assert(/parseSkillNegations/.test(src) && /applySkillNegations/.test(src),
    'race-picker has variant negation parse + apply');
});

test('skillbonus: template-picker exposes a (generic) getActiveSkillBonuses', () => {
  const src = readSource('template-picker.js');
  assert(/getActiveSkillBonuses/.test(src), 'template-picker defines getActiveSkillBonuses');
  assert(/categorizeSkillBonuses/.test(src),
    'template consumer uses the shared categorizer (no bespoke prose parser)');
});

test('skillbonus: skills.js recalc consumes race + template skill bonuses', () => {
  const src = readSource('skills.js');
  assert(/RacePicker\.getActiveSkillBonuses/.test(src), 'skills.js reads RacePicker bonuses');
  assert(/TemplatePicker\.getActiveSkillBonuses/.test(src), 'skills.js reads TemplatePicker bonuses');
});

test('skillbonus: app.js wires race-changed → recalc', () => {
  assert(/addEventListener\(["']race-changed["']/.test(readSource('app.js')),
    'app.js listens for race-changed');
});

// ---- tests: Spell-Like Abilities sub-tab (2026-06-09) ---------------------
// A Spells-tab sub-tab (type "sla") delegating to the SLA module
// (sla.js), mirroring the shadowcaster pattern. Per-entry caster level /
// key ability / save DC (sources differ); usage tracking via checkboxes;
// DC auto-computes from the mimicked spell's level (Sorcerer/Wizard →
// Cleric → Druid) + ability mod, with manual override.

test('sla: module exposes its public API', () => {
  const src = readSource('sla.js');
  assert(/function buildHTML/.test(src), 'sla.js defines buildHTML');
  assert(/function wire/.test(src), 'sla.js defines wire');
  assert(/function collect/.test(src), 'sla.js defines collect');
  assert(/function refreshDCs/.test(src), 'sla.js defines refreshDCs');
  assert(/return \{[\s\S]*buildHTML[\s\S]*wire[\s\S]*collect[\s\S]*refreshDCs/.test(src),
    'sla.js exports the public API');
});

test('sla: spells.js wires the sla caster type (build + collect + default name + DC refresh)', () => {
  const src = readSource('spells.js');
  assert(/type === "sla"/.test(src), 'addCaster + collectData branch on "sla"');
  assert(/SLA\.buildHTML/.test(src) && /SLA\.wire/.test(src), 'addCaster delegates to SLA');
  assert(/SLA\.collect/.test(src), 'collectData delegates to SLA.collect');
  assert(/sla:\s*"Spell-Like Abilities"/.test(src), 'DEFAULT_NAMES includes sla');
  assert(/SLA\.refreshDCs/.test(src), 'recalc refreshes SLA DCs');
});

test('sla: app.js + index.html wire the add button + register the module', () => {
  assert(/btn-add-sla/.test(readSource('app.js')), 'app.js wires btn-add-sla');
  const html = readSource('index.html');
  assert(/id="btn-add-sla"/.test(html), 'index.html has the + SLA button');
  assert(/'sla\.js'/.test(html), 'index.html registers sla.js in the module list');
});

test('sla: DC spell-level lookup resolves via Sorcerer/Wizard -> Cleric -> Druid', (db) => {
  // Mirrors SLA.lookupSpellLevel's query + class priority.
  const resolve = (name) => {
    const rows = execAll(db,
      "SELECT scl.class_name AS cls, scl.level AS lvl FROM entry e "
      + "JOIN spell_class_level scl ON scl.entry_id = e.id "
      + "WHERE e.type='spell' AND LOWER(e.name)=?", [name]);
    const byClass = {};
    for (const r of rows) if (!(r.cls in byClass) || r.lvl < byClass[r.cls]) byClass[r.cls] = r.lvl;
    for (const cls of ['Sorcerer', 'Wizard', 'Cleric', 'Druid']) if (cls in byClass) return byClass[cls];
    return rows.length ? Math.min.apply(null, rows.map(r => r.lvl)) : null;
  };
  assert(resolve('darkness') === 2, 'Darkness → arcane level 2');
  assert(resolve('faerie fire') === 1, 'Faerie Fire → Druid level 1 (no arcane/cleric)');
});

test('sla: sla.js exposes the source-injection API', () => {
  const src = readSource('sla.js');
  assert(/return \{[\s\S]*syncSource[\s\S]*clearSourcePrefix/.test(src),
    'sla.js exports syncSource + clearSourcePrefix');
  assert(/data-from-source/.test(src), 'rows are source-tagged for reconciliation');
});

test('sla: race-picker auto-populates the SLA tab from structured spell_likes', () => {
  const src = readSource('race-picker.js');
  assert(/buildRaceSLAEntries/.test(src), 'race-picker builds SLA entries from spell_likes');
  assert(/SLA\.syncSource/.test(src), 'race-picker injects via SLA.syncSource');
  assert(/SLA\.clearSourcePrefix\(['"]Race:['"]\)/.test(src), 'race-picker reconciles Race: SLA rows');
  assert(src.includes('spell-?like'), 'race-picker filters the SLA trait out of Special Abilities');
  assert(/resolveSLACasterLevel/.test(src) && /resolveSLAAbility/.test(src) && /resolveSLAFreq/.test(src),
    'race-picker resolves caster-level / ability / frequency formulas');
});

test('sla: DB — structured spell_likes races carry consumable SLA data', (db) => {
  // Phase 1b auto-pops races with a non-empty structured spell_likes array.
  // Guard the contract on a known one (Drow); a future rebuild that drops or
  // reshapes it should fail here, not silently stop auto-populating.
  // Drow has multiple source entries (Drow of the Underdark has no
  // spell_likes; FRCS carries the 3 SLAs the picker resolves). Assert that
  // at least one Drow entry carries the structured data the feature consumes.
  const rows = execAll(db, "SELECT data FROM entry WHERE type='race' AND name='Drow'");
  assertNotEmpty(rows, 'Drow race entries exist');
  const withSL = rows
    .map((r) => JSON.parse(r.data).spell_likes)
    .filter((sl) => Array.isArray(sl) && sl.length);
  assert(withSL.length, 'at least one Drow entry has a non-empty structured spell_likes');
  const sl = withSL[0];
  assert(sl.some((e) => (e.spell_name || '').toLowerCase() === 'darkness'),
    'Drow spell_likes includes darkness');
  assert(sl.every((e) => 'frequency' in e && 'caster_level_formula' in e),
    'spell_likes rows carry frequency + caster_level_formula');
});

test('race-picker: raceIndex resolution is newest-source-wins (first-wins)', () => {
  // The populate loop orders rows newest-first (3.5 before 3.0, then
  // publication_date DESC), so it must set raceIndex only on the FIRST
  // occurrence per name. Setting it every iteration is last-set-wins, which
  // silently inverts the tiebreak to oldest-source-wins (the bug fixed
  // 2026-06-10 that made Drow resolve FRCS over Drow of the Underdark).
  const src = readSource('race-picker.js');
  assert(
    /if \(!raceIndex\.has\(r\.name\.toLowerCase\(\)\)\) \{[\s\S]*?raceIndex\.set\(r\.name\.toLowerCase\(\), r\.race_id\);[\s\S]*?\}/.test(src),
    'raceIndex.set is guarded by !raceIndex.has (first/newest wins)');
});

test('sla: race auto-pop borrows spell_likes from a sibling printing when the winner lacks them', () => {
  // Newest-wins resolves the most recent printing, which may lack the
  // structured spell_likes an older one carries (Drow of the Underdark /
  // Planar Handbook). The sibling-fallback keeps Aasimar/Drow/Tiefling
  // auto-populating until the DB reshape structures every printing.
  const src = readSource('race-picker.js');
  assert(/function siblingSpellLikes/.test(src), 'race-picker defines siblingSpellLikes');
  assert(/sl = siblingSpellLikes\(raceName\)/.test(src),
    'buildRaceSLAEntries falls back to a sibling printing');
});

// ---- tests: Shadowcaster mystery DC fix (2026-06-09) ----------------------
// Mystery save DC = 10 + mystery level + ability mod. The ability mod must
// come from the bonus-aware mod fn Spells.recalc hands in via
// Shadowcaster.refreshDCs (the same getModWithBonuses the rest of the Spells
// tab uses) — NOT window.getAbilityMod, which app.js never exposes, so the
// old code silently computed every DC with mod = 0 (a 1st-level mystery
// always showed DC 11 regardless of Cha). Mirrors the SLA fix above.

test('shadowcaster: module exposes refreshDCs in its public API', () => {
  const src = readSource('shadowcaster.js');
  assert(/function refreshDCs/.test(src), 'shadowcaster.js defines refreshDCs');
  assert(/return \{[\s\S]*buildHTML[\s\S]*wire[\s\S]*collect[\s\S]*refreshDCs/.test(src),
    'shadowcaster.js exports refreshDCs alongside buildHTML/wire/collect');
});

test('shadowcaster: recalcDC reads the seeded mod fn, not window.getAbilityMod', () => {
  const src = readSource('shadowcaster.js');
  // Guard against *using* it (call or typeof/=== compare) — a mention in the
  // explanatory comment is fine, so match window.getAbilityMod followed by
  // '(' or '=' (after optional whitespace), not a bare reference.
  assert(!/window\.getAbilityMod\s*[(=]/.test(src),
    'shadowcaster.js must NOT call/compare window.getAbilityMod (app.js never sets it → DC mod silently 0)');
  assert(/typeof _getMod === "function"/.test(src),
    'recalcDC gates on the module-level _getMod fn seeded by refreshDCs');
});

test('shadowcaster: spells.js recalc refreshes shadowcaster DCs with the bonus-aware mod fn', () => {
  const src = readSource('spells.js');
  assert(/Shadowcaster\.refreshDCs/.test(src), 'recalc refreshes Shadowcaster DCs');
  assert(/\[data-caster-type='shadowcaster'\][\s\S]*Shadowcaster\.refreshDCs\(panel, _getAbilityMod\)/.test(src),
    'shadowcaster panels are refreshed with _getAbilityMod (the bonus-aware mod fn), not a bare getAbilityMod');
});

// ---- tests: rich-text.js (shared tables renderer + long-text formatter) ----
//
// Added 2026-06-09 with the readability pass (structured-tables
// rendering everywhere + long class-feature auto-collapse). The DB
// carries TWO table dialects — {caption, columns, rows} (439 tables)
// and {name, headers, rows} (16) — and the pre-RichText lookup
// renderer only understood the second, so the first rendered as a
// raw JSON <pre> dump. These tests run the REAL renderer over EVERY
// table in the DB so a future extraction that introduces a third
// dialect goes red here instead of silently JSON-dumping in the UI.

function loadRichText() {
  const src = fs.readFileSync(path.join(ROOT, 'rich-text.js'), 'utf8');
  const fn = new Function('window', src + '\nreturn window.RichText;');
  return fn({});
}

test('richtext: module evaluates in Node and exposes the API', () => {
  const RT = loadRichText();
  assert(typeof RT.renderTable === 'function', 'renderTable missing');
  assert(typeof RT.renderTables === 'function', 'renderTables missing');
  assert(typeof RT.formatFeatureText === 'function', 'formatFeatureText missing');
  assert(typeof RT.escapeHtml === 'function', 'escapeHtml missing');
});

test('richtext: DB-wide — every structured table renders as a real <table>', (db) => {
  // Both dialects, all 17 types. A table falling through to the
  // freeform <pre> fallback (the old JSON-dump failure mode) fails
  // this test; so does a table shape with no rows/columns at all.
  const RT = loadRichText();
  const rows = execAll(db,
    "SELECT name, type, data FROM entry " +
    "WHERE json_extract(data, '$.tables') IS NOT NULL");
  let entries = 0, tables = 0;
  for (const r of rows) {
    const tb = JSON.parse(r.data).tables;
    if (!Array.isArray(tb) || !tb.length) continue;
    entries++;
    for (const t of tb) {
      tables++;
      const html = RT.renderTable(t);
      // null-safe shape descriptor: a null/scalar table element (which is
      // itself the defect) must not make Object.keys() throw and mask WHICH
      // entry failed — report its value instead of its keys.
      const shape = (t && typeof t === 'object')
        ? `keys=${Object.keys(t).join(',')}`
        : `value=${JSON.stringify(t)}`;
      assert(html.includes('<table'),
        `${r.type}:${r.name} — table did not render as <table>: ${shape}`);
      assert(!html.includes('rt-table-freeform'),
        `${r.type}:${r.name} — table hit the freeform JSON fallback`);
    }
  }
  // Audited 2026-06-09: 320 entries / 498 tables. Floor well below
  // that so DB content shifts don't false-fail, but high enough that
  // a broken json_extract or shape change is obvious.
  assertGE(entries, 250, `only ${entries} entries with non-empty tables`);
  assertGE(tables, 400, `only ${tables} tables rendered`);
});

test('richtext: both caption dialects + notes variants normalize', () => {
  const RT = loadRichText();
  // Walk dialect: caption / columns / rows + footnotes list.
  const a = RT.renderTable({
    caption: 'Cap A', columns: ['X', 'Y'], rows: [['1', '2']],
    footnotes: ['note one', 'note two'],
  });
  assert(a.includes('Cap A') && a.includes('<th>X</th>')
    && a.includes('<td>1</td>'), 'walk dialect broken');
  assert(a.includes('note one') && a.includes('note two'),
    'footnotes list dropped');
  // Core-rules dialect: name / headers / rows + notes string.
  const b = RT.renderTable({
    name: 'Cap B', headers: ['H1'], rows: [['v']], notes: 'a note',
  });
  assert(b.includes('Cap B') && b.includes('<th>H1</th>')
    && b.includes('a note'), 'core-rules dialect broken');
  // Spanning group-header line (rare `header` key).
  const c = RT.renderTable({
    caption: 'Cap C', header: 'Span | Group', columns: ['A', 'B'],
    rows: [['1', '2']],
  });
  assert(c.includes('colspan="2"') && c.includes('Span | Group'),
    'spanning header line dropped');
  // Null cells render as empty, not "null".
  const d = RT.renderTable({ columns: ['A'], rows: [[null]] });
  assert(!d.includes('null'), 'null cell rendered as "null"');
});

test('richtext: formatFeatureText collapses 3000+ chars into <details>', () => {
  const RT = loadRichText();
  const sentence = 'This is a reasonably long sentence about drift. ';
  const long = sentence.repeat(80); // ~3900 chars, no newlines
  const html = RT.formatFeatureText(long);
  assert(html.includes('<details class="rt-collapse">'),
    'long text did not collapse');
  assert(html.includes('rt-collapse-lead') && html.includes('rt-collapse-rest'),
    'collapse structure missing lead/rest');
  assert(html.includes('show full text'), 'collapse hint missing');
  // Short text renders inline with no details wrapper.
  const short = RT.formatFeatureText('Just a short feature.');
  assert(!short.includes('<details'), 'short text wrongly collapsed');
  // Nothing of the original text may be lost: lead + rest together
  // must cover the input (whitespace-insensitive).
  const squash = (s) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, '');
  const inputSquashed = squash(RT.escapeHtml(long));
  const outputSquashed = squash(html).replace(/…showfulltext▾/, '');
  assert(outputSquashed.includes(inputSquashed.slice(0, 200)),
    'collapsed output lost leading text');
  assert(outputSquashed.endsWith(inputSquashed.slice(-200)),
    'collapsed output lost trailing text');
});

test('richtext: sub-heading bolding fires on newline texts only', () => {
  const RT = loadRichText();
  const structured = 'Intro line.\nCalling a Spell: do the thing.\n' +
    'Spellpool Debt: pay it back.';
  const html = RT.formatFeatureText(structured);
  assert(html.includes('<b>Calling a Spell:</b>'),
    'line-start heading not bolded');
  assert(html.includes('<b>Spellpool Debt:</b>'),
    'second heading not bolded');
  // Flat blob (no newlines): NO heading heuristics, even with a
  // colon-terminated phrase present mid-text.
  const flat = 'A flat blob where Stage One: appears inline mid-sentence.';
  assert(!RT.formatFeatureText(flat).includes('<b>'),
    'flat blob wrongly got heading bolding');
});

test('richtext: all rendered output is HTML-escaped', () => {
  const RT = loadRichText();
  const t = RT.renderTable({
    caption: '<script>x</script>', columns: ['<b>'], rows: [['<i>']],
    notes: '<u>',
  });
  assert(!t.includes('<script>') && !t.includes('<b>')
    && !t.includes('<i>') && !t.includes('<u>'),
    'table renderer emitted unescaped input HTML');
  const f = RT.formatFeatureText('<script>alert(1)</script>');
  assert(!f.includes('<script>'), 'formatter emitted unescaped input HTML');
});

test('richtext: lookup.js delegates renderRuleTable to RichText', () => {
  // The local pre-RichText renderer only understood the `headers`
  // dialect — the `columns` dialect (42 rule tables) JSON-dumped.
  // Guard the delegation so the bug can't quietly come back.
  const src = readSource('lookup.js');
  const body = extractFunctionBody(src, 'renderRuleTable');
  assert(body && body.includes('RichText.renderTable'),
    'lookup.js renderRuleTable no longer delegates to RichText');
  const detail = extractFunctionBody(src, 'renderDetailHtml');
  assert(detail && detail.includes('renderEntryTables'),
    'lookup.js renderDetailHtml no longer renders non-rule entry tables');
});

test('richtext: feats.js class-feature ⓘ prefers raw_text over description', () => {
  // The Wilder Wild Surge divergence (2026-05-25): description is a
  // summary; raw_text is the full verbatim mechanics. The ⓘ panel
  // must read raw_text first or players see truncated rules.
  // NB: extractFunctionBody can't parse this function — its parameter
  // list is a destructuring pattern (`({ className, abilityName })`),
  // so the brace-matcher grabs the params as the "body". Source-level
  // regex instead.
  const src = readSource('feats.js');
  assert(/feat\.raw_text\s*\|\|\s*feat\.description/.test(src),
    'feats.js renderClassFeatureRules must prefer feat.raw_text');
});

test('richtext: picker detail queries pull $.tables', () => {
  // Every picker whose entry types carry structured tables today.
  // template-picker parses the whole data blob instead of a
  // json_extract column, so it's checked for the parsed-field read.
  for (const file of ['feat-picker.js', 'item-picker.js',
                      'spell-picker.js', 'power-picker.js',
                      'class-picker.js', 'feats.js']) {
    const src = readSource(file);
    assert(src.includes("'$.tables'"),
      `${file} detail query no longer selects $.tables`);
    assert(src.includes('RichText.renderTables'),
      `${file} no longer renders tables via RichText`);
  }
  const tpl = readSource('template-picker.js');
  assert(tpl.includes('parsed.tables') &&
         tpl.includes('RichText.renderTables'),
    'template-picker.js no longer surfaces parsed.tables via RichText');
});

test('richtext: index.html loads rich-text.js with the shared picker aids', () => {
  const html = readSource('index.html');
  const rtIdx = html.indexOf("'rich-text.js'");
  assert(rtIdx > 0, 'rich-text.js missing from the module loader list');
  const firstPicker = html.indexOf("'race-picker.js'");
  assert(firstPicker > rtIdx,
    'rich-text.js must load before the pickers that consume it');
});

// ---- tests: power-picker errata badge (2026-06-10) -------------------------
//
// The index query aliases `id AS power_id`, but rebuildIndex builds
// rec objects with `id:` — so `ErrataBadge.attach(info, rec.power_id)`
// passed undefined and the badge NEVER rendered in the power-picker
// info panel. The bug hid behind a wrong assumption ("no power errata
// records exist" — read off a stale coverage summary instead of the
// table); in fact 26 powers carry errata. Two guards: the data-level
// one kills the assumption, the static one pins the field name to
// the one the rec actually defines.

test('errata: powers DO carry errata records (>= 10)', (db) => {
  const r = execOne(db,
    "SELECT COUNT(DISTINCT e.id) AS n FROM errata er " +
    "JOIN entry e ON e.id = er.entry_id WHERE e.type = 'power'");
  assertGE(r.n, 10,
    `only ${r.n} powers with errata — if a DB rebuild really removed ` +
    `them, update this floor deliberately, don't assume`);
});

test('errata: power-picker attaches the badge with rec.id (not rec.power_id)', () => {
  const src = readSource('power-picker.js');
  assert(src.includes('ErrataBadge.attach(info, rec.id)'),
    'power-picker must attach the errata badge with rec.id — the ' +
    'rebuildIndex rec defines `id`, not `power_id`');
  assert(!/ErrataBadge\.attach\(info,\s*rec\.power_id\)/.test(src),
    'power-picker regressed to rec.power_id (undefined on the rec)');
});

// ---- tests: errata-badge advisory default + cross-printing (2026-06-10) ----
//
// Ryan's policy: advisory errata must surface everywhere — there is
// no way to know whether the information is relevant to the user, so
// it has to be AVAILABLE. Two behaviors carry it:
//   1. hasErrata defaults to advisory-INCLUSIVE (opts.applied===true
//      is the explicit applied-only filter; nobody uses it today).
//   2. Cross-printing fallback: records attach to one entry row, but
//      the same item can be printed in several books — Astral
//      Construct's errata hangs on the XPH row while the power-
//      picker's name-dedupe resolves the Complete Psionic row. The
//      family key includes VERSION deliberately (3.0/3.5 same-name
//      union would be the Dimensional Lock edition-conflation trap).
// These evaluate the REAL module in Node against the REAL DB.

function loadErrataBadge(db) {
  const src = fs.readFileSync(path.join(ROOT, 'errata-badge.js'), 'utf8');
  const dbStub = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => execOne(db, sql, params),
  };
  const windowStub = { DB: dbStub };
  const documentStub = { addEventListener: () => {} };
  const fn = new Function('window', 'document', 'DB',
    src + '\nreturn window.ErrataBadge;');
  return fn(windowStub, documentStub, dbStub);
}

test('errata: hasErrata defaults advisory-inclusive', (db) => {
  const EB = loadErrataBadge(db);
  // XPH Astral Construct carries ONLY advisory records (applied=0).
  const xph = execOne(db,
    "SELECT id FROM entry WHERE type='power' AND name='Astral Construct' " +
    "AND source='Expanded Psionics Handbook'");
  assert(xph, 'XPH Astral Construct missing — revisit this test, do not assume');
  assert(EB.hasErrata(xph.id) === true,
    'advisory-only entry must report hasErrata under the default');
  assert(EB.hasErrata(xph.id, { applied: true }) === false,
    'opts.applied=true must still filter to applied-only records');
});

test('errata: cross-printing fallback unites same-(type,version,name) rows', (db) => {
  const EB = loadErrataBadge(db);
  const cpsi = execOne(db,
    "SELECT id FROM entry WHERE type='power' AND name='Astral Construct' " +
    "AND source='Complete Psionic'");
  assert(cpsi, 'CPsi Astral Construct missing — revisit this test, do not assume');
  // No errata attach to the CPsi row directly…
  const direct = execOne(db,
    "SELECT COUNT(*) AS n FROM errata WHERE entry_id = ?", [cpsi.id]);
  assert(direct.n === 0,
    'precondition shifted: CPsi row now has direct errata — update test');
  // …but the XPH printing's records must surface through the family.
  assert(EB.hasErrata(cpsi.id) === true,
    'same-version sibling printing must surface the XPH errata');
  // Family with zero applied records stays false under applied-only.
  assert(EB.hasErrata(cpsi.id, { applied: true }) === false,
    'applied-only filter must apply at the family level too');
});

test('errata: popover aggregates the printing family (static)', () => {
  const src = readSource('errata-badge.js');
  assert(src.includes('errataIdsFor(entryId)') &&
         /entry_id IN \(/.test(src),
    'openPopover must query the cross-printing id family via errataIdsFor');
});

test('natural-armor: race-picker prefers the structured field', () => {
  // race-picker projects data.natural_armor and prefers it over the legacy
  // bonuses-row / trait-text parse (recovers NA on the 44 monster races that
  // carry the field but no structured bonuses natural-armor row). Fallback to
  // naturalArmorFromBonuses must survive for old blobs.
  const src = readSource('race-picker.js');
  assert(/natural_armor:\s*\(typeof parsed\.natural_armor/.test(src),
    'race-picker must fold parsed.natural_armor into the race projection.');
  assert(/typeof race\.natural_armor === 'number'[\s\S]{0,120}naturalArmorFromBonuses/.test(src),
    'race-picker NA-apply must prefer race.natural_armor, fall back to the bonuses parse.');
});

test('natural-armor: field-only monster races have a positive natural_armor', (db) => {
  // The value the field-preference relies on: monster races carry the field.
  const rows = db.exec(
    "SELECT COUNT(*) AS n FROM entry WHERE type='race' " +
    "AND CAST(json_extract(data,'$.natural_armor') AS INTEGER) > 0");
  const n = rows[0].values[0][0];
  assert(n >= 40, `expected >=40 races with natural_armor > 0, got ${n}`);
});

test('natural-armor: companion AUTO prefers the field + keeps it authoritative through templates', () => {
  const src = readSource('companion.js');
  assert(/typeof creature\.natural_armor === 'number'/.test(src),
    'companion autoFill must prefer creature.natural_armor for baseNA.');
  // applyTemplateToCreature must write template NA onto the FIELD (not just
  // the ac text) so preferring the field can't drop a template contribution —
  // now from the structured natural_armor_change / natural_armor_set fields.
  assert(/out\.natural_armor\s*=\s*newNa/.test(src),
    'applyTemplateToCreature must write the new NA total onto out.natural_armor.');
});

test('focus-aggregator: feats.js exposes Weapon/Spell Focus detectors', () => {
  const src = readSource('feats.js');
  for (const fn of ['getWeaponFocusBonuses', 'getSpellFocusBonuses']) {
    assert(src.includes(fn), `feats.js must export ${fn}.`);
  }
  // Greater variants stack on base (the (?:greater\s+)? prefix is optional).
  assert(src.includes('(?:greater\\s+)?weapon\\s+focus'),
    'getWeaponFocusBonuses must match both Weapon Focus and Greater Weapon Focus.');
  assert(src.includes('(?:greater\\s+)?spell\\s+focus'),
    'getSpellFocusBonuses must match both Spell Focus and Greater Spell Focus.');
});

test('focus-aggregator: app.js collects weaponFocus + spellFocus into bonuses', () => {
  const src = readSource('app.js');
  assert(/bonuses\.weaponFocus\s*=/.test(src) && /bonuses\.spellFocus\s*=/.test(src),
    'collectActiveBonuses must populate bonuses.weaponFocus and bonuses.spellFocus.');
  assert(/Spells\.recalc\(getModWithBonuses,\s*bonuses\)/.test(src),
    'recalcAll must pass bonuses to Spells.recalc so the DC note can render.');
});

test('focus-aggregator: character.js consumes weaponFocus with whole-word match', () => {
  const src = readSource('character.js');
  assert(src.includes('bonuses.weaponFocus'),
    'character.js attack calc must read bonuses.weaponFocus.');
  assert(src.includes('weaponFocusMatches'),
    'character.js must gate the +1 through weaponFocusMatches.');
  // Whole-word boundary so "sword" can't leak into "longsword".
  assert(src.includes('"\\\\b" + esc + "\\\\b"'),
    'weaponFocusMatches must use \\b word boundaries around the feat weapon.');
});

test('focus-aggregator: spells.js surfaces Spell Focus as a per-panel note', () => {
  const src = readSource('spells.js');
  assert(/function recalc\(getAbilityMod, bonuses\)/.test(src),
    'Spells.recalc must accept the bonuses arg.');
  for (const fn of ['formatSpellFocusNote', 'applySpellFocusNote']) {
    assert(src.includes(fn), `spells.js must define ${fn}.`);
  }
  assert(src.includes('sc-focus-note'),
    'spells.js must inject the .sc-focus-note element.');
});

test('source: no stray control bytes in any module (heredoc escape corruption)', () => {
  // CLAUDE.md forbids writing file CONTENT through a bash heredoc because the
  // escaping layers (shell -> Python -> regex) silently mangle backslashes.
  // On 2026-08-21 I did it anyway and every `\b` word boundary in
  // soulmeld-effects.js became a literal BACKSPACE byte: Python reads `\b` as
  // the backspace escape. The file still PARSED — a control character inside a
  // regex literal is just a character — the module loaded, no error appeared,
  // and every word boundary silently stopped matching. Parse-checking cannot
  // see it and neither can review.
  //
  // So: a byte-level guard. NOTHING below 0x20 belongs in source but tab, LF
  // and CR.
  //
  // NUL used to be allowed here, because lookup.js used a raw one as a
  // composite-key separator. That allowance was load-bearing in the wrong
  // direction: on 2026-08-21 a raw NUL got into soulmeld-effects.js as a
  // sentinel and this guard waved it through, because it could not tell a
  // deliberate separator from a mangled escape. They are the same byte. The
  // fix was to stop writing the byte at all — lookup.js and live-publish.js
  // both spell it as a unicode escape now, which is identical at runtime and
  // a reader — so the allowance is gone and the guard can be absolute.
  const files = fs.readdirSync(ROOT).filter(f => f.endsWith('.js'))
    .concat(fs.readdirSync(path.join(ROOT, 'tests'))
      .filter(f => f.endsWith('.js')).map(f => path.join('tests', f)));
  const offenders = [];
  for (const rel of files) {
    const buf = fs.readFileSync(path.join(ROOT, rel));
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      const allowed = b === 0x09 || b === 0x0a || b === 0x0d;
      if (b < 0x20 && !allowed) {
        offenders.push(`${rel}: 0x${b.toString(16)} at byte ${i} — ` +
          JSON.stringify(buf.slice(Math.max(0, i - 30), i + 15).toString('utf8')));
        break;
      }
    }
  }
  assert(offenders.length === 0,
    'Control bytes in source — almost certainly a mangled backslash escape ' +
    'from a scripted edit:\n  ' + offenders.join('\n  '));
});

// ---- live bus (phase 2 — inbound writes) ---------------------------------
//
// The writable-field list necessarily exists twice: the SERVER owns the
// ownership split (what a consumer may write, and why the rest is refused) and
// the TAB owns the DOM mapping (where a blessed field actually lives). Those
// are two different questions, but they are indexed by the same set of field
// paths — so the duplication is real and the only honest answer is to gate it.
// Both lists are written with character-identical pattern sources; this test
// parses them out of the two files and fails on any divergence. Without it,
// adding a field on one side lands as a silent no-op at 2am mid-combat.

// Both readers tolerate either line ending: save_server.py sits in a CRLF
// working tree on Windows while the JS modules are LF, and a test that only
// passes under one of them is a test that fails for the wrong reason later.
function liveServerPatterns() {
  const src = readSource('save_server.py');
  const block = src.match(/^LIVE_WRITABLE = \[\r?\n([\s\S]*?)^\]/m);
  assert(block, 'save_server.py must define a LIVE_WRITABLE list.');
  return (block[1].match(/r"([^"]+)"/g) || []).map((s) => s.slice(2, -1));
}

function liveTabPatterns() {
  const src = readSource('live-commands.js');
  const block = src.match(/^  var FIELDS = \[\r?\n([\s\S]*?)^  \];/m);
  assert(block, 'live-commands.js must define a FIELDS list.');
  return (block[1].match(/pattern: \/([^/]+)\//g) || [])
    .map((s) => s.replace(/^pattern: \//, '').replace(/\/$/, ''));
}

test('live: the writable-field list is identical on both halves of the bus', () => {
  const server = liveServerPatterns();
  const tab = liveTabPatterns();
  assertGE(server.length, 8, 'expected the server allowlist to be populated');
  assertEq(tab.length, server.length,
    'live-commands.js FIELDS and save_server.py LIVE_WRITABLE have different ' +
    `lengths — server [${server.join(', ')}] vs tab [${tab.join(', ')}]`);
  server.forEach((pattern, i) => {
    assertEq(tab[i], pattern,
      `live bus field #${i} diverges: the server allows \`${pattern}\` and the ` +
      `tab maps \`${tab[i]}\`. Both lists must carry the same pattern sources ` +
      'in the same order.');
  });
});

test('live: structural fields are refused with a reason, not merely unknown', () => {
  const src = readSource('save_server.py');
  const block = src.match(/^LIVE_NOT_WRITABLE = \[\r?\n([\s\S]*?)^\]/m);
  assert(block, 'save_server.py must define LIVE_NOT_WRITABLE.');
  // The ownership split's sheet-owned side. A consumer reaching for one of
  // these must get told WHY, or the refusal reads as a typo and invites a retry.
  for (const owned of ['hp\\.total', 'abilities', 'identity', 'capacity']) {
    assert(new RegExp(owned).test(block[1]),
      `LIVE_NOT_WRITABLE must explain refusals for ${owned}.`);
  }
  assert(/live_field_check/.test(src) && /LIVE_WRITABLE/.test(src),
    'live_field_check must consult the allowlist before the refusal hints.');
});

test('live: a write fails fast when no fresh tab is publishing', () => {
  const src = readSource('save_server.py');
  const body = src.slice(src.indexOf('def _api_live_write'));
  // Mirror of the read side's staleness contract: queueing a write for a tab
  // that may never return is worse than refusing it, because the writer is
  // told nothing happened and moves on.
  assert(/no-live-tab/.test(body) && /stale-tab/.test(body),
    '_api_live_write must distinguish "never open" from "went stale" and ' +
    'refuse both with 409 rather than queueing.');
  assert(/"unknown"/.test(body) && /claimed-but-no-ack/.test(body),
    'the outcome must be three-state — a tab that claimed a write and went ' +
    'quiet is neither applied nor not-applied, and folding it into either ' +
    'is inventing a fact.');
  assert(/expires_at/.test(src),
    'commands must carry a deadline so a stale one is dropped at dispatch ' +
    'rather than applied late.');
});

test('live: defensive riders publish structured, and absence is not "none"', () => {
  const pub = readSource('live-publish.js');
  const mod = readSource('defense-riders.js');

  // The rider block must carry the DB's OWN field names. Aliasing them here
  // would put a second vocabulary between the book and the bus, which is the
  // drift the DB project's canon rule exists to prevent.
  for (const field of ['resistances', 'immunities', 'vulnerabilities',
                       'fast_healing', 'regeneration']) {
    assert(new RegExp(`\\b${field}\\b`).test(mod),
      `defense-riders.js must use the DB's field name \`${field}\`.`);
    assert(new RegExp(`\\b${field}\\b`).test(pub),
      `live-publish.js must publish \`${field}\`.`);
  }

  // THE migration guard. Every character built before this module has an empty
  // rider list AND rider prose in its notes; publishing a bare [] for them
  // would read as "takes full damage" and get narrated out loud.
  assert(/notes_may_contain_riders/.test(pub) && /notes_may_contain_riders/.test(mod),
    'live-publish.js must emit `notes_may_contain_riders` so an empty rider ' +
    'list cannot be read as a clean "none" during the migration window.');

  // With the module absent the publisher must omit the keys entirely, not
  // emit empty arrays — "not modelled" and "none" are different statements.
  const ridersFn = extractFunctionBody(pub, 'riders');
  assert(ridersFn, "Couldn't extract live-publish.js#riders");
  assert(/return\s*\{\s*\}/.test(ridersFn),
    'live-publish.js#riders must return {} (omitting the keys) when the ' +
    'module is unavailable — empty arrays would claim "none".');

  // DR is structured with a per-entry `stacks` flag, and the sheet must NOT
  // resolve it to a single number: RAW is "best DR the attack fails to bypass",
  // which depends on what the attack is made of — something only the consumer
  // knows. A resolved figure would be wrong for most attacks.
  assert(/damage_reduction:\s*s\.damage_reduction/.test(pub),
    'live-publish must publish the structured DR entries.');
  assert(/damage_reduction_text/.test(pub),
    'live-publish must also ship the books\' own notation for anything that ' +
    'just wants to print it.');
  assert(/\bstacks\b/.test(mod),
    'DR entries must carry a `stacks` flag — the default is non-stacking ' +
    '(DMG p.292) but eight DB sources explicitly override it.');

  // The legacy free-text migration must refuse rather than half-parse, and
  // must never overwrite rows the player already has.
  const drFn = extractFunctionBody(mod, 'parseDRText');
  assert(drFn && /return null/.test(drFn),
    'parseDRText must return null rather than a partial structure on anything ' +
    'it cannot fully account for.');
  const migFn = extractFunctionBody(mod, 'migrateLegacyDR');
  assert(migFn && /drRows\(\)\.length/.test(migFn),
    'migrateLegacyDR must bail when structured rows already exist — it must ' +
    'never overwrite something the player entered.');

  // LOAD ORDER. character.js owns #damage-reduction, and migrateLegacyDR reads
  // that field's live value — so Character.loadData must have populated it
  // before DefenseRiders.loadData runs. Reverse them and the migration
  // silently does nothing on every load: no error, no rows, and the DR quietly
  // stays free text forever.
  const appSrc = readSource('app.js');
  const loadBody = extractFunctionBody(appSrc, 'loadData');
  const iChar = loadBody.indexOf('Character.loadData');
  const iRiders = loadBody.indexOf('DefenseRiders.loadData');
  assert(iChar >= 0 && iRiders >= 0, 'both loaders must be wired in app.js#loadData');
  assert(iChar < iRiders,
    'Character.loadData must run BEFORE DefenseRiders.loadData — the legacy ' +
    'DR migration reads #damage-reduction, which character.js populates.');
});

test('live: the tab refuses a field the player is editing', () => {
  const src = readSource('live-commands.js');
  assert(/field-focused/.test(src),
    'live-commands.js must refuse a focused field instead of overwriting it ' +
    'mid-keystroke.');
  assert(/live-written/.test(src) && /live-written/.test(readSource('styles.css')),
    'a rig-written field must flash — a number moving by itself on a sheet ' +
    'somebody is watching should never be silent.');
  assert(/notePublished/.test(src) && /notePublished/.test(readSource('live-publish.js')),
    'the ack doubles as a publish, so live-publish.js must be told or its ' +
    'watcher re-publishes identical content.');
});

// ---- tests: special-ability rows reach rules + borrowed creatures ---------
// (report rmszywe3s-92a6)

test('specials: the glossary rules a stat-block quality resolves to exist', (db) => {
  // The resolver matches the stripped label EXACTLY, either as printed or
  // with the MM's Ex/Su qualifier. Both spellings are represented in the DB,
  // so both paths need a fixture.
  for (const name of ['Tremorsense', 'Scent', 'Darkvision', 'Improved Grab',
                      'Fast Healing', 'Regeneration', 'Frightful Presence',
                      'Turn Resistance', 'Swallow Whole', 'Trample']) {
    const row = execOne(db,
      "SELECT name FROM entry WHERE type='rule' AND name = ? COLLATE NOCASE "
      + "LIMIT 1", [name]);
    assert(row, `no rule entry named "${name}" — the ⓘ panel on a special ` +
      `quality would fall through to "custom or homebrew"`);
  }
  // Rake is printed WITH its qualifier and only resolves via that path.
  const rake = execOne(db,
    "SELECT name FROM entry WHERE type='rule' AND name LIKE 'Rake (%' LIMIT 1");
  assert(rake && /^Rake \((?:Ex|Su|Sp)\)$/i.test(rake.name),
    `expected a "Rake (Ex)"-shaped rule, got ${rake && rake.name}`);
});

test('specials: a borrowed creature ability has structure to show', (db) => {
  // Ryan's own case: an Illithid Savant with "[Umber Hulk] Confusing Gaze".
  const row = execOne(db,
    "SELECT json_extract(data, '$.special_abilities') AS sa FROM entry "
    + "WHERE type='creature' AND name='Umber Hulk' LIMIT 1");
  assert(row && row.sa, 'Umber Hulk must carry special_abilities');
  const sa = JSON.parse(row.sa);
  const gaze = sa.find(a => /confusing gaze/i.test(a.name || ''));
  assert(gaze, 'Umber Hulk must have Confusing Gaze');
  assert(gaze.kind, 'the ability must carry its Ex/Su/Sp kind — that tag is ' +
    'half of what a DM needs at the table');
  assert((gaze.description || '').length > 20,
    'and its rules text, not just the name');
});

test('specials: the rule resolver is exact, not a prefix match', () => {
  const src = fs.readFileSync(path.join(ROOT, 'feats.js'), 'utf8');
  // renderBorrowedCreatureRules became renderBracketedRules in round 6: a
  // `[Owner] Ability` row resolves against its owner (creature / npc,
  // template, race), never the character's race (report rmx3yln5y-n64).
  assert(/renderBracketedRules/.test(src) &&
         /renderRuleAbilityRules/.test(src),
    'both resolvers must be wired into renderAbilityRules');
  // A bare `name LIKE 'X (%'` handed "Spell-like abilities" the 3.0
  // "Spell-Like Abilities (Divine)" rule — a different rule about deities.
  assert(/\(\?:Ex\|Su\|Sp\|Ps\)/.test(src),
    'the qualifier fallback must be anchored to Ex/Su/Sp/Ps, or it matches ' +
    'any parenthesised rule that happens to start with the same words');
  // Chopping trailing WORDS until something matches would hand "Rage of the
  // Ancients" the Rage rule.
  assert(/\/\\d\/\.test\(last\)/.test(src),
    'only numeric / unit tokens may be stripped from the label');
});

// ---- tests: a trait that extends a sense (report rmt3eud3k-612c) ----------

test('senses: Nightsighted carries a structured darkvision extension', (db) => {
  const row = execOne(db,
    "SELECT json_extract(data, '$.senses') AS senses FROM entry "
    + "WHERE type = 'trait' AND name = 'Nightsighted (Trait)'");
  assert(row && row.senses, 'Nightsighted must carry a senses row — the ' +
    'sheet reads the structure, not the benefit prose');
  const senses = JSON.parse(row.senses);
  assertEq(senses.length, 1);
  assertEq(senses[0].sense, 'darkvision');
  // plus_ft, NOT range_ft: the trait's own text requires you to already have
  // darkvision, so it EXTENDS. As a range it would be a 10-foot darkvision
  // that always loses the best-of and shows up as nothing.
  assertEq(senses[0].plus_ft, 10);
  assert(senses[0].range_ft === undefined,
    'a range_ft here would resolve best-of and silently do nothing');
});

test('senses: the trait picker feeds the Senses block', () => {
  const tp = fs.readFileSync(path.join(ROOT, 'trait-picker.js'), 'utf8');
  const sn = fs.readFileSync(path.join(ROOT, 'senses.js'), 'utf8');
  assert(/function getActiveSenses\(\)/.test(tp) &&
         /getActiveSenses,/.test(tp),
    'TraitPicker must expose getActiveSenses');
  assert(/Array\.isArray\(d\.senses\)/.test(tp),
    'it must read the entry\'s senses field, not match trait names — a ' +
    'hand-kept list of sense-granting traits is the registry that rots');
  assert(/TraitPicker\.getActiveSenses/.test(sn),
    'senses.js must collect from the trait picker');
  // The extender has to appear in the chip's provenance, or the chip reads
  // "darkvision 70 (Dwarf)" and a dwarf has 60.
  assert(/extendFrom/.test(sn),
    'the source of a plus_ft extension must reach the rendered row');
});

// Template senses (2026-11-26). An applied template's DB `senses` rows reach the
// Senses block: Insectile Creature's darkvision 60, tremorsense 60, wide vision.
// Derived on every render, never saved, so a removed or swapped template takes
// its rows with it (save stability #9).
test('senses: the template picker feeds the Senses block, read-only and unsaved', () => {
  const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');
  const tp = readSource('template-picker.js');
  const body = extractFunctionBody(tp, 'getActiveSenses');
  assert(body, 'template-picker.js must define getActiveSenses');
  const code = strip(body);
  assert(/^\s*getActiveSenses,\s*$/m.test(tp.replace(/\r\n/g, '\n')),
    'TemplatePicker must export getActiveSenses');
  // Name-first resolution, or a rebuild's renumbered id hands the character
  // another template's senses (the 2026-08-13 Unseelie Fey bleed).
  assert(/resolveTemplateRow\(t\)/.test(code),
    'getActiveSenses must resolve each template by name + source, via resolveTemplateRow');
  assert(/Array\.isArray\(parsed\.senses\)/.test(code),
    'it must read the canonical `senses` rows');
  assert(/source:\s*t\.name/.test(code), 'each row must name the template it came from');
  // Rows only: prose like Thoon Thrall's `senses_added` is a DB fix, not a parser.
  assert(!/senses_added|\.match\(|new RegExp|darkvision/i.test(code),
    'getActiveSenses must not parse prose or special-case a sense');
  assert(!/\.value\s*=|dispatchEvent|appliedTemplates\.(push|splice)/.test(code),
    'getActiveSenses must only read: it runs on every render');
  // Not persisted: the save's _templates entries carry no senses.
  const collect = extractFunctionBody(tp, 'installPersistenceHooks');
  assert(collect && !/senses/.test(strip(collect)),
    'template senses must not be written into the save; they re-derive from the stack');
  const sn = strip(extractFunctionBody(readSource('senses.js'), 'collect') || '');
  assert(/TemplatePicker\.getActiveSenses\(\)/.test(sn),
    'senses.js collect() must read the template picker');
});

test('senses: every template with senses rows delivers exactly those rows, and removal takes them', async (db) => {
  const carriers = execAll(db,
    "SELECT name, source, version, data FROM entry WHERE type='template' " +
    "AND json_type(data, '$.senses') = 'array'");
  // 77 since DB 2026-11-26's declared template senses (_template_senses_data.py).
  assert(carriers.length >= 77, `expected the template senses carriers, found ${carriers.length}`);
  const bad = [];
  let delivered = 0;
  for (const c of carriers) {
    const S = loadTemplatePickerSandbox(db, {});
    await S.ready; await new Promise(r => setImmediate(r));
    S.api.apply(c.name, S.el('template-info'));
    const applied = S.api.getApplied().find(t => t.name === c.name);
    if (!applied) { bad.push(`${c.name}: did not apply`); continue; }
    // The index prefers 3.5, then the newest book, so compare against the printing
    // that APPLIED. Libris Mortis' 3.5 Mummified and Umbral Creature win over Savage
    // Species' and print no sense of their own (their darkvision is the undead
    // type's), so they rightly deliver nothing.
    const printing = execOne(db,
      "SELECT data FROM entry WHERE type='template' AND name=? AND source=? AND version=?",
      [applied.name, applied.source, applied.version]);
    const rowsOf = printing ? (JSON.parse(printing.data).senses || []) : [];
    const want = rowsOf.filter(s => s && s.sense)
      .map(s => JSON.stringify(Object.assign({}, s, { source: c.name })));
    const got = S.api.getActiveSenses().filter(s => s.source === c.name)
      .map(s => JSON.stringify(s));
    if (got.join('|') !== want.join('|')) bad.push(`${c.name}: got ${got.join(' ')} want ${want.join(' ')}`);
    if (want.length) delivered++;
    S.api.remove(c.name);
    if (S.api.getActiveSenses().length) bad.push(`${c.name}: rows outlived the template`);
  }
  // A floor on the templates that DID deliver rows, so an empty getActiveSenses
  // cannot pass by matching empty printings everywhere (75 of 77 since DB
  // 2026-11-26: Savage Species' Mummified / Umbral lose the name, above).
  assert(delivered >= 75, `only ${delivered} templates delivered their senses rows`);
  assert(!bad.length, `${bad.length}: ${bad.slice(0, 4).join('; ')}`);

  // Prose senses with no row contribute nothing: no parser here. MM's Ghost names
  // "Darkvision 60 ft." in its special qualities and carries no rows by the DB's
  // ruling (the template prints no sense; that item is the sample ghost's). This
  // used to be Thoon Thrall's prose-only `senses_added`, which has rows now.
  const ghost = execOne(db,
    "SELECT data FROM entry WHERE type='template' AND name='Ghost' AND source='Monster Manual'");
  assert(ghost, 'MM Ghost template missing');
  const gd = JSON.parse(ghost.data);
  assert(/darkvision/i.test(JSON.stringify(gd.special_qualities_added || '')),
    'precondition: Ghost names darkvision in its special qualities');
  assert(!Array.isArray(gd.senses), 'precondition: Ghost carries no senses rows');
  {
    const S = loadTemplatePickerSandbox(db, {});
    await S.ready; await new Promise(r => setImmediate(r));
    S.api.apply('Ghost', S.el('template-info'));
    assert(S.api.getApplied().some(t => t.name === 'Ghost'), 'Ghost did not apply');
    assertEq(S.api.getActiveSenses().length, 0, 'Ghost: prose senses must not become rows here');
  }
});

test('senses: template senses follow save, New Character and load, by name not id', async (db) => {
  // init() wraps this stub's collectData / loadData with the real persistence hooks.
  const hooked = { collectData: () => ({}), loadData: () => undefined };
  const S = loadTemplatePickerSandbox(db, { character: hooked });
  await S.ready; await new Promise(r => setImmediate(r));
  assert(hooked._tplHooked, 'the persistence hooks must be installed on the stub');
  S.api.apply('Bone Creature', S.el('template-info'));
  const rows = () => S.api.getActiveSenses().map(s => `${s.sense} ${s.range_ft || ''} ${s.source}`).join('|');
  assertEq(rows(), 'darkvision 60 Bone Creature', 'Bone Creature gives darkvision 60');
  const blob = JSON.parse(JSON.stringify(hooked.collectData()));
  assert(Array.isArray(blob._templates) && blob._templates.length === 1, 'the stack is saved');
  assert(!JSON.stringify(blob).includes('darkvision'), 'the derived rows are not');
  hooked.loadData({});   // New Character
  assertEq(rows(), '', 'New Character drops the template senses');
  // A rebuild renumbers ids: point the save at Multiheaded Creature (darkvision 90).
  const wrong = execOne(db, "SELECT id FROM entry WHERE type='template' AND name='Multiheaded Creature'");
  assert(wrong, 'Multiheaded Creature fixture missing');
  blob._templates[0].templateId = wrong.id;
  hooked.loadData(blob);
  assertEq(rows(), 'darkvision 60 Bone Creature',
    'a stale id must not hand the character another template\'s senses');
});

test('senses: template rows resolve best-of against the race in the real Senses module', async (db) => {
  // template-picker (sandbox, real DB) feeding the real senses.js resolver.
  const T = loadTemplatePickerSandbox(db, {});
  await T.ready; await new Promise(r => setImmediate(r));
  let raceRows = [];
  const RacePicker = { getActiveSenses: () => raceRows };
  const src = readSource('senses.js');
  const Senses = new Function('RacePicker', 'TemplatePicker', 'document',
    src + '\n;return Senses;')(RacePicker, T.api, { getElementById: () => null });
  const show = () => Senses.resolved()
    .map(r => `${r.sense} ${r.range_ft || r.multiplier || ''} [${r.froms.join(', ')}]`).sort().join(' | ');
  T.api.apply('Insectile Creature', T.el('template-info'));
  raceRows = [{ sense: 'darkvision', range_ft: 120, source: 'Drow' }];
  assertEq(show(),
    'darkvision 120 [Drow, Insectile Creature] | tremorsense 60 [Insectile Creature] | wide_vision  [Insectile Creature]',
    'a drow keeps 120 ft.; the template adds tremorsense and wide vision');
  raceRows = [{ sense: 'darkvision', range_ft: 60, source: 'Dwarf' }];
  T.api.apply('Multiheaded Creature', T.el('template-info'));
  assertEq(show().split(' | ')[0], 'darkvision 90 [Dwarf, Insectile Creature, Multiheaded Creature]',
    'the best range wins and every source is named');
  T.api.remove('Multiheaded Creature');
  T.api.remove('Insectile Creature');
  assertEq(show(), 'darkvision 60 [Dwarf]', 'removing the templates leaves the race alone');
});

test('senses: a MONSTER CLASS still resolves its race senses', () => {
  // Normalise CRLF first: this file is checked out with Windows line endings,
  // so a '\n  }\n' probe silently returns -1 and slices a 3-character string
  // that every assertion below then passes/fails against nothing.
  const rp = fs.readFileSync(path.join(ROOT, 'race-picker.js'), 'utf8')
    .replace(/\r\n/g, '\n');
  const start = rp.indexOf('function getActiveSenses()');
  assert(start !== -1, 'getActiveSenses must exist in race-picker.js');
  const body = rp.slice(start);
  const end = body.indexOf('\n  }\n');
  assert(end > 0, 'could not find the end of getActiveSenses');
  const fn = body.slice(0, end + 4);
  assert(fn.length > 200, 'extracted function body is implausibly short');

  // class-picker sets #char-race to "Ogre (Monster Class)" ON PURPOSE so the
  // auto-fill misses the race index and the racial package is not applied
  // twice. That same miss used to strip the character's senses, because this
  // reader keys off the same index — a Mind Flayer PC published no structured
  // senses and the only signal reaching a consumer was free-text
  // special_abilities.
  // NOTE: every assertion here runs against COMMENT-STRIPPED code. The first
  // version of this test matched the function's own explanatory comment, so
  // deleting the actual lookup left it green — caught by a negative control
  // that neutralised the lookup line and saw 392/392 anyway.
  const code0 = fn.replace(/\/\/[^\n]*/g, '');
  // Matches the words only: in code the qualifier lives inside a regex
  // literal as \(Monster Class\), so a literal "(Monster Class)" probe finds
  // nothing and the assertion fails for the wrong reason.
  assert(/Monster Class/i.test(code0),
    'getActiveSenses must fall back past the "(Monster Class)" qualifier');
  assert(/let raceId/.test(code0),
    'the fallback needs a reassignable raceId, not a const');
  // The load-bearing one: the stripped name must actually be looked up.
  assert(/raceIndex\.get\(\s*base/.test(code0),
    'the monster-class fallback must LOOK UP the stripped base name — ' +
    'without this the fix is a comment');

  // The fallback must stay READ-ONLY. If this function ever applies ability
  // mods, the qualified name stops protecting against the double-apply that
  // class-picker.js documents.
  assert(!/\.value\s*=|dispatchEvent/.test(fn),
    'getActiveSenses must not write to the sheet — the qualified name exists ' +
    'to prevent a double-applied racial package');

  // It must read the CANONICAL senses list. `racial_traits.darkvision_ft`
  // covers more monster classes today (51) but every one of them is Savage
  // Species, which is UNWALKED and gets re-extracted wholesale at walk time —
  // keying on it would hard-wire the sheet to a shape due to disappear.
  // Comments are stripped first: the function DOCUMENTS why it avoids
  // darkvision_ft, so a naive substring test fails on its own rationale.
  const code = fn.replace(/\/\/[^\n]*/g, '');
  assert(!/darkvision_ft/.test(code),
    'must not read racial_traits.darkvision_ft — legacy shape from an ' +
    'unwalked book (Savage Species), replaced when that book is walked');
  assert(/mergeSenses|\.senses/.test(code),
    'it must read the canonical senses list');
});

// ---- tests: audit family mutes (report rmszxyryb-l93o) --------------------

test('save: audit mutes round-trip and survive an older save', () => {
  const src = fs.readFileSync(path.join(ROOT, 'audit.js'), 'utf8');
  assert(/auditMuted:\s*\[\.\.\.muted\]/.test(src),
    'collectData must emit auditMuted or the toggle dies on reload');
  assert(/d\?\.auditMuted\s*\|\|\s*\[\]/.test(src),
    'loadData must default auditMuted — a save written before mutes ' +
    'existed must load with every check on, not throw');
  assert(/!muted\.has\(familyOf\(i\)\)/.test(src),
    'collect() must actually consult the mute set');
});

test('audit: a muted family covers every caster and level of that check', () => {
  const src = fs.readFileSync(path.join(ROOT, 'audit.js'), 'utf8');
  const fakeDocument = {
    getElementById: () => null, querySelector: () => null,
    querySelectorAll: () => [], addEventListener: () => {},
    createElement: () => ({ style: {}, classList: { add() {} },
      setAttribute() {}, appendChild() {}, addEventListener() {} }),
    body: { appendChild: () => {} },
  };
  const A = new Function('window', 'document',
    src + '\nreturn Audit;')({}, fakeDocument);
  // Mute is per-FAMILY on purpose: dismissing by id silences ONE caster at
  // ONE level, which is what made the every-slot-filled advisory feel
  // untoggleable — a wizard would have dismissed it nine times.
  assertEq(A.familyOf({ id: "caster:prepared-full:Wizard:1" }),
    'caster:prepared-full');
  assertEq(A.familyOf({ id: "caster:prepared-full:Cleric:9" }),
    'caster:prepared-full');
  // Two-segment ids are already whole families.
  assertEq(A.familyOf({ id: 'm7:hp-not-set' }), 'm7:hp-not-set');
  // Different checks must NOT collapse into one family.
  assert(A.familyOf({ id: 'caster:over-prepared:Wizard:1' }) !==
         A.familyOf({ id: 'caster:prepared-full:Wizard:1' }),
    'muting the advisory must not also silence the real over-prep error');
  // The check the report was filed against emits exactly this id shape.
  assert(/id: `caster:prepared-full:\$\{caster\.name\}:\$\{level\}`/.test(src),
    'the prepared-full id shape changed — familyOf and its label need to ' +
    'change with it');
});

// ---- tests: vestige rows as chips (report rmszworfj-3ehb) -----------------

test('save: a vestige chip HIDES its inputs, never removes them', () => {
  const sp = readSource('spells.js');
  // The whole safety of this change is that collectData still finds the same
  // six fields — a chip that REPLACED the inputs would silently empty every
  // bound vestige on the next save.
  assert(/style\.display = structured \? "none" : ""/.test(sp),
    'spells.js: the DB-derived fields must be hidden by display, not removed');
  for (const cls of ['vestige-name', 'vestige-level', 'vestige-dc',
                     'vestige-abilities', 'vestige-sign', 'vestige-good-pact']) {
    assert(new RegExp(`class="${cls}"`).test(sp),
      `spells.js: the ${cls} input must still be rendered into every row`);
  }
  // Good Pact is the player's choice, not the book's — it stays live even on
  // a chip (Ryan, 2026-08-23).
  assert(!/vestige-good-pact[^]{0,400}structured \? "none"/.test(sp),
    'the Good Pact checkbox must not be hidden by the chip');
  // Save-stability #4: the index arrives with the DB, which can be after a
  // character loads, so the decision has to be re-made when it does.
  assert(/vestige-index-ready/.test(sp) &&
         /vestige-index-ready/.test(readSource('vestige-picker.js')),
    'a load before DB.ready would leave every chip stuck as a form unless ' +
    'the picker announces its index and spells.js re-syncs');
});

// ---- tests: creature criteria in the lookup (report rmsur3jhq-gtgo) -------
//
// "filter creatures by various criteria (HD, CR, etc) … helpful for spells
// like planar ally". The criteria are query syntax (`cr:<=6 type:outsider`),
// so they run through the same rankResults seam the recall harness uses.

function loadLookupModule(db) {
  const dbStub = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => execOne(db, sql, params),
    ready: Promise.resolve(),
  };
  const win = { DB: dbStub };
  const doc = {
    readyState: 'loading',
    addEventListener: () => {}, removeEventListener: () => {},
    querySelector: () => null, getElementById: () => null,
    createElement: () => ({ style: {}, classList: { add() {}, toggle() {} },
      setAttribute() {}, appendChild() {}, addEventListener() {} }),
    body: { appendChild: () => {} },
  };
  const src = fs.readFileSync(path.join(ROOT, 'lookup.js'), 'utf8');
  const fn = new Function('window', 'document', 'DB',
    src + '\n;return window.Lookup;');
  return fn(win, doc, dbStub);
}

test('lookup: cr: + type: filters to creatures that actually match', (db) => {
  const L = loadLookupModule(db);
  const out = L.rankResults('cr:<=6 type:outsider');
  assertNotEmpty(out, 'cr:<=6 type:outsider returned nothing');
  // Match on (name, source), not name alone: Githyanki is printed twice —
  // Humanoid in the MM, Outsider in Manual of the Planes — so a name-only
  // re-query reads back the wrong printing and accuses the filter of a bug
  // it didn't commit.
  const crOf = (name, source) => execOne(db,
    "SELECT cr, creature_type FROM entry "
    + "WHERE type='creature' AND name = ? AND source = ? LIMIT 1",
    [name, source]);
  for (const e of out.slice(0, 40)) {
    assertEq(e.type, 'creature', `${e.name} is not a creature`);
    const row = crOf(e.name, e.source);
    if (!row) continue;
    assert(/outsider/i.test(row.creature_type || ''),
      `${e.name} is not an outsider (${row.creature_type})`);
  }
  // The case that motivated it: a CR-4 outsider you could call with planar ally.
  assert(out.some(e => e.name === 'Hound Archon'),
    'Hound Archon (CR 4, Outsider) should be reachable via cr:<=6 type:outsider');
});

test('lookup: a dragon with a per-age CR ladder is NOT lost by cr:', (db) => {
  const L = loadLookupModule(db);
  // Black Dragon prints "Wyrmling 3; … great wyrm 22" — one entry, twelve
  // CRs. Treating that as a span is what keeps it findable; a parse that
  // gives up on it would silently drop every dragon out of a CR search.
  const low = L.rankResults('cr:<=4 black dragon');
  assert(low.some(e => e.name === 'Black Dragon'),
    'Black Dragon should match cr:<=4 (its wyrmling is CR 3)');
  const high = L.rankResults('cr:>=20 black dragon');
  assert(high.some(e => e.name === 'Black Dragon'),
    'Black Dragon should match cr:>=20 (its great wyrm is CR 22)');
  const between = L.rankResults('cr:23-24 black dragon');
  assert(!between.some(e => e.name === 'Black Dragon'),
    'Black Dragon tops out at CR 22 — cr:23-24 must not match it');
});

test('lookup: hd: and size: read the printed values', (db) => {
  const L = loadLookupModule(db);
  const hd = L.rankResults('hd:<=2 type:animal');
  assertNotEmpty(hd, 'hd:<=2 type:animal returned nothing');
  for (const e of hd.slice(0, 25)) assertEq(e.type, 'creature', `${e.name}`);
  // "Medium" must reach the 46 rows printed as "Medium-size" too — the
  // hyphenated spelling is a printing variant, not a different size.
  const med = L.rankResults('size:medium banshee');
  assert(med.some(e => e.name === 'Banshee'),
    'Banshee is "Medium-size" and must match size:medium');
});

test('lookup: a creature criterion restricts the search to creatures', (db) => {
  const L = loadLookupModule(db);
  // "fire" hits spells, feats, items, creatures. With a criterion attached
  // it must be creatures only — otherwise the filter reads as advisory.
  const out = L.rankResults('fire cr:<=10');
  assertNotEmpty(out, 'fire cr:<=10 returned nothing');
  for (const e of out) assertEq(e.type, 'creature', `${e.name} leaked through`);
});

// npcs carry the creature facts (DB, 2026-11-29) but join a criteria search only
// when asked for (Ryan, 2026-11-27: "let's have a filter for that so they only
// show up if you're looking for them"). The default above stays creatures-only.
// The hint line's `npc` token is the clickable form of that request (Ryan,
// 2026-11-29: "yeah, add it"): it inserts / removes `type:npc`.
test('lookup: the npc hint token opts npcs into a criterion search', (db) => {
  const L = loadLookupModule(db);
  assert(typeof L.toggleNpcToken === 'function', 'Lookup.toggleNpcToken is not exposed');
  const q = 'cr:<=6';
  assert(!L.rankResults(q).some(e => e.type === 'npc'), 'default cr:<=6 already returns npcs');
  const on = L.toggleNpcToken(q);
  assert(/\btype:npc\b/i.test(on), `toggle did not add type:npc (${on})`);
  assert(L.rankResults(on).some(e => e.type === 'npc'), `${on} returned no npcs`);
  assertEq(L.toggleNpcToken(on).trim(), q, 'a second toggle must remove the token');
});

test('lookup: a creature criterion reaches npcs when npc is asked for', (db) => {
  const L = loadLookupModule(db);
  const out = L.rankResults('type:npc cr:<=6');
  assertNotEmpty(out, 'type:npc cr:<=6 returned nothing');
  const crOf = (name, source) => execOne(db,
    "SELECT cr FROM entry WHERE type='npc' AND name = ? AND source = ? LIMIT 1",
    [name, source]);
  for (const e of out.slice(0, 40)) {
    assertEq(e.type, 'npc', `${e.name} is not an npc`);
    const row = crOf(e.name, e.source);
    assert(row && row.cr != null, `${e.name} has no cr column`);
    const n = /^\s*(\d+)\s*\/\s*(\d+)/.test(row.cr)
      ? 0 : parseInt(String(row.cr), 10);
    assert(!(n > 6), `${e.name} (CR ${row.cr}) does not match cr:<=6`);
  }
});

test('lookup: creature + npc asked for together return both', (db) => {
  const L = loadLookupModule(db);
  const out = L.rankResults('type:creature type:npc cr:<=1');
  const types = new Set(out.map(e => e.type));
  assert(types.has('creature') && types.has('npc'),
    `type:creature type:npc cr:<=1 returned types ${[...types].join(', ')}`);
  for (const e of out) assert(e.type === 'creature' || e.type === 'npc',
    `${e.name} (${e.type}) leaked through`);
});

// The later books print the alignment as a code ("CE", "Always LE", "LE, NE, or
// CE") where the Monster Manual spells it out, and `align:` substring-matched the
// printed text, so `align:chaotic evil` never reached 813 creature / npc rows
// (measured on DB 20261201-6d85d229). Each fixture's printed value was checked
// against its page; the DB tags them the same way (test_db
// TestAlignmentCodesReachTags).
const hasPrinting = (list, name, source) =>
  list.some(e => e.name === name && e.source === source);

test('lookup: align: reaches alignments printed as codes', (db) => {
  const L = loadLookupModule(db);
  const out = L.rankResults('align:chaotic evil');
  assertNotEmpty(out, 'align:chaotic evil returned nothing');
  assert(hasPrinting(out, 'Abyssal Drake', 'Draconomicon'),
    'Abyssal Drake ("Always chaotic evil") missing from align:chaotic evil');
  assert(hasPrinting(out, 'Cesspit Ooze', 'Cityscape'),
    'Cesspit Ooze ("CE") missing from align:chaotic evil');
  assert(hasPrinting(out, 'Bladerager Troll', 'Monster Manual V'),
    'Bladerager Troll ("Always CE") missing from align:chaotic evil');
  // Every hit prints chaotic evil, as words or as the code.
  const alignOf = (e) => (execOne(db,
    'SELECT alignment FROM entry WHERE type = ? AND name = ? AND source = ? LIMIT 1',
    [e.type, e.name, e.source]) || {}).alignment || '';
  for (const e of out) {
    const a = alignOf(e);
    assert(/chaotic evil/i.test(a) || /\bCE\b/.test(a),
      `${e.name} (${e.source}) prints ${JSON.stringify(a)}, not chaotic evil`);
  }
  const npc = L.rankResults('type:npc align:chaotic evil');
  assert(hasPrinting(npc, 'Ambraga', 'Stormwrack'),
    'Ambraga (npc, "CE") missing from type:npc align:chaotic evil');
  // Typed with a space it is ONE alignment, not `align:chaotic` + text "evil".
  const key = (list) => list.map(e => `${e.type}|${e.source}|${e.name}`).sort().join('\n');
  assertEq(key(out), key(L.rankResults('align:chaotic-evil')),
    'align:chaotic evil and align:chaotic-evil return different rows');
});

test('lookup: align: takes a code, and "n/a" is not neutral', (db) => {
  const L = loadLookupModule(db);
  const ce = L.rankResults('align:ce');
  assert(hasPrinting(ce, 'Cesspit Ooze', 'Cityscape'),
    'align:ce lost the rows that print "CE"');
  assert(hasPrinting(ce, 'Abyssal Drake', 'Draconomicon'),
    'align:ce must reach "Always chaotic evil" too');
  const neutral = L.rankResults('align:neutral');
  assert(hasPrinting(neutral, 'Adamantine Spider', 'Drow of the Underdark'),
    'Adamantine Spider ("Always N") missing from align:neutral');
  // The code match is case-sensitive because this column also prints "n/a".
  assert(!hasPrinting(neutral, 'Living Astral Ship', 'Planar Handbook'),
    'Living Astral Ship prints "n/a", and align:neutral read it as Neutral');
});

test('lookup: its alignment-code map agrees with the deity picker', () => {
  const lk = (readSource('lookup.js')
    .match(/ALIGNMENT_CODE_WORDS\s*=\s*\{([\s\S]*?)\};/) || [])[1];
  const dp = (readSource('deity-picker.js')
    .match(/ALIGNMENT_BY_CODE\s*=\s*\{([\s\S]*?)\};/) || [])[1];
  assert(lk, 'lookup.js: ALIGNMENT_CODE_WORDS literal not found');
  assert(dp, 'deity-picker.js: ALIGNMENT_BY_CODE literal not found');
  const pairs = (block) => Object.fromEntries(
    [...block.matchAll(/\b([A-Z]{1,2}):\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
  const words = pairs(lk);
  const labels = pairs(dp);
  assertEq(Object.keys(words).sort().join(','), Object.keys(labels).sort().join(','),
    'lookup.js and deity-picker.js name different alignment codes');
  // The dropdown says "True Neutral"; the stat blocks print "neutral".
  for (const [code, label] of Object.entries(labels)) {
    assertEq(words[code], label.toLowerCase().replace(/^true /, ''),
      `ALIGNMENT_CODE_WORDS.${code}`);
  }
});

// ---- tests: the lookup picks the same printing the pickers do -------------
// (report fmsuwe0gw-c0rh)

test('lookup: a reprint tie goes to the NEWEST printing', (db) => {
  const L = loadLookupModule(db);
  // Draconomicon 2003 vs Spell Compendium 2005 — same spell, same edition.
  // Every picker applies the source-recency tiebreak; the lookup kept
  // whichever came first in DB id order, which is neither rule.
  const out = L.rankResults('Fell the Greatest Foe')
    .filter(e => /^fell the greatest foe$/i.test(e.name));
  assertEq(out.length, 1, 'the two printings must still dedupe to one row');
  assertEq(out[0].source, 'Spell Compendium',
    'the 2005 Spell Compendium printing should win over the 2003 Draconomicon one');
  // Both printings really are in the DB, or the test proves nothing.
  const rows = execAll(db,
    "SELECT source FROM entry WHERE type='spell' AND name='Fell the Greatest Foe'");
  assertEq(rows.length, 2, 'fixture: expected exactly two printings');
});

test('lookup: 3.0 and 3.5 counterparts do NOT collapse into one row', (db) => {
  const L = loadLookupModule(db);
  // The canonical edition-conflation case (Dimensional Lock, 2026-05-19).
  // The dedupe key has always CLAIMED to keep editions apart — but `version`
  // was missing from the index SELECT, so the key's version component was
  // undefined for every entry and the two printings collapsed. A 3.0 spell
  // wearing a 3.5 spell's mechanics is the exact confusion the VersionBadge
  // work exists to prevent.
  const out = L.rankResults('dimensional lock')
    .filter(e => e.type === 'spell' && /^dimensional lock$/i.test(e.name));
  assertEq(out.length, 2, 'the 3.0 and the 3.5 Dimensional Lock are different spells');
  const versions = out.map(e => e.version).sort();
  assertEq(versions.join(','), '3.0,3.5', `got versions ${versions.join(',')}`);
});

test('lookup: the search index carries version', (db) => {
  const L = loadLookupModule(db);
  const e = L.rankResults('fireball')[0];
  assert(e && e.version,
    'entries must carry `version` — the dedupe key, the row edition badge ' +
    'and BookFilter\'s hide-3.0 counterpart mode all read it, and all three ' +
    'failed silently when it was absent from the SELECT');
  const src = fs.readFileSync(path.join(ROOT, 'lookup.js'), 'utf8');
  assert(/SELECT id, name, type, source, version,/.test(src),
    'version must stay in the index SELECT');
});

// ---- tests: a folded name finds the entry it was folded into --------------
// (Ryan, 2026-12-10: "split and sheet search")
//
// A FOLD is not a rename. The 3.5 Accessory Update folded four 3.0 names into a
// 3.5 entry, and Spell Compendium folded three spells. The DB holds those names
// in `incorporates`, and lookup.js scores an exact hit on one at 90: below an
// exact former name (95), above every name prefix (80). The four fold ranks are
// also recall cases in test_lookup_recall.js. They are repeated here because
// this is the suite the DB deploy runs.
//
// The three spell rows pin the side effect Ryan accepted: the absorber leads,
// and the dedupe in rankParsed hides the older printing. The HIDING predates
// the 90 tier. On the deployed blob 5f0ca01e and on build 15cb736d, all three
// older printings were already hidden, because each absorber already scored on
// its old name: Shout, Greater and Breath Weapon Admixture through an
// `also_known_as` alias (95), Teleport through its "teleport" tag (50). On those
// rows the tier changed one thing, Teleport's rank on "mass teleport" (2 -> 1).

test('lookup: a folded name finds the entry it was folded into', (db) => {
  const L = loadLookupModule(db);
  const problems = [];
  // 1-based rank of the first row with this name and type; 0 when absent.
  const rankOf = (out, name, type) =>
    out.findIndex(e => e.name === name && e.type === type) + 1;
  // [old name as typed, the entry it was folded into, that entry's type]
  const folds = [
    ['innuendo', 'Bluff', 'skill'],
    ['intuit direction', 'Survival', 'skill'],
    ['read lips', 'Spot', 'skill'],
    ['ambidexterity', 'Two-Weapon Fighting', 'feat'],   // a PHB rule shares the name
    ['great shout', 'Shout, Greater', 'spell'],
    ['mass teleport', 'Teleport', 'spell'],
    ['deafening breath', 'Breath Weapon Admixture', 'spell'],
  ];
  for (const [q, name, type] of folds) {
    // The fold must really be in the data, or the rank proves nothing.
    const rows = execAll(db, "SELECT json_extract(data, '$.incorporates') AS inc " +
      'FROM entry WHERE name = ? AND type = ?', [name, type]);
    const folded = rows.some(r => r.inc &&
      JSON.parse(r.inc).some(s => String(s).toLowerCase() === q));
    if (!folded) {
      problems.push(`fixture: no ${type} "${name}" incorporates "${q}"`);
      continue;
    }
    const rank = rankOf(L.rankResults(q), name, type);
    if (rank !== 1) problems.push(`"${q}" -> ${name} [${type}] at rank ${rank || 'MISS'}, want 1`);
  }
  // The older printing each spell fold retired: in the DB, and not in the results.
  const retired = [
    ['great shout', 'Great Shout', 'Forgotten Realms Campaign Setting'],
    ['mass teleport', 'Mass Teleport', 'Magic of Faerun'],
    ['deafening breath', 'Deafening Breath', 'Draconomicon'],
  ];
  for (const [q, name, source] of retired) {
    if (!execOne(db, "SELECT id FROM entry WHERE type = 'spell' AND name = ? AND source = ?",
      [name, source])) {
      problems.push(`fixture: no ${source} spell "${name}"`);
      continue;
    }
    if (L.rankResults(q).some(e => e.type === 'spell' && e.name === name)) {
      problems.push(`"${q}" still shows the ${source} "${name}" beside its absorber`);
    }
  }
  assert(!problems.length, problems.join('; '));
});

// ---- tests: "As X, except…" base-entry references (fmt0bmlw6-898g) --------
//
// 167 powers and spells are a DELTA against another entry. In the book the
// base is a page-turn away; in a picker it is nowhere. These check the
// resolver against the real corpus, in both directions — the references that
// must resolve, and the ones that must NOT.

test('xref: a delta entry resolves to the entry it amends', (db) => {
  const L = loadLookupModule(db);
  const detail = (name, source) => {
    const r = execOne(db,
      "SELECT id, name, source, json_extract(data,'$.description') AS description "
      + "FROM entry WHERE name = ? AND source = ? LIMIT 1", [name, source]);
    assert(r, `fixture missing: ${name} / ${source}`);
    return r;
  };
  // Cross-TYPE: a psionic power defined against a PHB spell. 37 of the 167.
  let ref = L.resolveBaseReference(
    detail('Analyze Dweomer, Psionic', 'Complete Psionic'), 'power');
  assert(ref, 'Analyze Dweomer, Psionic must resolve its base');
  assertEq(ref.target.name, 'Analyze Dweomer');
  assertEq(ref.target.type, 'spell');
  assertEq(ref.sameName, false);
  // Bare reference, no citation at all ("As cloud mind, except as noted…").
  ref = L.resolveBaseReference(
    detail('Cloud Mind, Mass', 'Expanded Psionics Handbook'), 'power');
  assert(ref && ref.target.name === 'Cloud Mind',
    'a bare reference with no book citation must still resolve');
  // The book inverts qualifiers: "as greater teleport" ↔ "Teleport, Greater".
  ref = L.resolveBaseReference(
    detail('Teleport, Psionic Greater', 'Expanded Psionics Handbook'), 'power');
  assert(ref && /^Teleport, Greater$/i.test(ref.target.name),
    'the qualifier inversion must resolve, or 11 references go dark');
});

test('xref: a same-name later printing is flagged as superseding', (db) => {
  const L = loadLookupModule(db);
  // Three of them, all Complete Psionic over the XPH. These are not two
  // powers — they are one power reprinted with changes, which is why they get
  // a different label from a genuine base-entry reference (Ryan, 2026-08-23:
  // "more accurate to treat it as errata than a separate entry").
  for (const name of ['Energy Stun', 'Energy Missile', 'Astral Construct']) {
    // `type='power'` matters: Complete Psionic also carries an Astral
    // Construct CREATURE, and a name-only fixture picks it up and then
    // accuses the resolver of missing a reference that entry never had.
    const d = execOne(db,
      "SELECT id, name, source, json_extract(data,'$.description') AS description "
      + "FROM entry WHERE name = ? AND source = 'Complete Psionic' "
      + "AND type = 'power' LIMIT 1", [name]);
    assert(d, `fixture missing: ${name} / Complete Psionic`);
    const ref = L.resolveBaseReference(d, 'power');
    assert(ref, `${name} must resolve its earlier printing`);
    assertEq(ref.sameName, true, `${name} is the SAME power, later printing`);
    assertEq(ref.target.source, 'Expanded Psionics Handbook');
    assert(ref.target.id !== d.id, 'it must not resolve to itself');
  }
});

test('xref: an unresolvable reference stays silent', (db) => {
  const L = loadLookupModule(db);
  // These point at 3.0 names the DB does not carry ("polymorph other") or at
  // non-entries ("dream spell"). Rendering a broken box would be worse than
  // rendering nothing, so a miss is silent by design.
  for (const [name, source] of [['Spider Shapes', 'Forgotten Realms Campaign Setting'],
                                ['Dream Casting', 'Savage Species']]) {
    const d = execOne(db,
      "SELECT id, name, source, json_extract(data,'$.description') AS description "
      + "FROM entry WHERE name = ? AND source = ? LIMIT 1", [name, source]);
    if (!d) continue;                       // book may leave the filter later
    assertEq(L.resolveBaseReference(d, 'spell'), null,
      `${name} references something we do not carry — it must resolve to null`);
  }
  // And an entry with no reference at all must not produce one.
  const fireball = execOne(db,
    "SELECT id, name, source, json_extract(data,'$.description') AS description "
    + "FROM entry WHERE type='spell' AND name='Fireball' LIMIT 1");
  assertEq(L.resolveBaseReference(fireball, 'spell'), null,
    'Fireball defines itself; it has no base');
});

test('xref: both delta idioms parse — including the majority one', (db) => {
  const L = loadLookupModule(db);
  const detail = (name, source, type) => execOne(db,
    "SELECT id, name, source, json_extract(data,'$.description') AS description "
    + "FROM entry WHERE name = ? AND source = ? AND type = ? LIMIT 1",
    [name, source, type]);
  // The psionics idiom: "As energy stun (EPH 104), except…" — 188 entries.
  assert(L.resolveBaseReference(
    detail('Energy Stun', 'Complete Psionic', 'power'), 'power'),
    'the "As X, except" idiom must parse');
  // The PHB idiom: "This spell functions like teleport, except…" — 356, the
  // MAJORITY, and missing from the first cut. Greater Teleport had no
  // reference at all until this pattern existed (Ryan spotted it).
  const gt = detail('Teleport, Greater', "Player's Handbook (Premium Edition)", 'spell');
  const ref = L.resolveBaseReference(gt, 'spell');
  assert(ref && ref.target.name === 'Teleport',
    'the "This spell functions like X" idiom must parse — it is the common one');
});

test('xref: a delta inherits the stat block it does not print', (db) => {
  const L = loadLookupModule(db);
  // NB: casting_time / components / duration / saving_throw live inside the
  // JSON blob, not as columns on `entry` — only school, cr, alignment and
  // friends are promoted to columns.
  const full = (name, source, type) => execOne(db,
    "SELECT id, name, source, school, "
    + "json_extract(data,'$.description') AS description, "
    + "json_extract(data,'$.casting_time')     AS d_casting_time, "
    + "json_extract(data,'$.range')            AS d_range, "
    + "json_extract(data,'$.components')       AS d_components, "
    + "json_extract(data,'$.duration')         AS d_duration, "
    + "json_extract(data,'$.saving_throw')     AS d_saving_throw, "
    + "json_extract(data,'$.spell_resistance') AS d_spell_resistance, "
    + "json_extract(data,'$.target')           AS d_target, "
    // PROVENANCE, shipped by the pipeline (apply_spell_inheritance, step 9b).
    // Since 2026-09-17 the DB resolves spell inheritance and WRITES the value
    // into the entry, so the sheet reads this instead of recomputing — which is
    // why the test now selects it. Without these two columns the fixture looks
    // like a spell that simply prints its own stat block.
    + "json_extract(data,'$.inherited_fields')     AS d_inherited_fields, "
    + "json_extract(data,'$.inheritance_skipped')  AS d_inheritance_skipped "
    + "FROM entry WHERE name=? AND source=? AND type=? LIMIT 1",
    [name, source, type]);
  // Greater Teleport prints NONE of its own stat block — it is all teleport's.
  const gtRow = full('Teleport, Greater', "Player's Handbook (Premium Edition)", 'spell');
  const gt = { id: gtRow.id, name: gtRow.name, source: gtRow.source,
               description: gtRow.description,
               casting_time: gtRow.d_casting_time, range: gtRow.d_range,
               components: gtRow.d_components, duration: gtRow.d_duration,
               saving_throw: gtRow.d_saving_throw,
               spell_resistance: gtRow.d_spell_resistance,
               target: gtRow.d_target,
               inherited_fields: gtRow.d_inherited_fields,
               inheritance_skipped: gtRow.d_inheritance_skipped };
  // The values are PRESENT on the entry now; what must still be true is that
  // every one of them is MARKED as inherited and names where it came from.
  // An inherited value that cannot be told from a printed one is the legacy
  // layer's failure mode rebuilt, which is the whole point of the provenance.
  assert(gtRow.d_casting_time,
    'the pipeline should have filled Greater Teleport\'s casting time');
  assert(gtRow.d_inherited_fields,
    'and it must say so — a filled value with no provenance is indistinguishable '
    + 'from a printed one');
  const inh = L.inheritedStatBlock(gt, 'spell');
  assert(inh, 'Greater Teleport must inherit a stat block');
  for (const f of ['casting_time', 'range', 'components', 'duration',
                   'saving_throw', 'spell_resistance']) {
    assert(inh.fields[f], `${f} should be inherited`);
    assertEq(inh.fields[f].from, 'Teleport', `${f} should come from Teleport`);
  }
  // Provenance is not optional: a value the book did not print under THIS
  // spell has to say where it came from.
  assert(Object.values(inh.fields).every(v => v.from),
    'every inherited value must name its source entry');
});

test('xref: a mass variant does NOT inherit what its base hits', (db) => {
  const L = loadLookupModule(db);
  const stub = (name, type) => {
    const r = execOne(db,
      "SELECT id, name, source, json_extract(data,'$.description') AS description, "
      + "json_extract(data,'$.target') AS target, "
      + "json_extract(data,'$.range')  AS range, "
      + "json_extract(data,'$.casting_time') AS casting_time, "
      + "json_extract(data,'$.components')   AS components, "
      + "json_extract(data,'$.duration')     AS duration, "
      + "json_extract(data,'$.inherited_fields')    AS inherited_fields, "
      + "json_extract(data,'$.inheritance_skipped') AS inheritance_skipped "
      + "FROM entry WHERE name=? AND type=? LIMIT 1", [name, type]);
    assert(r, `fixture missing: ${name}`);
    return r;
  };
  // Mass Contagion is an area; inheriting Contagion's "Living creature
  // touched" would print a WRONG target on a spell about to be cast.
  //
  // ⚠ The pipeline shipped exactly that on 2026-09-17 — it had no shape rule —
  // and this test is what caught it. The rule was then ported from lookup.js
  // into apply_spell_inheritance, so the refusal now happens upstream and
  // arrives as `inheritance_skipped`. Both halves are asserted below: the wrong
  // value must be absent AND the silence must be explained.
  const mcRow = stub('Contagion, Mass', 'spell');
  assert(!mcRow.target,
    'Mass Contagion must not carry contagion\'s "Living creature touched" — '
    + 'Spell Compendium prints "As contagion, but 20-ft. radius"');
  assert(String(mcRow.inheritance_skipped || '').includes('target'),
    'and the omission must be reported, not silent');
  const mc = L.inheritedStatBlock(mcRow, 'spell');
  assert(mc, 'Mass Contagion still reports its inheritance');
  assert(!mc.fields.target, 'target must NOT be presented as inherited');
  assert((mc.skipped || []).includes('target'),
    'the sheet must surface the refusal the pipeline shipped');
  assert(mc.fields.casting_time || mc.fields.duration || mc.fields.components,
    'the non-shape fields are still inherited');
  // But a mass spell whose BASE is already mass is right to inherit it —
  // Mass Cure Critical Wounds references mass cure light wounds, and that
  // "one creature/level" IS its target. Six of the ten mass/chain deltas are
  // this case, which is why the rule compares the two names.
  const cc = L.inheritedStatBlock(stub('Cure Critical Wounds, Mass', 'spell'), 'spell');
  assert(cc && cc.fields.target,
    'a mass variant of a mass base SHOULD inherit its target');
  // "Greater" is not a shape word: greater teleport keeps teleport's target.
  const gt = L.inheritedStatBlock(stub('Teleport, Greater', 'spell'), 'spell');
  assert(gt && gt.fields.target,
    '"greater" must not be treated as changing what the spell affects');
});

test('xref: a chain of deltas resolves, with a depth cap', (db) => {
  const L = loadLookupModule(db);
  const stub = (name, type, source) => execOne(db,
    "SELECT id, name, source, json_extract(data,'$.description') AS description "
    + "FROM entry WHERE name=? AND type=?"
    + (source ? " AND source=?" : "") + " LIMIT 1",
    source ? [name, type, source] : [name, type]);
  // Ryan: "psionic greater teleport … functions like a spell that functions
  // like another spell". Two hops.
  const chain = L.resolveBaseChain(
    stub('Teleport, Psionic Greater', 'power'), 'power');
  assertEq(chain.length, 2, 'psionic greater teleport is two hops from teleport');
  assertEq(chain[0].stub.name, 'Teleport, Greater');
  assertEq(chain[1].stub.name, 'Teleport');
  // "it *shouldn't* nest more than that, but this is 3.5" — it does, once.
  const deep = L.resolveBaseChain(stub('True Creation', 'power'), 'power');
  assertEq(deep.length, 3, 'True Creation is the one three-hop chain');
  assertEq(deep[2].stub.name, 'Minor Creation');
  // Nothing may loop forever, whatever the corpus does next.
  const src = fs.readFileSync(path.join(ROOT, 'lookup.js'), 'utf8');
  assert(/XREF_MAX_DEPTH/.test(src) && /seen\.has\(ref\.target\.id\)/.test(src),
    'the chain walker needs both a depth cap and a cycle guard');
});

test('xref: the idiom is not confined to spells and powers', (db) => {
  const L = loadLookupModule(db);
  // `source` pins a fixture when the name is printed by more than one book: Deities and
  // Demigods (2026-12-06) also ships a "Control Creatures" rule, whose text prints no
  // "works like" reference, and LIMIT 1 returned it first.
  const row = (name, type, source) => {
    const r = execOne(db,
      "SELECT id, name, source, type, "
      + "json_extract(data,'$.description') AS description, "
      + "json_extract(data,'$.benefit')     AS benefit "
      + "FROM entry WHERE name = ? AND type = ?" + (source ? " AND source = ?" : "") + " LIMIT 1",
      source ? [name, type, source] : [name, type]);
    assert(r, `fixture missing: ${name} [${type}]${source ? ' (' + source + ')' : ''}`);
    return r;
  };
  // Ryan asked whether rules or feats use it ("this *is* 3.5, after all").
  // Scanned every type: 13 items, 13 rules, 4 maneuvers, 2 feats, 2
  // invocations, 1 weapon and 1 soulmeld resolve, on top of the spells and
  // powers. A noun list of spell|power|ability had matched none of them.
  const cases = [
    ['Great Cleave', 'feat', 'Cleave'],
    ['Control Creatures', 'rule', 'Dominate Monster', 'Faiths and Pantheons'],
    ['Ballista Throw', 'maneuver', 'Mighty Throw'],
    ['Draconic Flight, Greater', 'invocation', 'Draconic Flight'],
  ];
  for (const [name, type, want, source] of cases) {
    const ref = L.resolveBaseReference(row(name, type, source), type);
    assert(ref, `${name} [${type}] must resolve its base`);
    assertEq(ref.target.name, want, `${name} resolves to the wrong base`);
  }
  // Great Cleave's reference is in `benefit`, and it ALSO has a description —
  // a reader that stops at the first populated prose field finds nothing.
  const gc = row('Great Cleave', 'feat');
  assert(gc.description && gc.benefit && !/works like/i.test(gc.description),
    'fixture: Great Cleave must have prose in BOTH fields for this to bite');
});

test('xref: an uncited reference means the SAME book', (db) => {
  const L = loadLookupModule(db);
  const row = (name) => execOne(db,
    "SELECT id, name, source, json_extract(data,'$.description') AS description "
    + "FROM entry WHERE name = ? LIMIT 1", [name]);
  // "As shadow, except…" in the DMG means the DMG's shadow armor ability.
  // Without a same-book preference it resolved to the Shadow DOMAIN in
  // Eberron — a confidently wrong answer, which is worse than none.
  let ref = L.resolveBaseReference(row('Shadow, Greater (armor special ability)'), 'item');
  assert(ref, 'Greater Shadow must resolve');
  assertEq(ref.target.name, 'Shadow (armor special ability)');
  assertEq(ref.target.source, "Dungeon Master's Guide");
  // "As jumping, except…" means the DMG's Ring of Jumping, not Magic of
  // Faerun's unrelated item literally called Jumping. Caught by the
  // sibling-shorthand rule: the entry's own name minus its qualifier.
  ref = L.resolveBaseReference(row('Ring of Jumping, Improved'), 'item');
  assert(ref, 'Improved Ring of Jumping must resolve');
  assertEq(ref.target.name, 'Ring of Jumping');
  assertEq(ref.target.source, "Dungeon Master's Guide");
  // The sibling rule must NOT hijack a real cross-book reference: Mass Cure
  // Critical Wounds cites "mass cure light wounds", which is not a substring
  // of its own name minus a qualifier, so it stays put.
  ref = L.resolveBaseReference(row('Cure Critical Wounds, Mass'), 'spell');
  assert(ref && /mass/i.test(ref.target.name),
    `expected the mass base, got ${ref && ref.target.name}`);
  // The same-book preference proper — a case the sibling rule does NOT
  // cover, so this is what actually pins it. Libris Mortis's Summon Undead
  // II means LIBRIS MORTIS's Summon Undead I, not the Heroes of Horror
  // printing of the same name. Measured: the preference changes 65
  // resolutions, all of this shape (the Repair Damage ladders in Eberron and
  // the Dragon Compendium, Magic of Faerun's Iron Bones → its own Stone
  // Bones). NB this is the opposite rule from the reprint DEDUPE, where the
  // NEWEST printing wins — different question: a book citing its own spell
  // means its own, even when a newer reprint exists elsewhere.
  const su2 = execOne(db,
    "SELECT id, name, source, json_extract(data,'$.description') AS description "
    + "FROM entry WHERE name='Summon Undead II' AND source='Libris Mortis' LIMIT 1");
  if (su2) {
    const r2 = L.resolveBaseReference(su2, 'spell');
    assert(r2, 'Summon Undead II must resolve');
    assertEq(r2.target.name, 'Summon Undead I');
    assertEq(r2.target.source, 'Libris Mortis',
      'a book citing its own spell must get its own printing');
  }
});

test('xref: the referenced thing can be named by its KIND', (db) => {
  const L = loadLookupModule(db);
  const row = (name, type) => {
    const r = execOne(db,
      "SELECT id, name, source, json_extract(data,'$.description') AS description "
      + "FROM entry WHERE name = ? AND type = ? LIMIT 1", [name, type]);
    assert(r, `fixture missing: ${name} [${type}]`);
    return r;
  };
  // The shadowcaster mysteries introduce the referent by its kind: "This
  // mystery functions like THE SPELL summon monster I, except…". The name
  // captured was "spell summon monster i", which matches nothing — so all 20
  // were silently unresolvable, and I reported that as "zero mysteries
  // resolve" as though it were a fact about the corpus. It was my pattern.
  for (const [name, want] of [['Army of Shadow', 'Summon Monster I'],
                              ['Ephemeral Image', 'Project Image'],
                              ['Feign Life', 'Animate Objects']]) {
    const ref = L.resolveBaseReference(row(name, 'mystery'), 'mystery');
    assert(ref, `${name} must resolve its base spell`);
    assertEq(ref.target.name, want);
  }
});

test('xref: the sibling shorthand works when the bare name matches NOTHING', (db) => {
  const L = loadLookupModule(db);
  const row = (name) => {
    const r = execOne(db,
      "SELECT id, name, source, json_extract(data,'$.description') AS description "
      + "FROM entry WHERE name = ? LIMIT 1", [name]);
    assert(r, `fixture missing: ${name}`);
    return r;
  };
  // The DMG armor affixes are the whole class: "Acid Resistance, Greater
  // (armor special ability)" says "As acid resistance, except…" and there is
  // no entry called plain "Acid Resistance" — it is "Acid Resistance (armor
  // special ability)". The resolver used to bail the moment the bare name
  // matched nothing, BEFORE trying the sibling rule, and I reported the miss
  // as missing data rather than as the ordering bug it was.
  for (const [name, want] of [
      ['Acid Resistance, Greater (armor special ability)',
       'Acid Resistance (armor special ability)'],
      ['Acid Resistance, Improved (armor special ability)',
       'Acid Resistance (armor special ability)'],
      ['Cold Resistance, Greater (armor special ability)',
       'Cold Resistance (armor special ability)']]) {
    const ref = L.resolveBaseReference(row(name), 'item');
    assert(ref, `${name} must resolve`);
    assertEq(ref.target.name, want);
    assertEq(ref.target.source, "Dungeon Master's Guide");
  }
  // The bare name really is absent — otherwise this tests nothing.
  assertEq(execAll(db, "SELECT id FROM entry WHERE name = 'Acid Resistance'").length,
    0, 'fixture: there must be no entry called plain "Acid Resistance"');
});

test('xref: an either/or delta names both bases and inherits nothing', (db) => {
  const L = loadLookupModule(db);
  const row = (name) => {
    const r = execOne(db,
      "SELECT id, name, source, json_extract(data,'$.description') AS description, "
      + "json_extract(data,'$.range') AS range, "
      + "json_extract(data,'$.duration') AS duration, "
      + "json_extract(data,'$.saving_throw') AS saving_throw "
      + "FROM entry WHERE name = ? AND type='mystery' LIMIT 1", [name]);
    assert(r, `fixture missing: ${name}`);
    return r;
  };
  // Ryan, 2026-08-23: a usage-dependent delta must leave the fields blank —
  // which base applies depends on what the caster chose, so there is no
  // single value. These already resolved to nothing BY ACCIDENT (the captured
  // name was the whole "X or the spell Y" string); an accident is not a rule,
  // and the reader still deserves both pointers.
  for (const [name, a, b] of [['Black Candle', 'Light', 'Darkness'],
                              ['Languor', 'Slow', 'Hold Monster'],
                              ['Dark Air or Water', 'Control Water', 'Control Winds']]) {
    const d = row(name);
    const alts = L.resolveAlternativeBases(d, 'mystery');
    assert(alts && alts.length === 2, `${name} must offer BOTH bases`);
    assertEq(alts.map(x => x.name).join(' / '), `${a} / ${b}`);
    // …and no single base, so nothing is inherited from either. NB this
    // assertion currently passes for TWO reasons — the explicit either/or
    // guard, and the fact that the main patterns also fail on these strings.
    // Mutating the guard away does not redden it. Kept anyway: the guard is
    // what stops one arm being picked if a broader pattern ever captures
    // "light or the spell darkness" as a name that happens to resolve.
    assertEq(L.resolveBaseReference(d, 'mystery'), null,
      `${name} must not pick one arm of an either/or`);
    const inh = L.inheritedStatBlock(d, 'mystery');
    assert(!inh, `${name} must inherit no stat-block field`);
  }
});

test('xref: a type only inherits fields that TYPE actually uses', (db) => {
  const L = loadLookupModule(db);
  const my = (name) => {
    const r = execOne(db,
      "SELECT id, name, source, json_extract(data,'$.description') AS description, "
      + "json_extract(data,'$.level') AS level, "
      + "json_extract(data,'$.casting_time') AS casting_time, "
      + "json_extract(data,'$.range') AS range, "
      + "json_extract(data,'$.duration') AS duration, "
      + "json_extract(data,'$.saving_throw') AS saving_throw, "
      + "json_extract(data,'$.spell_resistance') AS spell_resistance, "
      // Since 2026-11-04 the PIPELINE resolves mysteries and ships the values
      // with their provenance; without these columns the fixture looks like a
      // mystery that prints its own stat block.
      + "json_extract(data,'$.inherited_fields') AS inherited_fields, "
      + "json_extract(data,'$.inheritance_skipped') AS inheritance_skipped "
      + "FROM entry WHERE name = ? AND type='mystery' LIMIT 1", [name]);
    assert(r, `fixture missing: ${name}`);
    return r;
  };
  // 19 of the 20 resolving mysteries have a gap, but the field list is short
  // for a measured reason: a mystery is graded by path and tier, and `level`
  // is populated on 0 of 78 mysteries. Inheriting Summon Monster I's spell
  // level would invent a concept the type does not have.
  const lvl = execAll(db,
    "SELECT id FROM entry WHERE type='mystery' "
    + "AND json_extract(data,'$.level') IS NOT NULL");
  assertEq(lvl.length, 0,
    'fixture: no mystery should carry `level` — if one now does, revisit '
    + 'whether inheriting it is right');
  const inh = L.inheritedStatBlock(my('Shadow Plague'), 'mystery');
  assert(inh, 'Shadow Plague should inherit from Incendiary Cloud');
  for (const f of ['range', 'duration', 'saving_throw', 'spell_resistance']) {
    assert(inh.fields[f], `${f} should be inherited — the type uses it`);
  }
  assert(!inh.fields.level, 'level must NEVER be inherited onto a mystery');
  assert(!inh.fields.casting_time,
    'casting_time is on 9 of 78 mysteries — not a field the type relies on');
  // Invocations are the counter-case: range / duration / save / SR are
  // populated on 0 of 102, so "Word of Changing has gaps" is an illusion.
  assert(!(L.inheritedStatBlock({
    id: -1, name: 'x', source: 'y', description: 'As baleful polymorph, except as noted.',
  }, 'invocation')), 'invocation must have no inherit list at all');
});

test('xref: the resolver is wired into every surface that has a base to show', () => {
  // The whole point is that a PICKER has no page to turn to, and the picker
  // is a primary way of finding things (Ryan, 2026-08-23: "it should surface
  // as much information as possible"). Every type that has resolving
  // references gets it: spell, power, feat, item/weapon, maneuver,
  // invocation — plus the Feats-tab ⓘ panel, which is the one read mid-play.
  for (const file of ['power-picker.js', 'spell-picker.js', 'feat-picker.js',
                      'item-picker.js', 'maneuver-picker.js',
                      'invocation-picker.js', 'mystery-picker.js', 'feats.js']) {
    const src = readSource(file);
    assert(/Lookup\.renderBaseReference/.test(src),
      `${file}: must offer the base entry inline`);
  }
  // A feat's rules text is in `benefit`, so the two feat surfaces have to
  // hand that field over — passing description alone finds the flavour and
  // misses the reference, which is how Great Cleave stayed dark.
  for (const file of ['feat-picker.js', 'feats.js']) {
    const src = readSource(file);
    assert(/renderBaseReference\(\{[^}]*benefit/s.test(src),
      `${file}: must pass \`benefit\` — a feat's reference lives there`);
  }
  const lk = readSource('lookup.js');
  assert(/renderBaseReference,/.test(lk) && /resolveBaseReference,/.test(lk),
    'lookup.js must export both halves for the pickers to use');
  // A picker can ask before the modal has ever been opened.
  assert(/if \(!entries\.length && DB\.isLoaded\(\)\) buildIndex\(\);/.test(lk),
    'resolveBaseReference must build the index lazily — a picker is often ' +
    'the first caller, and the index is built on the modal\'s first render');
});

test('lookup: type: still means ENTRY type for real entry types', (db) => {
  const L = loadLookupModule(db);
  const spells = L.rankResults('type:spell fireball');
  assertNotEmpty(spells, 'type:spell fireball returned nothing');
  assert(spells.every(e => e.type === 'spell'),
    'type:spell must keep filtering by entry type, not creature type');
});

// ---- tests: repeatable feats (report rmszyon9j-b34a) ----------------------
//
// The picker refused to add a feat whose name was already in the Feats list,
// which made the second Toughness / Skill Focus / Weapon Focus unreachable.
// There is no `repeatable` flag in the DB — the fact is in the book's prose —
// so feat-picker reads the prose, and this is the guard on that reading.
//
// Both directions are checked against the REAL corpus, because the failure
// mode is not "the regex doesn't match" but "it matches something else":
// Twin Spell's "the spell takes effect twice", Dauntless's "you may NOT
// select this feat more than once", Stunning Fist's "no more than once per
// round". A one-directional test sails through all three.

function loadFeatPickerRepeat() {
  const src = fs.readFileSync(path.join(ROOT, 'feat-picker.js'), 'utf8');
  const fakeWindow = { DB: { ready: { then: () => {} } } };
  const fakeDocument = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const fn = new Function('window', 'document', 'DB',
    src + '\nreturn window.FeatPicker;');
  return fn(fakeWindow, fakeDocument, fakeWindow.DB);
}

// Pull a feat's prose the same way fullFeatRow does, so the test reads what
// the picker reads.
function featProse(db, name) {
  return execOne(db,
    "SELECT name, "
    + "json_extract(data, '$.benefit')     AS benefit, "
    + "json_extract(data, '$.special')     AS special, "
    + "json_extract(data, '$.description') AS description "
    + "FROM entry WHERE type = 'feat' AND name = ? "
    + "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1", [name]);
}

test('feat-picker: repeatable feats are recognised from the book prose', (db) => {
  const FP = loadFeatPickerRepeat();
  assert(FP && typeof FP.isRepeatableFeat === 'function',
    'feat-picker must expose isRepeatableFeat');
  // Every one of these says so in print, in a different way: "gain this feat
  // multiple times", "gain <Name> multiple times", "take this feat more than
  // once", "take the <Name> feat multiple times", "can be taken twice",
  // "up to four times".
  for (const name of ['Toughness', 'Skill Focus', 'Weapon Focus', 'Spell Focus',
                      'Extra Turning', 'Extra Contacts', 'Arcane Disciple',
                      'Shield Specialization', 'Martial Study', 'Sandskimmer',
                      'Illithid Grapple', 'Aberration Blood',
                      'Planar Touchstone', 'Melee Weapon Mastery']) {
    const row = featProse(db, name);
    assert(row, `${name} missing from the DB — test fixture is stale`);
    assert(FP.isRepeatableFeat(row, name),
      `${name} should read as repeatable`);
  }
});

test('feat-picker: one-shot feats are NOT repeatable (the traps)', (db) => {
  const FP = loadFeatPickerRepeat();
  const traps = {
    'Improved Initiative': 'plain one-shot feat',
    'Power Attack': 'plain one-shot feat',
    'Dodge': 'plain one-shot feat',
    'Dauntless': 'says you may NOT select it more than once',
    'Greater Resiliency': 'says you may not take it more than once',
    'Primary Contact': 'says it cannot be taken more than once',
    'Twin Spell': 'the SPELL takes effect twice, not the feat',
    'Twin Power': 'the POWER takes effect twice',
    'Hibernate': 'heals twice your level',
    'Azure Talent': 'points equal to twice the essentia',
    'Stunning Fist': 'no more than once per round — a rate limit',
    'Combat Reflexes': 'opportunist not more than once per round',
    'Great Cleave': 'strike multiple times when you fell a foe',
  };
  for (const [name, why] of Object.entries(traps)) {
    const row = featProse(db, name);
    assert(row, `${name} missing from the DB — test fixture is stale`);
    assert(!FP.isRepeatableFeat(row, name),
      `${name} must NOT read as repeatable (${why})`);
  }
});

test('feat-picker: the repeatable set is a minority of the corpus', (db) => {
  const FP = loadFeatPickerRepeat();
  const rows = execAll(db,
    "SELECT DISTINCT name, "
    + "json_extract(data, '$.benefit')     AS benefit, "
    + "json_extract(data, '$.special')     AS special, "
    + "json_extract(data, '$.description') AS description "
    + "FROM entry WHERE type = 'feat'");
  const hits = rows.filter(r => FP.isRepeatableFeat(r, r.name));
  // ~266 of 2,316 rows today. The band is wide enough to absorb new books
  // and narrow enough that a regex that starts matching everything (or
  // nothing) turns this red instead of silently changing the picker.
  assert(hits.length >= 180 && hits.length <= 400,
    `expected ~266 repeatable feat rows, got ${hits.length} of ${rows.length}`);
});

test('feat-picker: the dedupe refusal is now conditional on repeatability', () => {
  const src = fs.readFileSync(path.join(ROOT, 'feat-picker.js'), 'utf8');
  assert(/already in Feats list/.test(src),
    'the refusal must still exist for genuinely one-shot feats');
  assert(/if \(copies\) \{[\s\S]{0,200}isRepeatableFeat/.test(src),
    'the refusal must be gated on isRepeatableFeat — otherwise the second ' +
    'Toughness is unreachable from the picker again');
});

// Same-name creatures that are different monsters (Fiendish Codex II's Aspect
// of Bel at CR 20 vs the 2007 web enhancement's at CR 9) must both be
// reachable in the lookup and the companion picker. The checks live in their
// own file, which derives its cases from the DB; this runs it so the deploy's
// picker-suite gate enforces them.
test('same-name creatures: lookup + companion keep different creatures apart', () => {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath,
    [path.join(ROOT, 'tests', 'test_same_name_creatures.js')], { encoding: 'utf8' });
  const tail = String(r.stdout || '').split('\n').filter(l => /FAIL|same-name/.test(l)).join(' | ');
  assert(r.status === 0, 'tests/test_same_name_creatures.js failed: ' +
    (tail || String(r.stderr || '').slice(0, 300)));
});

// ---- runner ---------------------------------------------------------------

// ---- tests: StaffUse — the Possessions "Staffs" panel --------------------
//
// Reads the DB's build-derived `item.staff_spells`. The rules it encodes are
// DMG p.243 (charged staffs: wielder's DC, caster level = max(staff, wielder),
// spell trigger needs the spell on a class list) and MIC p.224 (runestaffs:
// arcane class list only, the wielder's own caster level).
function loadStaffUse(db) {
  const src = readSource('staff-use.js');
  const stubDB = db ? {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => {
      const rows = execAll(db, sql, params);
      return rows.length ? rows[0] : null;
    },
  } : undefined;
  const factory = new Function('window', 'DB', src + '\nreturn StaffUse;');
  return factory({}, stubDB);
}

test('StaffUse: resolves a DMG staff and a runestaff from Possessions names', (db) => {
  const SU = loadStaffUse(db);
  const fire = SU.resolveStaff('Staff of Fire');
  assert(fire && fire.kind === 'charged', 'Staff of Fire resolves as a charged staff');
  const fb = fire.rows.find((r) => r.spell === 'Fireball');
  assert(fb && fb.charges === 1, `Fireball costs 1 charge (got ${JSON.stringify(fb)})`);
  assert(fire.cl === 8, `Staff of Fire is CL 8 (got ${fire.cl})`);
  // The gear row's own fallback: a trailing "(...)" is stripped and retried.
  assert(SU.resolveStaff('staff of fire (31 charges)'), 'a trailing parenthetical still resolves');
  const frost = SU.resolveStaff('Runestaff of Frost');
  assert(frost && frost.kind === 'rune', 'Runestaff of Frost resolves as a runestaff');
  assert(frost.rows.every((r) => r.per_day === 3 && r.expends), 'runestaff rows carry per_day + expends');
  assert(SU.resolveStaff('Cloak of Resistance +1') === null, 'a non-staff resolves to nothing');
});

test('StaffUse: spell levels resolve both spellings of a mass spell', (db) => {
  const SU = loadStaffUse(db);
  const a = SU.spellLevels('Suggestion, mass');   // DMG staff of enchantment
  const b = SU.spellLevels('mass suggestion');    // MIC runestaff of enchantment
  assert(a.get('wizard') && a.get('wizard').level === 6, `Suggestion, mass is Wizard 6 (got ${JSON.stringify([...a])})`);
  assert(b.get('wizard') && b.get('wizard').level === 6, 'mass suggestion resolves to the same spell');
  const fb = SU.spellLevels('Fireball');
  assert(fb.get('sorcerer').level === 3 && fb.get('wizard').level === 3, 'Fireball is Sor/Wiz 3');
  // Per class, not "3.5 printings only": Wither Limb's 3.5 entries list just a
  // domain, and preferring them wholesale dropped BoVD's Sor/Wiz 2.
  const wl = SU.spellLevels('Wither limb');
  assert(wl.get('wizard') && wl.get('wizard').level === 2, `Wither limb keeps Wizard 2 (got ${JSON.stringify([...wl])})`);
});

test('StaffUse: castInfo applies the class-list, caster-level and arcane rules', () => {
  const SU = loadStaffUse();
  const casters = [
    { name: 'Cleric', cl: 9, dc: (l) => 10 + l + 3, arcane: false },
    { name: 'Wizard', cl: 5, dc: (l) => 10 + l + 4, arcane: true },
  ];
  const onWiz = new Map([['wizard', { cls: 'Wizard', level: 3 }]]);
  const charged = SU.castInfo({ spell: 'Fireball', charges: 1 }, 'charged', casters, onWiz, 8);
  assert(charged && charged.caster === 'Wizard' && charged.dc === 17, `cast as Wizard, DC 17 (got ${JSON.stringify(charged)})`);
  assert(charged.cl === 8, 'charged staff: the staff CL wins when higher than the wielder (DMG p.243)');
  const hi = SU.castInfo({ spell: 'Fireball', charges: 1 }, 'charged',
    [{ name: 'Wizard', cl: 12, dc: (l) => 17, arcane: true }], onWiz, 8);
  assert(hi.cl === 12, 'charged staff: the wielder CL wins when higher');
  const rune = SU.castInfo({ spell: 'Fireball', per_day: 3 }, 'rune', casters, onWiz, 12);
  assert(rune && rune.cl === 5, 'runestaff: the wielder casts at his own CL (MIC p.224)');
  const onCleric = new Map([['cleric', { cls: 'Cleric', level: 2 }]]);
  assert(SU.castInfo({ spell: 'x', per_day: 3 }, 'rune', casters, onCleric, 12) === null,
    'runestaff: a divine class list does not qualify');
  assert(SU.castInfo({ spell: 'x', charges: 1 }, 'charged', casters, onCleric, 8).caster === 'Cleric',
    'charged staff: any class list qualifies');
  assert(SU.castInfo({ spell: 'x', charges: 1 }, 'charged', casters, new Map(), 8) === null,
    'not on any list: no cast info (the panel says Use Magic Device)');
  // "heightened to 6th level" casts at 6th: Shriveling is Wizard 2, so the DC
  // moves from 16 (10 + 2 + 4) to 20 (10 + 6 + 4), including past 9th level.
  const onWiz2 = new Map([['wizard', { cls: 'Wizard', level: 2 }]]);
  const h = SU.castInfo({ spell: 'Shriveling', charges: 1, note: 'heightened to 6th level, 10d4 damage' },
    'charged', casters, onWiz2, 17);
  assert(h.dc === 20 && h.castLevel === 6, `heightened DC uses the heightened level (got ${JSON.stringify(h)})`);
  const epic = SU.castInfo({ spell: 'Finger of death', charges: 2, note: 'improved heightened to 16th' },
    'charged', casters, new Map([['wizard', { cls: 'Wizard', level: 7 }]]), 27);
  assert(epic.dc === 10 + 16 + 4, `epic heightening past 9th (got ${epic.dc})`);
});

test('save: StaffUse round-trips by name + source and is wired into app.js', () => {
  const SU = loadStaffUse();
  const saved = { _staff_use: {
    'staff of fire|Dungeon Master\'s Guide': { charges: 31, used: {}, attuned: false },
    'runestaff of frost|Magic Item Compendium': { charges: 50, used: { 'ice storm': 2 }, attuned: true },
  } };
  SU.loadData(saved);
  const out = SU.collectData();
  assert(JSON.stringify(out) === JSON.stringify(saved), `round-trip (got ${JSON.stringify(out)})`);
  SU.loadData({});
  assert(JSON.stringify(SU.collectData()) === '{}', 'an old save without _staff_use loads clean and saves nothing');
  const app = readSource('app.js');
  const iCollect = app.indexOf('StaffUse.collectData()');
  const iLoad = app.indexOf('StaffUse.loadData(data)');
  assert(iCollect > 0 && iLoad > 0, 'app.js collects and loads StaffUse');
  assert(app.indexOf('Equipment.loadData(data)') < iLoad, 'StaffUse loads after Equipment, whose gear rows it reads');
  const html = readSource('index.html');
  assert(html.includes("'staff-use.js'") && html.includes('id="staff-use"'), 'index.html loads the module and hosts the panel');
});

test('save: coins stored in containers round-trip through Equipment, and New clears them', () => {
  // Report rmtk8f15s-2gvr. Runtime guard: playfeel RQ17. This one pins the
  // wiring a refactor could drop silently: Equipment saves `_containerCoins`
  // only when a row holds coins, ALWAYS calls the loader (so New Character's
  // {} and an older save clear the rows), and the weight pass reconciles the
  // rows before it reads them.
  const eq = readSource('equipment.js');
  assert(/data\._containerCoins\s*=\s*stored/.test(eq), 'Equipment.collectData saves _containerCoins');
  assert(/ContainerCoins\.loadData\(data\._containerCoins\)/.test(eq),
    'Equipment.loadData always hands _containerCoins to the loader');
  const iRec = eq.indexOf('CC.reconcile(containers)');
  const iRead = eq.indexOf('CC.storedWeight(c)');
  assert(iRec > 0 && iRead > iRec, 'the weight pass reconciles rows before reading their weight');
  assert(eq.includes('CC.orphanWeight()'), 'coins whose container is gone still weigh on you');
  const html = readSource('index.html');
  assert(html.indexOf("'containers.js'") < html.indexOf("'container-coins.js'"),
    'container-coins.js loads after containers.js');
  assert(html.includes('id="container-coins-rows"'), 'index.html hosts the rows');
});

// A power declared to be built from a spell (Secrets of Sarlona's 31 Common Powers: "all
// features of a power are identical to the spell it is based on", the spell named in a
// table row) prints no phrase the base-reference resolver can read. The DB names the exact
// parent printing (inherited_from + inherited_from_source, 2026-11-15, Ryan); without
// reading it, the panel said "see the base entry below" over nothing. Checked over EVERY
// such power, and Hardening, which three books print, must open Spell Compendium's.
test('lookup: every declared Common Power shows its base spell, in the right printing', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db,
    "SELECT name, data FROM entry WHERE type = 'power' AND source = 'Secrets of Sarlona' " +
    "AND json_extract(data, '$.description') LIKE '%identical to the spell it is based on%'");
  assert(rows.length === 31, `expected 31 declared powers, found ${rows.length}`);
  const bad = [];
  for (const r of rows) {
    const d = JSON.parse(r.data);
    const html = L.renderDetailHtml(d, 'power');
    const m = /<details class="lookup-base-ref"><summary>Base spell: ([^<]*?) — ([^<]*)<\/summary>/.exec(html);
    // escapeHtml leaves apostrophes as they are ("Tenser's Floating Disk").
    const want = [d.inherited_from, d.inherited_from_source].map(s => String(s).replace(/&/g, '&amp;'));
    if (!m || m[1] !== want[0] || m[2] !== want[1]) bad.push(`${r.name}: ${m ? m.slice(1).join(' / ') : 'no base block'}`);
    // the field is the block's input, not a row of its own (it showed as one once)
    else if (/Inherited from source/i.test(html)) bad.push(`${r.name}: bookkeeping row shown`);
  }
  assert(!bad.length, `declared powers without the right base block: ${bad.slice(0, 5).join('; ')}`);
  const h = rows.find(r => r.name === 'Hardening, Psionic');
  assert(h && JSON.parse(h.data).inherited_from_source === 'Spell Compendium',
    'Hardening, Psionic must name Spell Compendium\'s printing, as the book says');
});

// `spell_likes` is the structured twin of the printed Sp line. A creature or npc carrying
// both showed the SLAs row AND a raw catch-all dump of the same spells ("Spell likes:
// spell name animate objects, frequency at will, caster level formula 20, ...", the
// Cityscape zeitgeist, 2026-11-17). Checked over EVERY such entry.
test('lookup: an Sp line shows once, as the SLAs row, never as a raw spell_likes dump', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db,
    "SELECT name, type, data FROM entry WHERE type IN ('creature', 'npc') " +
    "AND json_extract(data, '$.spell_likes') IS NOT NULL " +
    "AND json_extract(data, '$.spell_like_abilities') IS NOT NULL");
  assert(rows.length > 100, `expected the creature/npc Sp carriers, found ${rows.length}`);
  const bad = [];
  for (const r of rows) {
    const html = L.renderDetailHtml(JSON.parse(r.data), r.type);
    if (/Spell likes/i.test(html)) bad.push(`${r.name}: raw spell_likes row`);
    else if (!/SLAs/.test(html)) bad.push(`${r.name}: no SLAs row`);
  }
  assert(!bad.length, `${bad.length} of ${rows.length}: ${bad.slice(0, 5).join('; ')}`);
});

// A magical location's printed qualifier is its `category` (DB 2026-11-15, Ryan's ruling:
// Teeth of the Three's "(MAJOR ARTIFACT)", as item artifacts carry it). It used to open the
// description; moved into a field the type's meta row did not show, it showed NOWHERE.
// Checked over every magical location that carries one.
test('lookup: every magical location shows its printed category', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db,
    "SELECT name, source, data FROM entry WHERE type = 'magical_location' " +
    "AND json_extract(data, '$.category') IS NOT NULL");
  assert(rows.length >= 1, 'no magical location carries a category');
  const bad = [];
  for (const r of rows) {
    const d = JSON.parse(r.data);
    const html = L.renderDetailHtml(d, 'magical_location');
    if (!html.includes(`<b>Category:</b> ${d.category}`)) bad.push(`${r.name} (${r.source})`);
  }
  assert(!bad.length, `category not rendered: ${bad.join('; ')}`);
});

// lookup.js's escapeHtml, so an assertion can name the exact text the panel prints.
function lookupEsc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// A detail row as fetchDetail hands it to renderDetailHtml (the blob plus its id/name/source).
function lookupDetailRow(r) {
  return Object.assign(JSON.parse(r.data), { id: r.id, name: r.name, source: r.source });
}

// Until 2026-11-15 three types had no TYPE_LABELS entry, so their badge read the raw key
// ("MAGICAL_LOCATION"): magical_location, trap and touchstone_site. A label depends only on
// the type, so this renders one header per type IN THE DB (a type added later without a
// label fails here), and every entry of the three that had none.
test('lookup: every entry type in the DB renders a display label, not its raw key', (db) => {
  const L = loadLookupReqRenderer(db);
  const badge = html => {
    const m = html.match(/<span class="lookup-detail-type">([^<]*)<\/span>/);
    return m ? m[1] : null;
  };
  const types = execAll(db, 'SELECT DISTINCT type FROM entry ORDER BY type').map(r => r.type);
  assertGE(types.length, 42, 'entry types in the DB');
  const bad = [];
  for (const t of types) {
    const r = execOne(db, 'SELECT id, name, source, data FROM entry WHERE type = ? ORDER BY id LIMIT 1', [t]);
    const got = badge(L.renderDetailHtml(lookupDetailRow(r), t));
    if (!got || got === t) bad.push(`${t} -> ${got}`);
  }
  assert(!bad.length, `types with no display label: ${bad.join('; ')}`);
  const want = { magical_location: 'Magical location', trap: 'Trap', touchstone_site: 'Touchstone site' };
  for (const [t, label] of Object.entries(want)) {
    const rows = execAll(db, 'SELECT id, name, source, data FROM entry WHERE type = ?', [t]);
    assertGE(rows.length, 1, `no ${t} entries`);
    const off = rows.filter(r => badge(L.renderDetailHtml(lookupDetailRow(r), t)) !== label);
    assert(!off.length, `${off.length} of ${rows.length} ${t} entries not badged "${label}": ` +
      off.slice(0, 3).map(r => r.name).join('; '));
  }
});

// A deity's epithets are `titles` (DB 2026-11-15 coerced `title` -> `titles` and restored the
// PHB's full lists). The deity picker showed them; the lookup's deity view had no row, so they
// showed only where a book also repeats them in the description. Every deity that has them.
test('lookup: every deity with titles shows them', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db,
    "SELECT id, name, source, data FROM entry WHERE type = 'deity' " +
    "AND (json_extract(data, '$.titles') IS NOT NULL OR json_extract(data, '$.title') IS NOT NULL)");
  assertGE(rows.length, 200, 'deities carrying titles');
  const bad = [];
  for (const r of rows) {
    const d = lookupDetailRow(r);
    const t = d.titles ?? d.title;
    const text = Array.isArray(t) ? t.join(', ') : String(t);
    if (!L.renderDetailHtml(d, 'deity').includes(`<b>Titles:</b> ${lookupEsc(text)}`)) {
      bad.push(`${r.name} (${r.source})`);
    }
  }
  assert(!bad.length, `${bad.length} deities do not show their titles: ${bad.slice(0, 5).join('; ')}`);
});

// Mantles (Complete Psionic ch. 4) had no renderer: the lookup showed all 30 as a header and a
// tag. Every mantle must show its granted ability, each power as a pill that opens a POWER, and
// each deity as a pill; its divine mind aura and its classes in full (required on every Complete
// Psionic mantle, checked when present on another book's).
test('lookup: every mantle renders its granted ability, aura, classes, powers and deities', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db, "SELECT id, name, source, data FROM entry WHERE type = 'mantle'");
  assertGE(rows.length, 30, 'Complete Psionic prints 30 mantles');
  const bad = [];
  let powers = 0, deities = 0, strict = 0;
  for (const r of rows) {
    const d = lookupDetailRow(r);
    const html = L.renderDetailHtml(d, 'mantle');
    const who = `${r.name} (${r.source})`;
    // Complete Psionic prints an aura, classes and deities for all 30 of its mantles, so each is
    // required there. Another book's mantle prints only what it prints (Mind's Eye's four
    // elemental mantles print none of the three; DB 2026-12-08), so each is checked when present.
    const cpsi = r.source === 'Complete Psionic';
    if (cpsi) strict++;
    const classes = Array.isArray(d.classes) && d.classes.length ? d.classes : null;
    if (!html.includes(`<b>Granted ability:</b> ${lookupEsc(d.granted_power)}`)) bad.push(`${who}: granted ability`);
    if ((cpsi || d.divine_mind_aura) &&
        !(d.divine_mind_aura && html.includes(`<b>Divine mind aura:</b> ${lookupEsc(d.divine_mind_aura)}`))) bad.push(`${who}: aura`);
    if ((cpsi || classes) &&
        !(classes && html.includes(`<b>Classes:</b> ${lookupEsc(classes.join(', '))}`))) bad.push(`${who}: classes`);
    if (cpsi && !(Array.isArray(d.deities) && d.deities.length)) bad.push(`${who}: no deities`);
    for (const p of d.powers) {
      powers++;
      if (!html.includes(`<b>${p.level}:</b>`)) bad.push(`${who}: no level ${p.level} group`);
      const m = html.match(new RegExp(
        `data-see-also-name="${lookupEsc(p.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" data-see-also-id="(\\d+)"`));
      const hit = m && execOne(db, 'SELECT type FROM entry WHERE id = ?', [Number(m[1])]);
      if (!hit || hit.type !== 'power') bad.push(`${who}: power ${p.name} opens ${hit ? hit.type : 'nothing'}`);
    }
    for (const n of (Array.isArray(d.deities) ? d.deities : [])) {
      deities++;
      if (!html.includes(`data-see-also-name="${lookupEsc(n)}"`)) bad.push(`${who}: deity ${n}`);
    }
  }
  assertGE(strict, 30, 'Complete Psionic mantles checked strictly');
  assertGE(powers, 229, 'mantle powers checked');
  assertGE(deities, 291, 'mantle deities checked');
  assert(!bad.length, `${bad.length} mantle defects: ${bad.slice(0, 6).join('; ')}`);
});

// Mind's Eye: Expanded Classes, Part Four prints thirteen of its elemental mantles' powers with the
// element inside the name, because "some powers are modified or limited to a single elemental
// aspect or energy" (EC4 L78-79). The pill keeps the printed name and opens the base power, through
// a retry only renderMantleExtra uses (lookup.js resolveMantlePower; DB 2026-12-08, the walk seat's
// ruling). Pinned name by name. Complete Psionic's rows must never need the retry, and a stripped
// name that is not a power must open nothing.
test('lookup: a mantle power printed with its element opens the base power, and only then', (db) => {
  const L = loadLookupReqRenderer(db);
  const EC4 = "Mind's Eye: Expanded Classes, Part Four";
  const BASE = {
    'Telekinetic (Air) Thrust': 'Telekinetic Thrust',
    'Telekinetic (Air) Buffer': 'Telekinetic Buffer',
    'Major (Earth) Creation, Psionic': 'Major Creation, Psionic',
    'Energy (Fire) Emanation': 'Energy Emanation',
    'Energy (Fire) Burst': 'Energy Burst',
    'Energy (Fire) Wall': 'Energy Wall',
    'Energy (Fire) Current': 'Energy Current',
    'Energy (Fire) Barrage': 'Energy Barrage',
    'Energy (Fire) Wave': 'Energy Wave',
    'Control Object (Water)': 'Control Object',
    'Energy (Ice) Lance': 'Energy Lance',
    'Energy (Ice) Flash': 'Energy Flash',
    'Energy (Ice) Current': 'Energy Current',
  };
  const rows = execAll(db, "SELECT id, name, source, data FROM entry WHERE type = 'mantle'");
  const bad = [], retried = [];
  let cpsi = 0, ec4 = 0;
  for (const r of rows) {
    const d = lookupDetailRow(r);
    const ctx = { id: d.id, source: d.source, preferTypes: ['power'] };
    for (const p of (Array.isArray(d.powers) ? d.powers : [])) {
      if (r.source === 'Complete Psionic') cpsi++;
      if (r.source === EC4) ec4++;
      const exact = L.resolveSeeAlsoEntry(p.name, ctx);
      const hit = L.resolveMantlePower(p.name, ctx);
      if (exact) {
        if (!hit || hit.id !== exact.id) bad.push(`${r.name}: ${p.name} resolves differently through the retry`);
        continue;
      }
      if (r.source === 'Complete Psionic') bad.push(`${r.name} (Complete Psionic): ${p.name} needs the retry`);
      retried.push(p.name);
      const want = BASE[p.name];
      if (r.source !== EC4 || !want) bad.push(`${r.name} (${r.source}): ${p.name} went through the retry, unpinned`);
      else if (!hit || hit.type !== 'power' || hit.name !== want) {
        bad.push(`${p.name} opens ${hit ? `${hit.type} "${hit.name}"` : 'nothing'}, not power "${want}"`);
      }
    }
  }
  assertGE(cpsi, 229, "Complete Psionic's mantle powers checked");
  assertEq(ec4, 32, "EC4's elemental mantle powers checked");
  assertEq(retried.length, 13, 'mantle powers resolved through the retry');
  assertEq(JSON.stringify(retried.slice().sort()), JSON.stringify(Object.keys(BASE).sort()),
    'the retried names are the pinned thirteen');
  // A stripped name that matches nothing, or matches an entry that is not a power, opens nothing.
  const ctx = { id: null, source: EC4, preferTypes: ['power'] };
  const fire = L.resolveSeeAlsoEntry('Fire', ctx);
  assert(fire && fire.type !== 'power', '"Fire" resolves, and to something that is not a power');
  for (const n of ['Nonexistent (Fire) Power', 'Fire (Elemental)']) {
    const hit = L.resolveMantlePower(n, ctx);
    if (hit) bad.push(`${n} opens ${hit.type} "${hit.name}"`);
  }
  assert(!bad.length, `${bad.length} bad: ${bad.slice(0, 6).join('; ')}`);
});

// Six mantles carry deities Secrets of Sarlona grants, appended to Complete Psionic's list by the
// DB with one "deities: 'X' appended from <book> (...)" extraction_notes line each. Shown as a
// plain list, CPsi's entry would claim a grant its Table 1-4 never prints. Every such line must
// parse (so a change of wording cannot drop the marks silently), every grant must render with
// its book, full and nested, and no name CPsi itself prints may carry a mark.
test('lookup: a mantle\'s cross-book deities carry the book that grants them, and only those', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db, "SELECT id, name, source, data FROM entry WHERE type = 'mantle'");
  const bad = [];
  let grants = 0;
  for (const r of rows) {
    const d = lookupDetailRow(r);
    const who = `${r.name} (${r.source})`;
    const notes = (d.extraction_notes || []).filter(n => /^deities:/.test(n));
    const g = L.mantleDeityGrants(d);
    if (g.size !== notes.length) bad.push(`${who}: ${notes.length} "deities:" notes, ${g.size} parsed`);
    grants += g.size;
    const html = L.renderDetailHtml(d, 'mantle');
    const marked = [...html.matchAll(
      /data-see-also-name="([^"]*)"[^>]*>[^<]*<span class="lookup-see-also-caret">[^<]*<\/span>[^<]*<\/button> <span class="lookup-mantle-xbook"[^>]*>\(([^)]*)\)<\/span>/g)]
      .map(m => [m[1].toLowerCase(), m[2]]);
    const want = [...g.entries()].map(([n, from]) => [lookupEsc(n), lookupEsc(from)]);
    if (JSON.stringify(marked.sort()) !== JSON.stringify(want.sort())) {
      bad.push(`${who}: marked ${JSON.stringify(marked)}, granted ${JSON.stringify(want)}`);
    }
    const nested = L.renderMantleExtra(d, { nested: true });
    // a mantle that prints no deities (Mind's Eye's elemental four) carries none
    for (const n of (Array.isArray(d.deities) ? d.deities : [])) {
      const from = g.get(n.trim().toLowerCase());
      if (from && !nested.includes(`${lookupEsc(n)} <span class="lookup-mantle-xbook"`)) {
        bad.push(`${who}: nested view does not mark ${n}`);
      }
    }
    if ((nested.match(/lookup-mantle-xbook/g) || []).length !== g.size) bad.push(`${who}: nested mark count`);
  }
  assertGE(grants, 7, 'cross-book mantle grants (SoS: Path of Inspiration x3, Dreaming Dark x4)');
  assert(!bad.length, bad.slice(0, 6).join('; '));
});

// The mantle picker's info line cut the deities to six then "+N more" and the divine mind aura
// to 160 characters. The deities are the divine mind's access rule (CPsi L997-999), so every
// one shows, with cross-book grants marked as in the lookup; the aura shows whole. Runs the
// picker's own query (rebuildIndex) and its own renderInfo over every mantle it indexes.
test('mantle picker: the info line lists every deity, marks cross-book grants, keeps the whole aura', (db) => {
  const L = loadLookupReqRenderer(db);
  const dbStub = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => execOne(db, sql, params),
    ready: Promise.resolve(null),       // null: the module's init() (DOM wiring) never runs
  };
  const win = { DB: dbStub, Lookup: L };
  const src = fs.readFileSync(path.join(ROOT, 'mantle-picker.js'), 'utf8');
  new Function('window', 'document', 'DB', src)(win, {}, dbStub);
  const P = win.MantlePicker;
  assert(P && typeof P.renderInfo === 'function', 'window.MantlePicker.renderInfo is not exposed');
  const log = console.log; console.log = () => {};
  try { P.rebuildIndex(); } finally { console.log = log; }
  const idx = [...P.index().values()];
  const names = execOne(db, "SELECT COUNT(DISTINCT name COLLATE NOCASE) AS n FROM entry WHERE type = 'mantle'").n;
  assertEq(idx.length, names, 'mantles indexed by the picker');
  const bad = [];
  let grants = 0;
  for (const m of idx) {
    const html = P.renderInfo(m);
    if (/\+\d+ more/.test(html)) bad.push(`${m.name}: still truncates deities`);
    if (m.aura && !html.includes(`<b>Divine Mind aura:</b> ${lookupEsc(m.aura)}`)) bad.push(`${m.name}: aura cut`);
    const g = L.mantleDeityGrants(m);
    for (const n of m.deities || []) {
      const from = g.get(n.trim().toLowerCase());
      const want = lookupEsc(n) + (from ? ` <span style="opacity:.75">(${lookupEsc(from)})</span>` : '');
      if (!html.includes(want)) bad.push(`${m.name}: deity ${n}${from ? ' (unmarked)' : ''}`);
      if (from) grants++;
    }
  }
  assertGE(grants, 7, 'cross-book grants the picker marks');
  assert(!bad.length, `${bad.length} picker defects: ${bad.slice(0, 6).join('; ')}`);
});

// ---- Every shipped field is visible, or hidden for a stated reason (Ryan, 2026-11-15) ----
//
// A census on 2026-11-15 found 518 (type, field) pairs the DB ships that the lookup showed on
// under half the entries carrying them: deity favored weapon on 35 of 476, every touchstone's
// base ability, every utterance's Normal / Reverse effect. Nothing failed, because nothing asked.
// The lookup now renders every field no renderer reads (renderRemainingFields), and a field stays
// off the panel only by being named in HIDDEN_FIELDS / HIDDEN_FIELDS_BY_TYPE with its reason.
//
// What this checks that the catch-all alone cannot: a renderer that READS a field and then fails
// to show it (the skill renderer reduced six printed Untrained paragraphs to "yes"; the creature
// renderer looked for `space`/`reach` while 1,987 creatures ship `space_reach`). For every
// (type, field, value shape) in the DB, the first three entries are rendered exactly as the modal
// renders them (Lookup.fetchDetail, then renderDetailHtml), and the field's text must appear in
// the panel, word for word. Per shape, because a field can be fine as an object and invisible as
// a string (five PrCs' `spellcasting`).
//
// LOOKUP_PROBE_LIMITS are (type, field) pairs that ARE shown but which a text probe cannot see,
// each with how it is shown. A pair goes there only after checking the panel by hand.
const LOOKUP_PROBE_LIMITS = {
  // The first string leaf of a link is its `relation` tag ("ability", "family"), which is
  // structure, not text: the panel shows the linked rule's or feature's own words under
  // "Inherited rules" (renderInheritedRules). Checked by hand 2026-11-23 on npc #214
  // (Tasthania Silvershade, Druid 7: Animal Companion and Nature Sense, from Druid PHB),
  // and pinned by playfeel RQ36 / RQ43.
  'npc.rule_links': 'Inherited rules block (linked text, not the tags)',
  'creature.rule_links': 'Inherited rules block (linked text, not the tags)',
};

function lookupNorm(s) {
  return ' ' + String(s).replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
}
function lookupLeaf(v) {
  if (v == null || typeof v === 'boolean') return null;
  if (typeof v === 'string') return v.trim() && v.trim() !== '—' ? v : null;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) { for (const x of v) { const l = lookupLeaf(x); if (l) return l; } return null; }
  for (const k of Object.keys(v)) { const l = lookupLeaf(v[k]); if (l) return l; }
  return null;
}
function lookupShape(v) {
  return Array.isArray(v) ? 'array' : (v === null ? 'null' : typeof v);
}
// A panel without its catch-all block. The catch-all labels a field by its humanized name, which
// for many fields IS the curated label ("Favored weapon", "Normal"), so a curated-row test that
// looked at the whole panel would pass with the curated row deleted.
function lookupCurated(html) {
  return html.replace(/<div class="lookup-detail-extra lookup-detail-more">[\s\S]*?<\/div>/, '');
}

// The lookup as the page loads it, with rich-text.js: tables render through RichText, and the
// shared harness above leaves it out, so every table there renders as nothing.
function loadLookupWithRichText(db) {
  const dbStub = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => execOne(db, sql, params),
    ready: Promise.resolve(),
  };
  const RT = loadRichText();
  const win = { DB: dbStub, RichText: RT };
  const doc = {
    readyState: 'loading',
    addEventListener: () => {}, removeEventListener: () => {},
    querySelector: () => null, getElementById: () => null,
    createElement: () => ({ style: {}, classList: { add() {}, toggle() {} },
      setAttribute() {}, appendChild() {}, addEventListener() {} }),
    body: { appendChild: () => {} },
  };
  const src = fs.readFileSync(path.join(ROOT, 'lookup.js'), 'utf8');
  const log = console.log; console.log = () => {};
  try {
    return new Function('window', 'document', 'DB', 'RichText', src + '\n;return window.Lookup;')(win, doc, dbStub, RT);
  } finally { console.log = log; }
}

test('lookup: every field the DB ships is visible in its panel, or hidden for a stated reason', (db) => {
  const L = loadLookupWithRichText(db);
  assert(typeof L.fetchDetail === 'function' && typeof L.hiddenFieldReason === 'function',
    'Lookup.fetchDetail / hiddenFieldReason are not exposed');
  // (type, field, shape) -> the first three entry ids carrying it.
  const picks = new Map();
  const rows = execAll(db, 'SELECT id, type, data FROM entry ORDER BY id');
  for (const r of rows) {
    const d = JSON.parse(r.data);
    for (const [k, v] of Object.entries(d)) {
      if (!lookupLeaf(v)) continue;
      const key = `${r.type}\t${k}\t${lookupShape(v)}`;
      const got = picks.get(key) || [];
      if (got.length < 3) { got.push(r.id); picks.set(key, got); }
    }
  }
  assertGE(picks.size, 1200, '(type, field, shape) triples in the DB');
  const panels = new Map();
  const panel = (id, type) => {
    if (!panels.has(id)) panels.set(id, lookupNorm(L.renderDetailHtml(L.fetchDetail(id), type)));
    return panels.get(id);
  };
  const bad = [];
  let checked = 0;
  for (const [key, ids] of picks) {
    const [type, field] = key.split('\t');
    if (L.hiddenFieldReason(type, field)) continue;
    if (LOOKUP_PROBE_LIMITS[`${type}.${field}`]) continue;
    for (const id of ids) {
      const blob = JSON.parse(execOne(db, 'SELECT data FROM entry WHERE id = ?', [id]).data);
      const probe = lookupNorm(lookupLeaf(blob[field])).trim().split(' ').slice(0, 6).join(' ');
      checked++;
      if (probe && !panel(id, type).includes(' ' + probe + ' ')) {
        bad.push(`${key.replace(/\t/g, '.')} (#${id}: "${String(lookupLeaf(blob[field])).slice(0, 40)}")`);
        break;
      }
    }
  }
  assertGE(checked, 2500, 'field renders checked');
  assert(!bad.length, `${bad.length} shipped fields not visible and not hidden: ${bad.join('; ')}`);
  // And the other direction: a field hidden because it is NOT the book's words must not leak
  // into the panel by any route (DB rule 2026-10-21: extraction_notes is commentary).
  const leaks = [];
  for (const [key, ids] of picks) {
    const [type, field] = key.split('\t');
    if (field !== 'extraction_notes') continue;
    for (const id of ids) {
      const blob = JSON.parse(execOne(db, 'SELECT data FROM entry WHERE id = ?', [id]).data);
      const probe = lookupNorm(lookupLeaf(blob[field])).trim().split(' ').slice(0, 8).join(' ');
      // A note that opens by quoting the book (Epic Balance's starts with the printed
      // footnote its description also carries) is matched by the book text, not leaked.
      const { extraction_notes: _x, ...rest } = blob;
      if (lookupNorm(JSON.stringify(rest)).includes(' ' + probe + ' ')) continue;
      if (probe.split(' ').length >= 5 && panel(id, type).includes(' ' + probe + ' ')) {
        leaks.push(`${type} #${id}`);
      }
    }
  }
  assert(!leaks.length, `extractor commentary shown in ${leaks.length} panels: ${leaks.slice(0, 5).join('; ')}`);
});

// A region's `source_marks` {name: book} marks the NAME the book prints its superscript on,
// which can sit inside a longer list item (DB 2026-12-03). Until then the panel matched
// whole items only, so Champions of Valor's "potion of easy trail[Mag]" and Player's Guide
// to Faerun's "Aquatic longbow*" showed no code at all. Both books pinned, plus the
// whole-words rule ("Theocrat" must not mark "Theocrats").
test('lookup: a region source mark renders beside the name it marks, in whole words', (db) => {
  const L = loadLookupWithRichText(db);
  const panelOf = (name, source) => {
    const r = execOne(db, "SELECT id FROM entry WHERE type = 'region' AND name = ? AND source = ?",
      [name, source]);
    assert(r, `no region ${name} (${source})`);
    return { det: L.fetchDetail(r.id), html: L.renderDetailHtml(L.fetchDetail(r.id), 'region') };
  };
  const cov = panelOf('Child of the Unicorn', 'Champions of Valor').html;
  assert(cov.includes('potion of easy trail (Magic of Faerûn)'),
    'CoV mark not placed after the marked name inside its bonus-equipment option');
  const pgtf = panelOf('The Inner Sea (Elf Region)', "Player's Guide to Faerun").html;
  assert(pgtf.includes('Aquatic longbow (Races of Faerûn)'),
    'PGtF mark not placed after the marked name inside its bonus-equipment option');
  assert(pgtf.includes('Landwalker (Races of Faerûn)'), 'PGtF whole-item mark no longer renders');
  const { det } = panelOf('Mulhorandi Royal', 'Champions of Valor');
  const html = L.renderDetailHtml(Object.assign({}, det, { regional_feats: ['Theocrats', 'Theocrat'] }),
    'region');
  assert(html.includes('Theocrat (ROF)'), 'whole-item mark missing');
  assert(!html.includes('Theocrats (ROF)') && !html.includes('Theocrat (ROF)s'),
    'a mark landed inside a longer word');
});

// Flag fmtd2l8qd-46ky: a template's `bonuses` reached the panel through the raw catch-all
// ("amount 8, bonus category racial, bonus type skill, target Hide, ..."), and a race's line
// printed the target KIND where the bonus TYPE belongs ("+2 skill to Listen"). One wording
// for both, checked over every race and template row the DB ships.
test('lookup: formatBonuses words bonus rows the way the books do (fmtd2l8qd-46ky)', (db) => {
  const L = loadLookupWithRichText(db);
  assert(typeof L.formatBonuses === 'function', 'Lookup.formatBonuses is not exposed');
  const ss = JSON.parse(execOne(db, "SELECT json_extract(data,'$.bonuses') AS b FROM entry "
    + "WHERE type='template' AND name='Spectral Savant'").b);
  assertEq(L.formatBonuses(ss).join('; '),
    '+8 racial bonus on Hide, Listen, Move Silently, Search, Sense Motive, and Spot checks');
  const bad = [];
  let n = 0;
  for (const r of execAll(db, "SELECT type, name, json_extract(data,'$.bonuses') AS b FROM entry "
      + "WHERE type IN ('race','template') AND json_extract(data,'$.bonuses') IS NOT NULL")) {
    for (const line of L.formatBonuses(JSON.parse(r.b))) {
      n++;
      if (/undefined|null|\[object|checks checks|saves saves|  /.test(line)) bad.push(`${r.name}: ${line}`);
    }
  }
  assertGE(n, 500, 'bonus lines worded');
  assert(!bad.length, `${bad.length} badly worded: ${bad.slice(0, 5).join(' | ')}`);
  // The panel uses it: no raw dump on the template.
  const id = execOne(db, "SELECT id FROM entry WHERE type='template' AND name='Spectral Savant'").id;
  const html = L.renderDetailHtml(L.fetchDetail(id), 'template');
  assert(!/bonus category|amount 8/.test(html), 'the template panel still dumps the raw rows');
});

// Flag fmtlyr5st-kimw's panel printed Temporal Stasis's material component twice: once in the
// prose, once as the field. A text field the description already prints WHOLE is skipped; one
// that differs by a word is not (the near-miss control).
test('lookup: a field the description prints whole is not printed again', (db) => {
  const L = loadLookupWithRichText(db);
  const id = execOne(db, "SELECT id FROM entry WHERE type='spell' AND name='Temporal Stasis'").id;
  const html = L.renderDetailHtml(L.fetchDetail(id), 'spell');
  assertEq(html.split('sapphire dust').length - 1, 1, 'material component printed once');
  const d = L.fetchDetail(id);
  const near = Object.assign({}, d, { material_component: d.material_component.replace('5,000', '6,000') });
  assertEq(L.renderDetailHtml(near, 'spell').split('sapphire dust').length - 1, 2,
    'a field that differs from the prose is still shown');
  // And the chip helper uses the same rule.
  assert(typeof L.renderUnshownFields === 'function', 'Lookup.renderUnshownFields is not exposed');
  const blob = JSON.parse(execOne(db, "SELECT data FROM entry WHERE type='power' "
    + "AND name='Psychic Reformation'").data);
  assert(/XP cost/.test(L.renderUnshownFields(blob, 'power', ['description'])),
    'the XP cost a chip leaves out reaches it through renderUnshownFields');
});

// fetchDetail laid the index columns OVER the blob until 2026-11-15, so a NULL column blanked the
// blob's value (all 78 mystery schools, 747 npc alignments, 175 poison prices) and the entry type
// replaced a printed one (208 maneuvers' "Stance" read "maneuver"). Over EVERY entry: no non-empty
// blob value is blanked or replaced, `type` is the blob's own, and `entry_type` is the entry's.
test('lookup: fetchDetail never blanks or replaces a value the entry carries', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db, 'SELECT id, type, data FROM entry');
  assertGE(rows.length, 27000, 'entries');
  const bad = [];
  for (const r of rows) {
    const blob = JSON.parse(r.data);
    const d = L.fetchDetail(r.id);
    if (d.entry_type !== r.type) bad.push(`#${r.id} entry_type ${d.entry_type}`);
    for (const [k, v] of Object.entries(blob)) {
      if (v == null || v === '') continue;
      if (JSON.stringify(d[k]) !== JSON.stringify(v)) { bad.push(`#${r.id} ${r.type}.${k}`); break; }
    }
    if (bad.length > 5) break;
  }
  assert(!bad.length, `fetchDetail changed shipped values: ${bad.join('; ')}`);
});

// Curated rows print the BOOK's labels and order, checked against each book (2026-11-15).
// Every entry of each type that carries the field.
test('lookup: utterances, touchstones and magical locations show their printed sections', (db) => {
  const L = loadLookupReqRenderer(db);
  const bad = [];
  const each = (type, fn) => {
    const rows = execAll(db, 'SELECT id, name, source FROM entry WHERE type = ?', [type]);
    assertGE(rows.length, 1, `no ${type} entries`);
    for (const r of rows) {
      const d = L.fetchDetail(r.id);
      fn(d, lookupCurated(L.renderDetailHtml(d, type)), `${r.name} (${r.source})`);
    }
    return rows.length;
  };
  const has = (html, label, v) => v == null || v === '' ||
    html.includes(`<b>${label}:</b> ${lookupEsc(String(v).trim()).slice(0, 40)}`);
  // Tome of Magic: "Normal:" / "Reverse:" are the utterance's rules.
  each('utterance', (d, html, who) => {
    if (!has(html, 'Normal', d.normal)) bad.push(`${who}: Normal`);
    if (!has(html, 'Reverse', d.reverse)) bad.push(`${who}: Reverse`);
  });
  // Planar Handbook / More Planar Touchstones print "Initial Encounters", Sandstorm the singular.
  each('touchstone_site', (d, html, who) => {
    const init = String(d.source).startsWith('Sandstorm') ? 'Initial Encounter' : 'Initial Encounters';
    for (const [label, v] of [['Location', d.location], [init, d.initial_encounter],
      ['Subsequent Encounters', d.subsequent_encounters], ['Base Ability', d.base_ability],
      ['Recharge Condition', d.recharge_condition], ['Higher-Order Ability', d.higher_order_ability],
      ['Higher-Order Uses', d.higher_order_uses], ['EL', d.encounter_level]]) {
      if (!has(html, label, v)) bad.push(`${who}: ${label}`);
    }
  });
  // Complete Champion prints "Site Activation"; the other four books "Location Activation".
  each('magical_location', (d, html, who) => {
    const act = d.source === 'Complete Champion' ? 'Site Activation' : 'Location Activation';
    for (const [label, v] of [['Description', d.location_description], ['Prerequisite', d.prerequisites],
      [act, d.activation], ['Recharge', d.recharge_condition], ['Duration', d.duration],
      ['Aura', d.aura], ['Ability Value', d.ability_value]]) {
      if (!has(html, label, v)) bad.push(`${who}: ${label}`);
    }
    for (const l of Array.isArray(d.lore) ? d.lore : []) {
      if (l && typeof l === 'object' && !html.includes(`<b>DC ${l.dc}:</b>`)) bad.push(`${who}: lore DC ${l.dc}`);
    }
  });
  assert(!bad.length, `${bad.length} missing printed rows: ${bad.slice(0, 8).join('; ')}`);
});

test('lookup: deities, vestiges, maneuvers and powers show their printed stat-block lines', (db) => {
  const L = loadLookupReqRenderer(db);
  const bad = [];
  const each = (type, fn) => {
    for (const r of execAll(db, 'SELECT id, name, source FROM entry WHERE type = ?', [type])) {
      const d = L.fetchDetail(r.id);
      fn(d, lookupCurated(L.renderDetailHtml(d, type)), `${r.name} (${r.source})`);
    }
  };
  const text = v => Array.isArray(v) ? v.join(', ') : String(v);
  const has = (html, label, v) => v == null || v === '' ||
    html.includes(`<b>${label}:</b> ${lookupEsc(text(v).trim()).slice(0, 40)}`);
  let weapons = 0;
  each('deity', (d, html, who) => {
    for (const [label, v] of [['Favored weapon', d.favored_weapon], ['Portfolio', d.portfolio],
      ['Worshipers', d.worshipers], ['Home plane', d.home_plane], ['Cleric alignments', d.cleric_alignments],
      ['Rank', d.rank], ['Pantheon', d.pantheon], ['Cleric Training', d.cleric_training],
      ['Quests', d.quests], ['Prayers', d.prayers], ['Temples', d.temples], ['Rites', d.rites],
      ['Relics', d.relics], ['Herald and Allies', d.herald_and_allies]]) {
      if (!has(html, label, v)) bad.push(`${who}: ${label}`);
    }
    if (d.favored_weapon) weapons++;
  });
  assertGE(weapons, 470, 'deities with a favored weapon checked');
  // Tome of Magic's vestige order; four store the summary table's "Yes" and the text apart.
  each('vestige', (d, html, who) => {
    const req = d.special_requirement_text || d.special_requirement;
    if (!has(html, 'Legend', String(d.legend || '').replace(/^Legend:\s*/i, ''))) bad.push(`${who}: Legend`);
    if (!has(html, 'Manifestation', String(d.manifestation || '').replace(/^Manifestation:\s*/i, ''))) bad.push(`${who}: Manifestation`);
    if (req && !/^yes$/i.test(String(req).trim()) &&
        !has(html, 'Special Requirement', String(req).replace(/^Special Requirement:\s*/i, ''))) bad.push(`${who}: Special Requirement`);
    if (/<b>Special Requirement:<\/b> Yes\b/.test(html)) bad.push(`${who}: shows the table's "Yes"`);
  });
  // ToB: "Level: Warblade 3" and "Prerequisite: One Iron Heart maneuver".
  each('maneuver', (d, html, who) => {
    const lvl = (d.classes || []).map(c => `${c} ${d.level}`).join(', ') || String(d.level);
    if (!html.includes(`<b>Level:</b> ${lookupEsc(lvl)}`)) bad.push(`${who}: Level ${lvl}`);
    if (!has(html, 'Prereq', d.prerequisites)) bad.push(`${who}: Prereq`);
    if (d.type && !html.includes(`<b>Type:</b> ${lookupEsc(d.type)}`)) bad.push(`${who}: printed Type ${d.type}`);
  });
  // XPH: "Display: Material and visual"; "Discipline: Metacreativity (Creation) [Fire]".
  each('power', (d, html, who) => {
    if (!has(html, 'Display', d.display)) bad.push(`${who}: Display`);
    const desc = d.descriptor || (Array.isArray(d.descriptors) ? d.descriptors.join(', ') : '');
    if (d.discipline && desc && !html.includes(`[${lookupEsc(desc)}]`)) bad.push(`${who}: descriptor`);
  });
  assert(!bad.length, `${bad.length} missing printed lines: ${bad.slice(0, 8).join('; ')}`);
});

// Shapes a renderer read and threw away, each found by the visibility guard (2026-11-15).
test('lookup: renderers show the shapes they used to drop', (db) => {
  const L = loadLookupReqRenderer(db);
  const bad = [];
  const rows = (type, field) => execAll(db,
    "SELECT id, name FROM entry WHERE type = ? AND json_extract(data, '$.' || ?) IS NOT NULL", [type, field]);
  const panel = (id, type) => lookupCurated(L.renderDetailHtml(L.fetchDetail(id), type));
  // 328 spells hold their descriptors as a list; the School line read only the string form.
  let n = 0;
  for (const r of rows('spell', 'descriptors')) {
    const d = L.fetchDetail(r.id);
    if (!Array.isArray(d.descriptors) || !d.descriptors.length || !d.school) continue;
    n++;
    if (!panel(r.id, 'spell').includes(`[${lookupEsc(d.descriptors.join(', '))}]`)) bad.push(`${r.name}: descriptors`);
  }
  assertGE(n, 300, 'spells with listed descriptors');
  // Creatures ship "Base Attack/Grapple" and "Space/Reach" as printed; the renderer read split fields.
  for (const [field, label] of [['base_attack_grapple', 'Base Attack/Grapple'], ['space_reach', 'Space/Reach']]) {
    let c = 0;
    for (const r of rows('creature', field)) {
      const d = L.fetchDetail(r.id);
      if (d.base_attack || d.grapple || d.space || d.reach) continue;
      c++;
      if (!panel(r.id, 'creature').includes(`<b>${label}:</b> ${lookupEsc(String(d[field]))}`)) bad.push(`${r.name}: ${label}`);
    }
    assertGE(c, 1500, `creatures showing ${label}`);
  }
  // Six skills print an Untrained paragraph; it was reduced to "yes".
  for (const r of rows('skill', 'untrained')) {
    const d = L.fetchDetail(r.id);
    if (typeof d.untrained === 'string' && d.untrained.trim().split(/\s+/).length > 3 &&
        !panel(r.id, 'skill').includes(lookupEsc(d.untrained.trim()))) bad.push(`${r.name}: Untrained text`);
  }
  // A {name, cost, description} variant lost its cost in the shared formatter. Only the catch-all
  // renders gear variants, so this one reads the whole panel.
  for (const r of rows('gear', 'variants')) {
    const d = L.fetchDetail(r.id);
    const full = L.renderDetailHtml(d, 'gear');
    for (const v of d.variants || []) {
      if (v && v.cost && !full.includes(lookupEsc(v.cost))) bad.push(`${r.name}: variant cost ${v.cost}`);
    }
  }
  assert(!bad.length, `${bad.length} dropped: ${bad.slice(0, 8).join('; ')}`);
});

// The other half of the hide lists: a reason that names a field the DB no longer ships for that
// type is rot (the hide list would then hide nothing, and read as if it decided something).
test('lookup: every hidden-field entry names a field the DB still ships, with a reason', (db) => {
  const L = loadLookupReqRenderer(db);
  const lists = L.hiddenFieldLists();
  const bad = [];
  for (const [type, fields] of Object.entries(lists.byType)) {
    for (const f of fields) {
      const n = execOne(db, "SELECT COUNT(*) AS n FROM entry WHERE type = ? AND json_extract(data, '$.' || ?) IS NOT NULL",
        [type, f]).n;
      if (!n) bad.push(`${type}.${f}: no ${type} carries it`);
      if (!L.hiddenFieldReason(type, f)) bad.push(`${type}.${f}: no reason`);
    }
  }
  for (const f of lists.all) {
    if (!L.hiddenFieldReason('spell', f)) bad.push(`${f}: no reason`);
  }
  assert(!bad.length, bad.join('; '));
});

// Character regions are STRUCTURED in the DB (2026-11-14, Ryan; Player's Guide to Faerun
// + Unapproachable East). Before renderRegionExtra, `region` had no renderer and showed
// only its paragraph: PGtF's 135 rows were invisible, and UE's seven LOST the lines they
// had shown while folded into description. Checked over every character region.
test('lookup: every character region renders its languages and regional feats', (db) => {
  const L = loadLookupReqRenderer(db);
  assert(typeof L.renderRegionExtra === 'function', 'Lookup.renderRegionExtra is not exposed');
  const rows = execAll(db,
    "SELECT id, name, source, data FROM entry WHERE type = 'region' " +
    "AND json_extract(data, '$.region_type') = 'character region' " +
    "AND json_extract(data, '$.languages') IS NOT NULL");
  assert(rows.length >= 140, `only ${rows.length} character regions with a row`);
  const bad = [];
  for (const r of rows) {
    const html = L.renderRegionExtra(JSON.parse(r.data));
    if (!/<b>Languages:<\/b>/.test(html) || !/<b>Regional feats:<\/b>/.test(html)
        || !/<b>Bonus equipment:<\/b> \(A\)/.test(html))
      bad.push(`${r.name} (${r.source})`);
  }
  assert(!bad.length, `character regions missing rendered rows: ${bad.slice(0, 5).join('; ')}`);
});

// A deity's own-name see_also is its game-statistics npc (Faiths and Pantheons,
// Ryan 2026-11-10: "npc, with a reference in the deity entry pointing at it").
// Before 2026-11-12 deity had no type-specific renderer, so ~240 deity see_also
// links across seven books never showed, and resolving the own-name link by name
// alone returned the deity being read. Checked over EVERY such deity, not a sample.
test('lookup: a deity\'s own-name see_also opens its stat-block npc, never itself', (db) => {
  const L = loadLookupReqRenderer(db);
  assert(typeof L.renderDeityExtra === 'function', 'Lookup.renderDeityExtra is not exposed');
  const rows = execAll(db,
    "SELECT id, name, source, data FROM entry WHERE type = 'deity' " +
    "AND json_extract(data, '$.see_also') IS NOT NULL");
  let own = 0;
  const bad = [];
  for (const r of rows) {
    const d = Object.assign(JSON.parse(r.data), { id: r.id, name: r.name, source: r.source });
    const links = (d.see_also || []).filter(n => typeof n === 'string');
    if (!links.some(n => n.trim().toLowerCase() === r.name.toLowerCase())) continue;
    own++;
    const html = L.renderDeityExtra(d);
    const m = html.match(/<b>Statistics:<\/b>\s*<button[^>]*data-see-also-id="(\d+)"/);
    if (!m) { bad.push(`${r.name} (${r.source}): no Statistics pill`); continue; }
    const t = execOne(db, 'SELECT id, type, source FROM entry WHERE id = ?', [Number(m[1])]);
    if (!t || t.type !== 'npc' || t.source !== r.source || t.id === r.id) {
      bad.push(`${r.name} (${r.source}): Statistics opens ${t ? t.type + ' / ' + t.source : 'nothing'}`);
    }
  }
  assertGE(own, 30, 'deities whose see_also names themselves (F&P prints 30 stat blocks)');
  assert(!bad.length, bad.slice(0, 5).join('; '));
});

test('lookup: a deity\'s link to ANOTHER god opens that god\'s deity entry', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db,
    "SELECT id, name, source, data FROM entry WHERE type = 'deity' " +
    "AND source = 'Faiths and Pantheons' AND json_extract(data, '$.see_also') IS NOT NULL");
  let checked = 0;
  for (const r of rows) {
    for (const n of JSON.parse(r.data).see_also || []) {
      if (typeof n !== 'string' || n.trim().toLowerCase() === r.name.toLowerCase()) continue;
      const kinds = execAll(db, 'SELECT DISTINCT type FROM entry WHERE LOWER(name) = LOWER(?)', [n])
        .map(x => x.type);
      if (!(kinds.includes('deity') && kinds.includes('npc'))) continue;
      const hit = L.resolveSeeAlsoEntry(n, { id: r.id, source: r.source, preferTypes: ['deity', 'npc'] });
      assert(hit && hit.type === 'deity', `${r.name} -> ${n} resolved to ${hit ? hit.type : 'nothing'}`);
      checked++;
    }
  }
  assertGE(checked, 10, 'F&P god-to-god links that could resolve to either deity or npc');
});

// ---- see-also pills open what they mean (2026-11-13) ----------------------
// A pill used to be resolved by bare name when CLICKED, against one global type
// order, though the code that rendered it knew what it meant. Measured that
// day: three rules whose own-name link means the same-named feat opened
// themselves; ~5,700 see_also links on 25 types never rendered (only rule and
// deity had a renderer); "Two-Weapon Fighting" in 46 feat prerequisites
// resolved to the PHB rule and so rendered as plain text; and from 2026-11-12,
// `names.map(renderSeeAlsoPill)` stamped each row pill with its array INDEX as
// the entry id, so "Great Cleave" under Required by opened a 3.5 Accessory
// Update rule. Each test below checks a pill the way the click resolves it.

// The entry the lookup builds for a row (fetchDetail: data merged with the row).
function lookupEntry(db, where, params) {
  const r = execOne(db, 'SELECT * FROM entry WHERE ' + where, params);
  if (!r) return null;
  const d = Object.assign(JSON.parse(r.data || '{}'), r);
  delete d.data;
  return d;
}

// Every pill in `html` as {name, id, target}: a stamped pill opens its id, an
// unstamped one opens resolveSeeAlsoEntry(name) (renderNestedExpansion).
function pillTargets(db, L, html) {
  const un = s => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const out = [];
  for (const m of html.matchAll(/data-see-also-name="([^"]*)"(?: data-see-also-id="([^"]*)")?/g)) {
    const name = un(m[1]);
    let id = m[2] != null ? Number(m[2]) : null;
    if (id == null) { const hit = L.resolveSeeAlsoEntry(name); id = hit ? hit.id : null; }
    const target = id != null ? execOne(db, 'SELECT id, type, name, source FROM entry WHERE id = ?', [id]) : null;
    out.push({ name, id, target });
  }
  return out;
}

// pillTargets restricted to the See also / Statistics rows of a panel. A panel
// can hold the same name twice: Ring of the White Wyrm's prerequisites name
// solid fog too, and the first pill found was that prereq pill (a spell either
// way), so a see_also check passed the OLD code for the wrong reason.
function seeAlsoRowTargets(db, L, html) {
  const rows = [];
  const re = /<b>(?:See also|Statistics):<\/b>([\s\S]*?)<div class="lookup-see-also-expansions">/g;
  let m;
  while ((m = re.exec(html))) rows.push(m[1]);
  return pillTargets(db, L, rows.join(' '));
}

test('lookup: own-name see_also links open their corpus-decided targets', (db) => {
  const L = loadLookupReqRenderer(db);
  assert(typeof L.renderDetailHtml === 'function', 'Lookup.renderDetailHtml is not exposed');
  // Each target read off the corpus (_corpus_cache), not inferred from the DB:
  const CASES = [
    // BoVD L3457: "Most characters must take the Dark Speech feat"
    ['rule', 'Dark Speech', 'Book of Vile Darkness', 'feat', 'Book of Vile Darkness'],
    // PHB (oef) L19210: "the Mounted Combat feat, page 98"
    ['rule', 'Mounted Combat', "Player's Handbook (Premium Edition)", 'feat', "Player's Handbook (Premium Edition)"],
    // PHB (oef) L19610: "The Two-Weapon Fighting feat lessens the primary hand penalty"
    ['rule', 'Two-Weapon Fighting', "Player's Handbook (Premium Edition)", 'feat', "Player's Handbook (Premium Edition)"],
    // SoS L12128: "under the tutelage of Tashalatora masters" (the monastery, L3564)
    ['feat', 'Tashalatora', 'Secrets of Sarlona', 'region', 'Secrets of Sarlona'],
    // UE L7722: the Monsters chapter's War1 stat block, whose "Volodni
    // Characters" (L7827) restates the PC race of Chapter 1 (L1434, the race)
    // A creature since 2026-11-22: Ryan's "the 1st-level sample blocks are
    // creatures" (DB _npc_retype_overlay_data.TO_CREATURE).
    ['creature', 'Volodni', 'Unapproachable East', 'race', 'Unapproachable East'],
  ];
  // Every case is checked and reported, not just the first that fails.
  const bad = [];
  for (const [type, name, source, tType, tSource] of CASES) {
    const d = lookupEntry(db, 'type = ? AND name = ? AND source = ?', [type, name, source]);
    if (!d) { bad.push(`${type} ${name} (${source}) is missing from the DB`); continue; }
    const own = seeAlsoRowTargets(db, L, L.renderDetailHtml(d, type))
      .filter(p => p.name.toLowerCase() === name.toLowerCase());
    if (!own.length) { bad.push(`${type} ${name}: its own-name see_also link is not rendered`); continue; }
    for (const p of own) {
      const t = p.target;
      if (!(t && t.type === tType && t.source === tSource)) {
        bad.push(`${type} ${name}: "${p.name}" opens ${t ? `${t.type} / ${t.source}` : 'nothing'}, want ${tType} / ${tSource}`);
      }
    }
  }
  assert(!bad.length, bad.join('; '));
});

test('lookup: every see_also link is shown, and none opens its own entry', (db) => {
  const L = loadLookupReqRenderer(db);
  assert(typeof L.renderDetailHtml === 'function', 'Lookup.renderDetailHtml is not exposed');
  const rows = execAll(db, "SELECT id FROM entry WHERE json_type(data, '$.see_also') = 'array'");
  let links = 0;
  const bad = [];
  for (const { id } of rows) {
    const d = lookupEntry(db, 'id = ?', [id]);
    const pills = seeAlsoRowTargets(db, L, L.renderDetailHtml(d, d.type));
    const shown = new Set(pills.map(p => p.name.toLowerCase()));
    for (const n of d.see_also) {
      if (typeof n !== 'string' || !n.trim()) continue;
      links++;
      if (!shown.has(n.toLowerCase())) bad.push(`${d.type} ${d.name} (${d.source}): "${n}" not shown`);
    }
    for (const p of pills) {
      if (p.target && p.target.id === d.id) bad.push(`${d.type} ${d.name} (${d.source}): "${p.name}" opens itself`);
    }
  }
  assertGE(links, 15000, 'see_also links checked (15,891 on 2026-11-13)');
  assert(!bad.length, `${bad.length} bad: ${bad.slice(0, 5).join('; ')}`);
});

// A see_also name that matches entries of several TYPES opens what the linking
// page calls it. (2026-11-13: 792 such links; the type order alone overrode the
// page, e.g. an archdevil's "Feats: ... Dark Speech" opened the Dark Speech rule
// and Stronghold Builder's Guidebook's notes on spells captured spell links.)
// Each target read off the corpus; the last two are the cases the type order
// exists for, and must not move.
test('lookup: a type-ambiguous see_also link opens what its page calls it', (db) => {
  const L = loadLookupReqRenderer(db);
  const PHB = "Player's Handbook (Premium Edition)";
  const CASES = [
    // BoVD L19334: "Feats: Combat Reflexes, Craft Rod, Dark Speech, Expertise"
    ['creature', 'Asmodeus, Lord of the Ninth', 'Book of Vile Darkness', 'Dark Speech', 'feat', 'Book of Vile Darkness'],
    // BoVD L18258: "2nd—bull's strength, invisibility, sadism"
    ['npc', 'Erridon Alaka', 'Book of Vile Darkness', 'Sadism', 'spell', 'Book of Vile Darkness'],
    // FCII L16888: "Quicken Spell-Like Ability (hellfire)"; its feat line's
    // "Empower Spell-Like Ability (hellfire storm)" must not read as a feat cue
    ['creature', 'Aspect of Asmodeus', 'Fiendish Codex II', 'Hellfire', 'spell', 'Fiendish Codex II'],
    // BoVD L3926: "An unhallow spell spreads throughout the area"
    ['rule', 'Darkness Like the World Has Never Seen Before', 'Book of Vile Darkness', 'unhallow', 'spell', PHB],
    // BoVD L4323: "(see the fire trap spell in the Player's Handbook)"
    ['trap', 'Fire Trap on Potion Vial', 'Book of Vile Darkness', 'fire trap', 'spell', PHB],
    // Frostburn L13045: "Freezing fog (2/day): As solid fog, but"
    ['item', 'Ring of the White Wyrm', 'Frostburn', 'Solid Fog', 'spell', PHB],
    // Races of the Wild L736: "governs an elf's behavior"
    ['rule', 'Elf Psychology', 'Races of the Wild', 'Elf', 'race', PHB],
    // Complete Champion L3306: the "CHAOS DOMAIN" write-up links its domain
    ['organization', 'Chaos Domain', 'Complete Champion', 'Chaos', 'domain', null],
    // Heroes of Horror L1343: "a green hag (Monster Manual, page 143)"
    ['rule', "Sample Encounter: To Grandmother's House", 'Heroes of Horror', 'green hag', 'creature', 'Monster Manual'],
    // Masters of the Wild FAQ L10904: "the foe hunter prestige class's rancor"
    ['rule', 'Masters of the Wild FAQ: Foe Hunter Rancor with Ranged Attacks', 'Masters of the Wild FAQ',
     'Foe Hunter', 'prc', 'Masters of the Wild'],
    // Unmoved: "Pinned" from Grapple is the condition; PHB Concealment's
    // "characters with low-light vision" (L18749) is the ability, not a spell.
    ['rule', 'Grapple', PHB, 'Pinned', 'condition', PHB],
    ['rule', 'Concealment', PHB, 'Low-Light Vision', 'rule', "Dungeon Master's Guide"],
  ];
  const bad = [];
  for (const [type, name, source, link, tType, tSource] of CASES) {
    const d = lookupEntry(db, 'type = ? AND name = ? AND source = ?', [type, name, source]);
    if (!d) { bad.push(`${type} ${name} (${source}) is missing`); continue; }
    const p = seeAlsoRowTargets(db, L, L.renderDetailHtml(d, type))
      .find(x => x.name.toLowerCase() === link.toLowerCase());
    const t = p && p.target;
    if (!t || t.type !== tType || (tSource && t.source !== tSource)) {
      bad.push(`${name}: "${link}" opens ${t ? `${t.type} / ${t.source}` : 'nothing'}, want ${tType}${tSource ? ' / ' + tSource : ''}`);
    }
  }
  assert(!bad.length, bad.join('; '));
});

// The book-family rule groups a book with its web extras for see_also ties
// (the Masters of the Wild FAQ with Masters of the Wild). A bare prefix test
// would group the Monster Manual with Monster Manual III, so the rule strips
// named suffixes; this holds it to the book table: every grouped source that
// is not the base itself must be a web product.
test('lookup: bookFamily groups a book only with its own web products', (db) => {
  const L = loadLookupReqRenderer(db);
  assert(typeof L.bookFamily === 'function', 'Lookup.bookFamily is not exposed');
  const books = execAll(db, 'SELECT name, book_type FROM book');
  const kind = new Map(books.map(b => [b.name, b.book_type]));
  const groups = new Map();
  for (const { source } of execAll(db, 'SELECT DISTINCT source FROM entry')) {
    const base = L.bookFamily(source);
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(source);
  }
  const bad = [];
  let grouped = 0;
  for (const [base, members] of groups) {
    if (members.length < 2) continue;
    grouped++;
    for (const m of members) {
      if (m !== base && kind.get(m) !== 'web') bad.push(`${m} grouped under ${base} but is ${kind.get(m)}`);
    }
  }
  assert(L.bookFamily('Monster Manual III') !== L.bookFamily('Monster Manual'), 'Monster Manual III joined the Monster Manual');
  assertGE(grouped, 5, 'book families (5 on 2026-11-13: FC I, FC II, MotW, RotD, Savage Species)');
  assert(!bad.length, bad.join('; '));
});

// When several books print the same name as the same type and the link's own
// book does not decide, the pill opens the current printing: 3.5 before 3.0,
// then the newest publication date, the tiebreak every picker applies.
// (Ryan, 2026-11-14: "yeah, do it here".) Before, DB row order decided, and 18
// magic items' "eagle's splendor" prerequisite opened the 3.0 FRCS spell.
test('lookup: a link to a reprinted name opens its current printing (3.5, then newest)', (db) => {
  const L = loadLookupReqRenderer(db);
  const all = execAll(db, 'SELECT e.id, e.type, e.name, e.source, e.version, ' +
    'b.publication_date AS pub FROM entry e LEFT JOIN book b ON b.name = e.source');
  const byKey = new Map();
  for (const r of all) {
    const k = r.name.toLowerCase() + '|' + r.type;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(r);
  }
  const current = rows => rows.slice().sort((a, b) =>
    ((a.version === '3.5' ? 0 : 1) - (b.version === '3.5' ? 0 : 1))
    || (String(b.pub || '') > String(a.pub || '') ? 1 : String(b.pub || '') < String(a.pub || '') ? -1 : 0))[0];
  const multi = new Set([...byKey].filter(([, v]) => v.length > 1).map(([k]) => k.split('|')[0]));
  let checked = 0;
  const bad = [];
  for (const { id } of execAll(db, "SELECT id FROM entry WHERE json_type(data, '$.see_also') = 'array'")) {
    const d = lookupEntry(db, 'id = ?', [id]);
    if (!d.see_also.some(n => typeof n === 'string' && multi.has(n.toLowerCase()))) continue;
    const fam = L.bookFamily(d.source);
    for (const p of seeAlsoRowTargets(db, L, L.renderDetailHtml(d, d.type))) {
      if (!p.target) continue;
      const peers = (byKey.get(p.name.toLowerCase() + '|' + p.target.type) || []).filter(r => r.id !== d.id);
      // Two or more printings of the type it opened, none in the linking book's
      // family (where the book decides, not recency).
      if (peers.length < 2 || peers.some(r => L.bookFamily(r.source) === fam)) continue;
      checked++;
      const w = current(peers);
      if (w.id !== p.target.id) {
        bad.push(`${d.name} (${d.source}): "${p.name}" opens ${p.target.type} / ${p.target.source}, current printing is ${w.source}`);
      }
    }
  }
  assertGE(checked, 40, 'see_also links to a reprinted name (73 on 2026-11-14)');
  // A prerequisite pill and a picker's sibling row take the same rule.
  const cloak = lookupEntry(db, "type = 'item' AND name = 'Cloak of Charisma' AND source = ?", ["Dungeon Master's Guide"]);
  const pre = pillTargets(db, L, L.renderPrereqWithPills(cloak.prerequisites,
    { allowedTypes: ['feat', 'spell'], selfId: cloak.id, source: cloak.source }))
    .find(p => p.name.toLowerCase() === "eagle's splendor");
  if (!pre || !pre.target || pre.target.source !== "Player's Handbook (Premium Edition)") {
    bad.push(`Cloak of Charisma: "eagle's splendor" opens ${pre && pre.target ? pre.target.source : 'nothing'}, want the PHB 3.5 spell`);
  }
  const sib = pillTargets(db, L, L.renderSiblingsRow('x', 'power', 'discipline', 'Psychometabolism', '', 500))
    .find(p => p.name === 'Earth Walk');
  if (!sib || !sib.target || sib.target.source !== 'Secrets of Sarlona') {
    bad.push(`Psychometabolism siblings: "Earth Walk" opens ${sib && sib.target ? sib.target.source : 'nothing'}, want Secrets of Sarlona (2007) over Complete Psionic (2006)`);
  }
  assert(!bad.length, `${bad.length} bad: ${bad.slice(0, 5).join('; ')}`);
});

test('lookup: see-also row pills open the entry they name (sibling rows, Required by)', (db) => {
  const L = loadLookupReqRenderer(db);
  const bad = [];
  let pills = 0;
  // The maneuver / power / mystery / invocation pickers' "Other X" rows.
  for (const [type, field] of [['maneuver', 'discipline'], ['power', 'discipline'],
                               ['mystery', 'path'], ['invocation', 'grade']]) {
    const groups = execAll(db,
      `SELECT DISTINCT json_extract(data, '$.${field}') AS v FROM entry WHERE type = ?`, [type]);
    for (const g of groups) {
      if (g.v == null) continue;
      for (const p of pillTargets(db, L, L.renderSiblingsRow('x', type, field, g.v, '', 500))) {
        pills++;
        const t = p.target;
        if (!t || t.type !== type || t.name.toLowerCase() !== p.name.toLowerCase()) {
          bad.push(`${type} ${g.v}: "${p.name}" opens ${t ? `${t.type} "${t.name}"` : 'nothing'}`);
        }
      }
    }
  }
  assertGE(pills, 800, 'sibling-row pills checked (876 on 2026-11-13)');
  // The call shape that shipped the bug: as a map callback, the pill must not
  // take the array index for an entry id (a direct call still stamps one).
  assert(!/data-see-also-id/.test(['Cleave', 'Great Cleave'].map(L.renderSeeAlsoPill).join(' ')),
    'names.map(renderSeeAlsoPill) stamped the array index as an entry id');
  assert(/data-see-also-id="42"/.test(L.renderSeeAlsoPill('Cleave', 42)),
    'renderSeeAlsoPill(name, id) no longer stamps the id');
  // The feat picker's Required by row; Trample is also a Monster Manual rule.
  const deps = L.findFeatsRequiring('Mounted Combat');
  assert(deps.includes('Trample'), 'Mounted Combat is required by Trample');
  const html = L.renderSeeAlsoRow('Required by', deps,
    { source: "Player's Handbook (Premium Edition)", preferTypes: ['feat'] });
  for (const p of pillTargets(db, L, html)) {
    pills++;
    const t = p.target;
    if (!t || t.type !== 'feat' || t.name.toLowerCase() !== p.name.toLowerCase()) {
      bad.push(`Required by: "${p.name}" opens ${t ? `${t.type} "${t.name}"` : 'nothing'}`);
    }
  }
  assert(!bad.length, `${bad.length} bad: ${bad.slice(0, 5).join('; ')}`);
});

test('lookup: a prereq naming a feat or spell is a pill to it, even when a rule shares the name', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db,
    "SELECT id, type, name, source, json_extract(data, '$.prerequisites') AS p FROM entry " +
    "WHERE type IN ('feat', 'item', 'armor', 'gear') AND json_type(data, '$.prerequisites') = 'text'");
  // Keyed by a lower-cased NAME, so the map has no prototype: on a plain {} the PrC
  // "Constructor" (Mind's Eye) reads Object.prototype.constructor and .add throws.
  const typesOf = execAll(db, 'SELECT LOWER(name) AS k, type FROM entry').reduce((m, r) => {
    (m[r.k] = m[r.k] || new Set()).add(r.type); return m;
  }, Object.create(null));
  let checked = 0;
  const bad = [];
  for (const r of rows) {
    const allowed = r.type === 'feat' ? ['feat'] : ['feat', 'spell'];
    const pills = pillTargets(db, L, L.renderPrereqWithPills(r.p,
      { allowedTypes: allowed, selfId: r.id, source: r.source }));
    const byName = new Map(pills.map(p => [p.name.toLowerCase(), p]));
    for (const c of r.p.split(/,\s*/).map(c => c.replace(/[.;]+\s*$/, '').trim()).filter(Boolean)) {
      const kinds = typesOf[c.toLowerCase()];
      if (!kinds || !allowed.some(t => kinds.has(t))) continue;
      checked++;
      const p = byName.get(c.toLowerCase());
      if (!p) { bad.push(`${r.name} (${r.source}): "${c}" is plain text`); continue; }
      if (!p.target || !allowed.includes(p.target.type)) {
        bad.push(`${r.name} (${r.source}): "${c}" opens ${p.target ? p.target.type : 'nothing'}`);
      }
    }
  }
  assertGE(checked, 7500, 'prereq chunks that name a feat or spell (7,940 on 2026-11-13)');
  assert(!bad.length, `${bad.length} bad: ${bad.slice(0, 5).join('; ')}`);
});

// ---- tests: Psi-Like Abilities sub-tab (2026-11-19, report rmwle2121-4ij1) ----
// The DB gained `psi_likes` (the spell_likes row shape) on 8 races and the 16
// creatures/npcs whose stat blocks print a "Psi-Like Abilities" block. The tab
// is sla.js's own code as a second instance, not a copy.

// sla.js evaluated as shipped, against the real DB, with no DOM: the factory
// only touches the document when a row is wired.
function loadInnate(db) {
  const dbStub = {
    isLoaded: () => true,
    query: (sql, params) => execAll(db, sql, params),
    queryOne: (sql, params) => execOne(db, sql, params),
  };
  const src = fs.readFileSync(path.join(ROOT, 'sla.js'), 'utf8');
  const fn = new Function('DB', 'document', 'Spells', src + '\n;return _INNATE;');
  return fn(dbStub, { getElementById: () => null, querySelector: () => null }, undefined);
}

test('psilike: sla.js serves both tabs from one factory', () => {
  const src = readSource('sla.js');
  assert(/function makeInnateAbilityTab\(cfg\)/.test(src), 'sla.js defines the factory');
  assert(/const SLA = _INNATE\.SLA;/.test(src) && /const PsiLike = _INNATE\.PsiLike;/.test(src),
    'both globals come from the factory');
  assert(/type: "psilike"/.test(src), 'the psi instance is its own caster type');
  // Every DOM query is scoped to the instance's own panels — a global
  // `.sla-entry` query would let Rest / Race: reconciliation cross tabs.
  assert(!/querySelectorAll\(["']\[data-caster-type='sla'\]/.test(src),
    'no query is hard-wired to the SLA panel type');
  assert(/const SEL = `\[data-caster-type='\$\{cfg\.type\}'\]`;/.test(src),
    'queries are built from cfg.type');
});

test('psilike: spells.js wires the psilike type (build, collect, rest, recalc, name, power rules)', () => {
  const src = readSource('spells.js');
  assert(/type === "psilike"/.test(src), 'addCaster + collectData branch on "psilike"');
  assert(/PsiLike\.buildHTML/.test(src) && /PsiLike\.wire/.test(src), 'addCaster delegates to PsiLike');
  assert(/PsiLike\.collect/.test(src), 'collectData delegates to PsiLike.collect');
  assert(/psilike:\s*"Psi-Like Abilities"/.test(src), 'DEFAULT_NAMES includes psilike');
  assert(/PsiLike\.refreshDCs/.test(src), 'recalc refreshes psi-like levels + DCs');
  assert(/PsiLike\.resetUses/.test(src), 'Rest resets psi-like uses');
  assert(/^\s*renderPowerRules,\s*$/m.test(src), 'spells.js exports renderPowerRules for the ⓘ');
  assert(/btn-add-psilike/.test(readSource('app.js')), 'app.js wires btn-add-psilike');
  assert(/id="btn-add-psilike"/.test(readSource('index.html')), 'index.html has the button');
});

test('psilike: race-picker feeds the tab from psi_likes and stops the MotP borrow', () => {
  const src = readSource('race-picker.js');
  assert(/function buildRacePsiEntries/.test(src), 'race-picker builds psi rows');
  assert(/PsiLike\.syncSource\('Race: ' \+ race\.name, psiEntries\)/.test(src),
    'race-picker injects via PsiLike.syncSource under "Race: <name>"');
  assert((src.match(/PsiLike\.clearSourcePrefix\('Race:'\)/g) || []).length >= 2,
    'race change AND race teardown both clear the Race: psi rows');
  assert(/if \(!sl && !ownPsi\) sl = siblingSpellLikes\(raceName\)/.test(src),
    'a race with its own psi_likes does not borrow a sibling printing\'s SLAs');
  assert(/psi-\?like/.test(src), 'the psi trait leaves Special Abilities once its rows are injected');
});

test('psilike: DB — the 8 psionic races carry psi_likes; Githzerai as printed', (db) => {
  const want = {
    'Dromite': 1, 'Duergar': 2, 'Githyanki': 6, 'Githzerai': 5, 'Half-Giant': 1,
    'Maenad': 1, 'Thri-kreen': 4, 'Kalashtar': 1,
  };
  for (const [name, n] of Object.entries(want)) {
    const rows = execAll(db, "SELECT data FROM entry WHERE type='race' AND name=?", [name])
      .map((r) => JSON.parse(r.data).psi_likes).filter((p) => Array.isArray(p) && p.length);
    assertEq(rows.length, 1, `${name}: exactly one printing carries psi_likes`);
    assertEq(rows[0].length, n, `${name}: psi_likes rows`);
  }
  const gz = execAll(db, "SELECT data FROM entry WHERE type='race' AND name='Githzerai' "
    + "AND source='Expanded Psionics Handbook'").map((r) => JSON.parse(r.data))[0];
  assertEq(gz.psi_likes.map((r) => `${r.spell_name} ${r.frequency}`).join('; '),
    'inertial armor 3/day; psionic daze 3/day; catfall 3/day; concussion 3/day; plane shift 1/day');
});

test('psilike: the tab resolves the powers the DB names, as printed', (db) => {
  const I = loadInnate(db);
  // Qualifier inversion, exactly the printed forms the DB carries.
  assertEq(I.resolvePower('psionic daze').name, 'Daze, Psionic');
  assertEq(I.resolvePower('greater concealing amorpha').name, 'Concealing Amorpha, Greater');
  assertEq(I.resolvePower('psionic greater teleport').name, 'Teleport, Psionic Greater');
  assertEq(I.resolvePower('energy ray').level, 1, 'Energy Ray is a 1st-level psion power');
  assertEq(I.resolvePower('psionic dimension door').level, 4, 'Psion/Wilder list first');
  assert(I.resolvePower('concussion') === null, 'printed "concussion" is no DB power (XPH\'s is Concussion Blast)');
  // Manifester-level wording on racial rows.
  assertEq(I.evalLevelFormula('1/2 Hit Dice (minimum 1st)', 1), 1);
  assertEq(I.evalLevelFormula('1/2 Hit Dice (minimum 1st)', 7), 3);
  assertEq(I.evalLevelFormula('Hit Dice (minimum 3rd)', 1), 3);
  assertEq(I.evalLevelFormula('Hit Dice (minimum 3rd)', 5), 5);
  assertEq(I.evalLevelFormula(9, 4), 9);
  // Every DB psi_likes row: count what the tab cannot resolve to a power or
  // spell, and pin the list, so a new unresolvable name is seen, not shipped.
  const unresolved = new Set();
  let n = 0;
  for (const r of execAll(db, "SELECT data FROM entry WHERE json_extract(data, '$.psi_likes') IS NOT NULL")) {
    for (const row of JSON.parse(r.data).psi_likes || []) {
      n++;
      const nm = row.spell_name;
      if (I.resolvePower(nm)) continue;
      const spell = execAll(db, "SELECT 1 FROM entry WHERE type='spell' AND LOWER(name)=?",
        [String(nm).toLowerCase()]);
      if (!spell.length) unresolved.add(nm);
    }
  }
  assertGE(n, 110, 'psi_likes rows in the DB (118 on 2026-11-19: 21 racial + 97 split)');
  // Each is a name as PRINTED: "concussion" (XPH githzerai; the power is
  // Concussion Blast), "farhand" (SoS hashalaq), and two SoS forms with no
  // DB entry. The tab leaves their DC for the player.
  // Round 7 (DB 2026-12-04) adds 195 psi_likes rows; of their names only
  // "psychic thrust" (XPH neothelid, L26673, printed beside a separate "mind
  // thrust") names no power. "defensive precognition" resolves via the
  // qualifier inversion. Written to hold on the blob before and after that
  // deploy: the printed set, and nothing outside it.
  const PRINTED_ONLY = ['concussion', 'farhand', 'focused mind seed', 'psionic rage', 'psychic thrust'];
  const extra = [...unresolved].filter(x => !PRINTED_ONLY.includes(x));
  assertEq(extra.sort().join(', '), '', 'every unresolved psi-like name is a known printed-only name');
  for (const x of PRINTED_ONLY.slice(0, 4)) assert(unresolved.has(x), `${x} stays unresolved (printed form)`);
  assertEq(I.resolvePower('defensive precognition') && I.resolvePower('defensive precognition').name,
    'Precognition, Defensive', 'a printed "defensive X" resolves to "X, Defensive"');
});

test('lookup: psi_likes show as a Psi-likes row, never as a raw dump', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db, "SELECT name, type, data FROM entry "
    + "WHERE json_extract(data, '$.psi_likes') IS NOT NULL");
  assertGE(rows.length, 24, 'the 8 races + 16 split entries');
  const bad = [];
  for (const r of rows) {
    const html = L.renderDetailHtml(JSON.parse(r.data), r.type);
    if (/Psi likes/i.test(html)) bad.push(`${r.name}: raw psi_likes row`);
    else if (!/Psi-likes/.test(html)) bad.push(`${r.name}: no Psi-likes row`);
  }
  assert(!bad.length, `${bad.length} of ${rows.length}: ${bad.slice(0, 5).join('; ')}`);
  // A creature that printed BOTH blocks shows each under its own label.
  const sg = execAll(db, "SELECT data FROM entry WHERE type='creature' AND name='Sibyllic Guardian'")[0];
  const html = L.renderDetailHtml(JSON.parse(sg.data), 'creature');
  assert(/<b>SLAs:<\/b> aid/.test(html), 'Sibyllic Guardian: its four SLAs under SLAs');
  assert(/<b>Psi-likes:<\/b> brain lock/.test(html), 'Sibyllic Guardian: its psi-likes under Psi-likes');
  // A DC the DB holds as a bare number (SoS) still reads as a DC.
  const kq = execAll(db, "SELECT data FROM entry WHERE type='creature' AND name='Kalaraq Quori'")[0];
  const kh = L.renderDetailHtml(JSON.parse(kq.data), 'creature');
  assert(/ego whip \(at will, ML 18, DC 26, 4d4 Cha\)/.test(kh), 'Kalaraq: "DC 26", not a bare 26');
});

// ---- class-table column headers and list cells (2026-11-22) ----------------
// Found by a browser check after the Miniatures Handbook deploy: the `columns`
// headers fell back to the RAW key, so 11 rendered as snake_case ("cr" on every
// Planar Handbook monster class, "graft_reserve", "traps_known", ...), and a
// list-valued cell rendered as String(list), "2,-,-,-,-,-" on the ECS Artificer's
// Infusions/Day. Every suite was green. Homebrew is left out: its headers are
// whatever its author wrote, and no book prints them.
function classTableRows(db) {
  return execAll(db,
    "SELECT e.id, e.type, e.name, e.source FROM entry e LEFT JOIN book b ON b.name = e.source " +
    "WHERE e.type IN ('class', 'prc') AND json_type(e.data, '$.class_table') = 'array' " +
    "AND COALESCE(b.book_type, '') <> 'homebrew'");
}
function classTableHeaders(html) {
  // Only the extra-column headers carry the raw key as their title.
  const out = [];
  const re = /<th title="([^"]*)">([^<]*)<\/th>/g;
  let m;
  while ((m = re.exec(html))) out.push({ key: m[1], text: m[2] });
  return out;
}

test('lookup: class-table column headers are words, never raw keys', (db) => {
  const L = loadLookupReqRenderer(db);
  const bad = [];
  const keys = new Set();
  let headers = 0;
  for (const { id, type, name, source } of classTableRows(db)) {
    const html = L.renderDetailHtml(lookupEntry(db, 'id = ?', [id]), type);
    for (const { key, text } of classTableHeaders(html)) {
      headers++;
      keys.add(key);
      // A raw key is snake_case or all-lowercase ("cr", "title").
      if (/_/.test(text) || text === text.toLowerCase()) bad.push(`${name} (${source}): "${text}" for ${key}`);
    }
  }
  // Anchors, so a derivation that finds nothing fails instead of passing.
  assertGE(headers, 450, 'class-table column headers checked (531 over 690 tables on 2026-11-22)');
  for (const k of ['cr', 'graft_reserve', 'traps_known', 'max_spell_level'])
    assert(keys.has(k), `the derived header set lacks ${k}`);
  assert(!bad.length, `${bad.length} raw header(s): ${bad.slice(0, 6).join('; ')}`);
  // The printed header, read off each book, where a transform of the key cannot
  // produce it.
  const head = (n, src) => {
    const d = lookupEntry(db, "type IN ('class','prc') AND name = ? AND source = ?", [n, src]);
    return d ? classTableHeaders(L.renderDetailHtml(d, d.type)).map(h => h.text) : [];
  };
  assert(head('Avoral Guardinal', 'Planar Handbook').includes('CR'), 'Avoral Guardinal: the CR column is not "CR"');
  const fac = head('Factotum', 'Dungeonscape');
  assert(fac.includes('Inspiration Points') && fac.includes('Spell Level'),
    `Factotum: want "Inspiration Points" and "Spell Level" (Dungeonscape Table 1-1), got ${fac.join(' | ')}`);
  assert(head('Combat Trapsmith', 'Complete Scoundrel').includes('Combat Traps Known'),
    'Combat Trapsmith: want "Combat Traps Known" (Complete Scoundrel Table 2-5)');
});

test('lookup: a list-valued class-table cell renders as one row of values', (db) => {
  const L = loadLookupReqRenderer(db);
  const cells = (n, src) => {
    const d = lookupEntry(db, "type IN ('class','prc') AND name = ? AND source = ?", [n, src]);
    return d ? L.renderDetailHtml(d, d.type) : '';
  };
  // ECS Artificer L1: "Infusions per Day 1st-6th" 2 — — — — —. The class keeps
  // it on one line (styles.css), so a wrapped "—" can't read as its own value.
  assert(cells('Artificer', 'Eberron Campaign Setting')
           .includes('<td class="lookup-list-cell">2 / — / — / — / — / —</td>'),
    'Artificer L1 Infusions/Day is not "2 / — / — / — / — / —" in a lookup-list-cell');
  // MoF Table 3-1, Gnome Artificer L1: "Device Powers Known 0 1 2 3 4" 4 2 — — —.
  assert(cells('Gnome Artificer', 'Magic of Faerun')
           .includes('<td class="lookup-list-cell">4 / 2 / — / — / —</td>'),
    'Gnome Artificer L1 Device Powers Known is not "4 / 2 / — / — / —" in a lookup-list-cell');
  // Derived: no list cell anywhere renders as its comma join.
  const bad = [];
  let lists = 0;
  for (const { id, type, name, source } of classTableRows(db)) {
    const d = lookupEntry(db, 'id = ?', [id]);
    const html = L.renderDetailHtml(d, type);
    for (const r of d.class_table) {
      for (const v of Object.values((r && r.columns) || {})) {
        // A one-item list stringifies to a bare value ("4") that any cell may hold.
        if (!Array.isArray(v) || v.length < 2) continue;
        lists++;
        if (html.includes(`>${String(v)}</td>`)) bad.push(`${name} (${source}): ${String(v)}`);
      }
    }
  }
  assertGE(lists, 45, 'list-valued class-table cells checked (57 on 2026-11-22)');
  assert(!bad.length, `${bad.length} list cell(s) rendered as a comma join: ${bad.slice(0, 5).join('; ')}`);
});

// The gate: every column key a book ships has its printed header in
// lookup.js's CLASS_TABLE_COL_LABELS. The fallback (prettified key) is
// readable but is not the book's header ("Cr", not "CR"), so a NEW book's
// column fails here at deploy time instead of being found in the browser.
test('lookup: every class-table column key the DB ships has a label', (db) => {
  const L = loadLookupReqRenderer(db);
  assert(typeof L.classTableColLabels === 'function', 'Lookup.classTableColLabels is not exposed');
  const labels = L.classTableColLabels();
  const missing = new Map();
  for (const { id, type, name, source } of classTableRows(db)) {
    const html = L.renderDetailHtml(lookupEntry(db, 'id = ?', [id]), type);
    for (const { key } of classTableHeaders(html)) {
      if (!Object.prototype.hasOwnProperty.call(labels, key) && !missing.has(key))
        missing.set(key, `${name} (${source})`);
    }
  }
  assert(!missing.size, `${missing.size} column key(s) with no label, add the printed header: ` +
    [...missing].map(([k, w]) => `${k} (${w})`).join('; '));
});

// ---- "Same name in other books" (Ryan's ruling, 2026-11-22) ----------------
// The results list shows ONE row per (type, version, name) - creatures split
// when their CR/HD say they differ - so every other printing was unreachable,
// including ones that are a DIFFERENT entry under the same name (Stormwrack's
// Sink vs Spell Compendium's; MH's Righteous Fury vs SC's). Each detail panel
// now lists the rest, one pill per book, stamped with the exact entry id.
//
// The groups are derived HERE, not read from lookup.js, so a row built on the
// wrong key (e.g. without the creature split) is caught rather than agreed
// with. Every member of every group is rendered; each pill must OPEN that exact
// printing (pillTargets follows the id stamp, or resolves an unstamped pill by
// name as the click handler would).
function otherPrintingsRow(html) {
  const m = /<div class="lookup-detail-extra lookup-other-printings"><div class="lookup-rule-see-also"><b>([^<]*):<\/b>([\s\S]*?)<div class="lookup-see-also-expansions">/.exec(html);
  return m ? { label: m[1], html: m[2] } : null;
}

test('lookup: every collapsed printing is reachable from the ones shown', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db,
    "SELECT id, type, version, name, source, cr, " +
    "CASE WHEN type IN ('creature', 'npc') THEN json_extract(data, '$.hit_dice') END AS hd " +
    "FROM entry WHERE name IS NOT NULL");
  const base = r => r.type + '\u0000' + (r.version || '') + '\u0000' + r.name.toLowerCase();
  // Creatures: a name is split by identity only when two of its creatures differ.
  const variants = new Map();
  for (const r of rows) {
    if (r.type !== 'creature') continue;
    const v = L.creatureIdentity(r.cr, r.hd);
    if (!v) continue;
    if (!variants.has(base(r))) variants.set(base(r), new Set());
    variants.get(base(r)).add(v);
  }
  // Computed ONCE (2026-12-16): it was called inside this loop, once per rule row (10,929
  // identical full-table json_extract scans), which took 643 of the suite's 906 CPU-seconds
  // and grew quadratically with the DB. The DB does not change during a test, so the set is
  // the same on every iteration.
  const adv = adventureSourcesOf(db);
  const groups = new Map();
  for (const r of rows) {
    let k = base(r);
    const vs = variants.get(k);
    const v = r.type === 'creature' && vs && vs.size >= 2 ? L.creatureIdentity(r.cr, r.hd) : '';
    if (v) k += '\u0000' + v;
    // Templates never collapse across books (lookup.js dedupeKeyOf; Ryan, 2026-12-03): each
    // book's printing is its own results row, so it has no other printings to reach.
    if (r.type === 'template') k += '\u0000' + r.source;
    // Nor do an adventure's section rules (lookup.js dedupeKeyOf; Ryan, 2026-12-04).
    if (r.type === 'rule' && adv.has(r.source)) k += '\u0000' + r.source;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const multi = [...groups.values()].filter(g => g.length >= 2);
  const bad = [];
  let panels = 0;
  for (const g of multi) {
    for (const r of g) {
      panels++;
      const row = otherPrintingsRow(L.renderDetailHtml(lookupEntry(db, 'id = ?', [r.id]), r.type));
      const where = `${r.type} ${r.name} (${r.source})`;
      if (!row) { bad.push(`${where}: no row`); continue; }
      // A heading that asserts no identity: some of these are different spells.
      if (row.label !== 'Same name in other books') bad.push(`${where}: label "${row.label}"`);
      const want = new Map(g.filter(o => o.id !== r.id).map(o => [o.id, o.source]));
      const got = pillTargets(db, L, row.html);
      for (const p of got) {
        if (!p.target) { bad.push(`${where}: pill "${p.name}" opens nothing`); continue; }
        if (!want.has(p.target.id)) { bad.push(`${where}: pill "${p.name}" opens ${p.target.type} ${p.target.name} (${p.target.source})`); continue; }
        if (p.name !== want.get(p.target.id)) bad.push(`${where}: pill "${p.name}" is not labelled with its book (${want.get(p.target.id)})`);
      }
      const opened = new Set(got.map(p => p.target && p.target.id));
      for (const [id, src] of want) if (!opened.has(id)) bad.push(`${where}: no pill opens the ${src} printing`);
    }
  }
  // Creature names the split keeps apart (Fiendish Codex II's and the web
  // enhancement's Aspect of Bel are different monsters) are NOT each other's
  // printings, and an entry with no other printing shows no row.
  for (const [k, g] of groups) {
    if (g.length !== 1 || !k.startsWith('creature\u0000')) continue;
    const vs = variants.get(k.split('\u0000').slice(0, 3).join('\u0000'));
    if (!vs || vs.size < 2) continue;
    const r = g[0];
    if (otherPrintingsRow(L.renderDetailHtml(lookupEntry(db, 'id = ?', [r.id]), r.type)))
      bad.push(`creature ${r.name} (${r.source}): a row, though no other printing is the same creature`);
  }
  const fireball = lookupEntry(db, "type = 'spell' AND name = 'Fireball'", []);
  assert(fireball && !otherPrintingsRow(L.renderDetailHtml(fireball, 'spell')), 'Fireball (one printing) shows a row');
  // Anchors: a derivation that found nothing must fail, not pass.
  assertGE(multi.length, 1300, 'collapsed groups checked (1,485 on 2026-11-22)');
  assertGE(panels, 2900, 'panels rendered (3,250 on 2026-11-22)');
  assert(!bad.length, `${bad.length} problem(s): ${bad.slice(0, 6).join('; ')}`);
  const sink = lookupEntry(db, "type = 'spell' AND name = 'Sink' AND source = 'Spell Compendium'", []);
  const sinkRow = sink && otherPrintingsRow(L.renderDetailHtml(sink, 'spell'));
  assert(sinkRow && pillTargets(db, L, sinkRow.html).some(p => p.target && p.target.source === 'Stormwrack'),
    "Spell Compendium's Sink does not reach Stormwrack's (a different spell)");
});

// ---- tests: gestalt — a class on both sides is ONE class (report rmwsaye6v-il8h) ----
//
// UA, gestalt: "Each time he gains a new level, he chooses two classes", and the only
// limits are no two versions of one class combined and no two prestige classes at the
// same level. So Wizard on Side A at character levels 1-3 and on Side B at 4-6 is a
// 6th-level wizard whose 4th-6th wizard levels came on Side B. The sheet used to read
// that as two "Wizard 3" entries: caster level, spells, features and monster Hit Dice
// were all counted per entry.
//
// The math is lifted out of the shipped class-picker.js (it wires DOM listeners at load,
// so it is not run whole), with the DB-facing pieces answered from the real DB.

function liftClassPicker(names, consts) {
  const src = readSource('class-picker.js');
  const parts = [];
  for (const re of (consts || [])) {
    const m = src.match(re);
    if (m) parts.push(m[0]);
  }
  for (const name of names) {
    // Every top-level function in class-picker.js ends at a line holding only "  }".
    const m = src.match(new RegExp(`  function ${name}\\s*\\([\\s\\S]*?[\\r\\n]  \\}`));
    // A helper the code under test does not have is left out rather than thrown on:
    // the assertions say what is wrong, not the lift.
    if (m) parts.push(m[0]);
  }
  return parts.join('\n');
}

// classPool and its helpers over a sheet whose sides the test sets.
function loadClassPool() {
  const code = liftClassPicker(
    ['classPool', 'entryPool', 'classKeyOf', 'classSpansOf', 'currentSpans',
     'classLevelOf', 'classView', 'poolMember', 'countedEntries', 'featureEntries'],
    [/const _classViews = new WeakMap\(\);/]);
  return new Function(
    'let gestalt = false, pickedClasses = [], pickedClassesB = [];\n' + code +
    '\nreturn { set(g, a, b) { gestalt = g; pickedClasses = a; pickedClassesB = b; },' +
    ' classPool, spansOf: (a, b) => (typeof classSpansOf === "function" ? classSpansOf(a, b) : new Map()) };')();
}

test('gestalt: a class on both sides is ONE class in classPool, at its class level', () => {
  const P = loadClassPool();
  const wizA = { className: 'Wizard', level: 3 }, ftr = { className: 'Fighter', level: 3 };
  const rog = { className: 'Rogue', level: 3 }, wizB = { className: 'Wizard', level: 3 };
  P.set(true, [wizA, ftr], [rog, wizB]);
  const pool = P.classPool();
  assertEq(pool.map(e => e.className).join(','), 'Wizard,Fighter,Rogue',
    'one member per class: Side B\'s Wizard is the same class as Side A\'s');
  const wiz = pool.find(e => e.className === 'Wizard');
  assertEq(wiz.level, 6, 'the Wizard member reads its CLASS level, 3 + 3');
  assertEq(wizA.level, 3, 'the Side A entry keeps its own 3 (that is what is saved)');
  // Writes land on the saved entry: an advancer target or a caster-level ruling chosen
  // on the class must survive a save.
  wiz.clCountsAlt = true;
  assertEq(wizA.clCountsAlt, true, 'a write through the class lands on the Side A entry');
  assert(P.classPool().find(e => e.className === 'Wizard') === wiz,
    'the same member every call, so `e === target` comparisons hold');
  // The Side B entry holds wizard levels 4-6; Side A's holds 1-3.
  const spans = P.spansOf([wizA, ftr], [rog, wizB]);
  const b = spans.get(wizB);
  assertEq(`${b.from}-${b.to}/${b.total}`, '4-6/6', 'Side B\'s Wizard holds levels 4-6 of 6');
  assert(b.primary === wizA, 'Side A\'s entry speaks for the class');
  // Character-level order decides which levels are which, not the side.
  const early = { className: 'Wizard', level: 3 }, late = { className: 'Wizard', level: 3 };
  const s2 = P.spansOf([{ className: 'Fighter', level: 3 }, late], [early, { className: 'Rogue', level: 3 }]);
  assertEq(`${s2.get(early).from}-${s2.get(early).to}`, '1-3', 'Side B at character levels 1-3 holds wizard 1-3');
  assertEq(`${s2.get(late).from}-${s2.get(late).to}`, '4-6', 'Side A at 4-6 holds wizard 4-6');
  assert(s2.get(early).primary === late, 'and Side A still speaks for the class');
  // Rows with no class name never merge (the synthesis canary's bare {prog, level} rows).
  const n1 = { level: 5 }, n2 = { level: 5 };
  const s3 = P.spansOf([n1], [n2]);
  assertEq(`${s3.get(n1).total}/${s3.get(n2).total}`, '5/5', 'nameless rows are separate classes');
  // Gestalt off: Side A exactly as before, Side B inert.
  P.set(false, [wizA, ftr], [rog, wizB]);
  const off = P.classPool();
  assertEq(off.map(e => `${e.className} ${e.level}`).join(','), 'Wizard 3,Fighter 3',
    'gestalt off: Side A only, at its own levels');
});

// The synthesis, lifted whole, with monster classes read from the real DB.
function loadGestaltMath(db) {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const DB = {
    queryOne: (sql, params) => execOne(db, sql, params),
    query: (sql, params) => execAll(db, sql, params),
  };
  const code = liftClassPicker(
    ['classKeyOf', 'classSpansOf', 'babCategory', 'saveCategory', 'progFor',
     'fractionalDieReplaced', 'monsterPool', 'ordinaryOffset', 'printedOffsets',
     'epicSplit', 'racialClassStandingOf', 'levelGroups', 'totalsFromGroups',
     'aggregateTotals', 'expandTrack', 'betterCat', 'gestaltTotals', 'fetchClassTable',
     'countedEntries'],
    [/const monsterPoolCache = new Map\(\);/, /const classTableCache = new Map\(\);/,
     /const EPIC_AFTER = \d+;/, /const BAB_RANK\s*=\s*\{[^}]*\};/, /const SAVE_RANK\s*=\s*\{[^}]*\};/]);
  return new Function('DB', 'DND35',
    'const useFractional = false;\n' + code + '\nreturn { gestaltTotals, aggregateTotals };')(DB, DND35);
}
function classRow(db, name, source, level) {
  const r = execOne(db,
    "SELECT id, json_extract(data, '$.bab_progression') AS bab, " +
    "json_extract(data, '$.fort_progression') AS fort, " +
    "json_extract(data, '$.ref_progression') AS ref, " +
    "json_extract(data, '$.will_progression') AS will " +
    "FROM entry WHERE type IN ('class','prc') AND name = ? AND source = ?", [name, source]);
  assert(r, `no class "${name}" in "${source}"`);
  return { className: name, classId: r.id, source, level,
           prog: { bab: r.bab, fort: r.fort, ref: r.ref, will: r.will } };
}

test('gestalt: a monster class on both sides gains its Hit Dice by CLASS level', (db) => {
  // Savage Species' Ogre has a Hit Die at its 1st, 2nd, 3rd and 5th levels (4d8 at 6th).
  // Ogre 3 on Side A, then Ogre 3 on Side B at character levels 4-6, is Ogre 6: levels
  // 4 and 6 grant nothing, so the wizard beside them fills them. Read per entry, Side B's
  // levels were Ogre 1-3 again, three more Hit Dice: Fort 5 for a creature whose Ogre 6
  // has 4 Hit Dice of good Fortitude.
  const M = loadGestaltMath(db);
  const PHB = "Player's Handbook (Premium Edition)", SS = 'Savage Species';
  const t = M.gestaltTotals(
    [classRow(db, 'Ogre', SS, 3), classRow(db, 'Wizard', PHB, 3)],
    [classRow(db, 'Rogue', PHB, 3), classRow(db, 'Ogre', SS, 3)]);
  // BAB: 4 average (Ogre's 3 Hit Dice + its 5th) + 2 poor (wizard at 4 and 6) = 3 + 1.
  // Fort: 4 good (the same 4 Hit Dice) = 2 + 2; Ref: 3 good (rogue) + 3 poor = 3 + 1;
  // Will: 3 poor + 3 good (wizard) = 1 + 3.
  assertEq(`${t.bab}/${t.fort}/${t.ref}/${t.will}`, '4/4/4/4',
    'Ogre 3 / Wizard 3 // Rogue 3 / Ogre 3');
  assertEq(t.lvl, 6, 'still 6 character levels');
  // The class's Fortitude is its Ogre 6 Fortitude, not 6 Hit Dice worth.
  const alone = M.aggregateTotals([classRow(db, 'Ogre', SS, 6)]);
  assertEq(alone.fort, 4, 'Ogre 6 alone: Fort +4 from 4 Hit Dice');
  // Placed the other way round, the same class levels land on the same character
  // levels' worth: Side B holds Ogre 1-3, Side A Ogre 4-6.
  const swapped = M.gestaltTotals(
    [classRow(db, 'Wizard', PHB, 3), classRow(db, 'Ogre', SS, 3)],
    [classRow(db, 'Ogre', SS, 3), classRow(db, 'Rogue', PHB, 3)]);
  assertEq(`${swapped.bab}/${swapped.fort}/${swapped.ref}/${swapped.will}`, '4/4/4/4',
    'Wizard 3 / Ogre 3 // Ogre 3 / Rogue 3');
});

// ---- tests: dormant classes (report r-ss-recall-cf; Ryan's ruling 2026-12-18) ----
//
// Savage Species, Emancipated Spawn (savage_species_playing_monstrous_characters.txt
// L7922-8024). A freed spawn "can now adventure like a character with an ECL equivalent
// to the creator's" and keeps its former class levels, which count for nothing until:
//   Recall Class Features (2nd, L7975-7990): "can use all the class features of one
//     former class, as a character of that former class's level";
//   Rediscovery (3rd, L7991-8010): "regains her former base attack bonus, base saving
//     throw bonuses gained from class levels, hit points, and all other class benefits",
//     and the ECL becomes "monster ECL + its three levels of emancipated spawn + the
//     character's former class levels" (Yvine: 5 + 3 + 10 = 18, L8011-8024).
// The sheet's model, general rather than the prestige class's: a class entry can be
// `dormant` (its levels count for nothing: ECL, BAB, saves, Hit Dice, skills, features)
// and, while dormant, `recalled` (its class features are live, at its own level; its
// levels still count for nothing else). Rediscovery is the class no longer dormant.

// The level math with the sheet's sides as state, so the character-level readers run too.
function loadDormantMath(db) {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const DB = {
    queryOne: (sql, params) => execOne(db, sql, params),
    query: (sql, params) => execAll(db, sql, params),
  };
  const code = liftClassPicker(
    ['countedEntries', 'featureEntries', 'classKeyOf', 'classSpansOf', 'babCategory',
     'saveCategory', 'progFor', 'fractionalDieReplaced', 'monsterPool', 'ordinaryOffset',
     'printedOffsets', 'epicSplit', 'racialClassStandingOf', 'levelGroups', 'totalsFromGroups',
     'aggregateTotals', 'expandTrack', 'betterCat', 'gestaltTotals', 'fetchClassTable',
     'totalCharacterLevel', 'levelsWithoutHitDice'],
    [/const monsterPoolCache = new Map\(\);/, /const classTableCache = new Map\(\);/,
     /const EPIC_AFTER = \d+;/, /const BAB_RANK\s*=\s*\{[^}]*\};/, /const SAVE_RANK\s*=\s*\{[^}]*\};/]);
  return new Function('DB', 'DND35',
    'const useFractional = false; let gestalt = false, pickedClasses = [], pickedClassesB = [];\n' +
    code + '\nreturn { set(g, a, b) { gestalt = g; pickedClasses = a; pickedClassesB = b || []; },' +
    ' gestaltTotals, aggregateTotals, totalCharacterLevel };')(DB, DND35);
}
const nums = (t) => `${t.bab}/${t.fort}/${t.ref}/${t.will} lvl ${t.lvl}`;

test('dormant: a dormant class adds nothing to BAB, saves or character level (Yvine)', (db) => {
  const M = loadDormantMath(db);
  const PHB = "Player's Handbook (Premium Edition)", SS = 'Savage Species';
  const spawn = () => classRow(db, 'Emancipated Spawn', SS, 3);
  const fighter = (flags) => Object.assign(classRow(db, 'Fighter', PHB, 10), flags || {});
  // Rediscovery: Fighter 10 / Emancipated Spawn 3, every level counted. Pooled: BAB 10 good
  // + 3 average = 10 + 2; Fort 10 good + 3 poor = 7 + 1; Ref 13 poor = 4; Will 10 poor + 3
  // good = 3 + 3.
  assertEq(nums(M.aggregateTotals([fighter(), spawn()])), '12/8/4/6 lvl 13',
    'awake (Rediscovery): the fighter levels count again');
  // Before Rediscovery the fighter levels are kept and count for nothing.
  const alone = nums(M.aggregateTotals([spawn()]));
  assertEq(alone, '2/1/1/3 lvl 3', 'Emancipated Spawn 3 alone');
  assertEq(nums(M.aggregateTotals([fighter({ dormant: true }), spawn()])), alone,
    'a dormant Fighter 10 adds no BAB, saves or levels');
  // Recall Class Features gives back the features, not the numbers.
  assertEq(nums(M.aggregateTotals([fighter({ dormant: true, recalled: true }), spawn()])), alone,
    'a recalled Fighter 10 still adds no BAB, saves or levels');
  // Character level, the Hit Dice that count (XP, max ranks, Rest).
  M.set(false, [fighter({ dormant: true }), spawn()]);
  assertEq(M.totalCharacterLevel(), 3, 'character level leaves the dormant levels out');
  M.set(false, [fighter(), spawn()]);
  assertEq(M.totalCharacterLevel(), 13, 'and counts them once awake');
  // Gestalt: a dormant class on Side B is not a side at all.
  const rogue = () => classRow(db, 'Rogue', PHB, 3);
  const g = M.gestaltTotals([rogue()], [Object.assign(classRow(db, 'Fighter', PHB, 3), { dormant: true })]);
  assertEq(nums(g), nums(M.gestaltTotals([rogue()], [])), 'gestalt: a dormant Side B adds nothing');
  assertEq(g.lenB, 0, 'gestalt: the dormant side holds no character levels');
  M.set(true, [rogue()], [Object.assign(classRow(db, 'Fighter', PHB, 3), { dormant: true })]);
  assertEq(M.totalCharacterLevel(), 3, 'gestalt: character level is the live side');
});

// classPool (the classes whose features are live) and its readers.
function loadDormantPool() {
  const code = liftClassPicker(
    ['countedEntries', 'featureEntries', 'classPool', 'entryPool', 'classKeyOf',
     'classSpansOf', 'currentSpans', 'classLevelOf', 'classView', 'poolMember',
     'featureClasses', 'getClassLevel'],
    [/const _classViews = new WeakMap\(\);/]);
  return new Function(
    'let gestalt = false, pickedClasses = [], pickedClassesB = [];\n' + code +
    '\nreturn { set(g, a, b) { gestalt = g; pickedClasses = a; pickedClassesB = b || []; },' +
    ' classPool, featureClasses, getClassLevel, spansOf: (a, b) => classSpansOf(a, b) };')();
}

test('dormant: with no dormant class the readers get the very same arrays (old saves run the old code)', () => {
  // The save-stability argument rests on this: a character with no dormant class (every
  // save written before the flag existed) hands each reader the array it always had, so
  // no total, pool or span can differ. The library census measures the same thing end to
  // end; this pins the mechanism.
  const H = new Function(liftClassPicker(['countedEntries', 'featureEntries']) +
    '\nreturn { countedEntries, featureEntries };')();
  const arr = [{ className: 'Fighter', level: 3 }, { className: 'Wizard', level: 2, recalled: true }];
  assert(H.countedEntries(arr) === arr, 'countedEntries: the same array when nothing is dormant');
  assert(H.featureEntries(arr) === arr, 'featureEntries: the same array when nothing is dormant');
  assertEq(H.countedEntries(null).length, 0, 'countedEntries tolerates a missing side');
  const sleeping = arr.concat([{ className: 'Rogue', level: 4, dormant: true }]);
  assertEq(H.countedEntries(sleeping).length, 2, 'a dormant entry is filtered from the numbers');
  assertEq(H.featureEntries(sleeping).length, 2, 'and from the features unless recalled');
});

test('dormant: the class pool leaves a dormant class out and keeps a recalled one at its own level', () => {
  const P = loadDormantPool();
  const spawn = { className: 'Emancipated Spawn', level: 2 };
  const wiz = { className: 'Wizard', level: 10, dormant: true };
  P.set(false, [wiz, spawn]);
  const names = () => P.classPool().map(e => `${e.className} ${e.level}`).join(',');
  assertEq(names(), 'Emancipated Spawn 2', 'dormant: no features, no casting, no advancement');
  assertEq(P.featureClasses().map(e => e.className).join(','), 'Emancipated Spawn',
    'dormant: the class-feature readers (bonus feats, feature bonuses) leave it out');
  assertEq(P.getClassLevel('Wizard'), 0, 'dormant: "your wizard level" for a feature is 0');
  // Recall Class Features: "as a character of that former class's level".
  wiz.recalled = true;
  assertEq(names(), 'Wizard 10,Emancipated Spawn 2', 'recalled: its features are live at its own level');
  assertEq(P.getClassLevel('Wizard'), 10, 'recalled: a feature reads wizard level 10');
  // Rediscovery.
  delete wiz.dormant; delete wiz.recalled;
  assertEq(names(), 'Wizard 10,Emancipated Spawn 2', 'awake');
  // Gestalt: a dormant entry holds no character levels, so it neither merges with the
  // other side's entry of its class nor moves that entry's class levels.
  const wizA = { className: 'Wizard', level: 3 }, wizB = { className: 'Wizard', level: 3, dormant: true };
  P.set(true, [wizA], [{ className: 'Rogue', level: 3 }, wizB]);
  assertEq(names(), 'Wizard 3,Rogue 3', 'gestalt: the dormant Side B wizard levels are not class levels');
  const spans = P.spansOf([wizA], [{ className: 'Rogue', level: 3 }, wizB]);
  assert(!spans.has(wizB), 'gestalt: the dormant entry has no span');
  assertEq(spans.get(wizA).total, 3, 'gestalt: Side A\'s wizard is Wizard 3, not 6');
});

test('dormant: the save stub carries the flags only when set, and a class that never slept saves as before', () => {
  const code = liftClassPicker(['mapEntryToStub', 'hydrateStub', 'resolveMulticlassStub', 'cleanTargetName'],
    [/const CUSTOM_HIT_DICE = \[[^\]]*\];/]);
  // No DB in scope: resolveMulticlassStub returns null, so a DB class hydrates down the
  // unresolved branch, the one that writes its saved stub back.
  const S = new Function(code + '\nreturn { mapEntryToStub, hydrateStub };')();
  const plain = { className: 'Fighter', level: 10, classId: 5, version: '3.5',
    source: "Player's Handbook (Premium Edition)",
    prog: { bab: 'good', fort: 'good', ref: 'poor', will: 'poor' } };
  const saved = (e) => JSON.parse(JSON.stringify(S.mapEntryToStub(e)));
  const keys = (o) => Object.keys(o).sort().join(',');
  assertEq(keys(saved(plain)), 'classId,className,level,source,version',
    'a class that was never dormant: the same stub keys as before');
  const asleep = saved(Object.assign({}, plain, { dormant: true }));
  assertEq(asleep.dormant, true, 'dormant is saved');
  assert(!('recalled' in asleep), 'recalled is absent until set');
  const recalled = saved(Object.assign({}, plain, { dormant: true, recalled: true }));
  assertEq(`${recalled.dormant}/${recalled.recalled}`, 'true/true', 'recalled is saved with dormant');
  assert(!('recalled' in saved(Object.assign({}, plain, { recalled: true }))),
    'recalled without dormant means nothing and is not saved');
  // Load: every branch keeps the flags.
  const back = S.hydrateStub(recalled);
  assert(back._unhydrated, 'test premise: no DB, so the unresolved branch');
  assertEq(`${back.dormant}/${back.recalled}`, 'true/true', 'an unresolved class keeps its flags');
  const cust = S.hydrateStub({ className: 'Mystic Blade', level: 3, custom: true, hitDie: 8,
    classSkills: [], prog: { bab: 'average', fort: 'poor', ref: 'good', will: 'good' }, dormant: true });
  assertEq(cust.dormant, true, 'a custom class keeps its flag');
  // Woken while unresolved: the stub it was loaded from must not put the flags back.
  delete back.dormant; delete back.recalled;
  const resaved = saved(back);
  assert(!('dormant' in resaved) && !('recalled' in resaved),
    `a class woken while unresolved saves awake (got ${JSON.stringify(resaved)})`);
});

test('dormant: Recall Class Features\' familiar is the former class\'s, at that class\'s level', (db) => {
  // L7988-7990: "If the character had a familiar, the empathic link between her and the
  // familiar is reestablished." The familiar is the former class's feature, so it comes
  // from that class (recalled, at its own level), and the prestige class adds no level of
  // its own: its DB block says so (stacking custom "former-class-level").
  const src = readSource('companion.js');
  const compute = new Function('window', 'DB', 'ClassPicker',
    extractFunctionSource(src, 'computeCompanionLevels') + '\nreturn computeCompanionLevels;');
  const DB = { isLoaded: () => true, queryOne: (sql, params) => execOne(db, sql, params) };
  const run = (classes) => {
    const CP = { getState: () => classes, getClasses: () => classes };
    return compute({ ClassPicker: CP, DB }, DB, CP)().familiar;
  };
  const spawn = { className: 'Emancipated Spawn', level: 2 };
  const spawnOnly = run([spawn]);
  assertEq(spawnOnly.effectiveLevel, 0, 'Emancipated Spawn 2 alone: no familiar of its own');
  assert(spawnOnly.notes.some(n => /Emancipated Spawn/.test(n) && /former class/i.test(n)),
    `the spawn's row says where the familiar comes from (notes: ${JSON.stringify(spawnOnly.notes)})`);
  const withWizard = run([{ className: 'Wizard', level: 5 }, spawn]);
  assertEq(withWizard.effectiveLevel, 5, 'with the Wizard 5 recalled: a 5th-level wizard\'s familiar');
});

test('feat-prereqs: a class on both gestalt sides counts all its levels', () => {
  const fakeDB = {
    isLoaded: () => true,
    queryOne: (_sql, params) => {
      const n = String((params && params[0]) || '').toLowerCase();
      const bab = { fighter: 'good', wizard: 'poor', rogue: 'average' }[n] || null;
      return { bab, flavor: n === 'wizard' ? 'arcane' : null };
    },
  };
  const FP = loadFeatPrereqs({ DB: fakeDB });
  const abil = { STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 };
  const hist = [];
  for (let i = 1; i <= 6; i++) {
    hist.push({ level: i, class_taken: i <= 3 ? 'Wizard' : 'Fighter',
      class_taken_b: i <= 3 ? 'Rogue' : 'Wizard',
      feats_taken: [], skills_purchased: {}, ability_boost: null });
  }
  const at = (lvl) => FP.snapshotAtLevel(lvl, { history: hist, currentAbilities: abil,
    currentAlignment: 'true neutral' });
  const wiz = (s) => (s.classes.find(c => c.name === 'Wizard') || {}).level;
  assertEq(wiz(at(3)), 3, 'Wizard 3 at character level 3');
  assertEq(wiz(at(5)), 5, 'Wizard 5 at character level 5: two of them came on Side B');
  assertEq(wiz(at(6)), 6, 'Wizard 6 at character level 6, not the higher side\'s 3');
  assertEq(at(6).casterLevels.arcane, 6, 'arcane caster level 6 for "caster level 6th"');
  // The live snapshot asks ClassPicker for its classes at their class levels.
  const prev = globalThis.ClassPicker;
  try {
    globalThis.ClassPicker = {
      getState: () => [{ className: 'Wizard', level: 3 }, { className: 'Fighter', level: 3 }],
      getStateB: () => [{ className: 'Rogue', level: 3 }, { className: 'Wizard', level: 3 }],
      getClasses: () => [{ className: 'Wizard', level: 6 }, { className: 'Fighter', level: 3 },
                         { className: 'Rogue', level: 3 }],
      totalCharacterLevel: () => 6,
    };
    const FP2 = new Function('window', 'document', 'DB',
      readSource('feat-prereqs.js') + '\nreturn FeatPrereqs;')(
      { DB: fakeDB, ClassPicker: globalThis.ClassPicker },
      { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null },
      fakeDB);
    const live = FP2.snapshotAtLevel(6, { history: [] });
    assertEq(wiz(live), 6, 'live: "wizard level 6th" is met by Wizard 3 // Wizard 3 at 4-6');
    assert(live.classes.some(c => c.name === 'Rogue'),
      'live: a Side B class is a class the character has');
  } finally {
    if (prev === undefined) delete globalThis.ClassPicker; else globalThis.ClassPicker = prev;
  }
});

test('CharacterHistory: a monster class on both gestalt sides rolls Hit Dice by class level', () => {
  // Ogre gains a Hit Die at its 1st, 2nd, 3rd and 5th levels. On Side B at character
  // levels 4-6 it is Ogre 4-6, so it rolls only at character level 5; the wizard's d4
  // is the die at 4 and 6. Counted per side, Side B's levels were Ogre 1-3: d8 every time.
  const CH = loadCharacterHistory();
  const h = CH.reconstructFromTotals(
    [{ className: 'Ogre', level: 3 }, { className: 'Wizard', level: 3 }], [],
    { classesB: [{ className: 'Rogue', level: 3 }, { className: 'Ogre', level: 3 }],
      hitDieByClass: { Ogre: 8, Wizard: 4, Rogue: 6 },
      grantsHitDie: (cls, classLevel) => cls !== 'Ogre' || [1, 2, 3, 5].includes(classLevel) });
  assertEq(h.map(e => e.hp_rolled).join(','), '8,5,5,3,5,3',
    'd8 max, d8, d8, then d4 (Ogre 4), d8 (Ogre 5), d4 (Ogre 6)');
});

test('gestalt: class-level readers use getClasses (companion, metamagic, Sha\'ir)', () => {
  // RQ3 leftovers lead 7: a class split across the gestalt sides (Incantatrix 1-6 on
  // Side A, 7-10 on Side B) is Incantatrix 10. getState() is Side A's entries, so a
  // reader on it saw Incantatrix 6 and lost the L10 reduction; a class only on Side B
  // was invisible to it.
  const CP = {
    getState: () => [{ className: 'Incantatrix', level: 6 }],
    getStateB: () => [{ className: 'Rogue', level: 6 }, { className: 'Incantatrix', level: 4 }],
    getClasses: () => [{ className: 'Incantatrix', level: 10 }, { className: 'Rogue', level: 6 }],
  };
  const win = { ClassPicker: CP };
  const doc = { querySelectorAll: () => [], querySelector: () => null,
                getElementById: () => null, addEventListener: () => {} };
  new Function('window', 'document', readSource('metamagic-preparer.js'))(win, doc);
  const red = win.MetamagicPreparer.readReductionFeats().classReductions;
  assertEq(red.length, 1, 'the split Incantatrix reaches its L10 Improved Metamagic');
  assertEq(red[0].classLevel, 10, 'at its class level, both sides together');
  // An older ClassPicker without getClasses still works off getState.
  const old = { ClassPicker: { getState: CP.getState } };
  new Function('window', 'document', readSource('metamagic-preparer.js'))(old, doc);
  assertEq(old.MetamagicPreparer.readReductionFeats().classReductions.length, 0,
    'fallback: Side A alone is Incantatrix 6, below L10');
  // companion.js and shair-retrieval.js: the same choke point, read in the source (both
  // need a full DOM to run). getClasses first, getState only as the fallback.
  for (const f of ['companion.js', 'shair-retrieval.js']) {
    const src = readSource(f);
    const i = src.indexOf('getClasses()');
    assert(i >= 0, `${f} must read ClassPicker.getClasses() for class levels`);
    assert(/typeof\s+(?:ClassPicker|CP)\.getClasses\s*===\s*["']function["']\s*\?/.test(src),
      `${f} must fall back to getState() only when getClasses is missing`);
  }
});

test('monster class: taking it fills an empty Race with its "(Monster Class)" race', (db) => {
  // RQ3 leftovers lead 6 (Ryan: "Fill Race if empty"). The class's racial_traits is the
  // book's printed list, so the old reader (a structured dict) applied nothing; the
  // package lives on the "<X> (Monster Class)" race.
  const src = readSource('class-picker.js');
  assert(!/starting_ability_adjustments/.test(src),
    'class-picker must not read the class racial_traits as a structured block (it is printed text)');
  const code = liftClassPicker(['monsterClassRaceName']);
  const DB = { queryOne: (s, p) => execOne(db, s, p), query: (s, p) => execAll(db, s, p) };
  const raceOf = new Function('DB', code + '\nreturn monsterClassRaceName;')(DB);
  const classes = execAll(db, "SELECT id, name, source FROM entry WHERE type IN ('class','prc') " +
    "AND json_extract(data, '$.racial_traits') IS NOT NULL");
  const got = Object.fromEntries(classes.map(c =>
    [`${c.name}|${c.source}`, raceOf({ className: c.name, classId: c.id, source: c.source })]));
  for (const c of classes.filter(c => c.source === 'Savage Species')) {
    assert(got[`${c.name}|${c.source}`], `${c.name} (Savage Species) must resolve to its race`);
  }
  assertEq(got['Air Elemental, Large|Savage Species'], 'Air Elemental (Monster Class)',
    'a size suffix is not part of the race name');
  assertEq(got['Mind Flayer (Psionic)|Homebrew'], 'Mind Flayer (Monster Class)',
    'the homebrew psionic flayer takes the race of the class it varies (variant_of)');
  for (const c of classes.filter(c => c.source === 'Libris Mortis')) {
    assertEq(got[`${c.name}|${c.source}`], null,
      `${c.name} (Libris Mortis) is laid over a base race: no race fill (not SS's Mummy)`);
  }
  // Fill only an empty race, and give back only what it filled.
  const apply = src.slice(src.indexOf('function applyMonsterClassRacialTraits'));
  assert(/String\(el\.value \|\| ''\)\.trim\(\)\)\s*return/.test(apply.slice(0, 900)),
    'applyMonsterClassRacialTraits must leave a race the player has alone');
  const rem = src.slice(src.indexOf('function removeMonsterClassRacialTraits'));
  assert(/el\.value\.trim\(\) === applied\.race/.test(rem.slice(0, 1200)),
    'removal must clear the race only while it still holds the race the class filled in');
});

test('gestalt: the same class on both sides at the same level warns; a split does not', () => {
  const code = liftClassPicker(['classKeyOf', 'gestaltOverlaps', 'countedEntries']);
  const G = new Function('variantBaseOf',
    'const pickedClasses = [], pickedClassesB = [];\n' + code +
    '\nreturn typeof gestaltOverlaps === "function" ? gestaltOverlaps : null;')(
    (n) => ({ 'chaos monk': 'Monk', 'mystic ranger': 'Ranger' })[String(n).toLowerCase()] || null);
  assert(G, 'class-picker.js must define gestaltOverlaps');
  const c = (className, level, extra) => Object.assign({ className, level }, extra || {});
  assertEq(G([c('Wizard', 3), c('Fighter', 3)], [c('Rogue', 3), c('Wizard', 3)]).length, 0,
    'Wizard at 1-3 on A and 4-6 on B is legal');
  const same = G([c('Wizard', 3)], [c('Wizard', 3)]);
  assertEq(same.length, 1, 'Wizard on both sides at 1-3 is one overlap');
  assertEq(`${same[0].from}-${same[0].to}/${same[0].variant}`, '1-3/false', 'at character levels 1-3');
  const part = G([c('Wizard', 4)], [c('Rogue', 2), c('Wizard', 3)]);
  assertEq(`${part[0].from}-${part[0].to}`, '3-4', 'a partial overlap reports only the shared levels');
  const v = G([c('Chaos Monk', 2)], [c('Fighter', 1), c('Monk', 2)]);
  assertEq(v.length === 1 && v[0].variant && `${v[0].from}-${v[0].to}`, '2-2',
    'two versions of one class (variant_of) at the same level');
  assertEq(G([c('Chaos Monk', 2)], [c('Fighter', 2), c('Monk', 2)]).length, 0,
    'versions of one class at different levels are not this warning');
  assertEq(G([c('Ogre (racial HD)', 2, { racialHD: true })],
             [c('Ogre (racial HD)', 2, { racialHD: true })]).length, 0,
    'racial Hit Dice rows are not classes');
});

// ---- tests: report queue round 7 (2026-12-03, sheet half) ------------------

// Evaluate picker-results.js against a stub window and render into a stub
// mount, so the header text can be read without a browser.
function loadPickerResults() {
  const src = readSource('picker-results.js');
  const win = {};
  new Function('window', 'document', src)(win, {});
  const mount = { style: {}, innerHTML: '', addEventListener() {}, querySelector() { return null; } };
  return { PR: win.PickerResults, mount };
}

test('picker-results: a per-render itemNoun names the header (rmx4cy3rx)', () => {
  const { PR, mount } = loadPickerResults();
  const r = PR.attach({}, { mount, itemNoun: 'skill trick', onPick() {} });
  r.render(['A', 'B'], { itemNoun: 'creature ability' });
  assert(/2 creature abilities/.test(mount.innerHTML), `header was: ${mount.innerHTML.slice(0, 120)}`);
  assert(!/skill trick/.test(mount.innerHTML), 'the attach-time noun must not leak into a per-render header');
  r.render(['A'], { itemNoun: 'class feature' });
  assert(/1 class feature\b/.test(mount.innerHTML), 'singular follows the per-render noun');
  r.render(['A', 'B']);
  assert(/2 skill tricks/.test(mount.innerHTML), 'with no per-render noun the attach-time noun stays');
  r.render(['Alpha', 'Beta'], { itemNoun: 'class feature', typedFilter: 'zzz' });
  assert(/2 class features from filter/.test(mount.innerHTML), 'the zero-match line follows it too');
});

test('picker-results: the special-ability and invocation walls pass their noun (rmx4cy3rx)', () => {
  assert(/results\.render\(names,\s*\{[^}]*itemNoun:\s*spec\.noun/.test(readSource('special-ability-picker.js')),
    'special-ability-picker must pass KINDS[kind].noun to render');
  const inv = readSource('invocation-picker.js');
  assert(/results\.render\(names,\s*\{[^}]*itemNoun:\s*noun/.test(inv), 'invocation-picker must pass its grade-aware noun');
  assert(/g === 'Breath Effect'/.test(inv) && /'breath effect'/.test(inv),
    'a Breath Effect grade is named "breath effect", not "invocation" (Dragon Magic Table 2-2)');
});

test('reflective SR: the tick box carries no second label (rmx5ghkrt)', () => {
  const html = readSource('index.html');
  assert(/<label class="sr-reflective-toggle"><input type="checkbox" id="sr-reflective"><\/label>/.test(html),
    'the toggle box holds only the checkbox; the field caption is the label');
  assert(!/turned back<\/label>/.test(html), 'no "turned back" text in the toggle');
  assert(/\.field label\.sr-reflective-toggle::after\s*\{\s*content:\s*"\\200b"/.test(readSource('styles.css')),
    'a CSS zero-width space keeps the box an input\'s height (RQ29 compares row heights)');
});

// data.js against a fake Character tab: `fields` maps element id -> value
// (a boolean is a checkbox's `checked`).
function loadDnd35WithSheet(fields) {
  const doc = { getElementById: (id) => (id in fields)
    ? (typeof fields[id] === 'boolean' ? { checked: fields[id], value: '' } : { value: String(fields[id]) })
    : null };
  return new Function('document', readSource('data.js') + '\nreturn DND35;')(doc);
}

test('ability-linked rows read the active-bonus layer (rmx5za1qi: Divine Grace + a +6 Cha item)', () => {
  const D = loadDnd35WithSheet({ 'cha-score': 20, 'cha-race': '', 'cha-template': '', 'cha-temp': '', 'int-score': 14 });
  const grace = { bonus_type: 'save', target: 'all', amount: null, bonus_category: 'untyped',
                  condition: null, scaling: { kind: 'ability', ability: 'Cha' } };
  assertEq(D.resolveAbilityLinkedBonus(grace).amount, 5, 'Cha 20, no item: +5');
  D.setActiveAbilityBonuses({ CHA: 6 });
  assertEq(D.resolveAbilityLinkedBonus(grace).amount, 8, 'Cha 20 + a worn +6 item = 26: +8, as the Character tab shows');
  D.setActiveAbilityBonuses({ CHA: -14 });
  assertEq(D.resolveAbilityLinkedBonus(grace).amount, 0, 'an additive row still clamps a negative modifier at 0');
  D.setActiveAbilityBonuses({ INT: 4 });
  const swap = { bonus_type: 'save', target: 'Reflex', amount: null, bonus_category: 'untyped', condition: null,
                 scaling: { kind: 'ability', ability: 'Int', replaces: 'Dex' } };
  assertEq(D.resolveAbilityLinkedBonus(swap).amount, 4,
    'a swap reads the layered score too (Insightful Reflexes: Int 14 + a +4 item = 18, +4)');
  D.setActiveAbilityBonuses({});
  assertEq(D.resolveAbilityLinkedBonus(grace).amount, 5, 'clearing the layer restores the bare score');
});

test('ability-linked rows: app.js sets the layer before any collector resolves a row (rmx5za1qi)', () => {
  const src = readSource('app.js');
  const body = src.slice(src.indexOf('function collectActiveBonuses()'));
  const reset = body.indexOf('DND35.setActiveAbilityBonuses({})');
  const set = body.indexOf('DND35.setActiveAbilityBonuses(bonuses.abilities)');
  // Every collector that resolves ability-linked rows, the Buff Stack's attack
  // and damage rows included (round 7 review: they sat between the clear and
  // the set). Buffs.getActiveAbilityRows may come first: it FEEDS the layer.
  const firstResolver = body.search(/ClassPicker\.getActiveSaveBonuses|Feats\.getActiveSaveBonuses|Buffs\.getActiveAttackDamage\(\)/);
  const bloodline = body.indexOf('Bloodline.getActiveBonuses()');
  assert(reset >= 0 && reset < bloodline, 'the layer is cleared at the top of collectActiveBonuses');
  assert(set > bloodline, 'the layer is set after the last ability source (bloodline)');
  assert(firstResolver > set, 'and before the first collector that resolves ability-linked rows');
});

test('power PP: derived per class from level over every power (rmx5yirhw: Mind Blank, Personal)', (db) => {
  const D = loadDnd35WithSheet({});
  const rows = db.exec("SELECT name, data FROM entry WHERE type='power'")[0].values;
  let checked = 0;
  for (const [name, data] of rows) {
    const d = JSON.parse(data);
    const line = D.formatPowerPoints(d);
    assert(!/\[object Object\]|\{"/.test(line), `${name}: PP line must be text, got ${line}`);
    for (const c of D.powerCostsByClass(d.level)) {
      assertEq(c.cost, 2 * c.level - 1, `${name} ${c.cls}: XPH p.63 Table 4-2`);
      checked++;
    }
  }
  assert(checked > 500, `class costs checked: ${checked}`);
  const mb = JSON.parse(db.exec("SELECT data FROM entry WHERE type='power' AND name='Mind Blank, Personal'")[0].values[0][0]);
  assertEq(D.formatPowerPoints(mb), 'Psion/Wilder 13, Psychic Warrior 11', 'the reported power, per class');
  assertEq(D.formatPowerPoints(mb, { level: 7 }), '13 at 7th (Psion/Wilder 13, Psychic Warrior 11)',
    'a Powers Known row at 7th leads with its own cost');
  assert(/^not paid for a psi-like ability/.test(D.formatPowerPoints(mb, { psiLike: true })),
    'a psi-like ability pays no power points (XPH p.184)');
  // The printed cross-check: a printed number that differs is shown, never hidden.
  assertEq(D.formatPowerPoints({ level: { 'Psion/Wilder': 1 }, power_points: 3 }), '1 (printed: 3)',
    'Deaden Blow-style print that disagrees with Table 4-2');
  assertEq(D.formatPowerPoints({ level: { 'Psion/Wilder': 1 }, power_points: 1 }), '1', 'agreeing print adds nothing');
  assertEq(D.formatPowerPoints({ level: { 'Psion/Wilder': 1 }, power_points: 1, power_points_note: 'see text' }),
    '1; see text', 'a printed "see text" is kept');
});

test('power PP: every surface goes through the one formatter (rmx5yirhw)', () => {
  const spells = readSource('spells.js');
  assert(!/escapeAttr\(d\.power_points\)/.test(spells), 'spells.js must not stringify power_points ([object Object])');
  assert(/DND35\.formatPowerPoints\(d,\s*\{\s*level:\s*opts\.level/.test(spells), 'the Known-row ⓘ passes the row level');
  assert(/renderPowerRules\(name,\s*\{\s*level:/.test(spells), 'togglePowerRules passes the list level');
  assert(/renderPowerRules\(p\.name,\s*\{\s*psiLike:\s*true\s*\}\)/.test(readSource('sla.js')), 'the psi-like ⓘ marks psiLike');
  const pp = readSource('power-picker.js');
  assert(!/PP: \$\{rec\.power_points/.test(pp), 'power-picker must not print the raw json_extract text');
  assert(/DND35\.formatPowerPoints\(/.test(pp), 'power-picker uses the formatter');
  assert(/type === 'power' && label === 'PP'[^\n]*DND35\.formatPowerPoints/.test(readSource('lookup.js')),
    'the lookup PP row uses the formatter');
  assert(/function psiPPCost\(i\) \{ return DND35\.powerPointCost\(i\)/.test(spells), 'one Table 4-2 for the PP Costs column');
});

test('power-picker: the real index query runs and keeps the newest printing (rmx5yirhw)', (db) => {
  // Line endings normalized: under core.autocrlf the checkout is CRLF, and the
  // slice below looks for a closing paren, semicolon and LF.
  const src = readSource('power-picker.js').replace(/\r\n/g, '\n');
  const body = src.slice(src.indexOf('function rebuildIndex()'));
  const call = body.slice(body.indexOf('DB.query(') + 'DB.query('.length, body.indexOf(');\n'));
  const expr = call.split('\n').map(l => l.replace(/^\s*\/\/.*$/, '')).join('\n');
  const sql = new Function(`return (${expr});`)();
  const res = db.exec(sql);
  assert(res.length && res[0].values.length > 400, 'the query returns the powers');
  const cols = res[0].columns;
  const first = new Map();
  for (const v of res[0].values) {
    const r = Object.fromEntries(cols.map((c, i) => [c, v[i]]));
    const k = String(r.name).toLowerCase();
    if (!first.has(k)) first.set(k, r);
  }
  const dl = first.get('discern lies, psionic');
  assert(dl, 'Discern Lies, Psionic is indexed');
  const lv = JSON.parse(dl.level_json);
  assert('Psion/Wilder' in lv, `the newest printing (a psion can take it) wins, got ${dl.level_json} from ${dl.source}`);
});

test('power-picker: + Known files at the panel\'s own class level (rmx5yirhw)', () => {
  const pp = readSource('power-picker.js');
  assert(/function panelLevelFor\(rec\)/.test(pp) && /const own = panelLevelFor\(rec\)/.test(pp),
    "appendKnown consults the panel's class before the lowest level");
  assert(/ClassPicker\.classForCasterPanel\(panel\)/.test(pp), 'the class is derived, not stamped');
  const cp = readSource('class-picker.js');
  assert(/function classForCasterPanel\(panel\)/.test(cp) && /\n\s+classForCasterPanel,\r?\n/.test(cp),
    'class-picker derives and exports the panel class');
});

test('feats: "Move to…" lives in both ⓘ panels, never on derived rows or the companion (rmx4de6z5)', () => {
  const src = readSource('feats.js');
  const body = (name) => extractFunctionBody(src, name) || '';
  assert(/appendMoveControl\(panel, row, collapseFeatRules\)/.test(body('toggleFeatRules')), 'feat ⓘ has it');
  assert(/appendMoveControl\(panel, row, collapseAbilityRules\)/.test(body('toggleAbilityRules')), 'special-ability ⓘ has it');
  const fn = body('appendMoveControl');
  assert(/isDerivedRow\(row\)/.test(fn), 'derived rows (rebuilt on load) get no control');
  assert(/SECTION_KEYS\[container\.id\]/.test(fn), 'only the two section-bearing lists (not companion panels)');
  assert(!/appendMoveControl/.test(body('renderFeatRules')), 'renderFeatRules (shared with the companion) stays clean');
  assert(/addEventListener\("focus", fill\)/.test(fn), 'options are re-listed when opened, so a stale panel cannot misfile');
  assert(/headers\[i \+ 1\] \|\| null/.test(fn), "a section move lands at that section's end");
  const tf = body('toggleFeatRules');
  assert(tf.indexOf('ErrataBadge.attach') < tf.indexOf('appendMoveControl'), 'the bar goes in after the errata badge');
});

test('feats: drag edge-autoscroll (rmx4dgfoe)', () => {
  const src = readSource('feats.js');
  const step = new Function(`${extractFunctionBody(src, 'edgeScrollStep') ? src.match(/function edgeScrollStep[\s\S]*?\n  \}/)[0] : ''}; return edgeScrollStep;`)();
  assertEq(step(400, 100, 800), 0, 'mid-window: no scroll');
  assert(step(790, 100, 800) > 0 && step(790, 100, 800) <= 20, 'near the bottom: scrolls down, capped');
  assert(step(799, 100, 800) > step(760, 100, 800), 'faster nearer the edge');
  assert(step(110, 100, 800) < 0, 'just below the header: scrolls up');
  assertEq(step(10, 100, 800), -20, 'over the sticky header: full speed up');
  assertEq(step(null, 100, 800), 0, 'no pointer yet: nothing');
  const wr = extractFunctionBody(src, 'wireReorder') || '';
  assert(/document\.addEventListener\("dragover", onDocDragOver\)/.test(wr), 'reads the pointer from a document dragover');
  assert(/stopScroll\(\);[\s\S]*row-dragging/.test(wr.slice(wr.indexOf('const finish'))), 'finish() stops the loop');
  assert(/!container\.contains\(dragging\)/.test(wr), 'a row rebuilt mid-drag stops the loop');
  assert(/document\.addEventListener\("dragend", stopScroll, true\)/.test(wr), 'a dragend anywhere stops it');
  assert(/\n\s+edgeScrollStep,\r?\n/.test(src), 'exported for tests');
});

test('race lock: one derivation for the Race column, a derived lock, a saved ✎ unlock (rmx5gn0ix)', () => {
  const rp = readSource('race-picker.js');
  const chosen = extractFunctionBody(rp, 'onRaceChosen') || '';
  assert(/const abilityMods = raceAbilityModsOf\(parsed, baseParsed\)/.test(chosen),
    'the writer reads the shared derivation');
  assert(/raceAbilityModsOf\(parsed, baseParsed\)/.test(extractFunctionBody(rp, 'raceFacts') || ''),
    'and so does raceFacts, which the lock reads: they cannot drift');
  assert(chosen.indexOf('raceModsUnlocked = false') >= 0
    && chosen.indexOf('raceModsUnlocked = false') < chosen.indexOf("el.value = am.modifier"),
    'a race pick re-locks before its writes recalc');
  assert(/if \(raceModsUnlocked\) out\._raceModsUnlocked = true/.test(rp), 'the unlock is saved, only when on');
  assert(/raceModsUnlocked = !!\(data && data\._raceModsUnlocked\);\s*\n?\s*const ret = origLoad/.test(rp.replace(/\r/g, '')),
    'and reset by every load (New Character passes {}) BEFORE the loader recalcs');
  assert(/racialAbilityColumn,/.test(rp) && /isRaceModsUnlocked:/.test(rp), 'race-picker exports the lock inputs');
  assert(/raceIndexGen\+\+/.test(rp), "the column cache drops when the race index is rebuilt (book filter)");
  const ch = readSource('character.js');
  const lock = extractFunctionBody(ch, 'syncRaceColumnLock') || '';
  assert(/RP\.racialAbilityColumn\(\)/.test(lock) && /el\.readOnly = locked/.test(lock), 'character.js derives the lock');
  assert(/keys\.every\(a => int\(\$\(`#\$\{a\}-race`\)\?\.value\) === int\(col\[a\]\)\)/.test(lock),
    'locked only while all six cells equal what the race writes');
  const recalcAt = ch.indexOf('function recalc(getAbilityMod');
  const callAt = ch.indexOf('syncRaceColumnLock();', recalcAt);
  assert(recalcAt > 0 && callAt > recalcAt && callAt < ch.indexOf('\n  function ', recalcAt + 10),
    'every recalc re-derives it');
  assert(/id="race-mods-unlock"/.test(readSource('index.html')), 'the ✎ is on the Race header');
});

test('race lock: the column the lock expects matches the writer for every race (rmx5gn0ix)', (db) => {
  // The writer and raceFacts share raceAbilityModsOf; this pins what it reads:
  // ability_mods rows, a variant's base's when it prints none (inheritFinal).
  const rows = db.exec("SELECT name, data FROM entry WHERE type='race'")[0].values;
  let withMods = 0;
  for (const [name, data] of rows) {
    const d = JSON.parse(data);
    for (const am of (Array.isArray(d.ability_mods) ? d.ability_mods : [])) {
      assert(am && typeof am.ability === 'string' && /^(str|dex|con|int|wis|cha)/i.test(am.ability),
        `${name}: ability_mods row names an ability (${JSON.stringify(am)})`);
      assert(am.modifier === null || Number.isInteger(am.modifier), `${name}: modifier is an int or null (nonability)`);
    }
    if (Array.isArray(d.ability_mods) && d.ability_mods.length) withMods++;
  }
  assert(withMods > 250, `races with structured mods: ${withMods}`);
});

test('resistance parser reads "class levels" (plural) and every race SR still parses (round 7)', (db) => {
  const D = loadDnd35WithSheet({});
  const p = (s, k) => JSON.stringify(D.parseResistance(s, k));
  assertEq(p('power resistance class levels + 14', 'power'), '{"base":14,"per":"level"}', 'pureblood PR (red before)');
  assertEq(p('spell resistance 25 + class levels', 'spell'), '{"base":25,"per":"level"}', 'mind flayer SR');
  assertEq(p('power resistance Hit Dice + 5', 'power'), '{"base":5,"per":"hd"}', 'XPH gith PR');
  assertEq(p('spell resistance 11 + class level', 'spell'), '{"base":11,"per":"level"}', 'the singular still reads');
  const vals = new Set();
  for (const [d] of db.exec("SELECT data FROM entry WHERE type='race'")[0].values) {
    const v = JSON.parse(d).spell_resistance;
    if (typeof v === 'string' && v.trim()) vals.add(v);
  }
  for (const v of vals) assert(D.parseResistance(`spell resistance ${v}`, 'spell'), `race SR "${v}" parses`);
  // Measured 2026-12-03: 6 distinct formula strings (the rest are ints).
  assert(vals.size >= 6, `distinct race SR strings: ${vals.size}`);
});

test('round 7 DB contract: applies_to labels, NOCASE race index, per_level class key (r7-db T2/T5)', (db) => {
  // formatBonuses words a scoped attack / damage row from applies_to (T5 moved
  // the printed scope out of `target`).
  const lk = readSource('lookup.js');
  const start = lk.indexOf('function formatBonuses(list)');
  const fb = new Function(`${lk.slice(start, lk.indexOf('\n  function renderRaceExtra', start))}; return formatBonuses;`)();
  assertEq(fb([{ bonus_type: 'attack', target: null, applies_to: 'melee', amount: 1, bonus_category: 'morale' }])[0],
    '+1 morale bonus on attack rolls (melee)', 'a melee-scoped attack row says so');
  assertEq(fb([{ bonus_type: 'damage', target: null, applies_to: 'all', amount: 2, bonus_category: 'luck' }])[0],
    '+2 luck bonus on damage rolls', 'applies_to all adds nothing');
  assert(/\(b\.target \|\| b\.applies_to\)/.test(readSource('creature-race-picker.js')), 'the dormant creature-race path keeps scoped rows');
  assert(/sc\.class && typeof ClassPicker !== 'undefined'/.test(readSource('buff-rules.js')),
    'a per_level row with a class key scales with that class level');
  // The race index: lift populate()'s query and its lower-cased first-wins rule
  // (line endings normalized, as for the power-picker query above).
  const rp = readSource('race-picker.js').replace(/\r\n/g, '\n');
  const pop = rp.slice(rp.indexOf('function populate()'));
  const call = pop.slice(pop.indexOf('DB.query(') + 'DB.query('.length, pop.indexOf(');'));
  const sql = new Function(`return (${call.split('\n').map(l => l.replace(/^\s*\/\/.*$/, '')).join('\n')});`)();
  const res = db.exec(sql)[0];
  const ci = (c) => res.columns.indexOf(c);
  const first = new Map();
  const has35 = new Set();
  for (const v of res.values) {
    const k = String(v[ci('name')]).toLowerCase();
    if (!first.has(k)) first.set(k, v[ci('version')]);
    if (v[ci('version')] === '3.5') has35.add(k);
  }
  const bad = [...first].filter(([k, ver]) => ver !== '3.5' && has35.has(k)).map(([k]) => k);
  assertEq(bad.join(', '), '', 'no race name resolves to a 3.0 printing while a 3.5 one exists (thri-kreen did)');
});

test('round 7 review: power index, filing, PP formatter, race lock, Move-to keys, autoscroll', (db) => {
  const pp = readSource('power-picker.js');
  const idx = extractFunctionBody(pp, 'rebuildIndex') || '';
  assert(/const seen = powerIndex\.get\(key\);[\s\S]*seen\.levelMap\[cls\] = lvl;[\s\S]*byClass\.get\(cls\)\.push\(\{ rec: seen/.test(idx),
    'every allowed printing adds the class lists only it carries (an Ardent keeps Discern Lies, Psionic)');
  // The union on the real DB: a class key carried only by an older printing of
  // a name must survive the newest-first dedupe.
  const rows = db.exec("SELECT e.name, json_extract(e.data,'$.level') FROM entry e LEFT JOIN book b ON b.name = e.source " +
    "WHERE e.type='power' ORDER BY e.name COLLATE NOCASE, CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, b.publication_date DESC, e.id")[0].values;
  const union = new Map();
  for (const [n, lj] of rows) {
    const k = n.toLowerCase();
    if (!union.has(k)) union.set(k, new Set());
    for (const c of Object.keys(JSON.parse(lj || '{}'))) union.get(k).add(c);
  }
  assert(union.get('discern lies, psionic').has('Justice') && union.get('discern lies, psionic').has('Psion/Wilder'),
    'the DB has both printings the union must keep');
  assert(/const comp = Object\.keys\(COMPOSITE_POWER_LISTS\)/.test(extractFunctionBody(pp, 'panelLevelFor') || ''),
    'Erudite / Ardent / Divine Mind expand to their lists before filing');
  const cp = readSource('class-picker.js');
  const cfp = extractFunctionBody(cp, 'classForCasterPanel') || '';
  assert(/for \(const s of castingSources\(\)\)/.test(cfp) && cfp.indexOf('castingSources') < cfp.indexOf('castsAsClass'),
    'the panel class comes from live casting sources; the unsaved marker is only a last resort');
  assert(/stacksIntoRealClass\(s, realNames\)[\s\S]*'\.psi-discipline'/.test(extractFunctionBody(cp, 'refreshVirtualCasters') || ''),
    'a stacked racial / monster psion gives its discipline to the real class panel');
  const D = loadDnd35WithSheet({});
  assertEq(D.formatPowerPoints({ level: { Cleric: 8, Mind: 7 } }), '', 'a spell the DB types as a power gets no invented cost');
  assertEq(D.formatPowerPoints({ level: { 'Psion/Wilder': 3, 'Psychic Warrior': 2 }, display: 'Visual', power_points: 5 }),
    'Psion/Wilder 5, Psychic Warrior 3', 'a per-class print the DB collapsed to one class\'s number is not "printed" against the other');
  assertEq(D.formatPowerPoints({ level: { 'Psion/Wilder': 5 }, display: 'Mental', power_points: 13 }), '9 (printed: 13)',
    'a print that is NO class\'s cost still shows (Crystal Body)');
  assertEq(D.formatPowerPoints({ level: { 'Psion/Wilder': 9 }, display: 'Visual', power_points: 17, xp_cost: '500 XP' }), '17, XP',
    'the book\'s XP flag is kept');
  const rp = readSource('race-picker.js');
  assert(/let abilityMods = null;\s*\n?\s*if \(modList\.length\)/.test(rp.replace(/\r/g, '')), 'no structured mods, no lock');
  assert(/if \(!raceModsUnlocked\) \{[\s\S]*racialAbilityColumn\(\)[\s\S]*el\.value = want/.test(rp), '✎ re-lock restores the race\'s values');
  assert(/aria-label/.test(extractFunctionBody(readSource('character.js'), 'syncRaceColumnLock') || ''), 'the ✎ has an accessible name');
  const fe = readSource('feats.js');
  assert(/if \(e\.key === "Enter"\)[\s\S]*commit\(\)/.test(fe) && /sel\.addEventListener\("change", \(\) => \{ if \(!viaKeys\) commit\(\); \}\)/.test(fe),
    'Move to…: keys choose, Enter moves; a pointer choice moves at once');
  const step = new Function(`${fe.match(/function edgeScrollStep[\s\S]*?\n  \}/)[0]}; return edgeScrollStep;`)();
  assertEq(step(150, 100, 200), 0, 'a window shorter than both bands: the middle holds still');
  assert(/document\.addEventListener\("dragleave", onDocDragLeave\)/.test(fe), 'leaving the window stops the scroll');
});

test('buffs: a "Knowledge (all)" skill row reaches the fixed Knowledge rows (round 7 merge)', () => {
  // skillKey maps "Knowledge (all)" to the base "knowledge"; the Knowledge
  // rows are fixed rows ("Knowledge (Arcana)") with no data-subtype-of, so the
  // row's key list must carry the base taken from its name. Found by RQ108 in
  // the browser after the merge: the +5 insight never arrived.
  const sk = readSource('skills.js');
  assert(/const nameBase = \(\(\/\^\(craft\|knowledge\|perform\|profession\)/.test(sk), 'the base comes from the row name');
  assert(/condBuffFor\(\["all", blKey, blBaseKey, nameBase\]/.test(sk), 'and joins the key list the buff rows are matched against');
});

test('racial psionics: level, counts and discipline arrive on a race pick; race PR reaches the box (round 7)', () => {
  const rp = readSource('race-picker.js');
  const spawn = extractFunctionBody(rp, 'spawnRacialCasterPanels') || '';
  assert(!/data\.manifesterLevel = rc\.level/.test(spawn), 'no untagged manifester-level seed (the setter would freeze it)');
  assert(/ClassPicker\.refreshVirtualCasters\(\)/.test(spawn), 'a powers panel is filled on the race pick');
  assert(/panel\.dataset\.racialDiscipline = String\(rc\.discipline\)/.test(spawn), 'the racial discipline is stamped');
  assert(/racialPowerResistance/.test(rp) && /function racialResistance\(kind\)/.test(rp), 'race PR getter');
  const sla = extractFunctionBody(rp, 'buildRaceSLAEntries') || '';
  assert(/!sl && !ownPsi && baseParsed/.test(sla), "a psionic race inherits no base spell-likes");
  const cp = readSource('class-picker.js');
  assert(/\n\s+refreshVirtualCasters,\r?\n/.test(cp), 'class-picker exports refreshVirtualCasters');
  assert(/discipline: sc\.discipline \|\| null/.test(cp) && /discipline: p\.dataset\.racialDiscipline \|\| null/.test(cp),
    'casts-as and racial sources carry the discipline');
  assert(/makeClassFieldSetter\(pp, v\.className\)\('\.psi-discipline'/.test(cp), 'and it is set through the marker-aware setter');
  assert(/power: \{[^}]*race: "racialPowerResistance"/.test(readSource('character.js')), 'the PR box reads race PR');
  const sp = readSource('spells.js');
  assert(/caster\.racialDiscipline = panel\.dataset\.racialDiscipline/.test(sp)
    && /panel\.dataset\.racialDiscipline = data\.racialDiscipline/.test(sp), 'the stamp round-trips (save stability #2)');
});

// ---- tests: colour themes (report rmwsarr50-8hoh) --------------------------

// Evaluate theme.js against a stub <html> + localStorage. `stored` seeds the
// preference as the <head> script would have found it.
function loadTheme(stored) {
  const attrs = {};
  const store = stored === undefined ? {} : { 'dnd35-theme': stored };
  const events = [];
  const root = {
    getAttribute: k => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    removeAttribute: k => { delete attrs[k]; },
  };
  const document = {
    documentElement: root, readyState: 'complete',
    querySelector: () => null, getElementById: () => null,  // no header: no button
    addEventListener() {}, dispatchEvent: e => { events.push(e); return true; },
  };
  const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; },
  };
  function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; }
  const window = { addEventListener() {} };
  // Run index.html's OWN <head> script first (the line that reads the stored
  // key), so the test and the page can't disagree about the default.
  const head = readSource('index.html').split(/\r?\n/)
    .find(l => l.includes("localStorage.getItem('dnd35-theme')"));
  assert(head, "index.html must apply the stored theme in a <head> script");
  new Function('document', 'localStorage', head)(document, localStorage);
  const Theme = new Function('window', 'document', 'localStorage', 'CustomEvent',
    readSource('theme.js') + '\n;return Theme;')(window, document, localStorage, CustomEvent);
  return { Theme, attrs, store, events, window };
}

test('theme: Graphite is the default; Navy (the original palette) is the absence of data-theme', () => {
  // Report rmx00pwxh-e9kk: "change default theme to graphite".
  const { Theme, attrs, store, events, window } = loadTheme();
  for (const fn of ['list', 'get', 'set']) {
    assert(typeof Theme[fn] === 'function', `theme.js: Theme.${fn} is missing.`);
  }
  assert(window.Theme === Theme, 'theme.js must also publish window.Theme.');
  const keys = Theme.list().map(t => t.key);
  assert(keys.includes('navy') && keys.includes('graphite'),
    `Theme.list() must include navy + graphite (got ${keys.join(', ')}).`);
  for (const t of Theme.list()) {
    assert(t.name && Array.isArray(t.swatch) && t.swatch.length,
      `Theme.list(): "${t.key}" needs a name and swatch colours for the menu.`);
  }
  Theme.list()[0].key = 'mutated';
  assert(Theme.list()[0].key === 'graphite', 'Theme.list() must return copies, default first.');

  assertEq(Theme.get(), 'graphite', 'fresh page, nothing stored');
  assertEq(attrs['data-theme'], 'graphite', 'the default must be applied by the <head> script');
  assert(!('dnd35-theme' in store), 'the default is not written to storage.');
  assertEq(Theme.set('no-such-theme'), false, 'unknown key must be refused');
  assertEq(Theme.get(), 'graphite', 'a refused key changes nothing');

  assertEq(Theme.set('navy'), true, 'set(navy)');
  assert(!('data-theme' in attrs), 'navy is the base palette: no attribute.');
  assertEq(store['dnd35-theme'], 'navy', 'a non-default choice persists under dnd35-theme');
  assertEq(Theme.get(), 'navy', 'get() after set(navy)');
  assert(events.some(e => e.type === 'theme-changed' && e.detail.key === 'navy'),
    'set() must dispatch theme-changed.');

  Theme.set('graphite');
  assertEq(attrs['data-theme'], 'graphite', 'back to the default sets its attribute.');
  assert(!('dnd35-theme' in store), 'back to the default clears the stored key.');
});

test('theme: a stored key survives a reload; one that names no theme falls back to Graphite', () => {
  const { Theme, attrs } = loadTheme('retired-theme');
  assertEq(Theme.get(), 'graphite', 'stale stored key');
  assertEq(attrs['data-theme'], 'graphite',
    'theme.js must replace a data-theme the <head> script applied for an unknown key.');
  const navy = loadTheme('navy');
  assertEq(navy.Theme.get(), 'navy', 'a stored navy survives the reload');
  assert(!('data-theme' in navy.attrs), 'a stored navy reloads with no attribute (no flash).');
  const ok = loadTheme('graphite');
  assertEq(ok.Theme.get(), 'graphite', 'a valid stored key survives the reload');
});

test('theme: every listed theme has a :root[data-theme] block in styles.css', () => {
  // Comments dropped: the stylesheet's own prose mentions :root[data-theme="..."].
  const css = readSource('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const { Theme } = loadTheme();
  for (const { key } of Theme.list()) {
    if (key === 'navy') continue;   // the base palette: the top of styles.css
    assert(css.includes(`:root[data-theme="${key}"]`),
      `styles.css has no :root[data-theme="${key}"] block: picking "${key}" ` +
      'would silently render the default palette.');
  }
  // The reverse: a block nobody can pick is dead weight or a missing entry.
  for (const m of css.matchAll(/:root\[data-theme="([^"]+)"\]/g)) {
    assert(Theme.list().some(t => t.key === m[1]),
      `styles.css styles data-theme="${m[1]}" but theme.js does not list it.`);
  }
  // A theme that overrides an accent must override its rgb twin too.
  for (const m of css.matchAll(/:root\[data-theme="([^"]+)"\]\s*\{([^}]*)\}/g)) {
    for (const base of ['accent', 'steel', 'gold', 'danger', 'success']) {
      const solid = new RegExp(`--${base}\\s*:`).test(m[2]);
      const trip = new RegExp(`--${base}-rgb\\s*:`).test(m[2]);
      assert(solid === trip,
        `theme "${m[1]}" overrides ${solid ? `--${base} without --${base}-rgb` : `--${base}-rgb without --${base}`}: ` +
        'solid uses and alpha tints would disagree.');
    }
  }
});

test('theme: the section-B JS colours read tokens, default value unchanged, gray in Graphite', () => {
  // RQ3 leftovers lead 8. Fourteen inline colours with no exact token still showed
  // violet / blue in Graphite (the save-migration banner, the bloodline violets, the
  // metamagic-preparer blues, the item familiar stripes). Each got a token at its old
  // literal, so the default theme renders exactly as before.
  const css = readSource('styles.css');
  const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
  const gi = css.indexOf(':root[data-theme="graphite"]');
  const graphite = css.slice(gi, css.indexOf('}', gi));
  const want = {
    'slate-2b3050': '#2b3050', 'slate-557': '#557', 'blue-79b': '#79b', 'blue-9bd': '#9bd',
    'blue-96b4ff-rgb': '150, 180, 255', 'blue-78b4e6-rgb': '120, 180, 230',
    'violet-8c6eb4-rgb': '140, 110, 180', 'violet-b39ddb': '#b39ddb', 'violet-b8d': '#b8d',
  };
  for (const [tok, val] of Object.entries(want)) {
    assert(rootBlock.includes(`--${tok}: ${val};`), `default :root must set --${tok}: ${val}`);
    const m = graphite.match(new RegExp(`--${tok}:\\s*([^;]+);`));
    assert(m, `Graphite must override --${tok}`);
    const v = m[1].trim();
    const gray = /^#([0-9a-f]{2})\1\1$/i.test(v) || /^(\d+),\s*\1,\s*\1$/.test(v);
    assert(gray, `Graphite --${tok} must be a gray, got ${v}`);
  }
  const gone = {
    'app.js': ['#2b3050', "#557;", '#557 ', '1px solid #557'],
    'bloodline.js': ['rgba(140,110,180', '#b39ddb'],
    'item-familiar.js': ['solid #79b', 'solid #b8d'],
    'metamagic-preparer.js': ['rgba(150,180,255', 'color:#9bd', 'rgba(120,180,230'],
  };
  for (const [f, lits] of Object.entries(gone)) {
    const src = readSource(f);
    for (const lit of lits) assert(!src.includes(lit), `${f} still has the literal ${lit}`);
  }
});

test('theme: applied before first paint, loaded by the module list', () => {
  const html = readSource('index.html');
  const head = html.slice(0, html.indexOf('</head>'));
  assert(/localStorage\.getItem\(\s*'dnd35-theme'\s*\)/.test(head) &&
    /setAttribute\(\s*'data-theme'/.test(head),
    'index.html <head> must apply the stored theme (localStorage dnd35-theme -> ' +
    'data-theme) before <body> paints, or every reload flashes the default palette.');
  assert(html.includes("'theme.js'"), 'index.html module loader is missing theme.js.');
});

test('save: the colour theme is a browser preference, never character data', () => {
  // The theme lives in localStorage only. If any collectData() picked it up,
  // loading someone else's character would change YOUR theme, and the DM's
  // pull of a shared save would too.
  const offenders = [];
  const files = fs.readdirSync(ROOT).filter(f => f.endsWith('.js'))
    .concat(fs.readdirSync(path.join(ROOT, 'homebrew')).filter(f => f.endsWith('.js'))
      .map(f => 'homebrew/' + f));
  for (const f of files) {
    if (f === 'theme.js') continue;
    const src = readSource(f);
    if (src.includes('dnd35-theme')) offenders.push(`${f}: mentions the dnd35-theme key`);
    let at = 0;
    while ((at = src.indexOf('function collectData(', at)) >= 0) {
      const body = extractFunctionBody(src.slice(at), 'collectData') || '';
      if (/\bTheme\.|data-theme|dataset\.theme/.test(body)) {
        offenders.push(`${f}: collectData reads the theme`);
      }
      at += 1;
    }
  }
  assert(offenders.length === 0, 'theme leaked toward a save: ' + offenders.join('; '));
});

// ---- Report queue round 3 (2026-11-23) --------------------------------------

function loadCharacterHeadless() {
  const src = fs.readFileSync(path.join(ROOT, 'character.js'), 'utf8');
  const doc = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener() {}, createElement: () => ({ style: {}, classList: { add() {} },
      setAttribute() {}, appendChild() {}, addEventListener() {} }) };
  return new Function('window', 'document', 'DND35', src + ';return Character;')({}, doc, {});
}

// Report rmwscx01x-akxp: "add (or substitute) other stat modifiers for grappling,
// similar to the weapon attack calculations". One term list, shared with companions.
test('grapple: ability terms default to Strength, and add or substitute', () => {
  const C = loadCharacterHeadless();
  const one = C.grappleTermsHtml(undefined);          // an older save: no key
  assertEq((one.match(/class="grp-abil"/g) || []).length, 1, 'absent key renders one term');
  assert(/value="STR" selected/.test(one), 'the one term is Strength');
  assertEq(C.grappleTermsHtml([]), '', 'a list the player emptied stays empty');
  const swapped = C.grappleTermsHtml(['dex', 'bogus']);
  assert(/value="DEX" selected/.test(swapped) && (swapped.match(/selected/g) || []).length === 1,
    'substituted DEX kept, unknown ability dropped');
  const holder = { querySelectorAll: () => [{ value: 'STR' }, { value: 'WIS' }] };
  const [sum, why] = C.grappleTermsTotal(holder, (a) => ({ STR: 3, WIS: 2 })[a]);
  assertEq(sum, 5, 'STR +3 and WIS +2 add');
  assertEq(why, 'STR +3, WIS +2', 'the breakdown names each term');
  const ch = fs.readFileSync(path.join(ROOT, 'character.js'), 'utf8');
  assert(/data\["grapple-abilities"\] = grappleTermsRead/.test(ch), 'collectData saves the terms');
  assert(/grappleTermsHtml\(data\["grapple-abilities"\]\)/.test(ch), 'loadData restores them');
  const comp = fs.readFileSync(path.join(ROOT, 'companion.js'), 'utf8');
  assert(/Character\.grappleTermsTotal\(/.test(comp) && /compGrappleAbilities = Character\.grappleTermsRead/.test(comp),
    'companion grapple uses the same helper and saves its terms');
  assert(!/const strMod = mod\("STR"\);/.test(comp), 'companion grapple no longer hard-codes Strength');
});

// Report rmwsd1q1u-fou5: creature abilities as search results (Ryan: abilities AS results).
test('lookup: creature abilities are their own searchable rows', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = L.creatureAbilityRows();
  assertGE(rows.length, 1000, 'distinct creature ability names');
  const grab = rows.find(r => r.name === 'Improved Grab');
  assert(grab, 'an Improved Grab row');
  assertGE(grab.centrality, 50, 'creatures with Improved Grab');
  const html = L.renderCreatureAbilityDetail(grab.id);
  assert(/data-see-also-id="\d+"/.test(html), 'each creature opens by id');
  assert(/lookup-ability-text/.test(html), 'each creature shows its own text');
  // Only on request: an ordinary search is not flooded with them.
  const plain = L.rankResults('improved grab').slice(0, 30);
  assert(!plain.some(e => e.type === 'creature_ability'), 'no ability rows without the chip or prefix');
  const asked = L.rankResults('ability:improved grab');
  assert(asked.length && asked[0].type === 'creature_ability' && asked[0].name === 'Improved Grab',
    `ability: prefix finds the row first (got ${asked[0] && asked[0].name})`);
});

// Entry flag fmwscv50v-3urb: creatures inherit their family, type and glossary rules
// (DB rule_links, apply_rule_links.py). Needs a DB built with the links.
test('lookup: a creature shows the rules it inherits', (db) => {
  const L = loadLookupReqRenderer(db);
  const red = lookupEntry(db, "type = 'creature' AND name = 'Red Dragon' AND source = 'Monster Manual'", []);
  assert(red && Array.isArray(red.rule_links), 'Red Dragon carries rule_links (rebuild the DB?)');
  const html = L.renderInheritedRules(red);
  assert(/Frightful Presence \(Ex\)/.test(html), 'frightful presence comes from Dragon, True');
  assert(/young adult or older dragon/.test(html), 'with the family section\'s own words');
  assert(/Dragon, True/.test(html) && /Dragon Type/.test(html) && /Fire Subtype/.test(html),
    'family, type and subtype blocks');
  assert(!/Paralysis \(Ex or Su\)/.test(html), 'an immunity list is not the Paralysis ability');
  assertEq(L.renderInheritedRules({ name: 'x' }), '', 'nothing for an entry without links');
});

// The psionic Mind Flayer grants POWER resistance (its SR became PR): the class's
// PR is pulled into #power-resistance the way SR is pulled into its box.
test('power resistance: one parser for SR and PR, and the PR box is derived like SR', (db) => {
  const D = new Function(readSource('data.js') + ';return DND35;')();
  assertEq(JSON.stringify(D.parseResistance('gains power resistance equal to 14 + its class level.', 'power')),
    '{"base":14,"per":"level"}', 'PR formula');
  assertEq(JSON.stringify(D.parseSpellResistance('spell resistance equal to 10 + its class level')),
    '{"base":10,"per":"level"}', 'SR unchanged');
  assertEq(D.parseResistance('spell resistance 20', 'power'), null, 'SR text is not PR');
  const ch = readSource('character.js');
  assert(/power: \{ el: "#power-resistance", marker: "fromPr", cp: "powerResistanceAt"/.test(ch),
    'the PR box is synced from ClassPicker.powerResistanceAt');
  assert(/syncPowerResistance\(\);/.test(ch), 'recalc syncs it');
  assert(/data\._prDerived = /.test(ch) && /if \(data\._prDerived\) prEl\.dataset\.fromPr = "1";/.test(ch),
    'the derived marker round-trips (save-stability #2)');
  const cp = readSource('class-picker.js');
  assert(/powerResistanceAt: \(classId, level\) =>/.test(cp), 'ClassPicker exposes powerResistanceAt');
});

// Report rmwsavxgc-bw67 (advancers advance non-class casting) + entry flag
// fmwscbj6l-c2wd (the homebrew psionic Mind Flayers that manifest as a psion).
test('class-picker: non-class casting sources are advancement targets', (db) => {
  const cp = fs.readFileSync(path.join(ROOT, 'class-picker.js'), 'utf8');
  assert(/function eligibleTargetsForType[\s\S]{0,400}advanceTargetPool\(\)/.test(cp),
    'eligible targets include virtual casters');
  assert(/function pickAdvanceTarget[\s\S]{0,300}advanceTargetPool\(\)/.test(cp),
    'the default pick sees them too');
  for (const kind of ["virtual: 'monster'", "virtual: 'race'", "virtual: 'panel'"]) {
    assert(cp.includes(kind), `virtualCasters covers ${kind}`);
  }
  assert(/stackedCasterLevels\(target\.className\)/.test(cp), 'a stacking source folds into the real class');
  // A class that casts AS another class is not itself a target (RQ37 caught the
  // psionic Mind Flayer being picked instead of its psion panel).
  assert(/function advanceTargetPool\(\) \{\s*return classPool\(\)\.filter\(e => !\(e\.classId && castsAsSpec\(e\.classId\)\)\)/.test(cp),
    'a casts-as class leaves the target pool');
  assert(/const stillEligible = \(name, types\) => advanceTargetPool\(\)\.some\(e =>/.test(cp)
      && (cp.match(/stillEligible\(/g) || []).length === 2,
    'refreshAdvanceTargets keeps a virtual target (one stillEligible over the target pool, both branches)');
  assert(/refreshVirtualCasters\(\);\s*applyCrossClassCasterLevels\(\);/.test(cp),
    'refreshAllSpellTabs levels the virtual panels');
  for (const f of ['live-publish.js', 'staff-use.js']) {
    assert(/Spells\.effectiveCasterLevel/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')),
      `${f} reads the advancer bonus through Spells.effectiveCasterLevel`);
  }
  for (const [name, n] of [['Mind Flayer (Psionic)', 15], ['Mind Flayer (Psionic, Crunched)', 11]]) {
    const e = lookupEntry(db, "type = 'class' AND name = ? AND source = 'Homebrew'", [name]);
    assert(e, `${name} ships (rebuild the DB?)`);
    assertEq(e.spellcasting && e.spellcasting.casts_as, 'psion', `${name} casts as`);
    assertEq(e.class_table.length, n, `${name} levels`);
    assertEq(e.class_table[n - 1].columns.casts_as_level, 9, `${name} manifests as psion 9 at the end`);
  }
});

// Reports rmwtpn3fr-jyd7 (advancers on non-class casting gate on casting type)
// and rmwtq20h6-3t11 (Quall's stale Spellthief tab), 2026-11-26. The functions
// run are lifted from class-picker.js by loadAdvancement; hand-added panels are
// stood in as virtual pool members typed the way handAddedPanelTypes types them.
const RQ4_SPECS = {
  Spellthief: { entry_type: 'class', class_type: 'arcane' },
  Wizard:     { entry_type: 'class', class_type: 'arcane' },
  'Any PrC':    { advancement: { types: ['any'], advances_all_levels: true } },
  'Arcane PrC': { advancement: { types: ['arcane'], advances_all_levels: true } },
  'Divine PrC': { advancement: { types: ['divine'], advances_all_levels: true } },
};
const handPanel = (types) => ({ className: 'Cleric (hand-added)', classId: null, level: 0,
  virtual: 'panel', casterType: 'spellcasting', types });

test('advancement: a hand-added panel is a target only for its casting type (rmwtpn3fr-jyd7)', () => {
  // [panel types, arcane advancer takes it, divine takes it, "any" takes it]
  for (const [types, arcane, divine, any] of [
      [[], false, false, true],                   // not set, nothing to infer
      [['divine'], false, true, true],
      [['arcane'], true, false, true],
      [['arcane', 'divine'], true, true, true]]) { // "Arcane and divine" (Ryan: Sha'ir-like)
    for (const [prc, want] of [['Arcane PrC', arcane], ['Divine PrC', divine], ['Any PrC', any]]) {
      const pool = [{ className: 'Wizard', classId: 3, level: 5 }];
      const A = loadAdvancement(RQ4_SPECS, pool, { virtualPool: [handPanel(types)] });
      const e = addAdvancer(A, pool, prc, 2);
      const names = A.eligibleTargetsForType(e, e.advancesTypes[0]).map(x => x.className);
      assertEq(names.includes('Cleric (hand-added)'), want,
        `${prc} and a panel typed ${JSON.stringify(types)}`);
    }
  }
  const cp = readSource('class-picker.js');
  assert(/const CASTING_TYPE_SETS = \{ arcane: \['arcane'\], divine: \['divine'\], both: \['arcane', 'divine'\] \};/.test(cp),
    'the select offers arcane, divine and both');
  assert(/const typed = handAddedPanelTypes\(p\);[\s\S]{0,200}types: typed\.types/.test(cp),
    'virtualCasters types a hand-added panel by handAddedPanelTypes, not as arcane AND divine');
  const sp = readSource('spells.js');
  assert(/class="sc-casting-type"[\s\S]{0,300}data\.castingType/.test(sp),
    'the template reads data.castingType (save-stability #3)');
  assert(/caster\.castingType = panel\.querySelector\("\.sc-casting-type"\)/.test(sp),
    'the collector saves it');
});

test('advancement: a re-typed panel leaves an advancer it no longer fits', () => {
  const panel = handPanel(['divine']);
  const pool = [{ className: 'Wizard', classId: 3, level: 5 }];
  const A = loadAdvancement(RQ4_SPECS, pool, { virtualPool: [panel] });
  const e = addAdvancer(A, pool, 'Divine PrC', 2);
  A.refreshAdvanceTargets(e);
  assertEq(e.advancesTargets.join(','), 'Cleric (hand-added)', 'the divine panel is the target');
  panel.types = ['arcane'];
  A.refreshAdvanceTargets(e);
  assertEq(e.advancesTargets[0], null, 'marked arcane, the divine advancer lets it go');
});

test('advancement: the default target can cast now (rmwtq20h6-3t11, Quall)', () => {
  // Spellthief 1 (no spells until 4th) beside a hand-added Cleric; an "any" advancer.
  const pool = [{ className: 'Spellthief', classId: 4, level: 1 }];
  const panel = handPanel(['divine']);
  const A = loadAdvancement(RQ4_SPECS, pool, { noSlots: ['Spellthief'], virtualPool: [panel] });
  assertEq(A.canCastNow(pool[0]), false, 'Spellthief 1 casts nothing yet');
  assertEq(A.canCastNow(panel), true, 'a hand-added panel casts');
  const e = addAdvancer(A, pool, 'Any PrC', 3);
  A.refreshAdvanceTargets(e);
  assert(e.perLevelChoice === true, 'two targets promote it');
  for (const s of e.advancementSlots) {
    assertEq(s.targets.join(','), 'Cleric (hand-added)', `L${s.prcLevel} defaults to the caster`);
  }
  // Preferred, not exclusive: alone, Spellthief is still an arcane advancer's target.
  const pool2 = [{ className: 'Spellthief', classId: 4, level: 1 }];
  const A2 = loadAdvancement(RQ4_SPECS, pool2, { noSlots: ['Spellthief'] });
  const e2 = addAdvancer(A2, pool2, 'Arcane PrC', 3);
  A2.refreshAdvanceTargets(e2);
  assertEq(e2.advancesTargets.join(','), 'Spellthief', 'the only arcane class is still advanced');
});

test('advancement: promotion keeps the whole-PrC pick in every slot', () => {
  // The pick is Spellthief (the only target); then a Wizard arrives, which the
  // default would prefer (it casts now). Promotion must not move the advancement.
  const pool = [{ className: 'Spellthief', classId: 4, level: 1 }];
  const A = loadAdvancement(RQ4_SPECS, pool, { noSlots: ['Spellthief'] });
  const e = addAdvancer(A, pool, 'Arcane PrC', 3);
  A.refreshAdvanceTargets(e);
  assertEq(e.advancesTargets.join(','), 'Spellthief', 'the whole PrC advances the spellthief');
  pool.splice(0, 0, { className: 'Wizard', classId: 3, level: 5 });
  A.refreshAdvanceTargets(e);
  assert(e.perLevelChoice === true, 'promoted');
  for (const s of e.advancementSlots) {
    assertEq(s.targets.join(','), 'Spellthief', `L${s.prcLevel} keeps the player's pick`);
  }
});

test('class-picker: hand-added target names drop the tab glyph, and saves migrate', () => {
  const cp = readSource('class-picker.js');
  const m = cp.match(/function cleanTargetName\(t\) \{[\s\S]*?\n  \}/);
  assert(m, 'cleanTargetName exists');
  const cleanTargetName = new Function(`${m[0]}; return cleanTargetName;`)();
  assertEq(cleanTargetName('Cleric× (hand-added)'), 'Cleric (hand-added)', "Quall's saved form");
  assertEq(cleanTargetName('Cleric (hand-added)'), 'Cleric (hand-added)', 'idempotent');
  assertEq(cleanTargetName('Wizard'), 'Wizard', 'a class name is untouched');
  assertEq(cleanTargetName(null), null, 'an empty slot stays empty');
  assert(/function casterTabName\(panel\) \{[\s\S]{0,300}btn\.textContent\.replace\('×', ''\)\.trim\(\)/.test(cp),
    'casterTabName reads the label the way the spells collector does');
  assert(/function hydrateStub\(stub\) \{[\s\S]{0,1200}s\.targets\.map\(cleanTargetName\)/.test(cp),
    'hydrateStub cleans saved slot targets');
  assert(/advancesTargets\.map\(cleanTargetName\)/.test(cp), 'and classic targets');
});

test('class-picker: a class panel with no spells is retired, and loads re-derive hand-added bonuses', () => {
  const cp = readSource('class-picker.js');
  assert(/if \(!sc\) \{ retireClassPanelWithoutSpells\(target, effLvl\); continue; \}/.test(cp),
    'refreshAllSpellTabs retires a class panel when the class has no spells at its effective level');
  assert(/function retireClassPanelWithoutSpells[\s\S]{0,500}if \(!panelHoldsPlayerEntries\(p\)\)/.test(cp),
    'only when the panel holds nothing the player made (Ryan: remove if untouched)');
  assert(/function reconcileClassPillars\(\) \{[\s\S]*?syncHandAddedPanels\(virtualCasters\(\)\);\s*renderClassList\(\);/.test(cp),
    'the post-load reconcile re-derives the hand-added panels and redraws the choosers');
  assert(/function reconcileClassPillars\(\) \{[\s\S]*?retireClassPanelWithoutSpells\(target, effLvl\);[\s\S]*?\n  \}/.test(cp),
    'and retires a stale class panel a save already holds (Quall)');
});

// Reports rmwtpze6r-9rlz (typing performance) and rmwvals5l-7nt5 (typing moves
// the window), 2026-11-26.
test('typing: a keystroke in a text field defers the recalc; code-driven input does not', () => {
  const src = readSource('app.js');
  assert(/if \(e\.isTrusted && isTextEntry\(target\)\) \{[\s\S]{0,200}typingRecalcTimer = setTimeout\(/.test(src),
    'only a TRUSTED input in a text field is deferred (tests and pickers dispatch input to recalc)');
  assert(/\} else \{\s*recalcAll\(\);\s*\}/.test(src), 'every other input recalcs at once');
  assert(/document\.addEventListener\("change", flushTypingRecalc\);/.test(src),
    "a field's change flushes a pending recalc");
  const m = src.match(/function isTextEntry\(el\) \{[\s\S]*?\n  \}/);
  assert(m, 'isTextEntry exists');
  const isTextEntry = new Function(`${m[0]}; return isTextEntry;`)();
  const el = (tag, type) => ({ tagName: tag, getAttribute: (k) => (k === 'type' ? type : null) });
  assertEq(isTextEntry(el('TEXTAREA')), true, 'textarea');
  assertEq(isTextEntry(el('INPUT', null)), true, 'untyped input is text');
  assertEq(isTextEntry(el('INPUT', 'text')), true, 'text input');
  assertEq(isTextEntry(el('INPUT', 'number')), false, 'a number recalcs at once');
  assertEq(isTextEntry(el('INPUT', 'checkbox')), false, 'a checkbox recalcs at once');
  assertEq(isTextEntry(el('SELECT')), false, 'a select recalcs at once');
});

test('typing: autoExpand holds the page height while it measures (rmwvals5l-7nt5)', () => {
  const src = readSource('app.js');
  const body = src.match(/function autoExpand\(el\) \{[\s\S]*?\n  \}/);
  assert(body, 'autoExpand exists');
  const b = body[0];
  const hold = b.indexOf('holder.style.minHeight = holder.offsetHeight');
  const collapse = b.indexOf('el.style.height = "auto"');
  const release = b.indexOf('holder.style.minHeight = heldMin');
  assert(hold >= 0 && collapse > hold && release > collapse,
    'the parent is held at its height BEFORE the collapse and released after the new height is set');
});

// Reports rmwtpoq5z-igax (grapple switcher layout), rmwvczl2a-4w47 (grapple
// bonuses from items), rmwv5hdb4-1s1g (arcane sight), 2026-11-26.
test('grapple: the ability switcher sits on the Misc Mod line, not in the Ability cell', () => {
  const html = readSource('index.html');
  const row = html.match(/<div class="grapple-row">[\s\S]*?\n          <\/div>/);
  assert(row, 'the grapple row exists');
  const r = row[0];
  const abilityCell = r.match(/<div class="field"[^>]*><label>Ability<\/label>[\s\S]*?<\/div>/);
  assert(abilityCell && !/grapple-abil-terms|<select/.test(abilityCell[0]),
    'the Ability cell holds only its value');
  const at = (s) => r.indexOf(s);
  assert(at('grapple-size') < at('grapple-break') && at('grapple-break') < at('grapple-feat'),
    'a line break after Size Mod');
  assert(at('grapple-misc') < at('grapple-abil-terms'), 'the switcher follows Misc Mod on its line');
  assert(at('grapple-meld') < at('grapple-item') && at('grapple-item') < at('grapple-misc'),
    'the Item box sits with the other bonuses');
});

test('grapple: worn items add a typed grapple bonus (rmwvczl2a-4w47)', () => {
  const eq = readSource('equipment.js');
  assert(/class="mi-grapple-toggle" \$\{data\.hasGrappleBonus \? "checked" : ""\}/.test(eq)
      && /data\.grappleBonus && data\.grappleBonus\.amount/.test(eq)
      && /data\.grappleBonus && data\.grappleBonus\.type/.test(eq),
    'the template reads hasGrappleBonus / grappleBonus back (save-stability #3)');
  assert(/item\.hasGrappleBonus = entry\.querySelector\("\.mi-grapple-toggle"\)/.test(eq)
      && /item\.grappleBonus = \{/.test(eq), 'the collector saves them');
  assert(/function getActiveGrappleBonus\(\) \{[\s\S]{0,700}\.mi-worn[\s\S]{0,700}DND35\.stackBonuses\(list\)/.test(eq),
    'only worn items count, stacked by the shared engine');
  assert(/getActiveGrappleBonus,/.test(eq), 'exported');
  assert(/bonuses\.grappleItem = \(typeof Equipment !== "undefined" && Equipment\.getActiveGrappleBonus\)/.test(readSource('app.js')),
    'collectActiveBonuses carries it');
  assert(/grappleMeld \+ grappleItem \+ expr\(\$\("#grapple-misc"\)\.value\)/.test(readSource('character.js')),
    'and the grapple total adds it');
});

test('senses: arcane sight is a sense the player can add (rmwv5hdb4-1s1g)', () => {
  assert(/\['arcane_sight', 'arcane sight', 'flag'\]/.test(readSource('senses.js')),
    'SENSE_KINDS offers arcane sight as a flag sense');
});

// Report rmwvb64xt-b2gd (reorder feats and special abilities), 2026-11-26.
test('reorder: feat and special-ability rows carry a handle; level-ups update class rows in place', () => {
  const fe = readSource('feats.js');
  assert(/div\.prepend\(makeDragHandle\(\)\);/.test(fe), 'feat rows get a handle');
  assert(/div\.appendChild\(makeDragHandle\(\)\);\s*div\.appendChild\(ta\);/.test(fe),
    'special-ability rows get one too');
  assert(/function isDerivedRow\(row\) \{[\s\S]{0,200}fromSoulmeld[\s\S]{0,80}fromClassFeat[\s\S]{0,80}fromBloodline/.test(fe),
    'rows rebuilt on load (soulmeld / class / bloodline bonus feats) do not move');
  const css = readSource('styles.css');
  assert(/\.feat-row\[data-from-class-feat="1"\] > \.row-drag/.test(css), 'and show no handle');
  const cp = readSource('class-picker.js');
  const body = cp.match(/function populateSpecialAbilities[\s\S]*?\n  \}/);
  assert(body, 'populateSpecialAbilities exists');
  assert(/const same = \(oldByKey\.get\(featureKey\(label\)\) \|\| \[\]\)\.find/.test(body[0])
      && /for \(const row of oldRows\) if \(!keptRows\.has\(row\)\) row\.remove\(\);/.test(body[0]),
    'it matches each feature to its row by name and removes only what the class no longer grants');
  const m = cp.match(/const featureKey = \(label\) => [\s\S]*?\.trim\(\);/);
  const featureKey = new Function(`${m[0]} return featureKey;`)();
  assertEq(featureKey('Sneak attack +2d6'), featureKey('Sneak attack +4d6'), 'a scaling feature is one feature');
  assertEq(featureKey('trap sense +1'), featureKey('Trap sense +2'), 'case and step set aside');
  assert(featureKey('Uncanny dodge') !== featureKey('Improved uncanny dodge'), 'a different feature is not');
});

// Report rmwvb6vkn-hs0e (creature and class abilities in the special-ability
// picker), 2026-11-26.
test('special-ability-picker: creature abilities and class features, by printing', (db) => {
  const src = readSource('special-ability-picker.js');
  for (const k of ["trick:", "creature:", "feature:"]) assert(src.includes(k), `the picker offers kind ${k}`);
  assert(/FROM entry WHERE type IN \('creature', 'npc'\)/.test(src), 'creature abilities come from creatures and npcs');
  assert(/FROM entry WHERE type IN \('class', 'prc'\)/.test(src), 'class features from classes and prestige classes');
  assert((src.match(/if \(!allowed\(m\)\) continue;/g) || []).length === 2, 'both honour the book filter');
  // The row text: a class feature never takes the "[Class N]" form class-picker
  // rewrites on a level-up.
  const fm = src.match(/function formatMember\(kind, g, m\) \{[\s\S]*?\n  \}/);
  const formatMember = new Function(`${fm[0]}; return formatMember;`)();
  const creatureRow = formatMember('creature', { name: 'Improved Grab' },
    { owner: 'Kraken', kind: 'Ex', text: 'To use this ability…', source: 'Monster Manual' });
  // Round 6 (report rmx3ypa7x-j3zs): the row is the name only; the source is
  // the pin's (pinFor), and the text is behind the ⓘ.
  assertEq(creatureRow, '[Kraken] Improved Grab (Ex)', 'the creature row is its name, nothing else');
  const featureRow = formatMember('feature', { name: 'Evasion' },
    { owner: 'Rogue', kind: '', text: 'A rogue…', source: "Player's Handbook" });
  assertEq(featureRow.split('\n')[0], '[Rogue, class feature] Evasion', 'class head');
  assert(!featureRow.startsWith('[Rogue '), "class-picker's own-row prefix never matches it");
  const fe = readSource('feats.js');
  assert(/\^\\\[\(\[\^\\\]\]\+\?\), class feature\\\]/.test(fe), 'the ⓘ resolves the class-feature form');
  assert(/ORDER BY CASE WHEN source = \? THEN 0 ELSE 1 END/.test(fe), 'at the printing the row names');
  // The data the picker groups: real counts, so a broken query reads as red.
  const sa = execAll(db, "SELECT COUNT(*) AS n FROM entry WHERE type IN ('creature','npc') " +
    "AND json_extract(data, '$.special_abilities') IS NOT NULL")[0].n;
  assertGE(sa, 2000, 'creatures and npcs with special abilities');
  const evasion = execAll(db, "SELECT COUNT(DISTINCT e.id) AS n FROM entry e, json_each(e.data, '$.class_features') f " +
    "WHERE e.type IN ('class','prc') AND lower(json_extract(f.value, '$.name')) LIKE 'evasion%'")[0].n;
  assertGE(evasion, 15, 'Evasion has many class printings');
});

// Report rmwvflvo4-58xe (the lookup docked beside the sheet), 2026-11-26.
test('lookup: docks beside the sheet; the dock is a browser preference, never a save', () => {
  const lk = readSource('lookup.js');
  assert(/const DOCK_KEY = 'dnd35-lookup-dock';/.test(lk), 'the preference has its own localStorage key');
  assert(/document\.body\.classList\.toggle\('lookup-docked', on && isOpen\(\)\)/.test(lk)
      && /function close\(\) \{[\s\S]{0,200}document\.body\.classList\.remove\('lookup-docked'\)/.test(lk),
    'the sheet reflows only while the docked panel is open');
  assert(/else if \(dock\.docked && !modalEl\.contains\(document\.activeElement\)\) \{/.test(lk),
    'Ctrl+K from the sheet returns to a docked search instead of closing it');
  const css = readSource('styles.css');
  assert(/\.lookup-modal\.docked \.lookup-backdrop \{ display: none; \}/.test(css), 'no backdrop when docked');
  assert(/body\.lookup-docked \{ margin-right: var\(--lookup-dock-w/.test(css), 'the sheet makes room');
  const offenders = [];
  for (const f of fs.readdirSync(ROOT).filter(f => f.endsWith('.js'))) {
    if (f === 'lookup.js') continue;
    if (readSource(f).includes('dnd35-lookup-dock')) offenders.push(f);
  }
  assert(offenders.length === 0, 'the dock key leaked outside lookup.js: ' + offenders.join(', '));
  let at = 0;
  while ((at = lk.indexOf('function collectData(', at)) >= 0) {
    assert(!/dock/i.test(extractFunctionBody(lk.slice(at), 'collectData') || ''), 'a lookup collector reads the dock');
    at += 1;
  }
});

// RQ4 deferrals (Ryan, 2026-11-26: "take care of the deferred stuff").
test('timeline: reordering feats does not move them between levels of an automatic timeline', () => {
  const src = readSource('app.js');
  assert(/keepPlacedFeatOrder\(tlFeats\.regular, existing\)/.test(src),
    'the automatic reconstruct keeps placed feats at their levels');
  const m = src.match(/function keepPlacedFeatOrder\(names, history\) \{[\s\S]*?\n  \}/);
  const keep = new Function(`${m[0]}; return keepPlacedFeatOrder;`)();
  const history = [{ level: 1, feats_taken: ['Power Attack'] }, { level: 3, feats_taken: ['Cleave'] },
                   { level: 6, feats_taken: ['Toughness'] }];
  // The player dragged Toughness to the top and added Dodge.
  assertEq(keep(['Toughness', 'Power Attack', 'Cleave', 'Dodge'], history).join(','),
    'Power Attack,Cleave,Toughness,Dodge', 'placed feats keep their levels; the new one follows');
  assertEq(keep(['Cleave', 'Dodge'], []).join(','), 'Cleave,Dodge', 'no timeline yet: list order');
});
test('advancement: a slot that loses its target takes the default; a hand-emptied one stays', () => {
  const panel = handPanel(['divine']);
  const pool = [{ className: 'Cleric', classId: 5, level: 5 }];
  const specs = Object.assign({ Cleric: { entry_type: 'class', class_type: 'divine' } }, RQ4_SPECS);
  const A = loadAdvancement(specs, pool, { virtualPool: [panel] });
  const e = addAdvancer(A, pool, 'Divine PrC', 2);
  A.refreshAdvanceTargets(e);
  assert(e.perLevelChoice === true, 'two divine targets: per-level slots');
  e.advancementSlots.forEach(s => { s.targets = ['Cleric (hand-added)']; });
  e.advancementSlots[1].targets = [];              // the player emptied this one
  panel.types = ['arcane'];                        // ...and re-typed the panel
  A.refreshAdvanceTargets(e);
  assertEq(e.advancementSlots[0].targets.join(','), 'Cleric', 'the slot that lost the panel takes the default');
  assertEq(e.advancementSlots[1].targets.length, 0, 'the slot the player emptied stays empty');
});
test('companion: a nonability stays null, its modifier is +0, and it round-trips', () => {
  const src = readSource('companion.js');
  assert(/const has = \(k\) => base\[k\] != null;/.test(src)
      && /CON: has\('Con'\) \? base\.Con : null,/.test(src),
    "AUTO keeps a creature's null ability null (it used to write base.Con || 0)");
  assert(/const mod = \(ab\) => \(non\(ab\) \? 0 : abilMod\(score\(ab\)\)\);/.test(src),
    'a nonability modifier is +0 (MM p.312), not the -5 an empty box reads as');
  assert(/class="comp-nonability" data-ab="\$\{ab\}"\$\{non \? " checked" : ""\}/.test(src)
      && /d\[`comp-\$\{ab\.toLowerCase\(\)\}-nonability`\] = !!panel\.querySelector/.test(src),
    'the toggle is built from the save and collected into it (save-stability #3)');
  assert((src.match(/const mindless = intTotal == null;/g) || []).length === 2,
    'both HD summaries treat a creature with no Int as mindless (no skills, no feats)');
});

test('senses: the list knows every vision key the DB carries', (db) => {
  const src = readSource('senses.js');
  const kinds = new Set([...src.matchAll(/\['([a-z_]+)', '[^']+', '(?:range|mult|flag)'\]/g)].map(m => m[1]));
  assert(/\['superior_low_light_vision', 'superior low-light vision', 'mult'\]/.test(src),
    'superior low-light vision is a multiplier (shadar-kai x4)');
  assert(/\['see_in_darkness', 'see in darkness', 'flag'\]/.test(src), 'see in darkness is a flag');
  const keys = new Set();
  for (const r of execAll(db, "SELECT data FROM entry WHERE json_extract(data, '$.senses') IS NOT NULL")) {
    const v = JSON.parse(r.data).senses;
    if (Array.isArray(v)) v.forEach(s => s && s.sense && keys.add(s.sense));
  }
  const missing = [...keys].filter(k => !kinds.has(k));
  assertEq(missing.join(','), '', 'every list-shaped sense key in the DB has a SENSE_KINDS entry');
});

// DB 2026-11-26: a creature's printed Senses line ("blindsight 60 ft.; Listen +4,
// Spot +4") is `senses_line`, verbatim, and `senses` is its rows. The panel shows the
// line once, after Init, because the line carries the Listen / Spot the rows do not;
// without a line, the rows, worded as printed. An older blob holds the line in
// `senses` itself, and this holds there too.
test('lookup: a creature shows its Senses once, the printed line when there is one', (db) => {
  const L = loadLookupReqRenderer(db);
  const rows = execAll(db,
    "SELECT name, source, type, data FROM entry WHERE type IN ('creature', 'npc') " +
    "AND json_extract(data, '$.senses') IS NOT NULL");
  assert(rows.length > 700, `expected the creature/npc senses carriers, found ${rows.length}`);
  const bad = [];
  let lines = 0;
  for (const r of rows) {
    const d = JSON.parse(r.data);
    const html = L.renderDetailHtml(d, r.type);
    const n = (html.match(/<b>Senses:<\/b>/g) || []).length;
    const line = typeof d.senses_line === 'string' ? d.senses_line
      : (typeof d.senses === 'string' ? d.senses : '');
    if (line) lines++;
    const expectRow = line || (Array.isArray(d.senses) && d.senses.length);
    if (n !== (expectRow ? 1 : 0)) bad.push(`${r.name} [${r.source}]: ${n} Senses rows`);
    else if (line && !html.includes(`<b>Senses:</b> ${lookupEsc(line)}`)) bad.push(`${r.name}: line not verbatim`);
    else if (/low-light-vision|\[object Object\]|Senses line:/i.test(html)) bad.push(`${r.name}: leaked`);
  }
  assert(lines > 450, `expected the printed Senses lines, found ${lines}`);
  assert(!bad.length, `${bad.length} of ${rows.length}: ${bad.slice(0, 5).join('; ')}`);
});

// ---- Report queue round 5 (2026-11-27) ------------------------------------

// rmwyfar98-egqo: "character audit should check total spell slots directly
// rather than summing individual fields". The audit re-added the columns and
// left out Extra slots (and the bonus-slot castability gate); the live bus did
// the same and left out Item Familiar slots. Spells.levelSlots is now THE
// computation and every reader calls it.
test('slots: the audit, the live bus and the Prepared counter read Spells.levelSlots', () => {
  const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');
  const sp = readSource('spells.js');
  const ls = strip(extractFunctionBody(sp, 'levelSlots') || '');
  assert(ls, 'spells.js must define levelSlots');
  for (const k of ['sc-per-day', 'sc-bonus', 'sc-domain-slots', 'sc-specialist-slots', 'sc-extra', 'sc-used']) {
    assert(ls.includes(k), `levelSlots must read .${k}`);
  }
  assert(/perDayIsPrintedZero/.test(ls) && /castable \? bonus : 0/.test(ls),
    'levelSlots keeps the bonus-slot castability gate (and the printed-0 exception)');
  assert(/ifam/.test(ls), 'levelSlots counts Item Familiar slots');
  assert(/^\s*levelSlots,\s*$/m.test(sp.replace(/\r\n/g, '\n')), 'Spells must export levelSlots');
  const rc = strip(extractFunctionBody(sp, 'recalc') || '');
  assert(/levelSlots\(panel, i, ifamBonusesByLevel\)/.test(rc),
    'the slot table itself must use levelSlots (one computation)');
  assert(!/perDay \+ effectiveBonus/.test(rc), 'recalc must not keep its own copy of the sum');
  const upc = strip(extractFunctionBody(sp, 'updatePreparedCount') || '');
  assert(/levelSlots\(panel, lvl\)\.total/.test(upc), 'the Prepared counter fallback must use levelSlots');
  const au = strip(extractFunctionBody(readSource('audit.js'), 'snapshot') || '');
  assert(/Spells\.levelSlots\(panel, i\)/.test(au), 'the audit must read Spells.levelSlots');
  assert(!/sc-per-day|sc-bonus|sc-domain-slots|sc-specialist-slots/.test(au),
    'the audit must not re-add the slot columns itself');
  const lp = readSource('live-publish.js');
  assert(/Spells\.levelSlots\(p, /.test(lp) && /item_familiar: ifam/.test(lp),
    'the live bus capacity must be Spells.levelSlots, with its Item Familiar part published');
});

// rmwyfdxt0-a9rm: with "Picker follows level tab" ticked, moving to another
// level clears the name typed for the old one. One helper, three pickers.
test('pickers: following the level tab to another level clears the picker name', () => {
  const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');
  const pr = strip(readSource('picker-results.js'));
  assert(/function followLevelTab\(panel, levelInput, nameInput\)/.test(pr),
    'followLevelTab takes the picker name input');
  const sync = pr.slice(pr.indexOf('const sync = () =>'), pr.indexOf("cb.addEventListener('change'"));
  assert(/levelInput\.value = lvl;[\s\S]*nameInput\.value = ''/.test(sync),
    'sync clears the name AFTER moving the level (and only when it moved: the early return above)');
  assert(/if \(levelInput\.value === lvl\) return;/.test(sync), 'a tab on the shown level changes nothing');
  for (const [f, v] of [['spell-picker.js', 'spellInput'], ['power-picker.js', 'pwrIn'],
                        ['maneuver-picker.js', 'manIn']]) {
    assert(new RegExp(`followLevelTab\\(panel, \\w+, ${v}\\)`).test(readSource(f)),
      `${f} must pass its name input (${v}) to followLevelTab`);
  }
});

// rmwyawv9b-gmqb: a range on true seeing; Ryan: every yes/no sense takes an
// optional one (the DB prints true seeing 120 ft., scent 30 ft. and see in
// darkness 60 ft., which the Senses block and the race panel dropped).
test('senses: a yes/no sense shows a range when it has one, and the manual row takes one', () => {
  const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');
  const sn = readSource('senses.js');
  const d = strip(extractFunctionBody(sn, 'describe') || '');
  assert(/return r\.range_ft \? `\$\{label\} \$\{r\.range_ft\} ft\.` : label;/.test(d),
    'describe(): a flag sense with range_ft reads "true seeing 120 ft."');
  const r = strip(extractFunctionBody(sn, 'render') || '');
  assert(!/sense-noval/.test(r) && /sense-val-optional/.test(r),
    'every manual row has a value box; a flag sense\'s is the optional range');
  assert(/else if \(v\) m\.range_ft = v;\s*else delete m\.range_ft;/.test(strip(sn)),
    'an emptied optional range is no range');
  const fs = strip(extractFunctionBody(readSource('race-picker.js'), 'formatSenses') || '');
  assert(!/case 'scent':/.test(fs) && /default:[\s\S]*range_ft/.test(fs),
    'the race panel shows a printed range on scent and every other sense');
});

// rmwyljye0-c07f: add or swap the ability on a save, like grapple's. Ryan: the
// automatic ones (Divine Grace) show, locked and named.
test('saves: each save has an ability term list, saved and loaded, with automatic terms shown', () => {
  const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');
  const ch = strip(readSource('character.js'));
  assert(/function abilityTerms\(prefix, def, title\)/.test(ch), 'one term-list widget');
  assert(/const GRAPPLE_TERMS = abilityTerms\("grp", "STR"/.test(ch), 'grapple uses it');
  assert(/SAVE_TERMS\[s\.prefix\] = abilityTerms\("save", s\.ability/.test(ch), 'the saves use it');
  assert(/data\[`\$\{prefix\}-abilities`\] = SAVE_TERMS\[prefix\]\.read/.test(ch), 'collectData saves each list');
  assert(/h\.innerHTML = SAVE_TERMS\[prefix\]\.html\(data\[`\$\{prefix\}-abilities`\]\)/.test(ch),
    'loadData re-renders each list on EVERY load (an absent key = the default ability)');
  assert(/SAVE_TERMS\[prefix\]\.total\(holder, getAbilityMod\)/.test(ch), 'the total reads the list');
  assert(/renderSaveAutoTerms\(prefix, auto\b/.test(ch) && /b\.linked_ability/.test(ch),
    'ability-linked rows (Divine Grace) are shown as automatic terms');
  for (const p of ['fort', 'ref', 'will']) {
    const html = readSource('index.html');
    for (const id of [`${p}-abil-terms`, `${p}-abil-add`, `${p}-abil-auto`, `${p}-abil-caption`]) {
      assert(html.includes(`id="${id}"`), `index.html must have #${id}`);
    }
  }
  // The marker the display reads survives resolution and categorization.
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const dg = DND35.resolveAbilityLinkedBonus({ bonus_type: 'save', target: 'all', amount: null,
    bonus_category: 'untyped', condition: null, scaling: { kind: 'ability', ability: 'cha' } },
    () => 3);
  assertEq(dg.linked_ability, 'CHA', 'a resolved ability-linked row names its ability');
  const cat = DND35.categorizeSaveBonuses([Object.assign({ source: 'Divine Grace' }, dg)]);
  for (const s of ['fort', 'ref', 'will']) {
    assertEq(cat.direct[s][0].linked_ability, 'CHA', `${s}: linked_ability passes through`);
    assertEq(cat.direct[s][0].source, 'Divine Grace', `${s}: source passes through`);
    assertEq(cat.direct[s][0].amount, 3, `${s}: amount`);
  }
});

// rmwyarhes-bcsa (and Ryan's ruling): race, feat, template, class and trait
// ability-check bonuses reach the Check-bonuses strip; the ones the book says
// cover the ability's skills reach those skills.
test('ability checks: the categorizer, the collector and their two readers', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const c = DND35.categorizeAbilityCheckBonuses([
    { bonus_type: 'ability_check', target: 'Str', amount: 4, bonus_category: 'untyped', condition: null },
    { bonus_type: 'ability_check', target: 'Con', amount: 4, bonus_category: 'untyped', condition: 'to hold your breath' },
    { bonus_type: 'ability_check', target: 'Cha', amount: 2, bonus_category: 'circumstance', condition: null, includes_ability_skills: true },
    { bonus_type: 'ability_check', target: 'all', amount: 4, bonus_category: 'racial', condition: 'to resist bull rush' },
    { bonus_type: 'ability_check', target: 'Constitution', amount: 1, condition: null },      // older blob
    { bonus_type: 'ability_check', target: 'resist bull rush or trip', amount: 4, condition: null }, // unreadable
    { bonus_type: 'ability_check', target: 'Str', amount: 2, condition: null, target_scope: 'allies' },
    { bonus_type: 'skill', target: 'Str', amount: 9, condition: null },
  ]);
  assertEq(c.direct.map(r => `${r.ability}${r.amount}${r.skills ? 's' : ''}`).join(','), 'STR4,CHA2s,CON1',
    'always-on rows, the skills flag kept, an older spelling read, prose and allies left out');
  assertEq(c.situational.map(r => `${r.ability}${r.amount}:${r.condition}`).join(','),
    'CON4:to hold your breath,ALL4:to resist bull rush', 'conditional rows keep their condition');
  // The collector merges each module's getter, tagged by source.
  const g = globalThis;
  const saved = {};
  for (const m of ['RacePicker', 'TemplatePicker', 'Feats', 'ClassPicker', 'TraitPicker']) saved[m] = g[m];
  try {
    g.RacePicker = { getActiveAbilityCheckBonuses: () => ({ direct: [{ ability: 'ALL', amount: 4, source: 'Dwarf' }], situational: [] }) };
    g.Feats = { getActiveAbilityCheckBonuses: () => ({ direct: [], situational: [{ ability: 'CON', amount: 4, source: 'Endurance' }] }) };
    g.ClassPicker = { getActiveAbilityCheckBonuses: () => { throw new Error('mid-load'); } };
    delete g.TemplatePicker; delete g.TraitPicker;
    const all = DND35.collectAbilityCheckBonuses();
    assertEq(all.direct.length + ':' + all.situational.length, '1:1', 'merged; a throwing module is skipped');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete g[k]; else g[k] = v; }
  }
  const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');
  for (const f of ['race-picker.js', 'template-picker.js', 'feats.js', 'class-picker.js', 'trait-picker.js']) {
    const src = readSource(f);
    assert(/function getActiveAbilityCheckBonuses\(\)/.test(src) &&
           /^\s*getActiveAbilityCheckBonuses,\s*$/m.test(src.replace(/\r\n/g, '\n')),
      `${f} must define and export getActiveAbilityCheckBonuses`);
  }
  assert(/DND35\.collectAbilityCheckBonuses\(\)/.test(strip(extractFunctionBody(readSource('character.js'), 'renderAbilityCheckBonuses') || '')),
    'the Check-bonuses strip reads every source');
  const sk = strip(readSource('skills.js'));
  assert(/DND35\.collectAbilityCheckBonuses\(\)/.test(sk) && /if \(!b\.skills\) continue;/.test(sk)
    && /\+ checkAbilBonus\b/.test(sk) && /chip\(checkAbilBonus, "check"/.test(sk),
    'skills add an "<ability>-based checks" bonus to that ability\'s skills, with a chip');
});

// The DB half of the same ruling (DB 2026-11-27): every ability_check row has a
// target the sheet can read. 97 rows on the old blob were prose ("resist bull
// rush or trip"), null, or a grapple / disarm / dispel check wearing the type.
test('ability checks: every ability_check row in the DB is one the sheet can read', (db) => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const rows = execAll(db, "SELECT type, name, source, data FROM entry WHERE data LIKE '%ability_check%'");
  let n = 0;
  const bad = [];
  for (const r of rows) {
    const d = JSON.parse(r.data);
    const all = [].concat(d.bonuses || [],
      ...(Array.isArray(d.class_features) ? d.class_features.map(f => (f && f.bonuses) || []) : []));
    for (const b of all) {
      if (!b || b.bonus_type !== 'ability_check') continue;
      n++;
      if (!['Str', 'Dex', 'Con', 'Int', 'Wis', 'Cha', 'all'].includes(b.target)) {
        bad.push(`${r.name} [${r.source}]: ${JSON.stringify(b.target)}`);
        continue;
      }
      const c = DND35.categorizeAbilityCheckBonuses([b]);
      if (b.amount && DND35.flatBonusRowOk(b) && c.direct.length + c.situational.length !== 1) {
        bad.push(`${r.name}: not categorized`);
      }
    }
  }
  assert(n > 150, `expected the ability_check rows, found ${n}`);
  assert(!bad.length, `${bad.length} of ${n} unreadable: ${bad.slice(0, 5).join('; ')}`);
});

// rmwyaqbzu-p33 / rmwyarhes-bcsa: the two reported feats reach their
// situational destinations, read through the sheet's own categorizers.
test('feats: Combat Casting and Endurance reach the situational notes', (db) => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const rowsOf = (name) => {
    const r = execAll(db, "SELECT data FROM entry WHERE type='feat' AND name=? AND " +
      "source='Player''s Handbook (Premium Edition)'", [name])[0];
    assert(r, `${name} missing`);
    return (JSON.parse(r.data).bonuses || []).map(b => Object.assign({ source: name }, b));
  };
  const cc = DND35.categorizeSkillBonuses(rowsOf('Combat Casting'));
  assert(cc.situational.some(s => s.skill === 'Concentration' && s.amount === 4 && /defensive/.test(s.condition)),
    'Combat Casting: +4 Concentration, on the defensive or grappling, as a Concentration note');
  assertEq(Object.keys(cc.direct).length, 0, 'and never in the always-on total');
  const en = rowsOf('Endurance');
  const sv = DND35.categorizeSaveBonuses(en);
  assertEq(sv.situational.filter(s => s.save === 'fort' && s.amount === 4).length, 2,
    'Endurance: both Fortitude halves in the situational saves');
  assertEq(DND35.categorizeSkillBonuses(en).situational.filter(s => s.skill === 'Swim').length, 1,
    'Endurance: the Swim half on Swim');
  assertEq(DND35.categorizeAbilityCheckBonuses(en).situational.filter(s => s.ability === 'CON').length, 4,
    'Endurance: the four Constitution checks in the Check-bonuses list');
});

// ---- RQ5 deferrals (2026-11-27) ------------------------------------------

test('grapple: size rows stay out; feats use DB rows, the table only as a fallback', (db) => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const c = DND35.categorizeGrappleBonuses([
    { bonus_type: 'grapple', target: null, amount: 4, bonus_category: 'size', condition: 'Large size' },
    { bonus_type: 'grapple', target: null, amount: -4, bonus_category: 'size', condition: null },
    { bonus_type: 'grapple', target: null, amount: 2, bonus_category: 'racial', condition: null, source: 'Domovoi' },
    { bonus_type: 'grapple', target: null, amount: 4, bonus_category: 'untyped', condition: 'to escape a grapple or pin' },
    { bonus_type: 'skill', target: 'Climb', amount: 2, condition: null },
  ]);
  assertEq(c.direct.map(b => `${b.amount}${b.bonus_category}`).join(','), '2racial',
    'size rows (the grapple row derives size itself) and other types are left out');
  assertEq(c.situational.length, 1, 'the conditional one is a note');
  const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');
  const ft = strip(extractFunctionBody(readSource('feats.js'), 'getActiveGrappleBonuses') || '');
  assert(/withRow\.has\(feat\.toLowerCase\(\)\)/.test(ft),
    'the Improved Grapple table applies only to a feat with no DB grapple row (never both)');
  for (const f of ['race-picker.js', 'template-picker.js', 'feats.js', 'class-picker.js', 'trait-picker.js']) {
    assert(/^\s*getActiveGrappleBonuses,\s*$/m.test(readSource(f).replace(/\r\n/g, '\n')),
      `${f} must export getActiveGrappleBonuses`);
  }
  assert(/DND35\.collectGrappleBonuses\(\)/.test(readSource('character.js')),
    'the grapple row reads every source');
  // Every non-size grapple row a character can carry is read.
  const rows = execAll(db, "SELECT type, data FROM entry WHERE type IN " +
    "('feat','race','template','class','prc','trait') AND data LIKE '%\"grapple\"%'");
  let n = 0;
  for (const r of rows) {
    for (const b of (JSON.parse(r.data).bonuses || [])) {
      if (!b || b.bonus_type !== 'grapple' || b.bonus_category === 'size' || !b.amount) continue;
      if (!DND35.flatBonusRowOk(b)) continue;
      const k = DND35.categorizeGrappleBonuses([b]);
      assertEq(k.direct.length + k.situational.length, 1, `${JSON.stringify(b)} is read`);
      n++;
    }
  }
  assert(n >= 4, `expected the non-size grapple rows, found ${n}`);
});

test('save swaps: a `replaces` row swaps the ability, at its raw modifier, even at +0', () => {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const row = { bonus_type: 'save', target: 'Reflex', amount: null, bonus_category: 'untyped',
    condition: null, scaling: { kind: 'ability', ability: 'Int', replaces: 'Dex' } };
  const neg = DND35.resolveAbilityLinkedBonus(row, () => -1);
  assertEq(neg.amount, -1, 'a swap is mandatory: the raw (negative) modifier');
  assertEq(neg.replaces_ability, 'DEX', 'it names the ability it replaces');
  const zero = DND35.resolveAbilityLinkedBonus(row, () => 0);
  const cat = DND35.categorizeSaveBonuses([zero]);
  assertEq(cat.direct.ref.length, 1, 'a +0 swap is kept: it still takes Dex away');
  assertEq(cat.direct.ref[0].replaces_ability, 'DEX', 'and carries what it replaces');
  const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');
  const ch = strip(readSource('character.js'));
  assert(/abilityMod -= getAbilityMod\(r\)/.test(ch) && /save-abil-replaced/.test(ch),
    'the save drops the replaced ability from the player\'s list once and marks it');
});

test('conditions, all-skills notes, companion saves and worn items reach the sheet', () => {
  const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');
  const cond = strip(readSource('conditions.js'));
  const gab = strip(extractFunctionBody(readSource('conditions.js'), 'getActiveBonuses') || '');
  assert(/out\.skillBonuses\.push\(\{ amount: c\.skill \* n, bonus_category: category/.test(gab)
    && /out\.abilityCheckBonuses\.push/.test(gab), 'conditions type their skill and check penalties');
  const man = strip(extractFunctionBody(readSource('conditions.js'), 'aggregateManualNotes') || '');
  assert(!/all skill checks|ability checks/.test(man), 'and no longer list them as "apply manually"');
  const sk = strip(readSource('skills.js'));
  // Since the Buff Stack (r7), the conditions' rows and the buffs' rows are one
  // typed stack per skill row (condBuffFor), not a separate condition total.
  assert(/\+ checkAbilBonus \+ cb\.total;/.test(sk) && /misc \+ cb\.total;/.test(sk),
    'the condition share reaches every skill total, custom skills included');
  assert(/condSkill\.concat\(/.test(sk) && /DND35\.stackBonuses\(list\)/.test(sk),
    'stacked by type (shaken + frightened = -2)');
  assert(/getElementById\("skills-situational-all"\)/.test(sk) && /ALL_SKILLS\.has/.test(sk),
    'conditional all-skills bonuses are listed once above the table');
  assert(/DND35\.stackBonuses\(chkAbil\.map/.test(sk), 'ability-skill bonuses stack by type');
  assert(readSource('index.html').includes('id="skills-situational-all"'), 'index.html has the list');
  assert(/Conditions\.getActiveBonuses\(\)\.abilityCheckBonuses/.test(readSource('character.js')),
    'the Check-bonuses strip shows the condition penalty');
  const comp = strip(readSource('companion.js'));
  assert(/Character\.saveTerms\[s\.toLowerCase\(\)\]/.test(comp) && /compSave\$\{s\}Abilities/.test(comp),
    'companion saves use the save term widget and save it');
  const eq = strip(extractFunctionBody(readSource('equipment.js'), 'wornItemDbRows') || '');
  assert(/save: "\.mi-save-toggle", skill: "\.mi-skill-toggle", grapple: "\.mi-grapple-toggle"/.test(eq)
    && /if \(gate && !cond && entry\.querySelector\(gate\)\?\.checked\) continue;/.test(eq),
    'a worn item\'s always-on DB rows of a kind stop when the player ticks that kind; notes stay');
  assert(/typeof Equipment !== 'undefined' \? Equipment : null/.test(readSource('data.js')),
    'worn items\' ability-check rows reach the strip');
});

// ---- Report queue round 6 (2026-12-01) ------------------------------------

const rq6strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/[^\n]*/g, '');

test('notifications: the toast sits above every overlay and left of the docked lookup', () => {
  // Report rmwzcrxrx-j4i7: docked, the lookup panel (z 9000, opaque, on the
  // right) covered the bottom-right Saved toast (z 1000).
  const css = readSource('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const z = (sel) => {
    const m = css.match(new RegExp(sel.replace(/[.#]/g, '\\$&') + '\\s*\\{[^}]*z-index:\\s*(\\d+)'));
    return m ? +m[1] : null;
  };
  const toast = z('#notification');
  assert(toast != null, 'styles.css must give #notification its stacking');
  for (const sel of ['.lookup-modal', '.char-lib-modal', '.book-filter-modal', '.errata-popover']) {
    const other = z(sel);
    assert(other == null || toast > other, `the toast (z ${toast}) must stack above ${sel} (z ${other})`);
  }
  assert(/body\.lookup-docked #notification\s*\{[^}]*right:\s*calc\(var\(--lookup-dock-w/.test(css),
    'docked, the toast moves left of the panel');
  const fn = extractFunctionBody(readSource('app.js'), 'showNotification') || '';
  assert(!/right:\s*1rem/.test(fn) && !/z-index/.test(fn),
    'no inline right / z-index in showNotification: an inline right beats the docked rule');
});

test('lookup: a new search starts at the top; the same search re-rendered keeps its place', () => {
  // Report rmx3z201r-9423.
  const src = rq6strip(readSource('lookup.js'));
  const body = extractFunctionBody(src, 'render') || '';
  assert(/const isNewSearch = key !== lastSearchKey;/.test(body) && /resultsEl\.scrollTop = 0/.test(body),
    'render() must reset the results scroll when the search key changes');
  const key = extractFunctionBody(src, 'searchKey') || '';
  assert(/mode/.test(key) && /activeTypes/.test(key),
    'the search key covers the mode and the type filters, not just the text');
});

test('specials: every sheet-written row keeps its owner marker through a save (report rmx3ypa7x)', () => {
  // Elf -> save -> load -> Dwarf kept all six Elf traits: only fromClass was saved.
  const src = rq6strip(readSource('feats.js'));
  for (const [key, attr] of [['fromClass', 'data-from-class'], ['fromRace', 'data-from-race'],
    ['fromTemplate', 'data-from-template'], ['fromCreatureRace', 'data-from-creature-race']]) {
    assert(new RegExp(`${key}: "${attr}"`).test(src), `SA_MARKS must map ${key} to ${attr}`);
  }
  const collect = extractFunctionBody(src, 'collectData') || '';
  assert(/Object\.entries\(SA_MARKS\)/.test(collect) && /o\.ref = ref/.test(collect) && /o\.desc = /.test(collect),
    'collectData writes every owner marker, the pin and the description');
  const load = extractFunctionBody(src, 'loadData') || '';
  assert(/Object\.entries\(SA_MARKS\)/.test(load) && /ref: a\.ref/.test(load) && /desc: typeof a\.desc/.test(load),
    'loadData restores them');
});

test('specials: no module takes "the last row" for the row it just added', () => {
  // With sections a new row lands before the first header, not at the end, so
  // stamping rows[rows.length - 1] would mark the wrong row.
  const offenders = [];
  for (const f of ['bloodline.js', 'class-picker.js', 'soulmeld-effects.js', 'race-picker.js',
    'creature-race-picker.js', 'template-picker.js', 'special-ability-picker.js']) {
    const lines = readSource(f).split(/\r?\n/);
    lines.forEach((l, i) => {
      if (!/Feats\.add(Feat|SpecialAbility)\(/.test(l)) return;
      const next = lines.slice(i, i + 8).join('\n');
      if (/rows\[rows\.length - 1\]/.test(next)) offenders.push(`${f}:${i + 1}`);
    });
  }
  assert(offenders.length === 0, 'uses the list\'s last row after adding: ' + offenders.join(', '));
});

test('specials: the picker writes the name only and pins the printing (report rmx3ypa7x)', () => {
  const src = readSource('special-ability-picker.js');
  const fm = extractFunctionBody(src, 'formatMember');
  const pf = extractFunctionBody(src, 'pinFor');
  const formatMember = new Function('kind', 'g', 'm', fm);
  const pinFor = new Function('kind', 'g', 'm', pf);
  const m = { owner: 'Neh-Thalggu (Brain Collector)', ownerType: 'creature', source: 'Epic Level Handbook',
    version: '3.0', aname: 'Extract Brains', kind: 'Sp', text: 'Once every 1d4 rounds, as a full-round action, ...' };
  assertEq(formatMember('creature', { name: 'Extract Brains' }, m),
    '[Neh-Thalggu (Brain Collector)] Extract Brains (Sp)', 'the creature row is its name');
  assertEq(formatMember('feature', { name: 'Evasion' }, { owner: 'Rogue', kind: 'Ex' }),
    '[Rogue, class feature] Evasion (Ex)', 'a class feature names its class, no level');
  const pin = pinFor('creature', { name: 'Extract Brains' }, m);
  assertEq(JSON.stringify([pin.kind, pin.owner, pin.ownerType, pin.source, pin.name]),
    JSON.stringify(['creature', m.owner, 'creature', 'Epic Level Handbook', 'Extract Brains']),
    'the pin is name + source, never an entry id');
  assert(!('id' in pin) && pin.lead && pin.lead.startsWith('once every 1d4'),
    'and carries the start of the text, to tell an entry\'s same-named abilities apart');
});

test('specials: a [Owner] row resolves against its owner before the character\'s race (report rmx3yln5y)', () => {
  const src = rq6strip(readSource('feats.js'));
  const body = extractFunctionBody(src, 'renderAbilityRules') || '';
  const pinned = body.indexOf('renderPinnedRules(ref)');
  const bracket = body.indexOf('renderBracketedRules(');
  const racial = body.indexOf('renderRacialTraitRules(text)');
  assert(pinned >= 0 && bracket > pinned && racial > bracket,
    'order: the pin, then the bracket\'s owner, then the race-scoped resolvers');
  assert(/parsed && classExists\(parsed\.className\)/.test(body),
    'a "[Name 1]" prefix is a class feature only for a class the DB has');
  const cr = extractFunctionBody(src, 'renderCreatureAbilityRules') || '';
  assert(/type IN \('creature', 'npc'\)/.test(cr), 'npc owners resolve (the picker offers their abilities)');
  assert(/if \(n === rowNorm\) return 2;/.test(cr), 'an exact name outranks one that only contains it');
});

test('specials: a template row is its name, pinned, and its ⓘ reads the template', () => {
  const tp = rq6strip(readSource('template-picker.js'));
  const pop = extractFunctionBody(tp, 'populateTemplateTraits') || '';
  assert(/const text = t\.name \? `\$\{tag\} \$\{t\.name\}`/.test(pop), 'no description inline');
  assert(/kind: 'template'/.test(pop) && /'data-from-template': templateName/.test(pop),
    'pinned to the template, owner-marked for removal');
  assert(/traitsOf,/.test(tp), 'TemplatePicker exposes traitsOf for the ⓘ');
});

test('sections: "~~NAME~~" rows lift into sections; saved positions move past them', () => {
  // Report rmx3ywr4n-jgtx; Quall's four hand-made headers.
  const src = readSource('feats.js');
  const reSrc = src.match(/const TILDE_SECTION = (\/.+\/);/);
  assert(reSrc, 'feats.js defines TILDE_SECTION');
  const TILDE_SECTION = new Function('return ' + reSrc[1])();
  const lift = new Function('TILDE_SECTION', 'entries', 'textOf',
    extractFunctionBody(src, 'liftTildeSections')).bind(null, TILDE_SECTION);
  const merged = new Function('saved', 'lift', extractFunctionBody(src, 'mergedSections'));
  const l = lift(['A', '~~COMBAT DEFENSE~~', 'B', { text: '~~NOT A HEADER~~', fromClass: 'Rogue' },
    '~~ ~~', 'C ~~x~~', '~~UTILITY~~'], (e) => (typeof e === 'string' ? e : e.text));
  assertEq(JSON.stringify(l.sections), JSON.stringify([{ name: 'COMBAT DEFENSE', at: 1 }, { name: 'UTILITY', at: 5 }]),
    'exactly the whole-row shape, counted among the rows left');
  assertEq(l.rows.length, 5, 'a class row, a blank "~~ ~~" and text with ~~ inside stay rows');
  const m = merged([{ name: 'OLD', at: 3 }], l);
  assertEq(m[0].at, 2, 'a saved section after a lifted row moves back by one');
  const collect = rq6strip(extractFunctionBody(src, 'collectData') || '');
  assert(/if \(fs\.length\) data\.featSections = fs;/.test(collect)
    && /if \(ss\.length\) data\.specialAbilitySections = ss;/.test(collect),
    'sections are saved beside the lists, only when there are any');
});

test('library search reads a special-ability row\'s text, not "[object Object]"', () => {
  const src = readSource('character-library.js');
  const searchText = new Function('entry', 'full', extractFunctionBody(src, 'searchText'));
  const t = searchText({ name: 'X', tags: [] }, {
    specialAbilities: ['Darkvision', { text: '[Rogue 2] Evasion', fromClass: 'Rogue' },
      { text: 'Knowledge Is Power', desc: 'Int to CMB' }],
    specialAbilitySections: [{ name: 'Combat Defense', at: 1 }],
  });
  assert(t.includes('[rogue 2] evasion') && t.includes('int to cmb') && t.includes('combat defense'),
    'class rows, descriptions and section names are searchable');
  assert(!t.includes('[object object]'), 'no object reaches the search text');
});

test('sheet search: loads before the lookup, and its mode is never character data', () => {
  // Report rmx3rg49v-ixoo.
  const html = readSource('index.html');
  const a = html.indexOf("'sheet-search.js'"), b = html.indexOf("'lookup.js'");
  assert(a > 0 && a < b, 'sheet-search.js is listed before lookup.js');
  const offenders = [];
  for (const f of fs.readdirSync(ROOT).filter(f => f.endsWith('.js'))) {
    if (f === 'lookup.js') continue;
    if (readSource(f).includes('dnd35-lookup-mode')) offenders.push(f);
  }
  assert(offenders.length === 0, 'the lookup mode key belongs to lookup.js only: ' + offenders.join(', '));
  const ss = rq6strip(readSource('sheet-search.js'));
  assert(!/collectData|SaveBackend|localStorage/.test(ss), 'sheet-search.js reads the page and writes nothing');
  assert(!/placeholder\)/.test(extractFunctionBody(ss, 'labelOf') || ''),
    'a placeholder is not a label (it made every feat row match "details")');
});

// ---- Load time (Ryan, 2026-12-01: "loading Quall takes 10-15 s") ---------

test('load: the loaders run with recalculation suspended, then one recalc', () => {
  // Every synthetic input event a loader dispatched ran a full recalcAll and
  // its audit synchronously: 27 on a Quall load. Measured 9.7 s -> 1.2 s.
  const src = rq6strip(readSource('app.js'));
  const body = extractFunctionBody(src, 'loadData') || '';
  const s = body.indexOf('suspendRecalc();');
  const t = body.indexOf('try {', s);
  const reset = body.indexOf('resetSavedFields();', t);
  const first = body.indexOf('Character.loadData(data, getAbilityMod);', reset);
  const last = body.indexOf('BuildTimeline.render();', first);
  const f = body.indexOf('} finally {', last);
  const r = body.indexOf('resumeRecalc(false);', f);
  assert(s >= 0 && t > s && reset > t && first > reset && last > first && f > last && r > f,
    'loadData: suspendRecalc, then the reset and every loader inside try, resumed in finally');
  assert(/resumeRecalc\(false\);\s*\}\s*recalcAll\(\);/.test(body),
    'one recalc after the batch, before reconcileClassPillars reads the sheet');
});

test('load: feat prerequisite lookups are cached, not one query per feat per audit', () => {
  // The audit evaluates every feat on every recalc; these two lookups were a
  // query each (the planner scans the feat type for name = ? COLLATE NOCASE).
  const src = rq6strip(readSource('feat-prereqs.js'));
  assert(/const _resolveFeatCache = new Map\(\);/.test(src)
    && /_resolveFeatCache\.set\(key, resolveFeatUncached\(line\)\)/.test(src),
    'resolveFeat answers from a cache keyed by the NOCASE-folded line');
  assert(/return hit \? Object\.assign\(\{\}, hit\) : null;/.test(src),
    'and hands out a copy, so no caller can change the cached answer');
  assert(/function isKnownFeatName/.test(src)
    && !/SELECT 1 AS x FROM entry WHERE type='feat'/.test(src),
    'the "is it a feat at all" checks use one set, built once');
  const nocase = new Function(`${src.match(/const nocase = [^;]+;/)[0]}; return nocase;`)();
  assertEq(nocase('Power Attack'), 'power attack', 'NOCASE folds ASCII');
  assertEq(nocase('Selûne'), 'selûne', 'and only ASCII, as SQLite does');
});

// ---- Report queue round 7: custom class levels (report rmx5fwu09-3v9z) ---------
//
// Ryan: "add option to add custom class levels ... taking BAB as good/avg/bad, and
// saves as good/bad for each, and incorporating them as normal for a class level".
// A custom class is a synthetic class-picker entry (`custom: true`, its own prog,
// hitDie, classSkills), the racial-HD row's sibling; custom-class.js is the form
// and the name guard. Bundled: the UA generic classes' save designation.

// mapEntryToStub / hydrateStub, lifted, with the DB lookup answering "not found".
function loadStubMapping() {
  const code = liftClassPicker(['mapEntryToStub', 'hydrateStub', 'cleanTargetName'],
    [/const CUSTOM_HIT_DICE = \[[^\]]*\];/]);
  return new Function('resolveMulticlassStub',
    code + '\nreturn { mapEntryToStub, hydrateStub };')(() => null);
}

test('save: class-picker round-trips custom class rows (static)', () => {
  const src = readSource('class-picker.js');
  assert(/custom:\s*e\.custom \|\| undefined/.test(src) &&
         /hitDie:\s*e\.custom \? e\.hitDie/.test(src) &&
         /classSkills:\s*e\.custom \? e\.classSkills/.test(src),
    'mapEntryToStub persists custom, hitDie and classSkills');
  assert(/prog:\s*e\.racialHD \? e\.prog : \(e\.custom \? e\.prog : undefined\)/.test(src),
    'mapEntryToStub persists prog for a custom row (it has no DB class to rehydrate from)');
  const body = extractFunctionBody(src, 'hydrateStub') || '';
  const branch = body.indexOf('if (stub.custom)');
  const resolve = body.indexOf('resolveMulticlassStub(stub)');
  assert(branch >= 0 && resolve > branch,
    'hydrateStub rebuilds a custom stub BEFORE any DB lookup (down that path it came ' +
    'back unresolved with no prog, and BAB and saves stopped being written)');
  assert(/window\.ClassPicker\s*=\s*\{[^}]*addCustomClass[^}]*\}/.test(src),
    'window.ClassPicker exports addCustomClass');
  const html = readSource('index.html');
  assert(/id="class-custom-add"/.test(html) && /id="custom-class-form-host"/.test(html),
    'the Class Lookup row has the + Custom class button and the form host');
  const order = html.indexOf("'class-picker.js'"), cc = html.indexOf("'custom-class.js'");
  assert(order >= 0 && cc > order, 'custom-class.js loads after class-picker.js');
});

test('save: a custom class survives save and load with its definition, not unresolved', () => {
  const M = loadStubMapping();
  const entry = { className: 'Mystic Blade', level: 5, custom: true,
    prog: { bab: 'average', fort: 'poor', ref: 'good', will: 'good' },
    hitDie: 8, classSkills: ['Climb', 'Knowledge (Arcana)'] };
  const stub = JSON.parse(JSON.stringify(M.mapEntryToStub(entry)));
  const back = M.hydrateStub(stub);
  assert(!back._unhydrated, 'a custom stub must not come back unresolved (it froze BAB and saves)');
  assertEq(back.custom, true, 'still custom');
  assertEq(JSON.stringify(back.prog), JSON.stringify(entry.prog), 'its progressions survive');
  assertEq(back.hitDie, 8, 'its Hit Die survives');
  assertEq(back.classSkills.join('|'), 'Climb|Knowledge (Arcana)', 'its class skills survive');
  assertEq(JSON.stringify(M.mapEntryToStub(back)), JSON.stringify(stub), 'a save/load fixed point');
  // A DB class's stub stays lean: no prog, no custom keys.
  const db = JSON.parse(JSON.stringify(M.mapEntryToStub({ className: 'Fighter', level: 2,
    classId: 3, source: 'PHB', version: '3.5', prog: { bab: 'good' } })));
  assert(!('prog' in db) && !('custom' in db) && !('hitDie' in db), 'a DB class saves no definition');
});

test('save: an unresolved class row writes back every field it was loaded with', () => {
  // Forward compatibility: main has a downstream user on `git pull`, so a save from a
  // newer build meets an older one. A row this build can't resolve used to keep only
  // the fields it knew, and the next Save dropped the rest for good.
  const M = loadStubMapping();
  const stub = { className: 'Some Future Class', level: 3, source: 'Book X', version: '3.5',
    futureField: { kept: true }, prog: { bab: 'good', fort: 'good', ref: 'poor', will: 'poor' },
    advancesTargets: ['Wizard'] };
  const back = M.hydrateStub(stub);
  assertEq(back._unhydrated, true, 'unresolved, as before');
  const out = JSON.parse(JSON.stringify(M.mapEntryToStub(back)));
  assertEq(JSON.stringify(out.futureField), '{"kept":true}', 'a field this build does not know is kept');
  assertEq(out.prog && out.prog.bab, 'good', 'and so is a progression it does not read');
  assertEq(out.advancesTargets.join(','), 'Wizard', 'the fields it does know still come from the row');
});

// The model: addCustomClass and its placement, with the DOM-facing parts stubbed.
function loadCustomModel() {
  const code = liftClassPicker(['addCustomClass', 'customEntries', 'customDefinition',
    'apiGetCustomClass', 'findClassEntry', 'sideArray', 'classKeyOf'],
    [/const CUSTOM_BAB = \[[^\]]*\];/, /const CUSTOM_SAVE = \[[^\]]*\];/,
     /const CUSTOM_HIT_DICE = \[[^\]]*\];/]);
  const log = [];
  const M = new Function('log',
    'let pickedClasses = [], pickedClassesB = [], gestalt = true;\n' +
    'const removeClassSkills = (n) => log.push("rm:" + n);\n' +
    'const applyClassSkills = (n) => log.push("add:" + n);\n' +
    'const renameClassInTimeline = (a, b) => log.push("tl:" + a + ">" + b);\n' +
    'const afterClassOrderChange = () => log.push("tail");\n' +
    code + '\nreturn { addCustomClass, apiGetCustomClass, customDefinition, ' +
    'set(g, a, b) { gestalt = g; pickedClasses = a; pickedClassesB = b; }, ' +
    'get A() { return pickedClasses; }, get B() { return pickedClassesB; } };')(log);
  M.log = log;
  return M;
}

test('custom class: placed at a block boundary, edited in place, one definition on both sides', () => {
  const M = loadCustomModel();
  const names = (arr) => arr.map(e => `${e.className} ${e.level}`).join(', ');
  const prog = { bab: 'poor', fort: 'poor', ref: 'good', will: 'poor' };
  M.set(true, [{ className: 'Fighter', level: 3, classId: 1 }, { className: 'Wizard', level: 3, classId: 2 }],
    [{ className: 'Rogue', level: 3, classId: 3 }]);
  let r = M.addCustomClass({ name: ' Mystic Blade ', level: 3, side: 'B', prog, hitDie: 8,
    classSkills: ['Climb', 'Climb', ' Tumble '] });
  assert(r.ok, `added (${r.error})`);
  assertEq(names(M.B), 'Rogue 3, Mystic Blade 3', 'a new class goes at the end of its side');
  const mb = M.B[1];
  assertEq(mb.classSkills.join('|'), 'Climb|Tumble', 'skills trimmed and de-duplicated');
  assert(M.log.includes('add:Mystic Blade') && M.log.includes('tail'),
    'its class skills are applied and the order-change tail runs');
  r = M.addCustomClass({ name: 'Mystic Blade', level: 4, side: 'B', prog, hitDie: 8, before: 'Rogue' });
  assertEq(names(M.B), 'Mystic Blade 4, Rogue 3', 'moved before a class, never inside one');
  assert(M.B[0] === mb, 'an edit keeps the same entry (what advancers and the chip point at)');
  M.addCustomClass({ name: 'Mystic Blade', level: 5, side: 'B', prog, hitDie: 8 });
  assertEq(names(M.B), 'Mystic Blade 5, Rogue 3', 'an edit with no placement stays where it is');
  M.addCustomClass({ name: 'Mystic Blade', level: 5, side: 'B', prog, hitDie: 8, atEnd: true });
  assertEq(names(M.B), 'Rogue 3, Mystic Blade 5', 'or goes to the end');
  // The same class on Side A, typed in another case, is the same class.
  r = M.addCustomClass({ name: 'mystic blade', level: 2, side: 'A', hitDie: 10,
    prog: { bab: 'good', fort: 'good', ref: 'poor', will: 'poor' }, classSkills: ['Swim'] });
  assert(r.ok, `added on Side A (${r.error})`);
  assertEq(M.A[2].className, 'Mystic Blade', 'it takes the name as the sheet already writes it');
  assertEq(mb.prog.bab, 'good', 'one definition: the Side B entry takes the new progression');
  assertEq(mb.hitDie, 10, 'and the Hit Die');
  assertEq(mb.classSkills.join('|'), 'Swim', 'and the class skills');
  assert(M.A[2].prog !== mb.prog, 'two entries, two prog objects (no shared mutable state)');
  // A rename takes both sides along.
  r = M.addCustomClass({ name: 'Moon Blade', renameFrom: 'Mystic Blade', level: 2, side: 'A',
    hitDie: 10, prog: { bab: 'good', fort: 'good', ref: 'poor', will: 'poor' } });
  assert(r.ok, `renamed (${r.error})`);
  assertEq(`${M.A[2].className}/${mb.className}`, 'Moon Blade/Moon Blade', 'renamed on both sides');
  assert(M.log.includes('rm:Mystic Blade') && M.log.includes('add:Moon Blade'),
    'class skills move from the old name to the new one');
  assert(M.log.indexOf('tl:Mystic Blade>Moon Blade') >= 0 &&
         M.log.indexOf('tl:Mystic Blade>Moon Blade') < M.log.lastIndexOf('tail'),
    'a curated Build Timeline follows the rename, before the tail reads the current class from it');
  assertEq(M.apiGetCustomClass('moon blade').hitDie, 10, 'getCustomClass finds it in any case');
  // Refusals.
  const bad = (d) => M.addCustomClass(Object.assign({ name: 'X', level: 1, side: 'A',
    prog: { bab: 'good', fort: 'good', ref: 'good', will: 'good' }, hitDie: 8 }, d));
  assertEq(bad({ name: 'fighter' }).ok, false, 'a DB class already on the sheet keeps its name');
  assertEq(bad({ prog: { bab: 'great', fort: 'good', ref: 'good', will: 'good' } }).ok, false, 'BAB label');
  assertEq(bad({ prog: { bab: 'good', fort: 'fair', ref: 'good', will: 'good' } }).ok, false, 'save label');
  assertEq(bad({ hitDie: 7 }).ok, false, 'a d7');
  assertEq(bad({ level: 0 }).ok, false, 'level 0');
  assertEq(bad({ name: '' }).ok, false, 'no name');
  M.addCustomClass({ name: 'Sun Blade', level: 1, side: 'A', hitDie: 8,
    prog: { bab: 'good', fort: 'good', ref: 'good', will: 'good' } });
  assertEq(bad({ name: 'Sun Blade', renameFrom: 'Moon Blade' }).ok, false,
    'a rename onto another custom class on the same side');
  // Gestalt off: everything is Side A.
  M.set(false, [], []);
  M.addCustomClass({ name: 'Lone Blade', level: 1, side: 'B', hitDie: 8, prog });
  assertEq(`${M.A.length}/${M.B.length}`, '1/0', 'with gestalt off a custom class lands on Side A');
});

test('custom class: an edit never merges two classes, and never brings a removed one back', () => {
  const M = loadCustomModel();
  const names = (arr) => arr.map(e => `${e.className} ${e.level} [${e.prog.bab}/d${e.hitDie}]`).join(', ');
  const gg = { bab: 'good', fort: 'good', ref: 'poor', will: 'poor' };
  const pp = { bab: 'poor', fort: 'poor', ref: 'poor', will: 'poor' };
  const def = (o) => Object.assign({ level: 2, side: 'A', prog: gg, hitDie: 10 }, o);
  const custom = (name, prog, hitDie) => ({ className: name, level: 2, custom: true,
    prog: Object.assign({}, prog), hitDie, classSkills: [] });
  // Foo on both sides, Bar on Side B: renaming Foo onto Bar left Side B with two Bars.
  M.set(true, [custom('Foo', gg, 10)], [custom('Foo', gg, 10), custom('Bar', pp, 4)]);
  let r = M.addCustomClass(def({ name: 'Bar', renameFrom: 'Foo' }));
  assertEq(r.ok, false, 'a rename onto a custom class on the other side is refused');
  assertEq(names(M.B), 'Foo 2 [good/d10], Bar 2 [poor/d4]', 'Side B keeps one of each, Bar its own definition');
  assertEq(names(M.A), 'Foo 2 [good/d10]', 'and Side A is untouched');
  // Foo only on A, Bar only on B: the rename overwrote Bar's definition.
  M.set(true, [custom('Foo', gg, 10)], [custom('Bar', pp, 4)]);
  assertEq(M.addCustomClass(def({ name: 'bar', renameFrom: 'Foo' })).ok, false, 'in any case');
  assertEq(names(M.B), 'Bar 2 [poor/d4]', 'Bar keeps its poor BAB and d4');
  // Gestalt off: Side B is inert, but its class is still a class of that name.
  M.set(false, [custom('Foo', gg, 10)], [custom('Bar', pp, 4)]);
  assertEq(M.addCustomClass(def({ name: 'Bar', renameFrom: 'Foo' })).ok, false, 'an inert Side B class too');
  // A rename onto a free name, and a case-only rename, still work.
  M.set(true, [custom('Foo', gg, 10)], [custom('Foo', gg, 10)]);
  M.log.length = 0;
  r = M.addCustomClass(def({ name: 'Baz', renameFrom: 'Foo' }));
  assert(r.ok, `a rename onto a free name (${r.error})`);
  assertEq(`${M.A[0].className}/${M.B[0].className}`, 'Baz/Baz', 'both sides renamed');
  assert(M.log.includes('tl:Foo>Baz'), 'the Build Timeline follows');
  r = M.addCustomClass(def({ name: 'baz', renameFrom: 'Baz' }));
  assert(r.ok, `a case-only rename (${r.error})`);
  assertEq(`${M.A[0].className}/${M.B[0].className}`, 'baz/baz', 'on both sides');
  // A stale edit: the class was removed (its chip's ×) while its form stayed open.
  M.set(true, [], [custom('Foo', gg, 10)]);
  assertEq(M.addCustomClass(def({ name: 'Qux', renameFrom: 'Qux' })).ok, false,
    'an edit of a class no longer on the sheet is refused');
  assertEq(M.A.length, 0, 'and does not add it back');
  // Gestalt turned off under an open Side B edit: the edit is sent to Side A.
  M.set(false, [{ className: 'Fighter', level: 5, classId: 1 }], [custom('Foo', gg, 10)]);
  assertEq(M.addCustomClass(def({ name: 'Foo', renameFrom: 'Foo', side: 'B', level: 5 })).ok, false,
    'an edit of a Side B class with gestalt off is refused');
  assertEq(M.A.map(e => e.className).join(','), 'Fighter', 'no second copy lands on Side A');
});

test('custom class: switching to the DB\'s class keeps the side, the place and the level', () => {
  const code = liftClassPicker(['convertCustomToDb', 'customEntries', 'classKeyOf']);
  const nova = { class: 'Nova Knight', class_id: 77, source: 'Book', version: '3.5',
    bab_progression: 'average', fort_progression: 'good', ref_progression: 'poor', will_progression: 'poor' };
  const make = (A, B, opts) => {
    opts = opts || {};
    const calls = [];
    const stubs = {
      A, B,
      lookupClass: (n) => (n.toLowerCase() === 'nova knight' ? nova : null),
      findVariantConflict: () => opts.conflict || null,
      removeClassSkills: (n) => calls.push(['rm', n]),
      renameClassInTimeline: (a, b) => calls.push(['tl', a, b]),
      reconcileCurrentClassSkills: () => calls.push(['reconcile']),
      renderClassList: () => {},
    };
    let M;
    stubs.applyToSheet = (n, lvl) => calls.push(['apply', n, lvl, M.side]);
    M = new Function('stubs', 'document',
      // Started on Side A, the side the conversion visits FIRST: put back is then
      // the only way to end on A.
      'let pickedClasses = stubs.A, pickedClassesB = stubs.B, gestalt = true, activeSide = "A";\n' +
      'const { lookupClass, findVariantConflict, removeClassSkills, renameClassInTimeline, ' +
      'reconcileCurrentClassSkills, applyToSheet, renderClassList } = stubs;\n' + code +
      '\nreturn { convertCustomToDb, get side() { return activeSide; } };')(
      stubs, { getElementById: () => null });
    M.calls = calls;
    return M;
  };
  const knight = (lvl, name) => ({ className: name || 'Nova Knight', level: lvl, custom: true,
    prog: { bab: 'good' }, hitDie: 10, classSkills: ['Ride'] });
  let A = [{ className: 'Fighter', level: 2, classId: 1 }, knight(3)];
  let B = [knight(2)];
  let M = make(A, B);
  const r = M.convertCustomToDb('nova knight');
  assert(r.ok, `converted (${r.error})`);
  assert(!A[1].custom && A[1].classId === 77 && A[1].prog.bab === 'average',
    'the Side A entry is the DB class now, with the book\'s progression');
  assertEq(A.indexOf(A[1]), 1, 'in the same place');
  assertEq(M.calls.filter(c => c[0] === 'apply').map(c => `${c[3]}:${c[2]}`).join(','), 'A:3,B:2',
    'applied on each side at its own level, so features, skills and tabs follow');
  assertEq(M.side, 'A', 'the Apply-to side is put back');
  assert(M.calls.some(c => c[0] === 'rm' && c[1] === 'Nova Knight'), 'the custom class-skill list goes');
  assert(!M.calls.some(c => c[0] === 'tl'), 'the same spelling leaves the timeline alone');
  assertEq(M.convertCustomToDb('Nova Knight').ok, false, 'nothing custom is left to switch');
  // The custom name matched in another case: a curated timeline takes the book's
  // spelling, BEFORE the applies read the current class from it.
  A = [knight(3, 'nova knight')];
  M = make(A, []);
  assert(M.convertCustomToDb('nova knight').ok, 'converted from "nova knight"');
  assertEq(A[0].className, 'Nova Knight', 'the row takes the DB\'s spelling');
  const tl = M.calls.findIndex(c => c[0] === 'tl');
  assert(tl >= 0 && M.calls[tl][1] === 'nova knight' && M.calls[tl][2] === 'Nova Knight',
    'and so does the Build Timeline');
  assert(tl < M.calls.findIndex(c => c[0] === 'apply'), 'before the apply');
  // applyToSheet would refuse (a variant clash): asked first, so nothing changes.
  A = [knight(3)];
  M = make(A, [], { conflict: { other: 'Monk', kind: 'base' } });
  const refused = M.convertCustomToDb('Nova Knight');
  assertEq(refused.ok, false, 'a variant clash is refused');
  assert(/Monk/.test(refused.error || ''), `saying with which class (${refused.error})`);
  assert(A[0].custom === true && A[0].hitDie === 10 && A[0].classSkills.join() === 'Ride' && !A[0].classId,
    'and the row is still the custom class, whole (not half a DB class)');
  assertEq(M.calls.length, 0, 'its class skills untouched, nothing applied');
});

test('custom class: synthesizes like a DB class, epic levels and gestalt placement included', (db) => {
  const M = loadGestaltMath(db);
  const PHB = "Player's Handbook (Premium Edition)";
  const custom = (lvl, prog, name) => ({ className: name || 'Mystic Blade', level: lvl, custom: true, prog });
  const key = (t) => `${t.bab}/${t.fort}/${t.ref}/${t.will}`;
  const gg = { bab: 'good', fort: 'good', ref: 'poor', will: 'poor' };
  assertEq(key(M.aggregateTotals([custom(5, gg)])), key(M.aggregateTotals([classRow(db, 'Fighter', PHB, 5)])),
    'custom good/good/poor/poor 5 is Fighter 5');
  assertEq(key(M.aggregateTotals([custom(5, gg)])), '5/4/1/1', 'which is 5/4/1/1');
  assertEq(M.aggregateTotals([custom(22, gg)]).bab, 21, 'custom 22: epic levels past 20th (ELH p.6)');
  // Placement is which character levels the class holds, and that moves gestalt BAB.
  const x = () => custom(3, { bab: 'poor', fort: 'poor', ref: 'good', will: 'poor' }, 'X');
  const A = () => [classRow(db, 'Fighter', PHB, 3), classRow(db, 'Wizard', PHB, 3)];
  assertEq(M.gestaltTotals(A(), [classRow(db, 'Rogue', PHB, 3), x()]).bab, 4, '[Ftr3,Wiz3] // [Rog3,X3]');
  assertEq(M.gestaltTotals(A(), [x(), classRow(db, 'Rogue', PHB, 3)]).bab, 5, '[Ftr3,Wiz3] // [X3,Rog3]');
  // No variant applies to a custom class, even one named for a class it shares its
  // name with (a DB that later gains the name).
  const prev = globalThis.ClassFeatures;
  globalThis.ClassFeatures = { getCustomizations: () => [{ class: 'Bard', saveProgressions: { fort: 'good' } }] };
  try {
    const bard = { bab: 'average', fort: 'poor', ref: 'good', will: 'good' };
    assertEq(M.aggregateTotals([custom(5, bard, 'Bard')]).fort, 1, 'a custom "Bard" ignores a Bard variant');
    assertEq(M.aggregateTotals([classRow(db, 'Bard', PHB, 5)]).fort, 4, 'the DB Bard takes it (control)');
  } finally {
    if (prev === undefined) delete globalThis.ClassFeatures; else globalThis.ClassFeatures = prev;
  }
});

test('custom class: the Build Timeline\'s Hit Die comes from the row, never the DB by name', () => {
  const body = extractFunctionBody(readSource('app.js'), 'collectHitDiceFromDB');
  assert(body, 'collectHitDiceFromDB found');
  const make = (loaded) => new Function('DB', `return function (pickedClasses) {${body}};`)({
    isLoaded: () => loaded,
    // The DB has since gained a "Mystic Blade" with a d12: the custom row must not read it.
    queryOne: (_sql, p) => ({ fighter: { hd: 10 }, 'mystic blade': { hd: 12 } })[String(p[':n']).toLowerCase()] || null,
  });
  const rows = [{ className: 'Fighter', level: 2 },
    { className: 'Mystic Blade', level: 3, custom: true, hitDie: 6 },
    { className: 'Odd One', level: 1, custom: true }];
  assertEq(JSON.stringify(make(true)(rows)), '{"Fighter":10,"Mystic Blade":6}',
    'the custom Hit Die; a custom row with none takes the timeline\'s d8 default');
  assertEq(JSON.stringify(make(false)(rows)), '{"Mystic Blade":6}', 'a custom Hit Die needs no DB');
});

test('custom class: removing it leaves a spellcasting tab the player named for it', () => {
  const code = liftClassPicker(['removeClass', 'findClassEntry']);
  const log = [];
  const panel = (id) => ({ id, dataset: {}, removed: false, remove() { this.removed = true; } });
  const p1 = panel('caster-1'), p2 = panel('caster-2');
  const panels = { 'spellcasting|Mystic Blade': p1, 'spellcasting|Wizard': p2 };
  const noop = () => {};
  const stubs = {
    A: [{ className: 'Mystic Blade', level: 5, custom: true, prog: {} },
        { className: 'Wizard', level: 3, classId: 5 }],
    B: [],
    cssEscape: (s) => s,
    findExistingCasterPanel: (type, name) => panels[`${type}|${name}`] || null,
    removeClassGrantedSpells: (n) => log.push('spells:' + n),
    removeAutoFilledClassFeatureFields: (n) => log.push('fields:' + n),
    removeClassSkills: (n) => log.push('skills:' + n),
    removeMonsterClassExtensions: noop, removeMonsterClassRacialTraits: noop,
    syncClassStamps: noop, syncSplitMonsterExtensions: noop, resyncClassLevel: noop,
    reconcileCurrentClassSkills: noop, applyAggregatesToSheet: noop,
    refreshAllSpellTabs: noop, renderClassList: noop,
  };
  const doc = { querySelectorAll: () => [], querySelector: () => null, dispatchEvent() {} };
  const CF = { removeCustomizationsForClass: (n) => log.push('cust:' + n) };
  const M = new Function('stubs', 'document', 'ClassFeatures', 'window',
    'let pickedClasses = stubs.A, pickedClassesB = stubs.B;\n' +
    'const { cssEscape, findExistingCasterPanel, removeClassGrantedSpells, ' +
    'removeAutoFilledClassFeatureFields, removeClassSkills, removeMonsterClassExtensions, ' +
    'removeMonsterClassRacialTraits, syncClassStamps, syncSplitMonsterExtensions, resyncClassLevel, ' +
    'reconcileCurrentClassSkills, applyAggregatesToSheet, refreshAllSpellTabs, renderClassList } = stubs;\n' +
    code + '\nreturn { removeClass };')(stubs, doc, CF, {});
  M.removeClass('Mystic Blade');
  assertEq(p1.removed, false, 'the hand-added "Mystic Blade" tab (typed spells and all) stays');
  assert(log.includes('skills:Mystic Blade'), 'its class skills go');
  assert(!log.some(l => /^(cust|spells|fields):Mystic Blade/.test(l)),
    'nothing else is torn down by its name (it wrote nothing)');
  assertEq(stubs.A.length, 1, 'the row is gone');
  M.removeClass('Wizard');
  assertEq(p2.removed, true, 'a DB class still takes its own tab (control)');
  assert(log.includes('cust:Wizard'), 'and its variants (control)');
});

test('custom class: a hand-added panel named for it stays an advancement target', () => {
  const code = liftClassPicker(['virtualCasters', 'stacksIntoRealClass']);
  const p = { id: 'caster-4', dataset: { casterType: 'spellcasting' } };
  const run = (pool) => new Function('stubs', 'document',
    'const { classPool, castingSources, findExistingCasterPanel, casterTabName, handAddedPanelTypes, dormantHeld } = stubs;\n' +
    code + '\nreturn virtualCasters();')({
    classPool: () => pool,
    dormantHeld: () => [],
    castingSources: () => [],
    findExistingCasterPanel: (t, n) => (t === 'spellcasting' && n === 'Mystic Blade' ? p : null),
    casterTabName: () => 'Mystic Blade',
    handAddedPanelTypes: () => ({ types: ['arcane'], how: 'set' }),
  }, { querySelectorAll: () => [p] });
  const asCustom = run([{ className: 'Mystic Blade', level: 5, custom: true }]);
  assert(asCustom.some(v => v.virtual === 'panel' && v.panel === p && v.className === 'Mystic Blade (hand-added)'),
    'a custom class owns no panel: the one named for it is a hand-added target');
  const asDb = run([{ className: 'Mystic Blade', level: 5, classId: 9 }]);
  assert(!asDb.some(v => v.panel === p), 'a DB class still owns its panel (control)');
});

test('custom class: the name-keyed readers skip it', () => {
  // featureClasses (fast movement, feature bonuses, bonus feats, level stacking,
  // incarnate capacity), getClassLevel (monk damage, totem chakra), getClassSkills,
  // classSkillsWithVariants: a DB that later gains the name must not reach the row.
  const fc = new Function('stubs', 'let gestalt = true, pickedClassesB = [];\n' +
    'const { classPool } = stubs;\n' + liftClassPicker(['featureClasses', 'classKeyOf', 'featureEntries']) +
    '\nreturn featureClasses();')({ classPool: () => [
      { className: 'Monk', level: 5, custom: true }, { className: 'Barbarian', level: 2, classId: 4 }] });
  assertEq(fc.map(e => e.className).join(','), 'Barbarian', 'featureClasses leaves the custom row out');
  const lvl = new Function('A', 'let pickedClasses = A, pickedClassesB = [];\n' +
    liftClassPicker(['getClassLevel', 'featureEntries']) + '\nreturn getClassLevel("Monk");');
  assertEq(lvl([{ className: 'Monk', level: 5, custom: true }]), 0, 'getClassLevel: a custom "Monk" is no monk');
  assertEq(lvl([{ className: 'Monk', level: 5, classId: 8 }]), 5, 'the DB Monk is (control)');
  const S = new Function('A',
    'let pickedClasses = A, pickedClassesB = [];\n' +
    'const _dbMetaCache = new Map(); const loadDbMetadata = () => {};\n' +
    'const CLASS_SKILLS = { Fighter: ["Climb"] };\n' +
    liftClassPicker(['getClassSkills', 'customDefinition', 'customEntries', 'classKeyOf',
      'classSkillsWithVariants']) +
    '\nreturn { getClassSkills, classSkillsWithVariants };')(
    [{ className: 'Mystic Blade', level: 2, custom: true, classSkills: ['Climb', 'Tumble'] }]);
  assertEq((S.getClassSkills('mystic blade') || []).join('|'), 'Climb|Tumble',
    'getClassSkills reads the custom list first, in any case');
  assertEq(S.getClassSkills('Fighter').join('|'), 'Climb', 'a DB class still reads its own (control)');
  // The ToB initiator level counts a maneuver advancer's levels in full, found BY
  // NAME; a custom class's levels are "other levels" (half), whatever its name.
  const sword = { className: 'Swordsage', level: 5 };
  const il = (other) => new Function('stubs',
    'const { classPool, getManeuverAdvancementSpec, totalCharacterLevel } = stubs;\n' +
    liftClassPicker(['effectiveInitiatorLevel']) + '\nreturn effectiveInitiatorLevel(stubs.target);')({
    target: sword,
    classPool: () => [sword, other],
    getManeuverAdvancementSpec: (n) => (n === 'Mystic Blade' ? { advancingLevels: [1, 2, 3, 4] } : null),
    totalCharacterLevel: () => 9,
  });
  assertEq(il({ className: 'Mystic Blade', level: 4, custom: true }), 7,
    'Swordsage 5 / custom 4: IL 5 + 4/2, even when a DB advancer has the name');
  assertEq(il({ className: 'Mystic Blade', level: 4, classId: 3 }), 9, 'the DB advancer adds in full (control)');
  const prev = globalThis.ClassFeatures;
  globalThis.ClassFeatures = { getCustomizations: () => [
    { class: 'Mystic Blade', classSkillChanges: { add: ['Bluff'] } },
    { class: 'Fighter', classSkillChanges: { add: ['Bluff'] } }] };
  try {
    assertEq(S.classSkillsWithVariants('Mystic Blade', ['Climb']).join('|'), 'Climb',
      'no variant reaches a custom class\'s skills');
    assertEq(S.classSkillsWithVariants('Fighter', ['Climb']).join('|'), 'Climb|Bluff', 'a DB class\'s does (control)');
  } finally {
    if (prev === undefined) delete globalThis.ClassFeatures; else globalThis.ClassFeatures = prev;
  }
  const cp = readSource('class-picker.js');
  assert(/racialHD: !!e\.racialHD, custom: !!e\.custom,/.test(cp), 'ClassPicker.getClasses says which rows are custom');
  assert(/e\.className && !e\.custom\s*&& e\.className\.toLowerCase\(\) === spec\.className\.toLowerCase\(\)/.test(cp),
    'touch-AC features skip it');
  assert(/\.filter\(c => !c\.custom && \(MARTIAL_ADEPT_CLASSES\.has\(c\.className\)/.test(cp),
    'the martial-adept stacking count skips it (a ToB class found by name)');
  const apply = extractFunctionBody(cp, 'applyToSheet') || '';
  const guard = apply.indexOf('customEntries(cls.class)');
  assert(guard >= 0 && guard < apply.indexOf('const existingIdx = findClassEntry(cls.class, arr)'),
    'applying a DB class whose name a custom class holds on the other gestalt side is refused ' +
    'before anything is written (one class, one definition; its chip switches both sides)');
  assert(/if \(!entry\.className \|\| entry\.custom\) return base;/.test(cp), 'progFor applies no variant to it');
  assert(/if \(p\.custom\) continue;/.test(readSource('companion.js')), 'companion levels skip it');
  // feat-prereqs' caster flavor, read from the DB by name.
  const src = readSource('feat-prereqs.js');
  const fakeDB = { isLoaded: () => true,
    queryOne: (_s, p) => (String(p[0]).toLowerCase() === 'mystic blade' ? { id: 1, bab: 'poor', flavor: 'arcane' } : null) };
  const FP = new Function('window', 'document', 'DB', src + '\nreturn FeatPrereqs;')(
    { DB: fakeDB, ClassPicker: { isCustomClass: (n) => String(n).toLowerCase() === 'mystic blade' } },
    { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null }, fakeDB);
  const hist = [1, 2, 3].map(level => ({ level, class_taken: 'Mystic Blade', feats_taken: [],
    skills_purchased: {}, ability_boost: null }));
  const snap = FP.snapshotAtLevel(3, { history: hist, currentAbilities: { STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 },
    currentAlignment: 'true neutral' });
  assertEq(snap.casterLevels.arcane, 0, 'a custom class is no arcane caster, whatever a DB class of its name is');
  assertEq((snap.classes.find(c => c.name === 'Mystic Blade') || {}).level, 3,
    'but "levels in Mystic Blade" still counts it');
});

// class-picker functions run as they are, every helper they call that the test does
// not name a no-op (a with-scope over a Proxy). For a function with a long tail of
// sheet writes (applyToSheet) whose early branches are what is under test.
function liftClassPickerLoose(names, stubs) {
  const code = liftClassPicker(names);
  const noop = new Map();
  const scope = new Proxy(stubs, {
    has(t, k) { return typeof k === 'string' && (k in t || !(k in globalThis)); },
    get(t, k) {
      if (typeof k !== 'string') return undefined;     // Symbol.unscopables
      if (k in t) return t[k];
      if (!noop.has(k)) noop.set(k, function () { return undefined; });
      return noop.get(k);
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  return new Function('scope',
    `with (scope) { return (function () {\n${code}\nreturn { ${names.join(', ')} };\n})(); }`)(scope);
}

test('custom class: applying the DB class over a custom one of its name', () => {
  const fighter = { class: 'Fighter', class_id: 5, source: 'PHB', version: '3.5',
    bab_progression: 'good', fort_progression: 'good', ref_progression: 'poor', will_progression: 'poor' };
  const make = (gestalt, A, B) => {
    const log = [];
    const stubs = {
      gestalt, activeSide: 'A', pickedClasses: A, pickedClassesB: B,
      lookupClass: (n) => (n.toLowerCase() === 'fighter' ? fighter : null),
      findVariantConflict: () => null,
      flashPanel: (_p, msg) => log.push('flash:' + msg),
      removeClassSkills: (n) => log.push('rm:' + n),
      applyClassSkills: (n) => log.push('add:' + n),
      currentSpans: () => new Map(), poolMember: (e) => e,
      dedupSpecials: () => [], levelsUpTo: () => [],
      INCARNUM_CLASSES: new Set(), MARTIAL_ADEPT_CLASSES: new Set(),
      classPool: () => [], getManeuverAdvancementSpec: () => null, entryLabel: (e) => e.className,
      applyAggregatesToSheet: () => ({ bab: 0, fort: 0, ref: 0, will: 0 }),
      window: {}, document: { dispatchEvent() {}, getElementById: () => null },
    };
    const M = liftClassPickerLoose(['applyToSheet', 'customEntries', 'classKeyOf', 'findClassEntry',
      'sideArray'], stubs);
    M.log = log;
    return M;
  };
  const customFighter = (lvl, skills) => ({ className: 'Fighter', level: lvl, custom: true,
    prog: { bab: 'poor', fort: 'poor', ref: 'poor', will: 'poor' }, hitDie: 8, classSkills: skills || [] });
  // Gestalt: one class, one definition. A custom "Fighter" on Side B (the DB has
  // since gained the name) and the DB Fighter applied on Side A would be two.
  let A = [], B = [customFighter(2)];
  let M = make(true, A, B);
  M.applyToSheet('Fighter', '2', null);
  assertEq(A.length, 0, 'the DB Fighter is not added beside the other side\'s custom "Fighter"');
  assert(B[0].custom === true, 'which stays custom');
  assert(M.log.some(l => /^flash:.*custom class on the other side/.test(l)), 'and the panel says why');
  assert(!M.log.some(l => /^(rm|add):/.test(l)), 'nothing was written');
  // Same side: the DB class takes the custom row's place, and the custom class-skill
  // list goes with it before the book's is applied.
  A = [customFighter(2, ['Tumble']), { className: 'Wizard', level: 1, classId: 9 }];
  M = make(false, A, []);
  M.applyToSheet('Fighter', '3', null);
  assertEq(A.map(e => `${e.className} ${e.level}`).join(','), 'Fighter 3,Wizard 1', 'replaced in place');
  assert(!A[0].custom && A[0].classId === 5 && A[0].prog.bab === 'good', 'the book\'s Fighter now');
  const rm = M.log.indexOf('rm:Fighter'), add = M.log.indexOf('add:Fighter');
  assert(rm >= 0 && add > rm, 'the custom list is removed, then the book\'s applied');
  // A DB class over a DB class (a level change) removes no skills (control).
  A = [{ className: 'Fighter', level: 2, classId: 5 }];
  M = make(false, A, []);
  M.applyToSheet('Fighter', '4', null);
  assert(!M.log.includes('rm:Fighter') && A[0].level === 4, 'a level change keeps the class skills (control)');
});

test('class skills: removing the last class that claims a skill clears its "prior class" mark', () => {
  // Found writing RQ93: reconcileCurrentClassSkills only visits boxes some class
  // still sources, so a ◆ set while a class was a prior class stayed after the class
  // was removed (any class, custom or not).
  let markGone = false;
  const mark = { remove() { markGone = true; } };
  const cell = { querySelector: (s) => (s === '.prior-class-skill-mark' && !markGone ? mark : null) };
  const cb = { dataset: { classSkillSources: 'Fighter', priorClassSkill: 'Fighter' }, checked: false,
    closest: () => cell, parentElement: cell, dispatchEvent() {} };
  const other = { dataset: { classSkillSources: 'Fighter,Wizard', priorClassSkill: 'Fighter' },
    checked: false, closest: () => cell, parentElement: cell, dispatchEvent() {} };
  const tab = { querySelectorAll: () => [cb, other] };
  new Function('document', liftClassPicker(['removeClassSkills', 'setPriorClassSkillMark']) +
    '\nremoveClassSkills("Fighter");')({ getElementById: () => tab });
  assert(!('classSkillSources' in cb.dataset), 'no class sources it');
  assert(!('priorClassSkill' in cb.dataset) && markGone, 'and its prior-class mark goes');
  assertEq(other.dataset.classSkillSources, 'Wizard', 'a box another class claims keeps that class');
});

// custom-class.js, evaluated with the real DB, data.js and class-variants.js.
function loadCustomClass(db, opts) {
  opts = opts || {};
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const DB = { isLoaded: () => opts.dbLoaded !== false,
    query: (s, p) => execAll(db, s, p), queryOne: (s, p) => execOne(db, s, p) };
  const win = { ClassPicker: opts.ClassPicker || null };
  const doc = opts.document || { getElementById: () => null, querySelectorAll: () => [], addEventListener() {},
    readyState: 'complete' };
  const CV = opts.ClassVariants === undefined ? loadClassVariants(db) : opts.ClassVariants;
  return new Function('window', 'document', 'DB', 'DND35', 'ClassVariants', 'ClassFeatures',
    'CharacterHistory', 'BuildTimeline', readSource('custom-class.js') + '\nreturn CustomClass;')(
    win, doc, DB, DND35, CV, opts.ClassFeatures, undefined, undefined);
}

test('custom class: the name guard refuses a DB class\'s name, and one it answers to', (db) => {
  const CC = loadCustomClass(db);
  const c = (n) => CC.nameConflict(n);
  assert(c('Monk') && c('Monk').exact, 'Monk is a DB class');
  assert(c('monk') && c('monk').exact, 'in any case');
  const w = c('Warrior');
  assert(w && !w.exact && w.dbName === 'Warrior (Generic Class)',
    '"Warrior" is a name UA\'s Warrior (Generic Class) answers to (ClassVariants.matchesClass)');
  assert(c('Succubus'), 'a token of "Succubus/Incubus (Demon)"');
  assertEq(c('Mystic Blade'), null, 'a name no DB class has');
  assertEq(c('Warrior (NPC)'), null, 'a qualified name is free');
  // Every DB class and prestige class, in every book: the book filter is not applied.
  const all = execAll(db, "SELECT DISTINCT name FROM entry WHERE type IN ('class', 'prc')");
  const missed = all.filter(r => !(c(r.name) && c(r.name).exact)).map(r => r.name);
  assertEq(missed.length, 0, `every DB class name is refused (missed: ${missed.slice(0, 5).join(', ')})`);
  // The same rule without ClassVariants loaded.
  const bare = loadCustomClass(db, { ClassVariants: null });
  assert(bare.nameConflict('Warrior') && !bare.nameConflict('Warrior (NPC)'), 'its fallback matches the same way');
  const def = (name) => ({ name, level: 3, prog: { bab: 'good', fort: 'good', ref: 'poor', will: 'poor' },
    hitDie: 10, classSkills: ['Climb'] });
  assert(!CC.validate(def('Monk')).ok, 'validate refuses Monk');
  assert(!CC.validate(def('Expert')).ok, 'and Expert (UA\'s generic Expert answers to it)');
  assert(!CC.validate(def('Gnoll (racial HD)')).ok, 'and the racial-HD row\'s name form');
  assert(!CC.validate(def('Fighter/Mage')).ok, 'and a "/", which the Class & Level box splits on');
  assert(!CC.validate(def('Blade, Moon')).ok,
    'and a ",", which the class-skill sources list splits on (removing the class could not untick its skills)');
  const ok = CC.validate(def('  Mystic   Blade '));
  assert(ok.ok && ok.def.name === 'Mystic Blade', 'a free name passes, spaces tidied');
  assert(!CC.validate(Object.assign(def('Mystic Blade'), { hitDie: 7 })).ok, 'a d7 does not');
  assert(!CC.validate(Object.assign(def('Mystic Blade'), { classSkills: ['Basket Weaving'] })).ok,
    'a skill the sheet does not have does not');
  assert(CC.validate(def('Monk'), { editing: 'Monk' }).ok,
    'an existing custom class keeps a name the DB has since gained (its chip offers the switch)');
  const loading = loadCustomClass(db, { dbLoaded: false });
  assert(!loading.validate(def('Mystic Blade')).ok, 'no new name while the DB cannot be asked');
  // An edit may not rename one custom class onto another, on either side: the model
  // would merge them (one definition per name), overwriting the other's.
  const held = { 'moon blade': { className: 'Moon Blade', prog: {}, hitDie: 4, classSkills: [] } };
  const withSheet = loadCustomClass(db, { ClassPicker: { getState: () => [], getStateB: () => [],
    isGestalt: () => true, getCustomClass: (n) => held[String(n).toLowerCase()] || null } });
  const onto = withSheet.validate(def('moon blade'), { editing: 'Mystic Blade' });
  assert(!onto.ok && /Moon Blade/.test(onto.error || ''), `a rename onto another custom class is refused (${onto.error})`);
  assert(withSheet.validate(def('Sun Blade'), { editing: 'Mystic Blade' }).ok, 'onto a free name it is fine');
});

test('custom class: the form has every field, and every <option> its value= (save-stability #1)', (db) => {
  const sheet = [{ className: 'Fighter', level: 2, classId: 1 },
    { className: 'Mystic Blade', level: 3, custom: true, prog: { bab: 'good', fort: 'good', ref: 'poor', will: 'poor' },
      hitDie: 10, classSkills: ['Climb'] }];
  const CP = { getState: () => sheet, getStateB: () => [], isGestalt: () => false };
  const CC = loadCustomClass(db, { ClassPicker: CP });
  const fresh = CC._html.classForm('new', { className: '', prog: {}, hitDie: 8, classSkills: [] }, 'A', 1);
  for (const cls of ['cc-name', 'cc-level', 'cc-place', 'cc-bab', 'cc-fort', 'cc-ref', 'cc-will', 'cc-hd',
                     'cc-save', 'cc-cancel', 'cc-error', 'cc-help']) {
    assert(fresh.includes(`class="${cls}`) || fresh.includes(` ${cls}"`), `the form has .${cls}`);
  }
  const options = (html) => html.match(/<option\b[^>]*>/g) || [];
  assert(options(fresh).length >= 3 + 2 * 3 + 5 + 1, 'BAB, three saves, Hit Die and placement options');
  assertEq(options(fresh).filter(o => !/\bvalue="/.test(o)).length, 0, 'every option has an explicit value=');
  for (const v of ['good', 'average', 'poor']) assert(fresh.includes(`<option value="${v}"`), `BAB ${v}`);
  for (const n of [4, 6, 8, 10, 12]) assert(fresh.includes(`<option value="${n}"`), `d${n}`);
  assertEq((fresh.match(/class="cc-skill-check"/g) || []).length, CC.skillSpecs().length,
    'one class-skill box per skill on the sheet');
  assert(fresh.includes('<option value="Fighter">Before Fighter 2</option>'), 'placement before an applied class');
  assert(/no class features/.test(fresh) && /spell or power resistance/.test(fresh),
    'the help text says what a custom class cannot do');
  const edit = CC._html.classForm('edit', sheet[1], 'A', 3);
  assert(edit.includes('Where it is') && edit.includes('value="__end__"'), 'an edit can stay put or move to the end');
  assert(!edit.includes('Before Mystic Blade'), 'and is not offered a place before itself');
  assert(/class="cc-hd"[^]*<option value="10" selected>/.test(edit), 'its Hit Die is selected');
  assert(/value="Climb" checked/.test(edit), 'and its class skills ticked');
  const spec = { label: 'varies (player-designated; one good, two poor)', good: 1, free: 6, fixed: ['Craft'], prose: [] };
  const des = CC._html.designateForm({ className: 'Warrior (Generic Class)' }, spec, null);
  assert(/value="Craft" checked disabled/.test(des), 'the skill the class gives is ticked and locked');
  assertEq(options(des).filter(o => !/\bvalue="/.test(o)).length, 0, 'designation options have value= too');
  assert(!/cc-name|cc-bab|cc-hd/.test(des), 'a designation asks only for saves and skills');
});

test('UA generic classes: the designation writer moves the saves (it was +0 to every save)', (db) => {
  // UA: "At 1st level, the character designates which saves are good or poor"
  // (unearthed_arcana_oef.txt L8700-8702). Their DB label "varies (player-
  // designated; ...)" counts as nothing.
  const varies = execAll(db, "SELECT name, source, json_extract(data, '$.fort_progression') AS f, " +
    "json_extract(data, '$.ref_progression') AS r, json_extract(data, '$.will_progression') AS w " +
    "FROM entry WHERE type IN ('class', 'prc') AND (json_extract(data, '$.fort_progression') LIKE 'varies%' " +
    "OR json_extract(data, '$.ref_progression') LIKE 'varies%' OR json_extract(data, '$.will_progression') LIKE 'varies%')");
  assertGE(varies.length, 3, 'the three UA generic classes');
  // Class Features as it behaves: one row per (name, class), a second turned away
  // with null; rows found in the DOM by their data-cust-key.
  const rows = new Map();
  let nextIdx = 0;
  const CF = {
    addCustomization: (m) => {
      if ([...rows.values()].some(x => x.name === m.name && x.class === m.class)) return null;
      const idx = String(nextIdx++);
      rows.set(idx, m);
      return idx;
    },
    getCustomizations: () => [...rows.values()],
    removeCustomization: (idx) => { rows.delete(String(idx)); },
  };
  const doc = { getElementById: () => null, addEventListener() {}, readyState: 'complete',
    querySelectorAll: (sel) => (/cf-customization/.test(sel)
      ? [...rows].map(([idx, m]) => ({ dataset: { custIdx: idx, custKey: `${m.name}|${m.class}` } })) : []) };
  let sheet = [];
  const CP = { getState: () => sheet, getStateB: () => [], isGestalt: () => false };
  const CC = loadCustomClass(db, { ClassFeatures: CF, ClassPicker: CP, document: doc });
  const entryOf = (r, level) => ({ className: r.name, source: r.source, level,
    prog: { bab: 'good', fort: r.f, ref: r.r, will: r.w } });
  // DB-wide: every class that leaves its saves to the player has a designation path.
  for (const r of varies) {
    const spec = CC.designationSpec(entryOf(r, 1));
    assert(spec && (spec.good === 1 || spec.good === 2), `${r.name}: good-save count read from its label`);
    assert(spec.free > 0 && spec.fixed.includes('Craft'), `${r.name}: how many skills it chooses, plus Craft`);
  }
  const warrior = varies.find(r => r.name === 'Warrior (Generic Class)');
  const expert = varies.find(r => r.name === 'Expert (Generic Class)');
  const spec = CC.designationSpec(entryOf(warrior, 5));
  assertEq(`${spec.good}/${spec.free}/${spec.fixed.join(',')}`, '1/6/Craft',
    'Warrior: one good save; six skills, plus Craft (UA L8954-8956)');
  assertEq(CC.designationSpec(entryOf(varies.find(r => r.name === 'Spellcaster (Generic Class)'), 1)).fixed.join('|'),
    'Craft|Knowledge (all)|Profession', 'Spellcaster: plus Craft, Knowledge (all), and Profession (UA L8866-8867)');
  sheet = [entryOf(warrior, 5), entryOf(expert, 3)];
  const six = ['Bluff', 'Hide', 'Intimidate', 'Jump', 'Move Silently', 'Tumble'];
  assert(!CC.designate('Warrior (Generic Class)', { saves: { fort: 'good', ref: 'good', will: 'poor' }, skills: six }).ok,
    'a warrior has ONE good save');
  assert(!CC.designate('Expert (Generic Class)', { saves: { fort: 'poor', ref: 'good', will: 'poor' }, skills: [] }).ok,
    'an expert has TWO good saves');
  assertEq(rows.size, 0, 'a refusal writes nothing');
  // UA's own example designates seven for "six class skills, plus Craft" (L8722-8727
  // against L8956): more than printed is saved, with a warning, never refused.
  const kevin = ['Bluff', 'Hide', 'Intimidate', 'Jump', 'Move Silently', 'Profession', 'Tumble'];
  const seven = CC.designate('Warrior (Generic Class)', { saves: { fort: 'poor', ref: 'good', will: 'poor' },
    skills: kevin.concat(['Craft']) });
  assert(seven.ok, `UA's worked example is accepted (${seven.error})`);
  assert(/6/.test(seven.warning || '') && /7/.test(seven.warning || ''),
    `with a warning that names both counts (${seven.warning})`);
  assertEq(rows.size, 1, 'one designation row');
  // Changing it replaces the earlier row. Class Features keeps one row per (name,
  // class), so a second write without the removal was turned away and nothing changed.
  const r = CC.designate('Warrior (Generic Class)', { saves: { fort: 'poor', ref: 'good', will: 'poor' },
    skills: six.concat(['Craft']) });
  assert(r.ok, `designated (${r.error})`);
  assert(!r.warning, 'six chosen: no warning');
  assertEq(rows.size, 1, 're-designated: still one row');
  assertEq([...rows.values()][0].classSkillChanges.add.length, 7,
    'and it is the new one (Craft and six, not Kevin\'s seven and Craft)');
  const again = CC.designate('Warrior (Generic Class)', { saves: { fort: 'poor', ref: 'poor', will: 'good' },
    skills: six });
  assert(again.ok, `and once more (${again.error})`);
  assertEq(JSON.stringify([...rows.values()].map(m => m.saveProgressions)),
    '[{"fort":"poor","ref":"poor","will":"good"}]', 'the latest choice, alone');
  // The write is checked: a row Class Features turns away is a failure, not a success.
  const stuck = { addCustomization: () => null, getCustomizations: () => [], removeCustomization() {} };
  const CC2 = loadCustomClass(db, { ClassFeatures: stuck, ClassPicker: CP });
  assertEq(CC2.designate('Warrior (Generic Class)', { saves: { fort: 'poor', ref: 'good', will: 'poor' },
    skills: six }).ok, false, 'a designation Class Features did not take is reported as failed');
  // The rest reads the Ref designation.
  rows.clear();
  assert(CC.designate('Warrior (Generic Class)', { saves: { fort: 'poor', ref: 'good', will: 'poor' },
    skills: six.concat(['Craft']) }).ok, 'designated Ref');
  const meta = [...rows.values()][0];
  assertEq(meta.kind, 'Designation', 'written as a Class Features customization');
  assertEq(meta.class, 'Warrior (Generic Class)', 'for that class');
  assertEq(JSON.stringify(meta.saveProgressions), '{"fort":"poor","ref":"good","will":"poor"}', 'its saves');
  assertEq(meta.classSkillChanges.add.join('|'), 'Craft|' + six.join('|'), 'Craft, then the six chosen');
  assert(/^Choose any six skills/.test(meta.classSkillChanges.remove[0]), 'the printed sentence goes');
  // The numbers, through the real synthesis: Warrior 5, Ref good, is F1 / R4 / W1.
  const M = loadGestaltMath(db);
  const row = classRow(db, 'Warrior (Generic Class)', 'Unearthed Arcana', 5);
  const key = (t) => `${t.bab}/${t.fort}/${t.ref}/${t.will}`;
  const prev = globalThis.ClassFeatures;
  try {
    globalThis.ClassFeatures = { getCustomizations: () => [] };
    assertEq(key(M.aggregateTotals([row])), '5/0/0/0', 'undesignated: +0 to every save (the bug)');
    globalThis.ClassFeatures = { getCustomizations: () => [meta] };
    assertEq(key(M.aggregateTotals([row])), '5/1/4/1', 'designated Ref: F1 / R4 / W1');
  } finally {
    if (prev === undefined) delete globalThis.ClassFeatures; else globalThis.ClassFeatures = prev;
  }
  assert(!CC.isDesignatable({ className: 'Fighter', prog: { fort: 'good', ref: 'poor', will: 'poor' } }),
    'a printed progression has nothing to designate');
});

// ---- Report queue round 7: the Buff Stack (report rmx5yyxyo-6e29) ---------
//
// buffs.js evaluated in Node with the real data.js and, where a test needs it,
// the real DB behind a DB-shaped stub. No DOM: the module's renderers find no
// host and return, which is the path a load-before-build takes too.
function loadBuffs(db, extra = {}) {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  // extra.DB: a crafted DB-shaped stub (an entry the real DB does not carry).
  const DBstub = extra.DB || (db ? { isLoaded: () => true, query: (s, p) => execAll(db, s, p),
    queryOne: (s, p) => execOne(db, s, p) } : undefined);
  const doc = { addEventListener() {}, getElementById: () => null,
    querySelectorAll: (s) => (s === '.custom-skill-name' ? (extra.customSkills || []).map(value => ({ value })) : []),
    readyState: 'complete' };
  // buff-rules.js first, as index.html loads it: buffs.js reads it at load.
  const BuffRules = new Function('document', 'DB', 'DND35', 'ClassPicker',
    readSource('buff-rules.js') + '\nreturn BuffRules;')(doc, DBstub, DND35, extra.ClassPicker);
  const fn = new Function('window', 'document', 'DB', 'DND35', 'DefenseRiders',
    'Lookup', 'Feats', 'Spells', 'setTimeout', 'clearTimeout', 'BuffRules',
    readSource('buffs.js') + '\nreturn Buffs;');
  // Riders sync synchronously here, so a test can read what was pushed.
  const Buffs = fn({ recalcAll() {} }, doc, DBstub, DND35, extra.DefenseRiders,
    extra.Lookup, extra.Feats, undefined, (f) => { f(); return 0; }, () => {}, BuffRules);
  return { Buffs, DND35, BuffRules };
}
const ROW = (bonus_type, target, amount, bonus_category, more = {}) =>
  Object.assign({ bonus_type, target, amount, bonus_category, condition: null }, more);

test('buffs: every aggregator lists Buffs', () => {
  const app = readSource('app.js');
  const cab = extractFunctionBody(app, 'collectActiveBonuses');
  for (const g of ['getActiveSaveBonuses', 'getActiveACBonuses', 'getActiveInitiativeBonuses',
                   'getActiveAbilityRows', 'getActiveAttackDamage']) {
    assert(new RegExp(`Buffs\\.${g}\\(\\)`).test(cab), `collectActiveBonuses must read Buffs.${g}`);
  }
  assert(/typeof Buffs !== "undefined" \? Buffs : null/.test(cab), 'the speed module list carries Buffs');
  const data = readSource('data.js');
  // Method shorthand in the DND35 object: sliced to the next method.
  for (const [fn, next] of [['collectAbilityCheckBonuses', 'categorizeGrappleBonuses('],
                            ['collectGrappleBonuses', 'categorizeACBonuses(']]) {
    const i = data.indexOf(`${fn}() {`);
    assert(i > 0 && /typeof Buffs !== 'undefined' \? Buffs : null/.test(data.slice(i, data.indexOf(next, i))),
      `DND35.${fn}'s module list carries Buffs`);
  }
  assert(/Buffs\.getActiveSkillBonuses\(\)/.test(readSource('skills.js')), 'skills.js stacks the buff skill rows');
  const ch = readSource('character.js');
  assert(/Buffs\.rowApplies\(b, rowCtx\)/.test(ch) && /bonuses\.attackEnh/.test(ch)
    && /buffDamageEnh: bonuses\.damageEnh/.test(ch), 'the attack row filters buff rows by scope and maxes their enhancement');
  const dc = readSource('damage-calc.js');
  assert(/ctx\.buffDamageEnh/.test(dc) && /\.filter\(applies\)/.test(dc), 'the damage row filters and maxes them too');
  assert(/flat_total: [^\n]*\+ buffs \+/.test(dc), 'and the published components still sum');
  // In load order: before app.js, which builds it.
  const html = readSource('index.html');
  assert(html.indexOf("'buffs.js'") > 0 && html.indexOf("'buffs.js'") < html.indexOf("'app.js'"),
    'index.html loads buffs.js before app.js');
  assert(html.indexOf("'buff-rules.js'") > 0 && html.indexOf("'buff-rules.js'") < html.indexOf("'buffs.js'"),
    'and buff-rules.js before buffs.js, which reads it at load');
  assert(html.includes('id="buff-stack-container"')
    && html.indexOf('id="buff-stack-container"') > html.indexOf('id="conditions-container"'),
    'the Buff Stack section sits under Conditions');
});

test('buffs: per_level scaling folds by caster level and caps (Shield of Faith, Barkskin)', () => {
  const { Buffs } = loadBuffs(null);
  // PHB Shield of Faith: +2 deflection, +1 per six caster levels, max +5.
  const sof = ROW('ac', null, 2, 'deflection', { scaling: { kind: 'per_level', step: 1, per: 6, max: 5 } });
  assertEq([1, 6, 12, 18].map(cl => Buffs.foldScaling(sof, cl).amount).join('/'), '2/3/4/5',
    'Shield of Faith at CL 1/6/12/18');
  // PHB Barkskin: +2 enhancement to natural armor, +1 per three caster levels
  // ABOVE 3rd, max +5 at 12th.
  const bark = ROW('natural_armor', null, 2, 'enhancement',
    { scaling: { kind: 'per_level', step: 1, per: 3, offset: 3, max: 5 } });
  assertEq([3, 6, 9, 12, 15].map(cl => Buffs.foldScaling(bark, cl).amount).join('/'), '2/3/4/5/5',
    'Barkskin at CL 3/6/9/12/15');
  assertEq(Buffs.foldScaling(bark, 1).amount, 2, 'below its offset it adds nothing, never subtracts');
  const none = Buffs.foldScaling(sof, null);
  assertEq(none.amount, 2, 'no caster level: the minimum');
  assert(none.needsCL, '...and the card says so');
  const tbl = ROW('ac', null, null, 'deflection', { scaling: { kind: 'table',
    rows: [{ level: 1, amount: 3 }, { level: 4, amount: 4 }, { level: 8, amount: 5 }] } });
  assertEq([1, 5, 9].map(cl => Buffs.foldScaling(tbl, cl).amount).join('/'), '3/4/5', 'a level table');
  assert(Buffs.foldScaling(ROW('ability', 'Cha', null, 'enhancement'), 5).unresolved,
    'a row with no fixed amount (rolled) is unresolved, not a 0');
});

test('buffs: who cast it picks the rows (target_scope), so debuffs land', () => {
  const { Buffs } = loadBuffs(null);
  // Battletide's shape: unscoped rows are the caster's own, 'enemies' rows
  // are the penalty on everyone else.
  const tide = [ROW('attack', null, 1, 'untyped'), ROW('attack', null, -2, 'untyped', { target_scope: 'enemies' })];
  const amounts = (rows) => rows.map(r => r.amount).join(',');
  assertEq(amounts(Buffs.selectRows(tide, 'self')), '1', 'cast by me: the caster\'s row');
  assertEq(amounts(Buffs.selectRows(tide, 'enemy')), '-2', 'cast by an enemy: the debuff lands');
  assertEq(amounts(Buffs.selectRows(tide, 'ally')), '', 'cast by an ally: neither is mine');
  const allies = [ROW('ability', 'Str', 2, 'morale', { target_scope: 'allies' }),
                  ROW('save', 'all', 1, 'morale', { target_scope: 'self_and_allies' })];
  assertEq(amounts(Buffs.selectRows(allies, 'ally')), '2,1', 'ally: allies and self_and_allies');
  assertEq(amounts(Buffs.selectRows(allies, 'self')), '1', 'self: self_and_allies only');
  // A touch buff names no audience: its rows are its target's, whoever cast it.
  const bulls = [ROW('ability', 'Str', 4, 'enhancement')];
  for (const c of ['self', 'ally', 'enemy']) {
    assertEq(amounts(Buffs.selectRows(bulls, c)), '4', `an unscoped entry reaches its target (${c})`);
  }
  assertEq(amounts(Buffs.selectRows([ROW('ac', null, 2, 'luck', { target_scope: 'touched animal' })], 'ally')), '',
    'a scope naming someone else reaches no one here');
  Buffs.loadData({ _buffs: [{ name: 'Battletide', type: 'custom', castBy: 'enemy', rows: tide }] });
  const atk = Buffs.getActiveAttackDamage().attack;
  assertEq(amounts(atk), '-2', 'the routed attack rows follow the caster too');
});

test('buffs: the same spell twice counts once, the strongest instance', () => {
  const { Buffs, DND35 } = loadBuffs(null);
  const sof = [ROW('ac', null, 2, 'deflection', { scaling: { kind: 'per_level', step: 1, per: 6, max: 5 } })];
  const haste = [ROW('ac', null, 1, 'dodge')];
  Buffs.loadData({ _buffs: [
    { name: 'Shield of Faith', type: 'custom', cl: 1, rows: sof },
    { name: 'Shield of Faith', type: 'custom', cl: 12, castBy: 'ally', rows: sof },
    { name: 'Haste', type: 'custom', cl: 5, rows: haste },
    { name: 'haste', type: 'custom', cl: 7, castBy: 'ally', rows: haste },
  ] });
  const counted = Buffs.countedBuffs().map(b => `${b.name}@${b.cl}`).join(',');
  assertEq(counted, 'Shield of Faith@12,haste@7', 'the CL 12 shield (+4) and one haste');
  const items = Buffs.getActiveACBonuses().items;
  assertEq(items.map(i => `${i.type}${i.ac}`).join(','), 'Deflection4,Dodge1',
    'two hastes do not give +2 dodge (stackBonuses sums dodge, so the dedupe is load-bearing)');
  // Same CL: the larger effect (two rays of enfeeblement, -4 and -6: the -6).
  Buffs.loadData({ _buffs: [
    { name: 'Ray of Enfeeblement', type: 'custom', castBy: 'enemy', cl: 3, rows: [ROW('ability', 'Str', -4, 'untyped')] },
    { name: 'Ray of Enfeeblement', type: 'custom', castBy: 'enemy', cl: 3, rows: [ROW('ability', 'Str', -6, 'untyped')] },
  ] });
  assertEq(Buffs.getActiveAbilityRows().map(r => r.amount).join(','), '-6', 'only the best one applies (PHB p.172)');
  // Unticked ones never count.
  Buffs.loadData({ _buffs: [{ name: 'Bless', type: 'custom', active: false, rows: [ROW('attack', null, 1, 'morale')] }] });
  assertEq(Buffs.activeRows().length, 0, 'an unticked buff adds nothing');
  assert(DND35.stackBonuses, 'data.js loaded');
});

test('buffs: ability scores are typed across sources; bonus spells leave buffs out', () => {
  const { Buffs, DND35 } = loadBuffs(null);
  const body = extractFunctionBody(readSource('app.js'), 'collectActiveBonuses');
  const names = ['ClassFeatures', 'Equipment', 'Conditions', 'Bloodline', 'Buffs', 'DND35'];
  const collect = new Function(...names, body);
  const belt = { getActiveBonuses: () => ({ abilities: { STR: 4 },
    abilityRows: [{ ability: 'STR', amount: 4, bonus_category: 'enhancement', source: 'Belt of Giant Strength +4' }] }) };
  const rage = (on) => ({ getActiveBonuses: () => ({ abilities: on ? { STR: 4, CON: 4 } : {}, saveBonuses: [], ac: 0 }) });
  const run = (buffs, opts = {}) => {
    Buffs.loadData({ _buffs: buffs });
    return collect(rage(opts.rage), opts.equipment || belt, undefined, undefined, Buffs, DND35);
  };
  const bulls = { name: "Bull's Strength", type: 'custom', rows: [ROW('ability', 'Str', 4, 'enhancement')] };
  let b = run([bulls]);
  assertEq(b.abilities.STR, 4, "Bull's Strength +4 and a belt +4 (both enhancement): +4, not +8");
  assertEq(b.abilityStacks.STR.suppressed.length, 1, 'the other one is kept, shown as not stacking');
  b = run([{ name: 'Rage (spell)', type: 'custom', rows: [ROW('ability', 'Str', 2, 'morale')] }]);
  assertEq(b.abilities.STR, 6, 'morale +2 and enhancement +4 add');
  b = run([bulls], { equipment: { getActiveBonuses: () => ({ abilities: { STR: 2 },
    abilityRows: [{ ability: 'STR', amount: 2, bonus_category: 'enhancement' }, { ability: 'STR', amount: 2, bonus_category: 'enhancement' }] }) } });
  assertEq(b.abilities.STR, 4, 'two enhancement items do not add either');
  b = run([bulls], { rage: true });
  assertEq(b.abilities.STR, 8, "a barbarian's rage is an untyped +4 (PHB), so it adds to Bull's Strength");
  assertEq(b.abilities.CON, 4, 'and Con +4');
  // The case that tells untyped from morale (enhancement + anything adds either
  // way): rage's +4 with the rage SPELL's +2 morale. Untyped: +6; morale: +4.
  const none = { getActiveBonuses: () => ({ abilities: {}, abilityRows: [] }) };
  b = run([{ name: 'Rage (spell)', type: 'custom', rows: [ROW('ability', 'Str', 2, 'morale')] }], { rage: true, equipment: none });
  assertEq(b.abilities.STR, 6, "a barbarian's rage (untyped, PHB 2778-2779) adds to a morale bonus: +6, not +4");
  // Bonus spells: PHB eagle's splendor, "do not gain any additional bonus
  // spells ... but the save DCs ... do increase".
  b = run([{ name: "Fox's Cunning", type: 'custom', rows: [ROW('ability', 'Int', 4, 'enhancement')] }]);
  assertEq(b.abilities.INT, 4, "Fox's Cunning raises Int");
  assertEq(b.abilitiesNoBuffs.INT || 0, 0, '...but not the Int bonus spells read');
  assertEq(b.abilitiesNoBuffs.STR, 4, 'items still count for bonus spells (only buffs are left out)');
  const app = readSource('app.js');
  assert(/bonuses\.bonusSpellAbilityMod = \(ability\) => getAbilityMod\(ability, bonuses\.abilitiesNoBuffs\)/.test(app),
    'recalcAll hands Spells the no-buff modifier');
  const rec = extractFunctionBody(readSource('spells.js'), 'recalc');
  assert(/_getBonusSpellMod = bonuses\.bonusSpellAbilityMod/.test(rec)
    && /const bonusAbilityMod = bonusAbility && bonusSpellModFn \? bonusSpellModFn\(bonusAbility\)/.test(rec)
    && /const abilityMod = ability && abilityModFn \? abilityModFn\(ability\)/.test(rec),
    'Spells.recalc: the DC uses the full modifier, bonus spells the no-buff one');
  // And the rest of the routing, through the same harness.
  b = run([{ name: 'Bless', type: 'custom', rows: [ROW('attack', null, 1, 'morale'), ROW('save', 'all', 1, 'morale', { condition: 'against fear effects' })] },
           { name: 'Greater Magic Weapon', type: 'custom', weaponTarget: 'Longsword', rows: [ROW('attack', null, 3, 'enhancement', { applies_to: 'one_weapon' })] },
           { name: 'Resistance', type: 'custom', rows: [ROW('save', 'all', 1, 'resistance')] }]);
  assertEq(b.attackTyped.filter(r => r.origin === 'buff').map(r => r.amount).join(','), '1', 'Bless reaches attackTyped');
  assertEq(b.attackEnh.map(r => `${r.amount}${r.appliesTo}:${r.weaponTarget}`).join(','), '3one_weapon:Longsword',
    'a weapon enhancement goes to the Enh max, aimed at its weapon');
  assertEq(b.saveTyped.will.map(r => `${r.amount} ${r.bonus_category}`).join(','), '1 resistance', 'Resistance reaches the saves');
  assert(b.saveSituational.some(s => /fear/.test(s.condition)), 'a conditional save row is a note, never a total');
});

test('buffs: a row reaches the attacks its scope names', () => {
  const { Buffs } = loadBuffs(null);
  const ctx = (kind, style, weaponName) => ({ kind, style, weaponName });
  const sword = ctx('melee', 'one-hand', 'longsword'), bow = ctx('ranged', 'two-hand', 'longbow');
  const bite = ctx('melee', 'natural', 'bite'), claw = ctx('melee', 'natural', 'claw');
  const fist = ctx('melee', 'unarmed', 'unarmed strike');
  const on = (scope, c, w) => Buffs.rowApplies({ appliesTo: scope, weaponTarget: w }, c);
  assert(on(undefined, bow) && on('all', bite), 'all: everything');
  assert(on('melee', sword) && !on('melee', bow) && on('ranged', bow) && !on('ranged', sword), 'melee / ranged');
  assert(on('natural', claw) && !on('natural', sword), 'natural');
  assert(on('bite', bite) && !on('bite', claw), 'bite: a natural attack named bite');
  assert(on('manufactured', sword) && !on('manufactured', fist) && !on('manufactured', claw), 'manufactured');
  assert(on('unarmed', fist) && !on('unarmed', sword), 'unarmed');
  assert(on('one_weapon', sword, 'Longsword') && !on('one_weapon', bow, 'Longsword') && !on('one_weapon', sword),
    'one weapon: only the attack it names, and none when it names none');
  // PHB magic fang: "a slam attack, fist, bite, or other natural weapon"; a
  // monk's unarmed strike is "treated both as a manufactured weapon and a
  // natural weapon" for magic fang AND magic weapon (PHB p.41).
  assert(on('natural', fist), 'a natural-weapon row (magic fang) reaches a fist');
  assert(!on('manufactured', fist) && Buffs.rowApplies({ appliesTo: 'manufactured' }, Object.assign({ monk: true }, fist)),
    'a manufactured-weapon row (magic weapon) reaches an unarmed strike only for a monk');
  const monkLevels = { getClassLevel: (n) => (n === 'Monk' ? 3 : 0) };
  const asMonk = loadBuffs(null, { ClassPicker: monkLevels }).Buffs;
  assert(asMonk.rowApplies({ appliesTo: 'manufactured' }, fist) && !asMonk.rowApplies({ appliesTo: 'manufactured' }, claw),
    '...read from the class list (ClassPicker.getClassLevel), and never a claw');
  // An unscoped ENHANCEMENT attack row is its one weapon (Boneblade), never every attack.
  const { BuffRules } = loadBuffs(null);
  assertEq(BuffRules.attackScope(ROW('attack', null, 1, 'enhancement')), 'one_weapon', 'unscoped enhancement: one weapon');
  assertEq(BuffRules.attackScope(ROW('attack', null, 1, 'luck')), 'all', 'unscoped luck: every attack');
  assertEq(BuffRules.attackScope(ROW('attack', 'all', 1, 'enhancement', { applies_to: 'all' })), 'all', 'applies_to wins');
  assertEq(BuffRules.attackScope(ROW('attack', 'ranged attacks', 1, 'morale')), null, 'a prose target is a note');
});

test('buffs: an unscoped enhancement row from the DB waits for its weapon (Boneblade)', (db) => {
  const { Buffs } = loadBuffs(db);
  const e = Buffs.findEntry('Boneblade', 'spell', '');
  assert(e && e.rows.some(r => r.bonus_type === 'attack' && !r.applies_to && String(r.bonus_category).toLowerCase() === 'enhancement'),
    'Boneblade carries an unscoped enhancement attack row (the case this guards)');
  Buffs.loadData({ _buffs: [{ name: 'Boneblade', source: e.source, type: 'spell', cl: 9 }] });
  const ad = Buffs.getActiveAttackDamage();
  assert(ad.attackEnh.length > 0 && ad.attackEnh.every(r => r.appliesTo === 'one_weapon'), 'its enhancement is one weapon\'s');
  const sword = { kind: 'melee', style: 'one-hand', weaponName: 'Longsword' };
  assert(!ad.attackEnh.some(r => Buffs.rowApplies(r, sword)), 'with no weapon picked it reaches no attack');
  Buffs.loadData({ _buffs: [{ name: 'Boneblade', source: e.source, type: 'spell', cl: 9, weaponTarget: 'Longsword' }] });
  const picked = Buffs.getActiveAttackDamage().attackEnh;
  assert(picked.some(r => Buffs.rowApplies(r, sword)) && !picked.some(r => Buffs.rowApplies(r, Object.assign({}, sword, { weaponName: 'Dagger' }))),
    'picked, it reaches that attack and no other');
});

test('buffs: natural armor, riders and the DB rows of an unedited buff', (db) => {
  const pushed = new Map();
  const cleared = [];
  const DefenseRiders = {
    applyFromSource: (k, spec) => { if (spec) pushed.set(k, spec); else { pushed.delete(k); cleared.push(k); } },
    sourceKeys: () => [...pushed.keys()].concat(['buff:Gone', 'race:Elf']) };
  const { Buffs } = loadBuffs(db, { DefenseRiders });
  Buffs.loadData({ _buffs: [
    { name: 'Barkskin', type: 'custom', cl: 6, rows: [ROW('natural_armor', null, 2, 'enhancement', { scaling: { kind: 'per_level', step: 1, per: 3, offset: 3, max: 5 } })] },
    { name: 'Stone Body', type: 'custom', rows: [ROW('ac', null, 2, 'natural')] },
    { name: 'Resist Energy', type: 'custom', rows: [ROW('energy_resistance', 'Fire', 10, 'untyped')] },
  ] });
  const items = Buffs.getActiveACBonuses().items.map(i => `${i.type}:${i.ac}:${i.touch}:${i.stacks}`).join(',');
  assertEq(items, 'Natural Armor Enhancement:3:false:false,Natural Armor:2:false:false',
    'an enhancement TO natural armor is its own best-of bucket; a natural armor bonus overlaps the field');
  assert(pushed.has('buff:Resist Energy') && pushed.get('buff:Resist Energy').resistances[0].damage_type === 'fire',
    'energy resistance becomes a DefenseRiders row, keyed buff:<name>');
  assert(cleared.includes('buff:Gone') && !cleared.includes('race:Elf'),
    'a stale buff: key is swept on load, and nobody else\'s');
  const soul = readSource('soulmeld-effects.js');
  assert(/type: enh \? 'Natural Armor Enhancement' : 'Natural Armor'/.test(soul),
    'a soulmeld\'s enhancement to natural armor shares the bucket, so it and Barkskin do not add');
  // The DB: "Greater Magic Weapon" is "Magic Weapon, Greater"; name + source, never an id.
  const gmw = Buffs.findEntry('Greater Magic Weapon', 'spell', '');
  assert(gmw && gmw.name === 'Magic Weapon, Greater' && Array.isArray(gmw.rows), 'the inverted name resolves');
  // Asserted, not `if`-guarded: a DB change must not quietly switch this off.
  const anyRows = execOne(db, "SELECT name, source FROM entry WHERE type='spell' " +
    "AND json_array_length(json_extract(data,'$.bonuses')) > 0 " +
    "AND json_extract(data,'$.bonuses') NOT LIKE '%target_scope%' " +
    "AND json_extract(data,'$.bonuses') NOT LIKE '%scaling%' ORDER BY name LIMIT 1");
  assert(anyRows, 'the DB has a spell with plain bonus rows to read live');
  Buffs.loadData({ _buffs: [{ name: anyRows.name, source: anyRows.source, type: 'spell' }] });
  assert(Buffs.list()[0].rows === null, 'an unedited book buff stores no rows');
  assert(Buffs.resolveBuff(Buffs.list()[0]).applied.length + Buffs.resolveBuff(Buffs.list()[0]).unresolved.length > 0,
    `its rows are read live from the DB (${anyRows.name})`);
  assertEq(Buffs.collectData()._buffs[0].rows, undefined, '...and are not saved, so a DB fix reaches the character');
});

// R7 review, rules finding: 82 spells / powers / invocations carry their
// energy resistance, DR, immunities and fast healing in the DB's top-level
// fields (DefenseRiders' vocabulary), never as `bonuses` rows. A sent Heart of
// Fire showed "No effects yet" and pushed no rider.
test('buffs: a book buff\'s resistances, DR and immunities reach DefenseRiders', (db) => {
  const pushed = new Map();
  const DefenseRiders = { applyFromSource: (k, spec) => { if (spec) pushed.set(k, spec); else pushed.delete(k); },
    sourceKeys: () => [...pushed.keys()] };
  const { Buffs } = loadBuffs(db, { DefenseRiders });
  // Every shape the DB ships on these types, read off the DB itself.
  const kinds = execAll(db, "SELECT " +
    "SUM(json_extract(data,'$.resistances') IS NOT NULL) AS res, SUM(json_extract(data,'$.damage_reduction') IS NOT NULL) AS dr, " +
    "SUM(json_extract(data,'$.immunities') IS NOT NULL) AS imm, SUM(json_extract(data,'$.fast_healing') IS NOT NULL) AS fh, " +
    "SUM(json_extract(data,'$.regeneration') IS NOT NULL) AS regen, SUM(json_extract(data,'$.vulnerabilities') IS NOT NULL) AS vuln " +
    "FROM entry WHERE type IN ('spell','power','invocation','mystery','maneuver')")[0];
  assert(kinds.res > 0 && kinds.dr > 0 && kinds.imm > 0, 'the DB still carries these fields (else this guards nothing)');
  assertEq(`${kinds.regen}/${kinds.vuln}`, '0/0',
    'no buff entry carries regeneration or vulnerabilities (buff-rules.js reads neither: add them if this changes)');
  const heart = Buffs.findEntry('Heart of Fire', 'spell', '');
  assert(heart && heart.rows.some(r => r.bonus_type === 'energy_resistance' && r.target === 'fire' && r.amount === 20),
    'Heart of Fire\'s resistances (fire 20) become a row');
  Buffs.loadData({ _buffs: [{ name: 'Heart of Fire', source: heart.source, type: 'spell', cl: 9 }] });
  const spec = pushed.get('buff:Heart of Fire');
  assert(spec && spec.resistances.some(r => r.damage_type === 'fire' && r.amount === 20), 'and a DefenseRiders row, unedited');
  assertEq(Buffs.collectData()._buffs[0].rows, undefined, 'read live, so not saved');
  // DR: a named bypass, and both dashes the DB uses for "nothing bypasses"
  // (Ice Shield an em dash, Shield of Lathander an en dash). Read from the
  // printing the sheet resolves; the Spell Compendium reprints of 19 such
  // spells (Stone Body, Angelskin, ...) carry none of these fields today.
  for (const [n, bypass] of [['Ice Shield', null], ['Shield of Lathander', null], ['Transcend Mortality', 'epic']]) {
    const e = Buffs.findEntry(n, 'spell', '');
    assert(e, `${n} is in the DB`);
    const dr = e.rows.find(r => r.bonus_type === 'damage_reduction');
    assert(dr && dr.amount > 0, `${n}: a DR row`);
    assertEq(dr.target, bypass, `${n}: its bypass (null = DR X/—)`);
  }
  Buffs.loadData({ _buffs: [{ name: 'Shield of Lathander', type: 'spell', cl: 10 }, { name: 'Empyreal Ecstasy', type: 'spell', cl: 10 }] });
  const lath = pushed.get('buff:Shield of Lathander');
  assert(lath && lath.damage_reduction.length === 1 && lath.damage_reduction[0].bypass === '' && lath.damage_reduction[0].stacks === false,
    'Shield of Lathander: DR 15/— (blank bypass), not stacking');
  const ecstasy = pushed.get('buff:Empyreal Ecstasy');
  assert(ecstasy && ecstasy.immunities.includes('mind-affecting'), 'Empyreal Ecstasy: immune to mind-affecting');
  // Fast healing is listed on the card but not pushed: DefenseRiders takes no
  // fast healing from a source.
  const fhName = execOne(db, "SELECT name FROM entry WHERE type='spell' AND json_extract(data,'$.fast_healing') IS NOT NULL " +
    "AND json_extract(data,'$.resistances') IS NULL AND json_extract(data,'$.damage_reduction') IS NULL " +
    "AND json_extract(data,'$.immunities') IS NULL ORDER BY name LIMIT 1");
  assert(fhName, 'a spell with fast healing');
  Buffs.loadData({ _buffs: [{ name: fhName.name, type: 'spell', cl: 10 }] });
  assert(Buffs.resolveBuff(Buffs.list()[0]).applied.some(r => r.bonus_type === 'fast_healing'), `${fhName.name}: fast healing is a row`);
  assert(!pushed.has('buff:' + Buffs.list()[0].name), '...that no rider claims');
});

test('buffs: a friend\'s casting and an enemy\'s are two effects; notes never shadow a total', () => {
  const { Buffs } = loadBuffs(null);
  // PHB prayer: +1 luck to allies, -1 luck to enemies. One of each lands both.
  const prayer = [ROW('attack', null, 1, 'luck', { target_scope: 'self_and_allies', applies_to: 'all' }),
                  ROW('attack', null, -1, 'luck', { target_scope: 'enemies', applies_to: 'all' })];
  Buffs.loadData({ _buffs: [{ name: 'Prayer', type: 'custom', castBy: 'ally', cl: 5, rows: prayer },
                            { name: 'Prayer', type: 'custom', castBy: 'enemy', cl: 9, rows: prayer }] });
  assertEq(Buffs.countedBuffs().map(b => b.castBy).join(','), 'ally,enemy', 'both castings count');
  assertEq(Buffs.getActiveAttackDamage().attack.map(r => r.amount).sort().join(','), '-1,1', 'the +1 and the -1 both land');
  // Two enemies' prayers are one effect.
  Buffs.loadData({ _buffs: [{ name: 'Prayer', type: 'custom', castBy: 'enemy', cl: 5, rows: prayer },
                            { name: 'Prayer', type: 'custom', castBy: 'enemy', cl: 9, rows: prayer }] });
  assertEq(Buffs.countedBuffs().map(b => b.cl).join(','), '9', 'two enemy prayers: one, the higher CL');
  // A casting whose bigger row is a conditional note does not shadow one that
  // adds to a total.
  Buffs.loadData({ _buffs: [
    { name: 'Same', type: 'custom', cl: 10, rows: [ROW('save', 'all', 4, 'morale', { condition: 'against fear' })] },
    { name: 'Same', type: 'custom', cl: 1, rows: [ROW('save', 'all', 2, 'morale')] }] });
  assertEq(Buffs.countedBuffs().map(b => b.cl).join(','), '1', 'the +2 that counts beats the +4 that is a note');
  assertEq(Buffs.getActiveSaveBonuses().direct.will.map(r => r.amount).join(','), '2', 'so Will gets its +2');
});

test('buffs: skill rows key to the row skills.js matches, or say they reach none', () => {
  const { Buffs } = loadBuffs(null, { customSkills: ['Basket Weaving'] });
  Buffs.loadData({ _buffs: [{ name: 'Skills', type: 'custom', rows: [
    ROW('skill', 'All skills', 2, 'morale'), ROW('skill', 'Hide', 2, 'competence'),
    ROW('skill', 'Knowledge (all)', 5, 'insight'), ROW('skill', 'Knowledge (nature)', 1, 'insight'),
    ROW('skill', 'Hide (in forests)', 4, 'circumstance'), ROW('skill', 'Listen', 3, 'competence', { condition: 'while asleep' }),
    ROW('skill', 'Animal Empathy', 4, 'competence'), ROW('skill', 'Basket Weaving', 1, 'competence'),
  ] }] });
  const sk = Buffs.getActiveSkillBonuses();
  assertEq(sk.direct.map(r => `${r.skill}:${r.amount}`).join(','),
    'all:2,hide:2,knowledge:5,knowledge (nature):1,basket weaving:1',
    '"all skills" is all; a name is lower-cased; "Knowledge (all)" is the base, which reaches every Knowledge row; a custom skill counts');
  assertEq(sk.situational.map(r => `${r.skill}:${r.amount}:${r.condition}`).join(','),
    'hide:4:in forests,listen:3:while asleep', 'a parenthetical on a non-subtype skill, and a condition, are notes');
  assert(!sk.direct.concat(sk.situational).some(r => /animal/.test(r.skill)), 'a 3.0 skill the sheet lacks lands nowhere...');
  assert(sk.direct.every(r => r.origin === 'buff' && r.bonus_category), '...and every row is typed, tagged buff');
  // skills.js stacks these per row with the conditions, custom skills too.
  const s = readSource('skills.js');
  // nameBase: a fixed Knowledge row's base from its name (it has no
  // data-subtype-of), so "Knowledge (all)" reaches it (found by RQ108).
  assert(/const cb = condBuffFor\(\["all", blKey, blBaseKey, nameBase\]\.filter\(Boolean\)\);/.test(s),
    'a standard row stacks its own name, its subtype base (or its name\'s, for Knowledge) and "all"');
  assert(/const cb = condBuffFor\(\["all", customName\]\.filter\(Boolean\)\);/.test(s)
    && /const total = abilityMod \+ ranks \+ misc \+ cb\.total;/.test(s),
    'a custom skill gets the conditions AND the all-skills buffs (one stack, not a separate condition total)');
});

test('buffs: speed, initiative, grapple, ability checks, DR and the published counted flag', () => {
  const { Buffs, DND35 } = loadBuffs(null);
  const mix = [ROW('speed', 'land', 10, 'enhancement'), Object.assign(ROW('speed', null, 20, 'enhancement'), { mode: 'fly' }),
    ROW('initiative', null, 2, 'insight'), ROW('grapple', null, 4, 'enhancement'),
    ROW('ability_check', 'Str', 2, 'competence'), ROW('damage_reduction', 'magic', 5, 'untyped'),
    ROW('immunity', 'poison', null, 'untyped')];
  Buffs.loadData({ _buffs: [{ name: 'Mix', type: 'custom', rows: mix }, { name: 'Mix', type: 'custom', castBy: 'ally', rows: [ROW('initiative', null, 1, 'insight')] }] });
  const sp = DND35.categorizeSpeedBonuses(Buffs.getActiveSpeedBonuses());
  assertEq(`${sp.land.addTotal}/${sp.fly.addTotal}`, '10/20', 'each speed row lands in its own mode');
  assertEq(Buffs.getActiveInitiativeBonuses().direct.map(r => `${r.amount} ${r.bonus_category}`).join(','), '2 insight', 'initiative');
  assertEq(Buffs.getActiveGrappleBonuses().direct.map(r => `${r.amount} ${r.bonus_category}`).join(','), '4 enhancement', 'grapple');
  assertEq(Buffs.getActiveAbilityCheckBonuses().direct.map(r => `${r.ability} ${r.amount}`).join(','), 'STR 2', 'Str checks');
  const spec = Buffs.getDefenseRiderSpec().find(s => s.key === 'buff:Mix').spec;
  assertEq(JSON.stringify(spec.damage_reduction), JSON.stringify([{ amount: 5, bypass: 'magic', stacks: false }]),
    'DR 5/magic, flagged not stacking (DMG p.292: the sheet never resolves it)');
  assertEq(spec.immunities.join(','), 'poison', 'an immunity row');
  // The weaker same-name casting is published, and published as not counted.
  const pub = Buffs.publish();
  assertEq(pub.map(b => `${b.cast_by}:${b.active}:${b.counted}`).join(','), 'self:true:true,ally:true:false',
    'live bus: the shadowed casting says counted:false');
});

// The editor's property the triage singled out (soulmeld-effects.js readBlock
// rebuilt a row from the DOM and dropped its scaling and scope): an edit
// changes ONE field of the row object, and the first edit takes the book's
// rows over, whole.
test('buffs: an edit changes one field and keeps the book row\'s scaling and scope', () => {
  const book = [{ bonus_type: 'ac', target: null, amount: 2, bonus_category: 'deflection', condition: null,
    target_scope: 'self_and_allies', scaling: { kind: 'per_level', step: 1, per: 6, max: 5 } }];
  const DB = { isLoaded: () => true, query: () => [],
    queryOne: () => ({ id: 7, name: 'Test Ward', type: 'spell', source: 'Testbook', version: '3.5',
      b: JSON.stringify(book), res: null, dr: null, imm: null, fh: null }) };
  const { Buffs } = loadBuffs(null, { DB });
  Buffs.loadData({ _buffs: [{ name: 'Test Ward', source: 'Testbook', type: 'spell', cl: 12 }] });
  const b = Buffs.list()[0];
  assertEq(b.rows, null, 'unedited: the book\'s rows, read live');
  assertEq(Buffs.getActiveACBonuses().items.map(i => i.ac).join(','), '4', 'CL 12: +2 and two steps');
  const rowEl = { dataset: { rowIdx: '0' } };
  const control = (cls, value) => ({ value, classList: { contains: (c) => c === cls },
    closest: (s) => (s === '.buff-row' ? rowEl : null) });
  assert(Buffs.applyField(b, control('buff-row-amount', '3')), 'the amount box edits the row');
  assert(Array.isArray(b.rows) && b.rows !== book, 'the first edit copies the book\'s rows into the buff');
  const r = b.rows[0];
  assertEq(r.amount, 3, 'the amount changed');
  assertEq(JSON.stringify(r.scaling), JSON.stringify(book[0].scaling), 'its scaling did not');
  assertEq(r.target_scope, 'self_and_allies', 'nor its scope');
  assertEq(r.bonus_category, 'deflection', 'nor its type');
  assert(Buffs.applyField(b, control('buff-row-type', 'luck')), 'the type select edits the row');
  assertEq(`${r.amount}/${r.bonus_category}/${r.scaling && r.scaling.max}`, '3/luck/5', 'one field at a time');
  assertEq(Buffs.getActiveACBonuses().items.map(i => `${i.type}${i.ac}`).join(','), 'Luck5', 'CL 12: 3 + 2, capped at 5');
  const saved = Buffs.collectData()._buffs[0];
  assert(Array.isArray(saved.rows) && saved.rows[0].scaling && saved.rows[0].target_scope === 'self_and_allies',
    'the owned rows are saved whole, scaling and scope included');
  assert(/if \(t\.closest\('\.buff-reset-db'\)\) \{ b\.rows = null;/.test(readSource('buffs.js')),
    '"Use the book\'s rows" drops the edits and reads the DB again');
});

// The damage half of the attack route, through the real DamageCalc.recalcRow
// on a fake attack entry (only the controls it reads).
test('buffs: a damage row reaches the damage figure, typed with the conditions, by scope', () => {
  const { Buffs, DND35 } = loadBuffs(null);
  const DamageCalc = new Function('window', 'DND35', readSource('damage-calc.js') + '\nreturn DamageCalc;')({}, DND35);
  const el = (fields = {}, kids = {}) => Object.assign({ value: '', textContent: '', title: '', checked: false,
    readOnly: false, dataset: {}, style: {}, classList: { add() {}, remove() {} },
    querySelector: (s) => kids[s] || null, querySelectorAll: (s) => kids[s + '*'] || [] }, fields);
  function swing(name, style, kind, conditions) {
    const term = el({}, { '.dmg-abil': el({ value: 'STR' }), '.dmg-abil-mult': el({ value: 'auto' }), '.dmg-abil-val': el() });
    const kids = { '.dmg-style': el({ value: style }), '.dmg-enh': el({ value: '0' }), '.dmg-misc': el(),
      '.dmg-dice': el({ value: '1d8' }), '.dmg-total': el(), '.dmg-auto-cb': el({ checked: true }),
      '.dmg-buff': el(), '.dmg-cond': el(), '.dmg-buff-term': el(), '.dmg-cond-term': el(), '.dmg-abil-term*': [term] };
    const out = el();
    const entry = el({}, { '.damage-calc-row': el({ parentElement: el() }, kids), '.atk-name': el({ value: name }), '.atk-damage': out });
    const bd = Buffs.getActiveAttackDamage();
    const at = { kind, style, weaponName: name };
    DamageCalc.recalcRow(entry, { getAbilityMod: () => 2, kind, conditionDamage: (conditions || []).concat(bd.damage),
      applies: (b) => Buffs.rowApplies(b, at), buffDamageEnh: bd.damageEnh });
    return `${out.value} buff ${kids['.dmg-buff'].textContent || '+0'} cond ${kids['.dmg-cond'].textContent || '+0'}`;
  }
  const luck = (n, more) => ROW('damage', null, n, 'luck', Object.assign({ applies_to: 'all' }, more));
  Buffs.loadData({ _buffs: [{ name: 'Divine Favor', type: 'custom', rows: [luck(1)] }] });
  assertEq(swing('Longsword', 'one-hand', 'melee'), '1d8+3 buff +1 cond +0', 'Divine Favor +1 luck: Str 2 + 1');
  const sickened = [{ amount: -2, bonus_category: 'untyped', source: 'Sickened' }];
  assertEq(swing('Longsword', 'one-hand', 'melee', sickened), '1d8+1 buff +1 cond -2', 'with Sickened: one stack, two terms');
  Buffs.loadData({ _buffs: [{ name: 'Divine Favor', type: 'custom', rows: [luck(1)] },
                            { name: 'Other Luck', type: 'custom', rows: [luck(3)] }] });
  assertEq(swing('Longsword', 'one-hand', 'melee'), '1d8+5 buff +3 cond +0', 'two luck bonuses: the better one (+3), not +4');
  Buffs.loadData({ _buffs: [{ name: 'Archer', type: 'custom', rows: [ROW('damage', null, 2, 'competence', { applies_to: 'ranged' })] }] });
  assertEq(swing('Longsword', 'one-hand', 'melee'), '1d8+2 buff +0 cond +0', 'a ranged row leaves the melee row alone');
  assertEq(swing('Longbow', 'two-hand', 'ranged'), '1d8+5 buff +2 cond +0', '...and reaches the ranged one (two-hand Str 3 + 2)');
  Buffs.loadData({ _buffs: [{ name: 'Magic Weapon', type: 'custom', weaponTarget: 'Longsword',
    rows: [ROW('damage', null, 3, 'enhancement', { applies_to: 'one_weapon' })] }] });
  assertEq(swing('Longsword', 'one-hand', 'melee'), '1d8+5 buff +0 cond +0', 'an enhancement row goes to Enh (+3), on its weapon');
  assertEq(swing('Dagger', 'one-hand', 'melee'), '1d8+2 buff +0 cond +0', '...and nowhere else');
});

test('buffs: item ability boxes are typed by the item; amulets of natural armor share Barkskin\'s bucket', () => {
  const eq = readSource('equipment.js');
  const itemAbilityType = new Function('itemDbRows',
    `return function itemAbilityType(name, ab) {${extractFunctionBody(eq, 'itemAbilityType')}};`)((name) =>
    (/purple plume/i.test(name) ? [{ bonus_type: 'ability', target: 'Cha', amount: 2, bonus_category: 'untyped', condition: null }]
      : /bones/i.test(name) ? [{ bonus_type: 'ability', target: 'Con', amount: 2, bonus_category: 'inherent', condition: null }] : []));
  assertEq(itemAbilityType('Belt of Giant Strength +4', 'STR'), 'enhancement', 'a belt: enhancement (PHB p.172)');
  assertEq(itemAbilityType('Manual of Bodily Health +2', 'CON'), 'inherent', 'a manual: inherent (DMG)');
  assertEq(itemAbilityType('Tome of Clear Thought +3', 'INT'), 'inherent', 'a tome: inherent');
  assertEq(itemAbilityType('Helm of the Purple Plume', 'CHA'), 'untyped', 'a DB row\'s own type wins (Complete Divine: untyped)');
  assertEq(itemAbilityType('Silthilar Bones', 'CON'), 'inherent', '...for its ability');
  assertEq(itemAbilityType('Helm of the Purple Plume', 'STR'), 'enhancement', '...and only for its ability');
  assert(/bonus_category: itemAbilityType\(name, ab\)/.test(extractFunctionBody(eq, 'getActiveBonuses')),
    'getActiveBonuses types each box by its item');
  // Through the real collectActiveBonuses: a manual (inherent) and an amulet of
  // health (enhancement) add; it was +4 when every box was enhancement.
  const { Buffs, DND35 } = loadBuffs(null);
  const collect = new Function('ClassFeatures', 'Equipment', 'Conditions', 'Bloodline', 'Buffs', 'DND35',
    extractFunctionBody(readSource('app.js'), 'collectActiveBonuses'));
  const items = { getActiveBonuses: () => ({ abilities: { CON: 6 }, abilityRows: [
    { ability: 'CON', amount: 2, bonus_category: itemAbilityType('Manual of Bodily Health +2', 'CON'), source: 'Manual' },
    { ability: 'CON', amount: 4, bonus_category: itemAbilityType('Amulet of Health +4', 'CON'), source: 'Amulet' }] }) };
  Buffs.loadData({});
  const b = collect({ getActiveBonuses: () => ({ abilities: {}, saveBonuses: [], ac: 0 }) }, items, undefined, undefined, Buffs, DND35);
  assertEq(b.abilities.CON, 6, 'manual +2 (inherent) and amulet of health +4 (enhancement): Con +6');
  // The amulet: an enhancement TO natural armor (DMG), the bucket Barkskin uses.
  assert(/"Natural Armor Enhancement"/.test(eq.slice(eq.indexOf('const BONUS_TYPES'), eq.indexOf('];', eq.indexOf('const BONUS_TYPES')))),
    'a protective row can be typed Natural Armor Enhancement');
  const migrate = new Function(`return function migrateAcBonus(itemName, b) {${extractFunctionBody(eq, 'migrateAcBonus')}};`)();
  const old = { ac: '2', type: 'Natural Armor', touch: false, flatfooted: true };
  assertEq(migrate('Amulet of Natural Armor +2', old).type, 'Natural Armor Enhancement', 'an older amulet row moves to it');
  assertEq(migrate('Amulet of Natural Armor +2', Object.assign({ typeChosen: true }, old)).type, 'Natural Armor', 'a type the player picked stays');
  assertEq(migrate('Hide Armor of Bark', old).type, 'Natural Armor', 'any other item is left alone');
  assert(/data\.acBonuses\.forEach\(b => addACBonus\(div, migrateAcBonus\(data\.name, b\)\)\)/.test(eq)
    && /if \(row\.dataset\.typeChosen === "1"\) b\.typeChosen = true;/.test(eq)
    && /if \(data\.typeChosen\) row\.dataset\.typeChosen = "1";/.test(eq),
    'the loader migrates, and the player\'s pick round-trips');
  // Barkskin +3 and an amulet +2 in one bucket: +3, not +5 (PHB barkskin: "not
  // with other enhancement bonuses to natural armor").
  const onion = [{ type: 'Natural Armor Enhancement', ac: 2 }, { type: 'Natural Armor Enhancement', ac: 3 }];
  const best = {};
  for (const i of onion) if (!best[i.type] || i.ac > best[i.type]) best[i.type] = i.ac;
  assertEq(best['Natural Armor Enhancement'], 3, 'best of the bucket');
});

test('buffs: no buff send on a soulmeld\'s row, and bonus power points leave buffs out', () => {
  const f = readSource('feats.js');
  assert(/if \(typeof Buffs !== "undefined" && !div\.hasAttribute\(SA_DERIVED\)\) \{/.test(f),
    'a soulmeld-derived special ability has no send button (SoulmeldEffects already applies it)');
  // XPH animal affinity: a buffed manifesting ability gives no bonus power
  // points, but the power DCs rise.
  const rec = extractFunctionBody(readSource('spells.js'), 'recalc');
  assert(/const ppAbilityMod = ability && bonusSpellModFn \? bonusSpellModFn\(ability\) : 0;/.test(rec)
    && /Math\.floor\(ppAbilityMod \* manifesterLevel \/ 2\)/.test(rec), 'bonus PP read the no-buff modifier');
  assert(/dcEl\.textContent = ability \? 10 \+ i \+ abilityMod/.test(rec), 'the power DC keeps the full one');
});

test('save: buffs persist by name + source + type, never an entry id', () => {
  const { Buffs } = loadBuffs(null);
  Buffs.loadData({ _buffs: [
    { id: 4242, name: "Bull's Strength", source: "Player's Handbook (Premium Edition)", type: 'spell', castBy: 'ally', cl: 5, active: true },
    { name: '[Kraken] Improved Grab (Ex)', type: 'special', ref: { kind: 'creature', owner: 'Kraken', source: 'Monster Manual', name: 'Improved Grab' } },
    { name: 'Odd', type: 'nonsense', castBy: 'goblin' },
  ] });
  const saved = Buffs.collectData()._buffs;
  assertEq(saved.length, 3, 'all three');
  assert(saved.every(b => !('id' in b) && 'name' in b && 'source' in b && 'type' in b), 'name + source + type, no id');
  assertEq(saved[0].castBy + saved[0].cl + saved[0].active, 'ally5true', 'caster, CL and on/off round-trip');
  assertEq(saved[1].ref.source, 'Monster Manual', 'a special ability keeps its pin');
  assertEq(saved[1].rows.length, 0, 'and prefills nothing: its owner already routes its rows');
  assertEq(`${saved[2].type}/${saved[2].castBy}`, 'custom/self', 'an unknown type or caster loads as a safe default');
  const body = extractFunctionBody(readSource('buffs.js'), 'collectData');
  assert(!/\bid\b/.test(body.replace(/\/\/[^\n]*/g, '')), 'collectData writes no id');
  Buffs.loadData({});
  assertEq(Buffs.collectData()._buffs.length, 0, 'an old save without _buffs loads an empty stack');
  const app = readSource('app.js');
  const load = extractFunctionBody(app, 'loadData');
  assert(load.indexOf('DefenseRiders.loadData(data)') < load.indexOf('Buffs.loadData(data)'),
    'Buffs loads after DefenseRiders, whose buff: rows it re-pushes');
  assert(/lastRiderSig = null;/.test(extractFunctionBody(readSource('buffs.js'), 'loadData')),
    'a load resets the rider signature (save-stability #9)');
});

test('buffs: the UI never reuses the magic-item classes, and every select has value=', () => {
  const src = readSource('buffs.js').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert(!/magic-item-entry/.test(src), 'no .magic-item-entry (equipment.js reads it document-wide)');
  assert(!/["'. ]mi-[a-z]/.test(src), 'no .mi-* class');
  const opts = src.match(/<option[^>]*>/g) || [];
  assert(opts.length > 0 && opts.every(o => /value=/.test(o)), 'every <option> carries value=');
  assert(!/\.label\s*=/.test(src), 'no option.label on a datalist');
  // The send buttons: one per row builder, one delegated handler.
  for (const [file, kind] of [['spells.js', 'spell'], ['spells.js', 'power'], ['spells.js', 'invocation'],
                              ['shadowcaster.js', 'mystery'], ['feats.js', 'special']]) {
    assert(readSource(file).includes(`Buffs.sendButtonHtml("${kind}")`), `${file} rows send ${kind}`);
  }
  assertEq((readSource('spells.js').match(/Buffs\.sendButtonHtml\("spell"\)/g) || []).length, 2,
    'a spell is sent from its Known row and its Prepared row');
  assert(/sendButtonHtml\(cfg\.type === "psilike" \? "psilike" : "sla"\)/.test(readSource('sla.js')), 'the SLA / psi-like factory');
  assert(/prep\.dataset\.base/.test(src), 'a prepared row sends its base spell, not the metamagic display name');
  assert(/renderAbilityRules,/.test(readSource('feats.js')), 'Feats exports renderAbilityRules for the ⓘ');
});

// ---- tests: creature-ability save DCs (ability-dc.js, report rmx5fmaq7-fz41) ----
//
// Ryan's ruling (round 7): "the DB carries the formula". The DB rows say which Hit
// Dice, which ability and which fixed adjustment (ROUND7-DB-CONTRACT.md T1); the sheet
// finds the row a Special Abilities entry stands for and does the arithmetic.

// AbilityDC over the real DB, with feats.js's own name helpers and a #char-race.
function loadAbilityDC(db, opts) {
  opts = opts || {};
  const feats = readSource('feats.js');
  const lift = (name) => {
    const m = feats.match(new RegExp(`  function ${name}\\s*\\([\\s\\S]*?[\\r\\n]  \\}`));
    assert(m, `feats.js: no ${name}`);
    return m[0];
  };
  const Feats = new Function(lift('normAbility') + '\n' + lift('stemAbilityName') +
    '\nreturn { normAbility, stemAbilityName };')();
  const DB = db ? { isLoaded: () => true, query: (s, p) => execAll(db, s, p),
                    queryOne: (s, p) => execOne(db, s, p) } : undefined;
  const document = {
    getElementById: (id) => (id === 'char-race' ? { value: opts.race || '' } : null),
    querySelectorAll: () => [],
  };
  return new Function('DB', 'ClassPicker', 'Feats', 'document',
    readSource('ability-dc.js') + '\nreturn AbilityDC;')(DB, opts.ClassPicker, Feats, document);
}
// A Special Abilities textarea, as saveOf reads one.
function fakeAbilityRow(text, attrs, ref) {
  const a = Object.assign({}, attrs || {});
  return { value: text, dataset: ref ? { ref: JSON.stringify(ref) } : {},
           getAttribute: (k) => (k in a ? String(a[k]) : null), hasAttribute: (k) => k in a };
}
// The character compute() reads: { hd: {racial, total, class}, scores, nonability, focus }.
function dcCharacter(o) {
  o = o || {};
  const non = new Set(o.nonability || []);
  return {
    hd: (k) => (o.hd && o.hd[k]) || 0,
    mod: (c) => (non.has(c) ? 0 : Math.floor((((o.scores && o.scores[c]) ?? 10) - 10) / 2)),
    nonability: (c) => non.has(c),
    focus: (name) => (o.focus || []).some(f => String(name || '').toLowerCase().includes(f)),
    doubleCount: o.doubleCount || null,
  };
}

// racialHitDice / classHitDice, lifted whole, over a sheet whose sides the test sets.
function loadHitDiceCount(db) {
  const DND35 = new Function(readSource('data.js') + '\nreturn DND35;')();
  const DB = { queryOne: (s, p) => execOne(db, s, p), query: (s, p) => execAll(db, s, p) };
  const code = liftClassPicker(
    ['classKeyOf', 'classSpansOf', 'currentSpans', 'classLevelOf', 'fractionalDieReplaced',
     'monsterPool', 'fetchClassTable', 'monsterHitDice', 'racialHitDice', 'classHitDice',
     'countedEntries'],
    [/const monsterPoolCache = new Map\(\);/, /const classTableCache = new Map\(\);/]);
  return new Function('DB', 'DND35',
    'let gestalt = false, pickedClasses = [], pickedClassesB = [];\n' + code +
    '\nreturn { set(g, a, b) { gestalt = g; pickedClasses = a; pickedClassesB = b || []; },' +
    ' racial: () => racialHitDice(), cls: (n) => classHitDice(n) };')(DB, DND35);
}

test('ability DC: racialHitDice counts racial HD and every monster class\'s Hit Dice, both gestalt sides', (db) => {
  const H = loadHitDiceCount(db);
  const PHB = "Player's Handbook (Premium Edition)", SS = 'Savage Species';
  // Ogre 6 has 4 Hit Dice (1st, 2nd, 3rd, 5th). On Side B beside Fighter 6 they still
  // count: gestalt picks the better side level by level for BAB and saves, but the
  // creature's monster Hit Dice are its own (Savage Species p.114; Ryan, round 7).
  H.set(true, [classRow(db, 'Fighter', PHB, 6)], [classRow(db, 'Ogre', SS, 6)]);
  assertEq(H.racial(), 4, 'Fighter 6 // Ogre 6: the Ogre\'s 4 Hit Dice');
  // A monster race's racial-HD row counts its count.
  H.set(false, [{ className: 'Bugbear (racial HD)', level: 3, racialHD: true, creatureRace: 'Bugbear' },
                classRow(db, 'Rogue', PHB, 2)]);
  assertEq(H.racial(), 3, 'Bugbear (3 racial HD) / Rogue 2: 3');
  // Mind Flayer 15 has 8 Hit Dice across its 15 levels.
  H.set(false, [classRow(db, 'Mind Flayer', SS, 15)]);
  assertEq(H.racial(), 8, 'Mind Flayer 15: 8');
  // A monster class on both sides is ONE class: Ogre 3 // Ogre 3 is Ogre 6 (4 Hit Dice),
  // not two Ogre 3s (6).
  H.set(true, [classRow(db, 'Ogre', SS, 3), classRow(db, 'Wizard', PHB, 3)],
              [classRow(db, 'Rogue', PHB, 3), classRow(db, 'Ogre', SS, 3)]);
  assertEq(H.racial(), 4, 'Ogre 3 / Wizard 3 // Rogue 3 / Ogre 3: Ogre 6, 4 Hit Dice');
  // "<x>'s HD from class levels": that class's Hit Dice; an ordinary class's level.
  H.set(true, [classRow(db, 'Fighter', PHB, 6)], [classRow(db, 'Ghoul', SS, 5)]);
  assertEq(H.racial(), 2, 'Fighter 6 // Ghoul 5: the Ghoul\'s 2 Hit Dice');
  assertEq(H.cls('Ghoul'), 2, 'classHitDice(Ghoul): 2');
  assertEq(H.cls('Fighter'), 6, 'classHitDice(Fighter): its 6 levels');
  assertEq(H.cls('Wizard'), 0, 'a class the character lacks: 0');
  H.set(false, [classRow(db, 'Wizard', PHB, 5)]);
  assertEq(H.racial(), 0, 'Wizard 5: no racial Hit Dice');
});

test('ability DC: the resolver reads each owner\'s own row, never the ⓘ\'s choice', (db) => {
  // Mind Flayer, Psionic (XPH): the race's rows come from the XPH creature stub, which
  // does not restate mind blast; its variant_of is MM's Mind Flayer, whose Mind Blast
  // carries the save fields (XPH L26530-26537: "adjusted from the version appearing in
  // the Monster Manual"). The race TRAIT "Mind Blast" carries none.
  let A = loadAbilityDC(db, { race: 'Mind Flayer, Psionic' });
  let f = A.saveOf(fakeAbilityRow('mind blast', { 'data-from-race': '1' }));
  assert(f, 'Mind Flayer, Psionic: "mind blast" resolves');
  assertEq(`${f.owner.name}|${f.save.save_type}|${f.save.save_ability_basis}|${f.save.save_dc_hd}`,
    'Mind Flayer|Will|Charisma|racial', 'through the stub\'s variant_of to MM\'s Mind Blast');
  let r = A.compute(f.save, null, dcCharacter({ hd: { racial: 8 }, scores: { cha: 17 } }), {});
  assertEq(r.dc, 17, 'Mind Blast at 8 racial HD, Cha 17: 10 + 4 + 3 = the printed 17');
  // Hound Archon: its own Aura of Menace (Charisma, +2 from the Archon Traits), not the
  // Archon Traits rule the ⓘ prefers for its longer prose.
  A = loadAbilityDC(db, { race: 'Hound Archon' });
  f = A.saveOf(fakeAbilityRow('Aura of menace', { 'data-from-race': '1' }));
  assertEq(`${f.owner.name}|${f.save.save_dc_adjust}`, 'Hound Archon|2', 'the Hound Archon\'s own row');
  r = A.compute(f.save, null, dcCharacter({ hd: { racial: 6 }, scores: { cha: 12 } }), {});
  assertEq(r.dc, 16, 'Aura of Menace at 6 HD, Cha 12: 10 + 3 + 1 + 2 = the printed 16');
  assert(/\+ 2 printed adjustment/.test(r.title) && /½ of 6 racial HD/.test(r.title),
    'the title spells the sum out: ' + r.title);
  r = A.compute(f.save, null, dcCharacter({ hd: { racial: 6 }, scores: { cha: 14 } }), {});
  assertEq(r.dc, 17, 'Cha 14: the DC follows the modifier');
  // Scent: a special quality with no save. No DC.
  f = A.saveOf(fakeAbilityRow('scent', { 'data-from-race': '1' }));
  r = A.compute(f && f.save, null, dcCharacter({ hd: { racial: 6 } }), {});
  assertEq(r.dc, null, 'Scent has no DC');
  // A monster-class feature: "<x>'s HD from class levels" (Savage Species). The row is
  // what class-picker writes, the class table's Special column ("paralysis (1
  // minute)"), not the feature's name ("Paralysis (Ex)"): the stem joins them.
  A = loadAbilityDC(db);
  f = A.saveOf(fakeAbilityRow('[Ghoul 2] paralysis (1 minute)', { 'data-from-class': 'Ghoul' }));
  assert(f, 'the table\'s "paralysis (1 minute)" resolves');
  assertEq(`${f.owner.kind}|${f.owner.name}|${f.save.name}|${f.save.save_dc_hd}`, 'class|Ghoul|Paralysis (Ex)|class',
    'to the Paralysis (Ex) class feature');
  const later = A.saveOf(fakeAbilityRow('[Ghoul 4] paralysis (1d6+2 minutes)', { 'data-from-class': 'Ghoul' }));
  assertEq(later && later.save.name, 'Paralysis (Ex)', 'the 4th-level line is the same feature');
  // A racial class's table names its psi-like ability after the frequency.
  const daze = A.saveOf(fakeAbilityRow('[Githyanki Racial Class 2] psi-like ability (3/day—psionic daze)',
    { 'data-from-class': 'Githyanki Racial Class' }));
  assertEq(daze && `${daze.save.name}|${daze.save.save_dc_hd}`, 'Psionic Daze (Ps)|class',
    'Complete Psionic: "psi-like ability (3/day—psionic daze)" is the Psionic Daze feature');
  const stomp = A.saveOf(fakeAbilityRow('[Half-Giant Racial Class 2] psi-like ability (1/day—stomp)',
    { 'data-from-class': 'Half-Giant Racial Class' }));
  assertEq(stomp && stomp.save.name, 'Stomp (Ps)', 'and the half-giant\'s stomp');
  const other = A.saveOf(fakeAbilityRow('[Githyanki Racial Class 1] psi-like ability (3/day—far hand)',
    { 'data-from-class': 'Githyanki Racial Class' }));
  assertEq(A.compute(other && other.save, null, dcCharacter({ scores: { cha: 14 } }), {}).dc, null,
    'a psi-like power with no save feature of its own gets no DC');
  r = A.compute(f.save, null, { ...dcCharacter({ scores: { cha: 14 } }), hd: (k, c) => (k === 'class' && c === 'Ghoul' ? 2 : 6) },
    { ownerClass: 'Ghoul' });
  assertEq(r.dc, 13, 'Ghoul 5 (2 Hit Dice) beside Fighter 6, Cha 14: 10 + 1 + 2');
  assert(/½ of 2 Ghoul HD from class levels/.test(r.title), r.title);
  // A picker pin: exactly that printing.
  const gaze = { kind: 'creature', owner: 'Medusa', ownerType: 'creature', source: 'Monster Manual', name: 'Petrifying Gaze' };
  f = A.saveOf(fakeAbilityRow('[Medusa] Petrifying Gaze', {}, gaze));
  assertEq(`${f.save.save_type}|${f.save.save_ability_basis}`, 'Fortitude|Charisma', 'the pinned gaze');
  const pc = dcCharacter({ scores: { cha: 15, wis: 13 } });
  assertEq(A.compute(f.save, null, pc, {}).dc, 12, 'a borrowed gaze on a 0-RHD character: 10 + 0 + 2');
  r = A.compute(f.save, { ability: 'wis' }, pc, {});
  assertEq(r.dc, 11, 'overridden to Wisdom: 10 + 0 + 1');
  assert(/ability: your choice/.test(r.title), 'the title says the ability is the player\'s');
  assertEq(A.compute(f.save, { ability: 'none' }, pc, {}).dc, null, '"No DC" turns it off');
  assertEq(A.compute(f.save, { ability: 'bogus', hd: 'bogus' }, pc, {}).dc, 12,
    'an unknown saved key is auto (and is left as saved)');
  // A typed row the DB does not know: nothing, until the player picks an ability.
  assertEq(A.compute(null, null, pc, {}).dc, null, 'a typed row: no DC');
  assertEq(A.compute(null, { ability: 'cha' }, dcCharacter({ hd: { racial: 4 }, scores: { cha: 15 } }), {}).dc, 14,
    'a typed row with an ability: 10 + ½ racial HD + mod');
});

test('ability DC: nonability uses Charisma; spell level, fixed DCs and Ability Focus', (db) => {
  const A = loadAbilityDC(db);
  const pin = (owner, name, source) => A.saveOf(fakeAbilityRow(`[${owner}] ${name}`, {},
    { kind: 'creature', owner, ownerType: 'creature', source: source || 'Monster Manual', name }));
  // MM p.300: "use Charisma for any DC that normally would be based on an ability score
  // the creature does not have". The Medusa's poison is Constitution-based.
  const poison = pin('Medusa', 'Poison');
  assertEq(poison.save.save_ability_basis, 'Constitution', 'Medusa Poison is Con-based');
  const undead = dcCharacter({ hd: { racial: 6 }, scores: { cha: 16 }, nonability: ['con'] });
  const r = A.compute(poison.save, null, undead, {});
  assertEq(r.dc, 16, 'no Con score: 10 + 3 + Cha +3');
  assert(/no Constitution score: Charisma, MM p\.300/.test(r.title), r.title);
  // An individually listed spell-like ability printed at 10 + spell level.
  const dt = pin('Rakshasa', 'Detect Thoughts');
  assertEq(dt.save.save_dc_hd, 'spell_level', 'Rakshasa Detect Thoughts is spell level');
  assertEq(A.compute(dt.save, null, dcCharacter({ hd: { racial: 7 }, scores: { cha: 17 } }), {}).dc, 15,
    '10 + 2 + 3 = the printed 15, whatever the HD');
  // A DC that does not scale.
  const curse = A.saveOf(fakeAbilityRow('[Werewolf] Curse of Lycanthropy', {},
    { kind: 'creature', owner: 'Werewolf', ownerType: 'creature', source: 'Monster Manual', name: 'Curse of Lycanthropy' }));
  assertEq(A.compute(curse.save, null, dcCharacter({ hd: { racial: 20 }, scores: { cha: 30 } }), {}).dc, 15,
    'the curse of lycanthropy is DC 15 at every HD');
  // Ability Focus naming the ability: +2, by the DB's rule (whole names either way).
  const blast = pin('Mind Flayer', 'Mind Blast');
  const flayer = (focus) => dcCharacter({ hd: { racial: 8 }, scores: { cha: 17 }, focus });
  assertEq(A.compute(blast.save, null, flayer(['mind blast']), { abilityName: 'Mind Blast' }).dc, 19, 'with Ability Focus: 19');
  assert(A.focuses(['mind blast'], 'Mind Blast (Sp)'), 'Ability Focus (mind blast) names Mind Blast (Sp)');
  assert(!A.focuses(['fire breath'], 'Fire Aura'), 'a shared first word is not the same ability (Ember Guard)');
  // A race and the same creature's monster class: counted as the sheet counts them, warned.
  const twice = A.compute(blast.save, null,
    dcCharacter({ hd: { racial: 16 }, scores: { cha: 17 }, doubleCount: { race: 'Mind Flayer', className: 'Mind Flayer' } }), {});
  assert(twice.warn && /class picker warns/.test(twice.title), 'the double count is warned, not corrected');
});

test('ability DC: the formula reproduces the printed save_dc on the DB\'s creature rows', (db) => {
  // The DB's own guard (test_db.TestAbilitySaveCanon.test_formula_floor) measured
  // 1,162 / 1,284 = 90.5%. This runs the SHEET's arithmetic over the same rows, each
  // creature at its own Hit Dice, scores and feats, so a misread field turns it red.
  const A = loadAbilityDC(db);
  const feats = readSource('feats.js');
  const norm = new Function(feats.match(/  function normAbility\s*\([\s\S]*?[\r\n]  \}/)[0] + '\nreturn normAbility;')();
  const rhd = (d) => {
    if (d.class_levels || d.class_line || typeof d.hit_dice !== 'string' || d.hit_dice.includes(' plus ')) return null;
    const m = d.hit_dice.match(/^\s*(\d+)\s*(?:d\d+|HD)\b/);
    return m ? +m[1] : (/^\s*1\/\d\s*d/.test(d.hit_dice) ? 0 : null);
  };
  let ok = 0, total = 0, noAdjust = 0, noFocus = 0;
  for (const row of execAll(db, "SELECT data FROM entry WHERE type = 'creature'")) {
    const d = JSON.parse(row.data);
    const ab = d.abilities && typeof d.abilities === 'object' ? d.abilities : null;
    const h = rhd(d);
    if (!ab || h == null) continue;
    const score = (c) => ab[c.charAt(0).toUpperCase() + c.slice(1)];
    const featText = Array.isArray(d.feats) ? d.feats.map(x => (x && x.name) || x).join(', ') : String(d.feats || '');
    const targets = [...featText.matchAll(/Ability Focus\s*\(([^)]*)\)/gi)].map(m => norm(m[1])).filter(Boolean);
    const who = (useFocus) => ({
      hd: () => h,
      mod: (c) => (typeof score(c) === 'number' ? Math.floor((score(c) - 10) / 2) : 0),
      nonability: (c) => typeof score(c) !== 'number',
      focus: (name) => useFocus && A.focuses(targets, name),
      doubleCount: null,
    });
    for (const a of (d.special_abilities || [])) {
      if (!a || typeof a !== 'object' || a.save_dc_hd !== 'racial' || !Number.isInteger(a.save_dc)) continue;
      const b = A.basisCode(a.save_ability_basis);
      if (!b || (typeof score(b) !== 'number' && typeof score('cha') !== 'number')) continue;
      const res = A.compute(a, null, who(true), { abilityName: a.name });
      if (res.dc == null) continue;
      total++;
      if (res.dc === a.save_dc) ok++;
      if (A.compute(Object.assign({}, a, { save_dc_adjust: undefined }), null, who(true), { abilityName: a.name }).dc === a.save_dc) noAdjust++;
      if (A.compute(a, null, who(false), { abilityName: a.name }).dc === a.save_dc) noFocus++;
    }
  }
  assertGE(total, 1000, 'checkable rows');
  assert(ok / total >= 0.90, `the sheet reproduces ${ok}/${total}, under the DB's 0.90 floor`);
  // Negative controls: each term carries weight, or it is not wired.
  assert(noAdjust < ok - 30, `save_dc_adjust carries no weight (${noAdjust} vs ${ok})`);
  assert(noFocus < ok - 30, `Ability Focus carries no weight (${noFocus} vs ${ok})`);
});

test('ability DC: every save_dc_hd and save_ability_basis in the DB is one the sheet reads', (db) => {
  const A = loadAbilityDC(db);
  const HD = new Set(['racial', 'total', 'class', 'spell_level', 'fixed']);
  const badHd = new Set(), badBasis = new Set();
  let n = 0;
  const sources = [["type IN ('creature','npc','template')", '$.special_abilities'],
                   ["type IN ('class','prc')", '$.class_features']];
  for (const [where, path] of sources) {
    for (const r of execAll(db, `SELECT json_extract(data, '${path}') AS l FROM entry WHERE ${where}`)) {
      let list = [];
      try { list = JSON.parse(r.l || '[]'); } catch (e) { list = []; }
      if (!Array.isArray(list)) continue;
      for (const a of list) {
        if (!a || typeof a !== 'object') continue;
        if ('save_dc_hd' in a) { n++; if (!HD.has(a.save_dc_hd)) badHd.add(String(a.save_dc_hd)); }
        if (a.save_ability_basis != null && !A.basisCode(a.save_ability_basis)) badBasis.add(String(a.save_ability_basis));
      }
    }
  }
  assertGE(n, 2000, 'rows that carry save_dc_hd');
  assertEq([...badHd].join(', '), '', 'save_dc_hd values the sheet does not know');
  assertEq([...badBasis].join(', '), '', 'save_ability_basis values that are not a full ability name');
});

test('save: a special-ability row\'s DC override round-trips, only when set', () => {
  const feats = readSource('feats.js');
  const collect = feats.match(/function collectData\(\)\s*\{[\s\S]*?\n  \}/)[0];
  const load = feats.match(/function loadData\(data\)\s*\{[\s\S]*?\n  \}/)[0];
  const add = feats.match(/function addSpecialAbility\([\s\S]*?\n  \}/)[0];
  // Collected only when set, beside desc, so a row on auto keeps its old shape.
  assert(/if \(input\.dataset\.dcAbility\) o\.dcAbility = input\.dataset\.dcAbility;/.test(collect),
    'collectData writes dcAbility only when set');
  assert(/if \(input\.dataset\.dcHd\) o\.dcHd = input\.dataset\.dcHd;/.test(collect),
    'collectData writes dcHd only when set');
  // loadData forwards ONLY the opts it names (the C23 finding), so each key is threaded.
  assert(/dcAbility: typeof a\.dcAbility === "string" \? a\.dcAbility : null/.test(load), 'loadData passes dcAbility');
  assert(/dcHd: typeof a\.dcHd === "string" \? a\.dcHd : null/.test(load), 'loadData passes dcHd');
  assert(/if \(opts\.dcAbility\) ta\.dataset\.dcAbility = String\(opts\.dcAbility\);/.test(add) &&
         /if \(opts\.dcHd\) ta\.dataset\.dcHd = String\(opts\.dcHd\);/.test(add),
    'addSpecialAbility stamps both from opts');
  // Never the computed DC.
  assert(!/o\.dc\s*=|o\.saveDc|dataset\.dc\s*=/.test(collect), 'the computed DC is never saved');
});

test('save: the DC override selects carry explicit value= keys', () => {
  const src = readSource('ability-dc.js');
  const fn = src.match(/function option\(value, text\)\s*\{[\s\S]*?\n  \}/);
  assert(fn && /o\.value = value;/.test(fn[0]), 'option() sets value= explicitly');
  const calls = [...src.matchAll(/option\(([^,]+),/g)].map(m => m[1].trim())
    .filter(a => a !== 'value');                       // the definition itself
  assertGE(calls.length, 7, 'option() calls found');
  const KEYS = new Set(['"auto"', '"racial"', '"total"', '"class"', '"none"', 'c']);
  const bad = calls.filter(a => !KEYS.has(a));
  assertEq(bad.join(' | '), '', 'every option is a saved key (auto, an ability code, an HD key, none)');
  assert(/const ABILITY_KEYS = CODES\.concat\(\["none"\]\);/.test(src) &&
         /const HD_KEYS = \["racial", "total", "class"\];/.test(src), 'the saved keys');
});

test('ability DC: wired into the sheet', () => {
  const html = readSource('index.html');
  assert(/'special-ability-picker\.js',\s*\n?\s*(?:\/\/[^\n]*\n\s*)*'ability-dc\.js'/.test(html),
    'index.html loads ability-dc.js right after special-ability-picker.js');
  assert(/AbilityDC\.recalc\(getModWithBonuses\)/.test(readSource('app.js')), 'recalcAll hands it the modifiers');
  const feats = readSource('feats.js');
  assert(/AbilityDC\.appendOverride\(panel, row\)/.test(feats), 'the ⓘ carries the override');
  assert(/AbilityDC\.refreshRow\(row\)/.test(feats), 'a row rebuilt in place repaints its chip');
  assert(/normAbility, stemAbilityName,/.test(feats), 'Feats exports the name helpers it shares');
  const cp = readSource('class-picker.js');
  assert(/racialHitDice, classHitDice, racialDoubleCount,/.test(cp), 'ClassPicker exports the Hit Dice counts');
  // The DC never goes through the ⓘ's renderers (racial-first, fullest prose).
  assert(!/Feats\.render\w+\s*\(|TemplatePicker\.traitsOf\s*\(/.test(readSource('ability-dc.js')),
    'ability-dc.js reads the DB rows itself');
  assert(/\.sa-dc\b/.test(readSource('styles.css')), 'the chip is styled');
});

// ---- caster_level_rule: every mode, through the real functions (2026-12-08) ----
// The DB's `caster_level_rule` became ONE shape with two new modes (scaled_self:
// Paladin / Ranger / Hexblade / Spellthief x0.5 from 4th, Beholder Mage x2;
// full_of_all_other: Knight of the Weave) and named classes (Blighter, Nentyar
// Hunter). The rules here are CONSTRUCTED, fed through stubbed accessors, so the
// logic tests do not move with what the blob ships; the census test at the end
// reads the blob. Functions are lifted from class-picker.js, as loadAdvancement does.
function loadCasterLevelRules(rules, types, pool) {
  const src = readSource('class-picker.js');
  const grab = (re, what) => {
    const m = src.match(re);
    if (!m) throw new Error(`could not lift ${what} out of class-picker.js`);
    return m[0];
  };
  const fn = (name) =>
    grab(new RegExp(`function ${name}\\s*\\([\\s\\S]*?[\\r\\n]  \\}`), name);
  const parts = [
    'const getCasterLevelRule = (n) => rules[n] || null;',
    'const getClassType = (n) => types[n] || null;',
    'const stackedCasterLevels = () => 0;',
    grab(/const CL_RULE_MODES = new Set\(\[[\s\S]*?\]\);/, 'CL_RULE_MODES'),
    ...['advanceLevelsFor', 'effectiveSpellLevel', 'classTypeMatches', 'isSpellAdvancer',
        'sublimeChordTotals', 'scaledSelfCasterLevel', 'ownCasterLevel',
        'crossClassCasterLevel', 'casterLevelDerivation'].map(fn),
    'return { crossClassCasterLevel, casterLevelDerivation, CL_RULE_MODES };',
  ];
  // Every pool member with no advancer fields casts (has a slots row).
  const getSpellcastingDataAtLevel = (id) =>
    pool.some(e => e.classId === id && !e.advancesTargets) ? {} : null;
  return new Function('rules', 'types', 'classPool', 'getSpellcastingDataAtLevel',
    parts.join('\n'))(rules, types, () => pool, getSpellcastingDataAtLevel);
}

const CLR_HALF = { mode: 'scaled_self', factor: 0.5, min_level: 4, rounding: 'down', text: 't' };
const CLR_TYPES = { Paladin: 'divine', Ranger: 'divine', Hexblade: 'arcane', Wizard: 'arcane',
  Cleric: 'divine', Druid: 'divine', 'Beholder Mage': 'arcane', 'Knight of the Weave': 'arcane',
  'Green Star Adept': 'arcane', Blighter: 'divine', 'Nentyar Hunter': 'divine' };
const clrMember = (className, level, id, extra) =>
  Object.assign({ className, level, classId: id }, extra || {});

test('caster_level_rule scaled_self: half from 4th, rounded down; twice; none below min_level', () => {
  const rules = { Paladin: CLR_HALF, 'Beholder Mage': { mode: 'scaled_self', factor: 2,
    rounding: 'down', text: 't' } };
  const cl = (cls, lvl) => {
    const pool = [clrMember(cls, lvl, 1)];
    const A = loadCasterLevelRules(rules, CLR_TYPES, pool);
    return A.crossClassCasterLevel(pool[0], rules[cls], false);
  };
  assert(cl('Paladin', 8).total === 4, `Paladin 8 should cast at CL 4, got ${JSON.stringify(cl('Paladin', 8))}`);
  assert(cl('Paladin', 9).total === 4, 'Paladin 9 rounds 4.5 down to 4');
  assert(cl('Paladin', 3) === null, 'Paladin 3 has no caster level (min_level 4)');
  assert(cl('Beholder Mage', 5).total === 10, 'Beholder Mage 5 casts at CL 10');
  const pool = [clrMember('Paladin', 8, 1)];
  const A = loadCasterLevelRules(rules, CLR_TYPES, pool);
  const d = A.casterLevelDerivation(pool[0], CLR_HALF, A.crossClassCasterLevel(pool[0], CLR_HALF), false);
  assert(d === 'Paladin 8 × ½ = 4', `derivation: ${d}`);
});

test('caster_level_rule scaled_self: Stalker of Kharash advancing a ranger gives half the sum', () => {
  // book_of_exalted_deeds_oef.txt L7923-7924: "one-half the sum of his ranger
  // levels and his stalker levels". No rule of its own: the Ranger row on the
  // effective ranger level.
  const rules = { Ranger: CLR_HALF };
  const pool = [clrMember('Ranger', 6, 1),
    clrMember('Stalker of Kharash', 5, 2, { advancesTargets: ['Ranger'],
      advancesTypes: ['divine'], advancesLevels: 5 })];
  const A = loadCasterLevelRules(rules, CLR_TYPES, pool);
  const r = A.crossClassCasterLevel(pool[0], CLR_HALF, false);
  assert(r && r.total === 5, `Ranger 6 / Stalker 5 should be CL 5, got ${JSON.stringify(r)}`);
});

test('caster_level_rule named classes: blighter adds druid levels; Nentyar adds the best of cleric, druid, half ranger', () => {
  const blighter = { mode: 'full_of_one_other', counts: 'class_levels', scope: 'named',
    classes: ['Druid'], text: 't' };
  const nentyar = { mode: 'full_of_one_other', counts: 'class_levels', scope: 'named',
    classes: ['Cleric', 'Druid'], classes_half: ['Ranger'], pick: 'highest', text: 't' };
  let pool = [clrMember('Blighter', 5, 1), clrMember('Druid', 6, 2), clrMember('Wizard', 9, 3)];
  let A = loadCasterLevelRules({ Blighter: blighter }, CLR_TYPES, pool);
  let r = A.crossClassCasterLevel(pool[0], blighter, false);
  assert(r.total === 11, `Blighter 5 / Druid 6 / Wizard 9 should be 11 (wizard not named), got ${r.total}`);
  pool = [clrMember('Nentyar Hunter', 4, 1), clrMember('Ranger', 9, 2), clrMember('Cleric', 3, 3)];
  A = loadCasterLevelRules({ 'Nentyar Hunter': nentyar }, CLR_TYPES, pool);
  r = A.crossClassCasterLevel(pool[0], nentyar, false);
  assert(r.total === 8, `Nentyar 4 + max(Cleric 3, half Ranger 9 = 4) should be 8, got ${r.total}`);
  const d = A.casterLevelDerivation(pool[0], nentyar, r, false);
  assert(d === 'Nentyar Hunter 4 + ½ Ranger 9lv = 8', `derivation: ${d}`);
});

test('caster_level_rule full_of_all_other sums; a caster-levels count reads the other class\'s own rule', () => {
  const kotw = { mode: 'full_of_all_other', counts: 'caster_levels', scope: 'arcane', text: 't' };
  const gsa = { mode: 'full_of_one_other', counts: 'caster_levels', scope: 'arcane',
    pick: 'highest', text: 't' };
  const rules = { 'Knight of the Weave': kotw, 'Green Star Adept': gsa, Hexblade: CLR_HALF };
  let pool = [clrMember('Knight of the Weave', 3, 1), clrMember('Wizard', 5, 2),
    clrMember('Hexblade', 8, 3), clrMember('Cleric', 7, 4)];
  let A = loadCasterLevelRules(rules, CLR_TYPES, pool);
  let r = A.crossClassCasterLevel(pool[0], kotw, false);
  assert(r.total === 12, `KotW 3 + Wizard 5 + Hexblade CL 4 (not 8; cleric not arcane) = 12, got ${r.total}`);
  pool = [clrMember('Green Star Adept', 2, 1), clrMember('Hexblade', 8, 2)];
  A = loadCasterLevelRules(rules, CLR_TYPES, pool);
  r = A.crossClassCasterLevel(pool[0], gsa, false);
  assert(r.total === 6, `Green Star Adept 2 + Hexblade CL 4 = 6, got ${r.total}`);
});

test('caster_level_rule: an unknown mode returns null (the panel keeps its class-level seed)', () => {
  const odd = { mode: 'some_future_mode', counts: 'class_levels', scope: 'any_spellcasting', text: 't' };
  const pool = [clrMember('Paladin', 8, 1), clrMember('Wizard', 5, 2)];
  const A = loadCasterLevelRules({ Paladin: odd }, CLR_TYPES, pool);
  const r = A.crossClassCasterLevel(pool[0], odd, false);
  assert(r === null, `an unknown mode must not be read as full_of_one_other, got ${JSON.stringify(r)}`);
});

test('caster_level_rule census: every mode in the blob is one the sheet reads', (db) => {
  const A = loadCasterLevelRules({}, {}, []);
  const res = db.exec("SELECT name, source, json_extract(data, '$.caster_level_rule.mode') FROM entry " +
    "WHERE json_type(data, '$.caster_level_rule') = 'object'");
  const rows = res.length ? res[0].values : [];
  assert(rows.length >= 7, `expected the rule rows, got ${rows.length}`);
  const unknown = rows.filter(([, , m]) => !A.CL_RULE_MODES.has(m));
  assert(!unknown.length, `modes the sheet does not read: ${JSON.stringify(unknown)}`);
});

// A class table's Power Points cell can PRINT a pointer instead of a count: five 3.0 Mind's Eye PrCs print
// "*see text" in row 1 (DB 2026-12-09). class-picker writes the cell into the Base PP NUMBER box only for the
// base classes in PSIONIC_CLASSES (populatePsionicPanelCounts); a PrC's cell reaches only the preview, which
// prints it as text ("PP/Day: *see text"), so a pointer reads as unknown, never 0 or NaN. A cell with no
// leading digit is a pointer; Psychic Warrior's printed '0*' (a count with a footnote) is a count.
test('class-picker: a printed PP pointer cell ("*see text") is never on a base psionic class', (db) => {
  const src = fs.readFileSync(path.join(ROOT, 'class-picker.js'), 'utf8');
  const m = src.match(/const PSIONIC_CLASSES = new Set\(\[([\s\S]*?)\]\)/);
  assert(m, 'PSIONIC_CLASSES not found in class-picker.js');
  const base = new Set([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  assertGE(base.size, 8, 'PSIONIC_CLASSES members');
  const rows = execAll(db,
    "SELECT e.name AS name, e.source AS source, json_extract(r.value, '$.level') AS lvl, " +
    "json_extract(r.value, '$.columns.power_points_day') AS pp " +
    "FROM entry e, json_each(json_extract(e.data, '$.class_table')) r " +
    "WHERE e.type IN ('class', 'prc') AND json_type(r.value, '$.columns.power_points_day') = 'text'");
  const isPointer = (v) => !/^\d/.test(String(v).trim());
  // the predicate is not vacuous: the one printed count-with-a-mark, Psychic Warrior's '0*', reads as a count
  const marked = rows.filter((r) => r.pp === '0*');
  assertGE(marked.length, 1, "Psychic Warrior's printed '0*' PP cell");
  assert(marked.every((r) => !isPointer(r.pp)), "'0*' must read as a count");
  const onBase = rows.filter((r) => isPointer(r.pp) && base.has(r.name));
  assert(!onBase.length, 'a printed PP pointer on a base psionic class would reach the Base PP number box: ' +
    onBase.map((r) => `${r.name} (${r.source}) L${r.lvl} ${JSON.stringify(r.pp)}`).join('; '));
  // the preview prints the cell's own words
  assert(/power_points_per_day: cols\(row\)\.power_points_day/.test(src),
    'rowToLevelDetail no longer passes the PP cell through');
  assert(/PP\/Day:<\/b> \$\{lvlRow\.power_points_per_day\}/.test(src),
    'the PrC preview no longer prints the PP cell as printed');
});

(async function main() {
  let db;
  try {
    db = await loadDb();
  } catch (err) {
    console.error('FATAL: could not load DB:', err.message);
    process.exit(2);
  }

  let passed = 0, failed = 0;
  const failures = [];
  for (const t of tests) {
    try {
      await t.fn(db);
      passed++;
      process.stdout.write('.');
    } catch (err) {
      failed++;
      failures.push({ name: t.name, error: err.message });
      process.stdout.write('F');
    }
  }
  console.log();
  console.log();
  if (failed) {
    console.log('FAILURES:');
    for (const f of failures) {
      console.log(`  ✗ ${f.name}`);
      console.log(`      ${f.error}`);
    }
    console.log();
  }
  console.log(`${passed} passed, ${failed} failed (${tests.length} total)`);
  process.exit(failed ? 1 : 0);
})();
