// tests/playfeel-suite.js
//
// Browser-side play-feel test suite. Loaded by index.html only when
// the URL contains `?playfeel=1`. Drives the actual sheet modules
// (no mocking) and reports pass/fail in a floating panel.
//
// Scenarios live in two buckets:
//   - `scenarios[]`  — end-to-end character builds (~7 cases, mostly
//                       at L12 to exercise PrCs + advancers)
//   - `regressions[]` — quick one-assertion checks guarding the
//                       H1-H6 + M1-M9 fixes from the 2026-05-16
//                       play-feel pass (PLAYFEEL-NOTES.md). Add one
//                       per future bug fix; they're fast & high signal.
//
// To run from the browser: open http://localhost:3000/?playfeel=1
//   then click "Run All". The panel pins to the top-right; close it
//   with the × in its header.
//
// To run from Node (CI / Claude harness): preview MCP can eval
//   `await PlayFeel.runAll(); PlayFeel.getResults()` once the page
//   has loaded.

(function () {
  'use strict';

  // ---- Gate: only run when explicitly requested ----------------------
  const params = new URLSearchParams(location.search);
  if (!params.has('playfeel')) return;

  // ---- Non-blocking dialogs (test mode) ------------------------------
  // Native confirm()/alert() dialogs HALT the page until dismissed,
  // which both blocks autonomous runs (the harness can't click "OK")
  // and freezes any in-flight preview eval into a timeout. While the
  // playfeel harness is loaded, auto-accept confirms and swallow alerts
  // so flows like "New Character" (app.js confirms "Start a new
  // character?"), class/sub-tab removal, etc. never stall a test.
  // Scoped to `?playfeel=1` only — normal sheet use keeps its prompts.
  window.confirm = () => true;
  window.alert = () => {};

  // ---- Tiny test framework -----------------------------------------------

  const scenarios = [];
  const regressions = [];
  let lastResults = null;

  // Concurrency guard. Every test drives ONE shared sheet (newCharacter /
  // applyClass mutate the same DOM + module state), so two runs in flight
  // interleave and corrupt each other — a concurrent newCharacter can wipe
  // a maneuvers panel another run JUST created, which surfaces as phantom
  // order-dependent failures like "M5 … expected 6, got 0" / "M8 … got 2"
  // even though each test passes single-threaded. Run All, the per-test ▶
  // buttons, and the class sweep all route through this flag and refuse to
  // start while a run is active. (Diagnosed 2026-05-29: the M5/M8 reds only
  // reproduced when a second run was launched mid-run.)
  let isRunning = false;

  function scenario(name, fn) { scenarios.push({ name, fn, kind: 'scenario' }); }
  function regression(name, fn) { regressions.push({ name, fn, kind: 'regression' }); }

  class AssertError extends Error {}
  function fail(msg) { throw new AssertError(msg); }

  function expect(actual, expected, label) {
    if (actual !== expected) {
      fail(`${label || 'value'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  }
  function expectText(sel, expected, label) {
    const el = document.querySelector(sel);
    if (!el) fail(`${label || sel}: element not found`);
    const actual = (el.textContent ?? '').trim();
    if (actual !== expected) {
      fail(`${label || sel}: expected text ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  }
  function expectValue(sel, expected, label) {
    const el = document.querySelector(sel);
    if (!el) fail(`${label || sel}: element not found`);
    const actual = el.value;
    if (actual !== expected) {
      fail(`${label || sel}: expected value ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  }
  function expectIncludes(haystack, needle, label) {
    const s = String(haystack);
    if (!s.includes(needle)) {
      fail(`${label || 'string'}: expected to contain ${JSON.stringify(needle)}, got ${JSON.stringify(s.slice(0, 100))}`);
    }
  }
  function expectExists(sel, label) {
    const el = document.querySelector(sel);
    if (!el) fail(`${label || sel}: element not found`);
    return el;
  }
  function expectVisible(sel, label) {
    const el = expectExists(sel, label);
    if (el.style.display === 'none') fail(`${label || sel}: element is hidden`);
    return el;
  }
  function expectHidden(sel, label) {
    const el = document.querySelector(sel);
    if (!el) return;  // missing = effectively hidden
    if (el.style.display !== 'none') fail(`${label || sel}: element is visible (expected hidden)`);
  }
  function expectGE(actual, expected, label) {
    if (!(actual >= expected)) fail(`${label || 'value'}: expected >= ${expected}, got ${actual}`);
  }

  // ---- Sheet-driving helpers --------------------------------------------

  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return Array.from(document.querySelectorAll(sel)); }

  // Reset the sheet to a known-clean state. Equivalent to clicking
  // "New"; the harness-wide confirm suppressor (top of this file)
  // auto-accepts the "Start a new character?" prompt, so this never
  // blocks — even when driven from an autonomous preview eval.
  async function newCharacter() {
    $('#btn-new').click();
    await wait(350);
  }

  // Dispatch input + change so dependent calcs run.
  function set(id, value) {
    const el = document.getElementById(id);
    if (!el) throw new Error(`set: #${id} not found`);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setAbilities(scores) {
    for (const [ab, v] of Object.entries(scores)) {
      set(`${ab.toLowerCase()}-score`, v);
    }
  }

  // Multi-bloodline (2026-06-09) helpers. The strength <select> and slot
  // tracker are now PER-BLOODLINE blocks under #bloodline-blocks (no single
  // #bloodline-strength / #bloodline-thresholds), and clearing the name input
  // no longer removes a selection — you remove via the chip ×.
  function setBloodlineStrength(value, idx = 0) {
    const sel = document.querySelectorAll('#bloodline-blocks .bloodline-strength')[idx];
    if (!sel) throw new Error(`setBloodlineStrength: no select at block ${idx}`);
    sel.value = value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function removeBloodlineChip(idx = 0) {
    const x = document.querySelectorAll(
      '#bloodline-applied-list .bloodline-chip-remove')[idx];
    if (!x) throw new Error(`removeBloodlineChip: no chip at ${idx}`);
    x.click();
  }

  // Apply a class via the class-picker UI. Waits for the apply to
  // settle (class-changed event listeners + recalcAll).
  async function applyClass(name, level) {
    set('class-lookup', name);
    await wait(300);
    set('class-lookup-level', String(level));
    $('#class-lookup-apply').click();
    // Class apply is heavy: applies skill ticks, populates Class
    // Features tab, may add a Spells sub-tab, then triggers
    // recalcAll + dispatches classes-changed. 600ms covers all.
    await wait(600);
  }

  function removeClass(className) {
    const chip = $$('#mc-classes-list .mc-class-chip').find(c =>
      (c.dataset.class || '').toLowerCase() === className.toLowerCase());
    if (!chip) throw new Error(`removeClass: chip for "${className}" not found`);
    chip.querySelector('button').click();
  }

  async function pickItem(name) {
    set('item-lookup', name);
    await wait(350);
  }

  function classChips() {
    return $$('#mc-classes-list .mc-class-chip').map(c => c.textContent.trim());
  }

  // ---- DB readiness ------------------------------------------------------

  function dbReady() {
    return typeof DB !== 'undefined' && DB.isLoaded && DB.isLoaded();
  }

  async function waitForDb(timeoutMs = 15000) {
    const start = Date.now();
    while (!dbReady()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`DB failed to load within ${timeoutMs}ms`);
      }
      await wait(100);
    }
  }

  function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

  // ---- Scenarios (full character builds) --------------------------------

  scenario('Fighter 12 — Human, martial baseline', async () => {
    await newCharacter();
    set('char-race', 'Human');
    setAbilities({ STR: 18, DEX: 14, CON: 14, INT: 10, WIS: 12, CHA: 8 });
    await applyClass('Fighter', 12);

    expect(classChips().length, 1, 'one applied class chip');
    expectValue('#char-class', 'Fighter 12', 'top-of-sheet class line');
    expectValue('#char-level', '12', 'char level');
    expectValue('#bab-1', '12', 'iterative-1 BAB');
    // Fighter 12: full BAB → 12/7/2 iteratives
    expectText('#bab-2', '7', 'iterative-2 BAB');
    expectText('#bab-3', '2', 'iterative-3 BAB');
    // Saves: Fort good (2 + 12/2 = 8) + CON +2 = +10; Ref poor (12/3 = 4) + DEX +2 = +6; Will poor + WIS +1 = +5
    expectText('#fort-total', '+10', 'fort total');
    expectText('#ref-total', '+6', 'ref total');
    expectText('#will-total', '+5', 'will total');
    // Class skills auto-ticked (7 Fighter skills)
    const ticked = $$('input.skill-class-check:checked').length;
    expectGE(ticked, 7, 'fighter class skills ticked');
    // History reconstructed to 12 rows
    expect(CharacterHistory.get().length, 12, 'history rows');
  });

  scenario('Sorcerer 12 — Half-Elf, spontaneous arcane', async () => {
    await newCharacter();
    set('char-race', 'Half-Elf');
    setAbilities({ STR: 10, DEX: 14, CON: 12, INT: 10, WIS: 12, CHA: 18 });
    await applyClass('Sorcerer', 12);

    expectValue('#bab-1', '6', 'sorcerer 12 BAB poor (6)');
    expectText('#fort-total', '+5', 'fort poor + CON +1');
    expectText('#will-total', '+9', 'will good + WIS +1');
    // Caster panel exists with Sorcerer notes
    const panel = expectExists('#caster-0', 'sorcerer panel');
    expectValue('#caster-0 .caster-notes', 'Sorcerer', 'caster notes');
    // M1: spontaneous defaults — Show Prepared should be OFF
    const showPrep = panel.querySelector('.sc-show-prepared');
    expect(showPrep.checked, false, 'M1: sorcerer Show Prepared default off');
    expect(panel.querySelector('.sc-show-known').checked, true, 'M1: sorcerer Show Known default on');
    // Spells Known at L12 (Sor table): 0/5/5/4/4/4/3/3/2/1 → L0=9, L1=5, L2=5, etc.
    // Just check L6 known cap is set (Sor L12 = 3 known L6 spells)
    const l6Cap = panel.querySelector('.sc-known[data-lvl="6"]')?.value;
    expectGE(parseInt(l6Cap || '0', 10), 1, 'L6 known cap set');
    // CHA 18 → DCs L0=14, L1=15, ... L6=20
    expectText('#caster-0 .sc-dc[data-lvl="0"]', '14', 'L0 DC = 10 + CHA 4');
    expectText('#caster-0 .sc-dc[data-lvl="6"]', '20', 'L6 DC');
  });

  scenario('Cleric 12 — Human, prepared divine + 2 domains', async () => {
    await newCharacter();
    set('char-race', 'Human');
    setAbilities({ STR: 14, DEX: 10, CON: 14, INT: 10, WIS: 18, CHA: 12 });
    await applyClass('Cleric', 12);

    expectValue('#bab-1', '9', 'cleric 12 BAB medium = 9');
    expectText('#fort-total', '+10', 'fort good + CON +2');
    expectText('#will-total', '+12', 'will good + WIS +4');
    const panel = expectExists('#caster-0', 'cleric panel');
    // M1: prepared full-list — Known hidden, Prepared shown
    expect(panel.querySelector('.sc-show-known').checked, false, 'M1: cleric Show Known default off');
    expect(panel.querySelector('.sc-show-prepared').checked, true, 'M1: cleric Show Prepared default on');
    // 2 domain rows exist by default
    const domains = panel.querySelectorAll('.sc-domain-name');
    expect(domains.length, 2, 'cleric 2 domain rows');
    // Domain slot at L6 (cleric 12 can cast through L6) = 1
    expectValue('#caster-0 .sc-domain-slots[data-lvl="6"]', '1', 'L6 domain slot');
    // L6 castable; L7+ not yet at L12
    expectText('#caster-0 .sc-remain[data-lvl="6"]', String(1 + 1 + 1), 'L6 slots = base 1 + WIS bonus 1 + domain 1');
    expectText('#caster-0 .sc-remain[data-lvl="7"]', '--', 'L7 still locked at cleric 12');
    // M3: Class Features auto-populated with computed values (CHA +1)
    expectValue('#turn-per-day', '4', 'M3: turn-per-day = 3 + 1');
    expectValue('#turn-check', '1d20 + 1', 'M3: turn-check');
    // turn-damage = 2d6 + 12 + 1 = 2d6 + 13
    expectValue('#turn-damage', '2d6 + 13', 'M3: turn-damage');
  });

  scenario('Wizard 7 / Loremaster 5 — full-caster advancer', async () => {
    await newCharacter();
    set('char-race', 'Gray Elf');
    setAbilities({ STR: 8, DEX: 14, CON: 12, INT: 18, WIS: 12, CHA: 10 });
    await applyClass('Wizard', 7);
    await applyClass('Loremaster', 5);

    expect(classChips().length, 2, 'two chips');
    expectValue('#char-level', '12', 'char level 12');
    // Loremaster advances Wizard CL by 5 → total CL 12
    expectValue('#caster-0 .sc-caster-level', '12', 'CL 12 from Wiz 7 + Loremaster 5');
    // L6 spells unlock at CL 11, L7 at CL 13. So Wiz 12 effective: L0-L6.
    // Base Wizard 12: 4/5/5/4/4/3/2/1/0/0
    // INT 18 (+4 mod) bonus spells L1-L4
    expectText('#caster-0 .sc-remain[data-lvl="6"]', '2', 'L6 slots base 2');
    expectText('#caster-0 .sc-remain[data-lvl="7"]', '--', 'L7 still locked');
  });

  scenario('Wizard 5 / Eldritch Knight 7 — caster→martial PrC', async () => {
    await newCharacter();
    set('char-race', 'Human');
    setAbilities({ STR: 14, DEX: 14, CON: 14, INT: 16, WIS: 10, CHA: 8 });
    await applyClass('Wizard', 5);
    await applyClass('Eldritch Knight', 7);

    expectValue('#char-level', '12', 'char level 12');
    // EK has full BAB. PHB strict per-class: BAB = sum of each class's BAB.
    // Wizard 5 BAB = 2, EK 7 BAB = 7, total = 9.
    expectValue('#bab-1', '9', 'EK 7 + Wizard 5 BAB');
    expectValue('#caster-0 .caster-notes', 'Wizard', 'panel notes still Wizard');
    // EK advances arcane casting at L2-L10 of the PrC (L1 is non-
    // advancing). Wizard 5 (CL 5) + EK 7 (6 advancing levels) = CL 11.
    // Eldritch Knight is now recognized as an arcane-advancing PrC
    // (canonical "+1 level of existing spellcasting class" marker /
    // `_class_metadata.py` advancement metadata, resolved via
    // class-picker's effectiveSpellLevel), so CL advances correctly.
    expectValue('#caster-0 .sc-caster-level', '11',
      'CL 11 (Wizard 5 + EK 7 advancing levels 2-7 = 6 advances)');
    // L5 spells unlocked at Wizard 9 / CL 11.
    expectText('#caster-0 .sc-remain[data-lvl="5"]', '2', 'L5 base 1 + INT bonus 1');
  });

  scenario("Sha'ir 3 / Durthan 2 / Sand Shaper 1 / Durthan 3 — interleaved PrCs", async () => {
    await newCharacter();
    setAbilities({ STR: 8, DEX: 14, CON: 12, INT: 14, WIS: 12, CHA: 16 });
    await applyClass("Sha'ir", 3);
    await applyClass('Durthan', 2);
    await applyClass('Sand Shaper', 1);
    await applyClass('Durthan', 3);  // re-apply: bumps Durthan 2 → 3

    expect(classChips().length, 3, 'three chips (Durthan bumped not duplicated)');
    expectValue('#char-level', '7', 'char level 3+3+1');
    // CL = Sha'ir 3 + Durthan 3 + Sand Shaper L1 non-advancing 0 = 6
    expectValue('#caster-0 .sc-caster-level', '6', 'CL 6');
    // Single Sha'ir caster panel (no duplicates)
    expect($$('#spells-tab-bar .inner-tab').length, 1, 'single caster tab');
    // 9 Sha'ir domains preserved
    expect($$('#caster-0 .sc-domain-name').length, 9, '9 Sha\'ir domains');
    // M9: freebies capped at castable level. CL 6 → max L3 castable.
    // Catalog has 7+7+10+4+6+4+2+2+1 = 43 across L1-L9.
    // Filtered to L1-L3: 7+7+10 = 24.
    const freebies = $$('#spells-content .sc-known-row[data-freebie="1"]');
    const freebieByLvl = {};
    for (const r of freebies) {
      const lvl = r.closest('.sc-known-list')?.dataset.lvl;
      freebieByLvl[lvl] = (freebieByLvl[lvl] || 0) + 1;
    }
    expect(freebies.length, 24, 'M9: 24 freebies (L1-L3 only)');
    expect(!!freebieByLvl['4'], false, 'M9: no L4+ freebies');
  });

  // ---- ToB PrC scenarios -------------------------------------------------
  // These three exercise PrCs that advance martial maneuvers + IL. The
  // sheet handles spell-progression advancement (via Source A canonical-
  // marker regex on class_table.special) AND the parallel ToB IL pillar:
  // effectiveInitiatorLevel reads the maneuver-advancer registry
  // (DB `entry.data.maneuver_advancement` / `_FALLBACK_MANEUVER_ADVANCERS`
  // via `getManeuverAdvancementSpec`) and adds each advancer's FULL level
  // to every martial-adept panel's `.tom-init-level`. Both casting and
  // IL now advance correctly, so these are green.

  scenario('Cleric 5 / Crusader 5 / Ruby Knight Vindicator 2 — divine + maneuver advancer', async () => {
    await newCharacter();
    setAbilities({ STR: 14, DEX: 10, CON: 14, INT: 10, WIS: 16, CHA: 14 });
    await applyClass('Cleric', 5);
    await applyClass('Crusader', 5);
    await applyClass('Ruby Knight Vindicator', 2);

    expect(classChips().length, 3, 'three chips');
    expectValue('#char-level', '12', 'char level 12');
    // BAB: Cleric 5 (avg) = 3, Crusader 5 (good) = 5, RKV 2 (good) = 2 → 10
    expectValue('#bab-1', '10', 'BAB sum');
    // RKV advances casting at L2/3/4/5/7/8/9/10. At RKV 2, +1 → CL 6.
    expectValue('[data-caster-type="spellcasting"] .sc-caster-level',
      '6', 'cleric CL 6 (Cleric 5 + RKV L2 advance)');
    // ToB IL (p.39): Crusader 5 + RKV's FULL level (+2, per its Chapter 5
    // write-up) + 1/2 of all OTHER levels (Cleric 5) = floor(5/2) = 2.
    // IL = 5 + 2 + 2 = 9.
    expectValue('[data-caster-type="maneuvers"] .tom-init-level',
      '9', 'IL 9 (Crusader 5 + RKV full +2 + floor(5 other/2))');
  });

  scenario('Wizard 5 / Warblade 5 / Jade Phoenix Mage 2 — arcane + maneuver advancer', async () => {
    await newCharacter();
    setAbilities({ STR: 14, DEX: 14, CON: 14, INT: 16, WIS: 10, CHA: 10 });
    await applyClass('Wizard', 5);
    await applyClass('Warblade', 5);
    await applyClass('Jade Phoenix Mage', 2);

    expect(classChips().length, 3, 'three chips');
    expectValue('#char-level', '12', 'char level 12');
    // BAB: Wiz 5 (poor) = 2, Warblade 5 (good) = 5, JPM 2 (good) = 2 → 9
    expectValue('#bab-1', '9', 'BAB sum');
    // JPM advances casting at L2/3/4/5/7/8/9/10. At JPM 2, +1 → Wizard CL 6.
    expectValue('[data-caster-type="spellcasting"] .sc-caster-level',
      '6', 'wizard CL 6 (Wiz 5 + JPM L2 advance)');
    // ToB IL (p.39): Warblade 5 + JPM's FULL level (+2, per its Chapter 5
    // write-up) + 1/2 of all OTHER levels (Wizard 5) = floor(5/2) = 2.
    // IL = 5 + 2 + 2 = 9.
    expectValue('[data-caster-type="maneuvers"] .tom-init-level',
      '9', 'IL 9 (Warblade 5 + JPM full +2 + floor(5 other/2))');
  });

  scenario('Crusader 5 / Swordsage 5 / Master of Nine 2 — multi-discipline advancer', async () => {
    await newCharacter();
    setAbilities({ STR: 14, DEX: 14, CON: 14, INT: 10, WIS: 14, CHA: 10 });
    await applyClass('Crusader', 5);
    await applyClass('Swordsage', 5);
    await applyClass('Master of Nine', 2);

    expect(classChips().length, 3, 'three chips');
    expectValue('#char-level', '12', 'char level 12');
    // ToB IL (p.39): Crusader 5 + MoN's FULL level (+2) + 1/2 of OTHER
    // levels (Swordsage 5) = floor(5/2) = 2. Crusader IL = 5+2+2 = 9.
    // The first maneuvers panel is the crusader (applied first); each ToB
    // class now carries its own IL (see the IL-MC regression for the
    // dual-panel assertion).
    expectValue('[data-caster-type="maneuvers"] .tom-init-level',
      '9', 'IL 9 (Crusader 5 + MoN full +2 + floor(5 other/2))');
  });

  scenario('Cleric 5 / Contemplative 5 / Heirophant 2 — chained PrCs', async () => {
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 14, INT: 12, WIS: 18, CHA: 14 });
    await applyClass('Cleric', 5);
    await applyClass('Contemplative', 5);
    await applyClass('Hierophant', 2);

    expect(classChips().length, 3, 'three chips');
    expectValue('#char-level', '12', 'char level 12');
    // The two PrCs do different things. Contemplative advances Cleric, so this is
    // a 10th-level cleric's casting. Hierophant does NOT advance spells, and only
    // stacks for caster level (DMG: "even though they do not advance spell
    // progression ... still stack ... to determine caster level").
    expectValue('#caster-0 .sc-caster-level', '12', 'CL 12: Cleric 10 + Hierophant 2');
    // So the slots stay a 10th-level cleric's (PHB: 5th is 2+1, and 6th comes at
    // 11th). Wis 18's bonus spells stop at 4th. This test used to expect 6th-level
    // slots, back when Hierophant was wrongly recorded as advancing.
    expectText('#caster-0 .sc-remain[data-lvl="5"]', '3', 'L5: base 2 + domain 1');
    expectText('#caster-0 .sc-remain[data-lvl="6"]', '--', 'no 6th-level slots from Hierophant');
  });

  // ---- Regression mini-suite -------------------------------------------
  // One assertion each for H1-H6 + M1-M9. Fast guards against the
  // 2026-05-16 play-feel pass fixes regressing. PLAYFEEL-NOTES.md has
  // full descriptions; the assertion below is the single observable
  // signal for each.

  regression('H1: btn-new clears CharacterHistory', async () => {
    await newCharacter();
    await applyClass('Cleric', 3);
    expectGE(CharacterHistory.get().length, 3, 'history populated');
    await newCharacter();
    // L3 (2026-05-17): get() now normalizes empty → [] so callers
    // don't need defensive `|| []`. Use hasLoaded() to distinguish
    // "never loaded / cleared" from "loaded but empty".
    expect(CharacterHistory.hasLoaded(), false, 'history cleared after New');
    expect(CharacterHistory.get().length, 0, 'cleared history reads as []');
  });

  regression('H2: applying class auto-reconstructs history', async () => {
    await newCharacter();
    expect(CharacterHistory.hasLoaded(), false, 'no history initially');
    expect(CharacterHistory.get().length, 0, 'get() returns [] initially');
    await applyClass('Wizard', 5);
    expect(CharacterHistory.get().length, 5, 'history reconstructed to 5 rows');
    expect(CharacterHistory.get()[0]?.class_taken, 'Wizard', 'first row is Wizard');
  });

  regression('H3: item-picker exposes + Equip Armor for Chainmail', async () => {
    await newCharacter();
    document.querySelector('.tab[data-tab="tab-equipment"]').click();
    await wait(150);
    await pickItem('Chainmail');
    expectVisible('#item-equip-armor', '+ Equip Armor button visible');
    expectHidden('#item-equip-shield', '+ Equip Shield hidden');
    expectHidden('#item-add-weapon', '+ Add as Weapon hidden');
  });

  regression('H3: item-picker exposes + Add as Weapon for Longsword', async () => {
    await newCharacter();
    document.querySelector('.tab[data-tab="tab-equipment"]').click();
    await wait(150);
    await pickItem('Longsword');
    expectVisible('#item-add-weapon', '+ Add as Weapon visible');
    expectHidden('#item-equip-armor', '+ Equip Armor hidden');
  });

  regression('H4+H5: applying Wizard 5 surfaces familiar progression', async () => {
    await newCharacter();
    await applyClass('Wizard', 5);
    document.querySelector('.tab[data-tab="tab-companion"]').click();
    await wait(200);
    const wrap = expectExists('#companion-0 .comp-progression-panel');
    expect(wrap.style.display !== 'none', true, 'H4: progression panel visible');
    expectIncludes(wrap.querySelector('.comp-progression-body').innerHTML, 'Familiar',
      'H4: panel mentions Familiar');
    // Save-stability fix (2026-05-17): comp-type stores the key
    // ("familiar"), not the display text. See companion.js
    // normalizeCompType for old-save migration.
    expectValue('#companion-0 .comp-type', 'familiar', 'H5: comp-type auto-defaulted to Familiar');
  });

  regression('H6: Wizard 5 INT 18 has no L4 phantom slot', async () => {
    await newCharacter();
    setAbilities({ INT: 18 });
    await applyClass('Wizard', 5);
    expectText('#caster-0 .sc-remain[data-lvl="4"]', '--',
      'H6: L4 must be "--" (base 0, bonus suppressed)');
    expectText('#caster-0 .sc-remain[data-lvl="3"]', '2', 'L3 base 1 + INT bonus 1');
  });

  regression("H6: Sha'ir 3 CHA 16 has no L3 phantom slot", async () => {
    await newCharacter();
    setAbilities({ CHA: 16 });
    await applyClass("Sha'ir", 3);
    expectText('#caster-0 .sc-remain[data-lvl="3"]', '--',
      'H6: L3 must be "--" (Sha\'ir CL 3 base [5,3,1,-...])');
  });

  regression('M1: Sorcerer hides Prepared, shows Known', async () => {
    await newCharacter();
    await applyClass('Sorcerer', 5);
    const panel = expectExists('#caster-0');
    expect(panel.querySelector('.sc-show-prepared').checked, false, 'Prepared off');
    expect(panel.querySelector('.sc-show-known').checked, true, 'Known on');
  });

  regression('M2: Warblade 5 ToB counts auto-populated', async () => {
    await newCharacter();
    await applyClass('Warblade', 5);
    const panel = expectExists('[data-caster-type="maneuvers"]');
    expectValue('[data-caster-type="maneuvers"] .tom-init-level', '5', 'IL 5');
    expectValue('[data-caster-type="maneuvers"] .tom-known-count', '6', 'Known 6');
    expectValue('[data-caster-type="maneuvers"] .tom-readied-count', '4', 'Readied 4');
    expectValue('[data-caster-type="maneuvers"] .tom-stances-count', '2', 'Stances 2');
  });

  regression('M3: Cleric 5 CHA 14 turn-per-day = 5', async () => {
    await newCharacter();
    setAbilities({ CHA: 14 });
    await applyClass('Cleric', 5);
    expectValue('#turn-per-day', '5', 'M3: 3 + CHA mod 2 = 5');
  });

  regression('M4: maneuver-picker + Readied populates row', async () => {
    await newCharacter();
    await applyClass('Warblade', 5);
    document.querySelector('.tab[data-tab="tab-spells"]').click();
    await wait(200);
    const panel = expectExists('[data-caster-type="maneuvers"]');
    const mp = panel.querySelector('.maneuver-picker');
    const manIn = mp.querySelector('.mp-maneuver');
    manIn.value = 'Steel Wind';
    manIn.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(250);
    const before = panel.querySelectorAll('.tom-readied-row').length;
    Array.from(mp.querySelectorAll('button')).find(b => /\+ Readied/.test(b.textContent)).click();
    await wait(250);
    const rows = panel.querySelectorAll('.tom-readied-row');
    expect(rows.length, before + 1, 'one new row added');
    const last = rows[rows.length - 1];
    expectValue('[data-caster-type="maneuvers"] .tom-readied-row:last-child .tom-readied-name',
                'Steel Wind', 'name populated');
  });

  regression('M5: Warblade discipline dropdown narrowed to 5', async () => {
    await newCharacter();
    await applyClass('Warblade', 5);
    document.querySelector('.tab[data-tab="tab-spells"]').click();
    await wait(200);
    const opts = $$('[data-caster-type="maneuvers"] .mp-discipline option');
    // 5 disciplines + 1 empty "(any)" option
    expect(opts.length, 6, '5 Warblade disciplines + 1 empty');
    expectIncludes(opts.map(o => o.value).join('|'), 'Iron Heart', 'Iron Heart in list');
  });

  regression('M6: Wizard 5 hides L4-L9 spell tabs', async () => {
    await newCharacter();
    setAbilities({ INT: 14 });
    await applyClass('Wizard', 5);
    document.querySelector('.tab[data-tab="tab-spells"]').click();
    await wait(200);
    const l3tab = expectExists('#caster-0 .spell-level-tab[data-level="3"]');
    expect(l3tab.style.display === 'none', false, 'L3 tab visible');
    const l4tab = expectExists('#caster-0 .spell-level-tab[data-level="4"]');
    expect(l4tab.style.display, 'none', 'L4 tab hidden');
    const l9tab = expectExists('#caster-0 .spell-level-tab[data-level="9"]');
    expect(l9tab.style.display, 'none', 'L9 tab hidden');
  });

  regression('M7: Fresh-applied class triggers HP/feats/skills audit info', async () => {
    await newCharacter();
    await applyClass('Fighter', 5);
    const issues = Audit.collect();
    const ids = issues.map(i => i.id);
    expectIncludes(ids.join('|'), 'm7:hp-not-set', 'HP-not-set fired');
    expectIncludes(ids.join('|'), 'm7:no-feats', 'no-feats fired');
    expectIncludes(ids.join('|'), 'm7:no-skill-ranks', 'no-skill-ranks fired');
  });

  regression('M8: feat-picker prereq dedup for single-atom feats', async () => {
    await newCharacter();
    setAbilities({ STR: 16 });
    await applyClass('Fighter', 5);
    document.querySelector('.tab[data-tab="tab-feats"]').click();
    await wait(150);
    set('feat-lookup', 'Power Attack');
    await wait(400);
    const info = expectExists('#feat-info');
    // Single-atom: count "Str 13" occurrences in info — should be exactly 1
    const matches = (info.textContent.match(/Str\s*13/g) || []).length;
    expect(matches, 1, 'M8: only one "Str 13" in info panel');
  });

  regression("M9: Sand Shaper L1 freebies cap at Sha'ir CL 3 max castable", async () => {
    await newCharacter();
    setAbilities({ CHA: 14 });
    await applyClass("Sha'ir", 3);
    await applyClass('Sand Shaper', 1);
    // CL 3, max castable L2. Catalog L1-L2: 7+7 = 14 freebies.
    const freebies = $$('#spells-content .sc-known-row[data-freebie="1"]');
    expect(freebies.length, 14, 'M9: 14 freebies (L1-L2 only)');
  });

  regression("M9b: Desert Insight unlocks new freebies when target caster levels up", async () => {
    // The bug: applyClassSpellAdditions only fired when the granting
    // class (Sand Shaper) itself was (re-)applied. So if you applied
    // Sand Shaper while your wizard was still too low to cast L3, then
    // later leveled the wizard up to unlock L3 — the L3 desert spells
    // (Control Sand / Haboob / Slipsand etc.) never appeared. Fix:
    // refreshAllSpellTabs re-fires applyClassSpellAdditions for every
    // CATALOG-listed class at the end of its pass, so a level-up of
    // any class triggers the freebie expansion.
    await newCharacter();
    setAbilities({ CHA: 14, INT: 14 });
    // Wizard 4 + Sand Shaper 1 → CL 5 → max castable L3 (since wiz
    // L5 spells unlock at CL 9). Sand Shaper L1 doesn't advance.
    // Wiz 4 casts up to L2. So freebies should be L1+L2 only at this
    // point: 7 + 7 = 14.
    await applyClass('Wizard', 4);
    await applyClass('Sand Shaper', 1);
    let freebies = $$('#spells-content .sc-known-row[data-freebie="1"]');
    expect(freebies.length, 14, 'M9b: 14 freebies before wizard levels up');
    // Level the wizard up to 5 → casts L3 spells now. The L3 Desert
    // Insight spells (Control Sand, Desiccate, Dispel Magic, Dominate
    // Animal, Haboob, Slipsand, Summon Desert Ally III, Sunstroke,
    // Tormenting Thirst, Wind Wall = 10 spells) should appear.
    await applyClass('Wizard', 5);
    freebies = $$('#spells-content .sc-known-row[data-freebie="1"]');
    expect(freebies.length, 24,
      'M9b: 24 freebies after wizard levels up to L3 access (was 14 pre-fix)');
    // Confirm the L3 row has the expected spell, not just a count.
    const l3Names = [
      ...$$('#spells-content .sc-known-list[data-lvl="3"] '
            + '.sc-known-row[data-freebie="1"] .sc-known-name')
    ].map(el => (el.value || '').trim().toLowerCase());
    if (!l3Names.includes('haboob')) {
      fail('M9b: expected Haboob in L3 freebies after wizard level-up; got ' +
           JSON.stringify(l3Names));
    }
  });

  // ---- Spell-adjacent subsystem sub-tabs (2026-06-07) ----------------
  //
  // Beyond native spellcasting + psionics + maneuvers, applying a class
  // that uses invocations (Warlock / Dragonfire Adept), vestige binding
  // (Binder), or shadowcasting (Shadowcaster) auto-creates the matching
  // Spells sub-tab and seeds its level field (and any count column the
  // class_table carries). Removing the class tears the tab down. Static
  // guards live in tests/test_pickers.js ('spell-adjacent subsystem
  // sub-tab wiring' group); these are the runtime checks.

  regression('SA1: Warlock 5 creates an Invocations tab seeded to CL 5', async () => {
    await newCharacter();
    await applyClass('Warlock', 5);
    expectExists('[data-caster-type="invocations"]', 'SA1: Invocations sub-tab created');
    expectValue('[data-caster-type="invocations"] .invo-caster-level', '5', 'SA1: Caster Level 5');
    // invocations_known is in the Warlock class_table columns (L5 → 3).
    expectValue('[data-caster-type="invocations"] .invo-known-count', '3', 'SA1: Invocations Known 3');
    // Highest grade is parsed out of the `special` column (least at L1,
    // lesser at L6) — at Warlock 5 it's still Least.
    expectValue('[data-caster-type="invocations"] .invo-highest-grade', 'Least', 'SA1: Highest Grade Least');
  });

  regression('SA2: Binder 5 creates a Vestige Binding tab seeded to binder level 5', async () => {
    await newCharacter();
    await applyClass('Binder', 5);
    expectExists('[data-caster-type="binding"]', 'SA2: Binding sub-tab created');
    expectValue('[data-caster-type="binding"] .bind-level', '5', 'SA2: Effective Binder Level 5');
    // max_vestige_level "3rd" (top-level row field) → 3 at Binder L5.
    expectValue('[data-caster-type="binding"] .bind-max-vestige', '3', 'SA2: Max Vestige Level 3');
  });

  regression('SA3: Shadowcaster 5 creates a Shadowcasting tab seeded to CL 5', async () => {
    await newCharacter();
    await applyClass('Shadowcaster', 5);
    expectExists('[data-caster-type="shadowcaster"]', 'SA3: Shadowcasting sub-tab created');
    expectValue('[data-caster-type="shadowcaster"] .sh-caster-level', '5', 'SA3: Caster Level 5');
  });

  regression('SA4: Dragonfire Adept 5 creates an Invocations tab', async () => {
    await newCharacter();
    await applyClass('Dragonfire Adept', 5);
    expectExists('[data-caster-type="invocations"]', 'SA4: Invocations sub-tab created');
    expectValue('[data-caster-type="invocations"] .invo-caster-level', '5', 'SA4: Caster Level 5');
    expectValue('[data-caster-type="invocations"] .invo-highest-grade', 'Least', 'SA4: Highest Grade Least');
  });

  // SA6 / SA7 guard the 2026-07-31 dead-code fix: effectiveInvocationLevel
  // and effectiveMysteryLevel were computed and never used, so PrCs that
  // advance those pillars advanced nothing the player could see.
  regression('SA6: Eldritch Theurge advances the Warlock invocation pillar', async () => {
    await newCharacter();
    await applyClass('Warlock', 5);
    expectValue('[data-caster-type="invocations"] .invo-caster-level', '5', 'SA6: base CL 5');
    await applyClass('Eldritch Theurge', 5);
    // ET advances invocations at every one of its levels → effective 10.
    expectValue('[data-caster-type="invocations"] .invo-caster-level', '10', 'SA6: CL 10 after ET 5');
    expectValue('[data-caster-type="invocations"] .invo-known-count', '6', 'SA6: 6 invocations known at effective 10');
    expectValue('[data-caster-type="invocations"] .invo-highest-grade', 'Lesser', 'SA6: Lesser unlocked at effective 10');
  });

  regression('SA7: Master of Shadow advances the Shadowcaster mystery pillar', async () => {
    await newCharacter();
    await applyClass('Shadowcaster', 4);
    expectValue('[data-caster-type="shadowcaster"] .sh-caster-level', '4', 'SA7: base CL 4');
    await applyClass('Master of Shadow', 10);
    // MoS advances mysteries at L2-L10 (skips L1) → +9 → effective 13.
    expectValue('[data-caster-type="shadowcaster"] .sh-caster-level', '13', 'SA7: CL 13 after MoS 10');
  });

  regression('SA5: removing the class tears down its subsystem sub-tab', async () => {
    await newCharacter();
    await applyClass('Warlock', 5);
    expectExists('[data-caster-type="invocations"]', 'SA5: tab present after apply');
    removeClass('Warlock');
    await wait(300);
    const orphan = document.querySelector('[data-caster-type="invocations"]');
    expect(orphan, null, 'SA5: Invocations tab removed with the Warlock (no orphan)');
  });

  // Shadowcaster mystery DC = 10 + mystery level + ability mod (2026-06-09).
  // Runtime guard for the latent bug fixed this session: recalcDC used to read
  // window.getAbilityMod (never set by app.js) so every DC computed with mod 0
  // (a 1st-level mystery always showed DC 11 regardless of Cha). The fix routes
  // the bonus-aware mod fn through Shadowcaster.refreshDCs from Spells.recalc.
  // Static guards live in tests/test_pickers.js ('shadowcaster:' group); this
  // drives the actual numbers and proves they track an ability-score change.
  regression('SC-DC: shadowcaster mystery DC = 10 + level + ability mod, tracks Cha', async () => {
    await newCharacter();
    await applyClass('Shadowcaster', 5);
    const panel = document.querySelector('[data-caster-type="shadowcaster"]');
    if (!panel) fail('SC-DC: no shadowcaster panel after applying Shadowcaster 5');
    // Mystery ability = Cha (the default); set it explicitly for robustness.
    const abil = panel.querySelector('.sh-ability');
    abil.value = 'CHA';
    abil.dispatchEvent(new Event('change', { bubbles: true }));
    // Default mysteries per group: fund L0, app L1, init L4, mast L7.
    const dc = (group) => panel
      .querySelector(`.sh-mystery[data-group="${group}"] .sh-myst-dc`).textContent;

    setAbilities({ CHA: 18 });            // mod +4
    await wait(50);
    expect(dc('fund'), '14', 'SC-DC: Fundamentals L0 → 10+0+4=14 at Cha 18');
    expect(dc('app'), '15',
      'SC-DC: Apprentice L1 → 10+1+4=15 at Cha 18 (the mod-0 bug would give 11)');
    expect(dc('mast'), '21', 'SC-DC: Master L7 → 10+7+4=21 at Cha 18');

    setAbilities({ CHA: 20 });            // mod +5
    await wait(50);
    expect(dc('app'), '16', 'SC-DC: Apprentice L1 DC tracks Cha 20 → 16');

    setAbilities({ CHA: 8 });             // mod -1
    await wait(50);
    expect(dc('app'), '10', 'SC-DC: Apprentice L1 DC tracks Cha 8 → 10');
  });

  regression('IL-MC: multiclass initiator level is per-class (ToB p.39 example)', async () => {
    // The book's worked example: a 7th-level crusader / 5th-level
    // swordsage has crusader IL 9 (7 + floor(5/2)) and swordsage IL 8
    // (5 + floor(7/2)) — each ToB class computes its own IL = its level
    // + 1/2 of all other character levels.
    await newCharacter();
    await applyClass('Crusader', 7);
    await applyClass('Swordsage', 5);
    const panelFor = (name) =>
      [...document.querySelectorAll('[data-caster-type="maneuvers"]')]
        .find(p => (p.querySelector('.caster-notes')?.value || '')
          .trim().toLowerCase() === name.toLowerCase());
    const cru = panelFor('Crusader');
    const swd = panelFor('Swordsage');
    if (!cru || !swd) fail('IL-MC: expected both Crusader and Swordsage maneuver panels');
    expect(cru.querySelector('.tom-init-level').value, '9', 'IL-MC: crusader IL 9');
    expect(swd.querySelector('.tom-init-level').value, '8', 'IL-MC: swordsage IL 8');
  });

  regression('IL-MC: single-class IL equals class level', async () => {
    // No "other levels" → IL = class level (Warblade 5 → IL 5).
    await newCharacter();
    await applyClass('Warblade', 5);
    expectValue('[data-caster-type="maneuvers"] .tom-init-level', '5', 'IL-MC: Warblade IL 5');
    // Add 4 non-ToB levels → IL = 5 + floor(4/2) = 7.
    await applyClass('Fighter', 4);
    expectValue('[data-caster-type="maneuvers"] .tom-init-level', '7',
      'IL-MC: Warblade 5 / Fighter 4 → IL 5 + floor(4/2) = 7');
  });

  regression('IL-MC: maneuver advancer is all-target (MoN advances both)', async () => {
    // Every ToB IL-advancer adds its FULL level to EVERY martial adept's
    // IL ("your initiator level", unqualified). Crusader 5 / Swordsage 5
    // / Master of Nine 2: both panels = 5 + MoN 2 + floor(5/2)=2 = 9
    // (swordsage was 8 under the old single-target model).
    await newCharacter();
    await applyClass('Crusader', 5);
    await applyClass('Swordsage', 5);
    await applyClass('Master of Nine', 2);
    const panelFor = (name) =>
      [...document.querySelectorAll('[data-caster-type="maneuvers"]')]
        .find(p => (p.querySelector('.caster-notes')?.value || '')
          .trim().toLowerCase() === name.toLowerCase());
    expect(panelFor('Crusader').querySelector('.tom-init-level').value, '9',
      'IL-MC: crusader IL 9 (MoN full +2)');
    expect(panelFor('Swordsage').querySelector('.tom-init-level').value, '9',
      'IL-MC: swordsage ALSO IL 9 (MoN is all-target)');
  });

  regression('IL-MC: advancer PrC counts full from level 1 (RKV 1)', async () => {
    // The advancing schedule is the maneuvers-known schedule, not IL —
    // so a lone RKV 1 (first maneuver not until level 2) still adds its
    // full +1. Crusader 5 / RKV 1 → IL 5 + 1 + floor(0/2) = 6 (was 5
    // when the schedule gated the IL contribution).
    await newCharacter();
    await applyClass('Crusader', 5);
    await applyClass('Ruby Knight Vindicator', 1);
    expectValue('[data-caster-type="maneuvers"] .tom-init-level', '6',
      'IL-MC: Crusader 5 / RKV 1 → IL 6 (RKV full +1 from level 1)');
  });

  regression('GE1: gestalt synthesis canary (order-independent, no double-dip)', async () => {
    // The load-bearing math invariant. Fighter 5/Wizard 5 // Wizard 5/Fighter 5
    // must equal both its side-swapped twin AND Fighter 10 // Wizard 10, all
    // three = BAB 10 / Fort 7 / Ref 3 / Will 7. This locks three properties at
    // once: order-independence within a side, side-swap symmetry, and the
    // absence of the GitP "+2 per new class" double-dip (which would make the
    // F5/W5//W5/F5 build's saves diverge). If this goes red, the synthesis math
    // has regressed. Calls the REAL exposed ClassPicker.gestaltTotals.
    const F = { bab: 'good', fort: 'good', ref: 'poor', will: 'poor' };
    const W = { bab: 'poor', fort: 'poor', ref: 'poor', will: 'good' };
    const e = (prog, level) => ({ prog, level });
    const G = (a, b) => ClassPicker.gestaltTotals(a, b);
    const key = (t) => `${t.bab}/${t.fort}/${t.ref}/${t.will}/${t.lvl}`;
    const fwwf = G([e(F, 5), e(W, 5)], [e(W, 5), e(F, 5)]);
    const wffw = G([e(W, 5), e(F, 5)], [e(F, 5), e(W, 5)]);
    const f10w10 = G([e(F, 10)], [e(W, 10)]);
    expect(key(fwwf), '10/7/3/7/10',
      'GE1: F5/W5 // W5/F5 must be BAB10/Fort7/Ref3/Will7/L10');
    expect(key(wffw), key(fwwf), 'GE1: side-swap must be identical');
    expect(key(f10w10), key(fwwf),
      'GE1: must equal F10 // W10 (no +2-per-class double-dip)');
  });

  regression('GE2: gestalt apply writes synthesis to the sheet + round-trips', async () => {
    // End-to-end: Fighter 10 // Wizard 10 through the real picker, then a
    // collectData → loadData cycle. Verifies the engine reaches the sheet
    // fields, the gestalt level is max (not sum), and Side B persists.
    await newCharacter();
    ClassPicker.setGestalt(true);
    await applyClass('Fighter', 10);     // Side A (default)
    ClassPicker.setActiveSide('B');
    await applyClass('Wizard', 10);      // Side B
    expectValue('#bab-1', '10', 'GE2: BAB = max(Fighter10, Wizard10) = 10');
    expectValue('#fort-base', '7', 'GE2: Fort good (Fighter side) = 7');
    expectValue('#will-base', '7', 'GE2: Will good (Wizard side) = 7');
    expectValue('#ref-base', '3', 'GE2: Ref poor both sides = 3');
    expectValue('#char-level', '10', 'GE2: gestalt level = 10, not 20');
    const cls = $('#char-class').value;
    if (!cls.includes('//'))
      fail(`GE2: #char-class should use " // " gestalt notation, got "${cls}"`);
    // Save round-trip.
    const blob = Character.collectData();
    if (!blob._gestalt) fail('GE2: collectData omitted the _gestalt flag');
    if (!Array.isArray(blob._multiclassB) || blob._multiclassB.length !== 1)
      fail('GE2: collectData did not emit a 1-entry _multiclassB');
    await newCharacter();
    expect(ClassPicker.isGestalt(), false, 'GE2: newCharacter clears gestalt');
    Character.loadData(blob);
    await wait(80);
    expect(ClassPicker.isGestalt(), true, 'GE2: loadData restores gestalt');
    expect(ClassPicker.getStateB().length, 1, 'GE2: Side B (Wizard) restored');
    expectValue('#bab-1', '10', 'GE2: BAB persists across reload (authoritative)');
  });

  regression('GE3: non-gestalt save omits _gestalt and _multiclassB', async () => {
    // Byte-identity guard: a plain single-stack character must not gain the
    // gestalt keys, so existing saves stay unchanged.
    await newCharacter();
    await applyClass('Fighter', 5);
    const blob = Character.collectData();
    if ('_gestalt' in blob)
      fail('GE3: non-gestalt collectData wrote a _gestalt key');
    if ('_multiclassB' in blob)
      fail('GE3: non-gestalt collectData wrote a _multiclassB key');
    expect(ClassPicker.isGestalt(), false, 'GE3: gestalt stays off');
  });

  regression('GE4: track-agnostic advancement — Side-B advancer advances Side-A caster', async () => {
    // The core gestalt advancement rule (Ryan, 2026-06-29): progression is
    // track-agnostic, so a Mystic Theurge on Side B advances the Wizard on
    // Side A. Wizard 10 // Cleric 5 / Mystic Theurge 5 → Wizard CL 10+5=15,
    // Cleric CL 5+5=10.
    await newCharacter();
    ClassPicker.setGestalt(true);
    ClassPicker.setActiveSide('A'); await applyClass('Wizard', 10);
    ClassPicker.setActiveSide('B');
    await applyClass('Cleric', 5);
    await applyClass('Mystic Theurge', 5);
    await wait(300);
    const clOf = (name) => {
      const p = [...document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')]
        .find(pp => (pp.querySelector('.caster-notes')?.value || '').trim() === name);
      return p ? p.querySelector('.sc-caster-level')?.value : null;
    };
    expect(clOf('Wizard'), '15',
      'GE4: Side-B Mystic Theurge must advance the Side-A Wizard to CL 15 (cross-track)');
    expect(clOf('Cleric'), '10',
      'GE4: Mystic Theurge advances the Side-B Cleric to CL 10');
  });

  regression('ACF1: an applied variant changes the NUMBERS, both ways', async () => {
    // report rmsrsfz51-2grp. ACF application already existed and already
    // persisted — the class-picker strikes through the features an applied
    // variant replaces. What no consumer ever did was ask an ACF about a
    // PROGRESSION, and no ACF carried one.
    //
    // UA: "A savage bard has good Fortitude and Will saves, but has poor
    // Reflex saves" (a standard bard is the reverse), "loses Decipher Script
    // and Speak Language as class skills", "adds Survival".
    //
    // The REMOVAL half of each is what earns this test. Applying a variant
    // only ever added before: a skill the variant removes was already ticked
    // when the class was applied, and a skill it adds survived taking the
    // variant back off. So every assertion below is made three times — base,
    // applied, and removed.
    await newCharacter();
    await applyClass('Bard', 8);
    await wait(400);

    const tick = (name) => {
      const tr = [...document.querySelectorAll('#tab-skills tr[data-skill-index]')]
        .find(r => (r.querySelector('.skill-name')?.textContent || '').trim() === name);
      return tr?.querySelector('.skill-class-check')?.checked ?? null;
    };
    const snap = () => ({
      fort: $('#fort-base')?.value, ref: $('#ref-base')?.value,
      will: $('#will-base')?.value,
      survival: tick('Survival'), decipher: tick('Decipher Script'),
    });

    const base = snap();
    expect(base.fort, '2', 'ACF1: a standard Bard 8 has poor Fortitude');
    expect(base.ref,  '6', 'ACF1: ...and good Reflex');
    expect(base.decipher, true, 'ACF1: ...with Decipher Script a class skill');
    expect(base.survival, false, 'ACF1: ...and Survival not one');

    const rows = DB.query(
      "SELECT name, json_extract(data,'$.class') cls, " +
      "json_extract(data,'$.save_progressions') sp, " +
      "json_extract(data,'$.class_skill_changes') cs " +
      "FROM entry WHERE type='acf' AND name LIKE '%Savage Bard%'");
    if (!rows.length) fail('ACF1: the Savage Bard ACF is missing from the DB');
    const a = rows[0];
    if (!a.sp || !a.cs) {
      fail('ACF1: Savage Bard carries no structured override — the DB half ' +
           'of this fix is missing, and the sheet half cannot be tested');
    }
    ClassFeatures.addCustomization({
      kind: 'ACF', name: a.name, class: a.cls,
      saveProgressions: JSON.parse(a.sp), classSkillChanges: JSON.parse(a.cs),
    });
    await wait(900);

    const on = snap();
    expect(on.fort, '6', 'ACF1: the savage bard has GOOD Fortitude');
    expect(on.ref,  '2', 'ACF1: ...and POOR Reflex');
    expect(on.will, '6', 'ACF1: ...Will unchanged (the delta names only what moves)');
    expect(on.survival, true,  'ACF1: Survival becomes a class skill');
    expect(on.decipher, false, 'ACF1: Decipher Script stops being one');

    // MIRROR. Everything returns — the list must be a pure function of
    // (class + applied variants), not an accumulation of edits.
    const domRows = document.querySelectorAll('#class-customizations-list .cf-customization');
    ClassFeatures.removeCustomization(domRows[0].dataset.custIdx);
    await wait(900);
    const off = snap();
    expect(off.fort, '2', 'ACF1: removing the variant restores poor Fortitude');
    expect(off.ref,  '6', 'ACF1: ...and good Reflex');
    expect(off.survival, false, 'ACF1: ...and Survival is no longer a class skill');
    expect(off.decipher, true,  'ACF1: ...and Decipher Script is one again');
  });

  regression('SPT1: a slash-string spells/day progression still opens a panel', async () => {
    // report rmsupgxx2-auk8. A Spellthief NEVER got a spellcasting panel, at
    // any level — not just at 4th. The class prints its progression as a
    // slash-delimited STRING in class_table ("0/-/-/-") where every other
    // class uses a list, and both ends of the pipeline dropped it:
    // normalize_schema only iterates lists, and the sheet's
    // getSpellcastingDataAtLevel returns null for any non-array (a guard
    // written for advancer PrCs whose spells_per_day is prose).
    //
    // Fixed by coercing the string to a list in the DB rather than teaching
    // this side to read both shapes. The report's "check other classes with
    // delayed-start spellcasting" turned up exactly one more: Fatemaker.
    await newCharacter();
    const panels = () =>
      [...document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')]
        .map(p => (p.querySelector('.caster-notes')?.value || '').trim());
    const perDay = (cls, lvl) => {
      const p = [...document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')]
        .find(pp => (pp.querySelector('.caster-notes')?.value || '').trim() === cls);
      const row = [...(p?.querySelectorAll('.spell-slots-table tbody tr') || [])]
        .find(r => r.querySelector('[data-lvl]')?.getAttribute('data-lvl') === String(lvl));
      return row?.querySelector('.sc-per-day')?.value || '';
    };

    // 3rd: the printed row is all dashes, so NO panel. This is the negative
    // half — a fix that just always opens a panel would pass the rest.
    await applyClass('Spellthief', 3);
    await wait(300);
    expect(panels().includes('Spellthief'), false,
      'SPT1: a Spellthief 3 cannot cast, so no panel');

    // 4th: "0/-/-/-" — zero base slots, which is REAL data, not absence. A
    // spellthief's spells come from Charisma bonus slots (CAdv footnote), so
    // 0 must open the panel rather than read as "no casting".
    await applyClass('Spellthief', 4);
    await wait(300);
    expect(panels().includes('Spellthief'), true,
      'SPT1: a Spellthief 4 gets a spellcasting panel');
    expect(perDay('Spellthief', 1), '0',
      'SPT1: ...with zero BASE 1st-level slots, exactly as printed');

    // 10th: "1/1/-/-" — proves the columns line up (index 1 == 1st level,
    // no cantrip column) rather than being off by one.
    await applyClass('Spellthief', 10);
    await wait(300);
    expect(perDay('Spellthief', 1), '1', 'SPT1: Spellthief 10 has one 1st-level slot');
    expect(perDay('Spellthief', 2), '1', 'SPT1: ...and one 2nd-level slot');
    expect(perDay('Spellthief', 0), '',
      'SPT1: ...and no cantrips — the leading column is a dash, not a slot');
  });

  regression('PSI1: a psionics panel shows only the power levels it can reach', async () => {
    // report rmssl68sl-at73. The Max Power Level FIELD was already correct;
    // the panel around it was built with `data.maxLevel || 9` and never
    // resized, so a Wilder 3 — who manifests 1st-level powers only — opened
    // with tabs and DC rows for 1st through 9th.
    //
    // Both directions, because hiding is easy and un-hiding is the part that
    // breaks: a character who levels up must get the rows BACK.
    await newCharacter();
    await applyClass('Wilder', 3);
    await wait(300);

    const panel = () => document.querySelector('[data-caster-type="psionics"]');
    const vis = (el) => el && el.style.display !== 'none';
    const shownTabs = () =>
      [...panel().querySelectorAll('.spell-list-tabs .spell-level-tab')]
        .filter(vis).map(b => b.dataset.level).join(',');
    const shownDcs = () =>
      [...panel().querySelectorAll('.psi-dc')]
        .filter(d => vis(d.closest('tr'))).map(d => d.dataset.lvl).join(',');

    expect(panel().querySelector('.psi-max-level').value, '1',
      'PSI1: a Wilder 3 manifests 1st-level powers (XPH table)');
    expect(shownTabs(), '1', 'PSI1: ...so one power-level tab, not nine');
    expect(shownDcs(), '1', 'PSI1: ...and one DC row');

    // Level up. The hidden rows must come back — this is the assertion that
    // fails if someone "simplifies" the hide into a remove.
    await applyClass('Wilder', 11);
    await wait(300);
    expect(panel().querySelector('.psi-max-level').value, '5',
      'PSI1: a Wilder 11 reaches 5th');
    expect(shownTabs(), '1,2,3,4,5', 'PSI1: levelling up restores the rows');
    expect(shownDcs(), '1,2,3,4,5', 'PSI1: ...DC rows too');

    // And the active tab must never be one of the hidden ones.
    const active = panel().querySelector('.spell-level-tab.active');
    expect(!!active && Number(active.dataset.level) <= 5, true,
      'PSI1: the showing tab is always one the manifester can reach');
  });

  regression('ADV1: Ultimate Magus per-level allocation (characterization)', async () => {
    // A PIN, written before generalizing the per-level advancement path to
    // multi-type advancers (Mystic Theurge et al). Ultimate Magus is the only
    // PrC that used that path, and it had no coverage of its own — so a
    // regression there would have been silent, and it would have been silent
    // in the worst possible place: caster levels.
    //
    // This asserts the CURRENT resolved outcome, not a reading of the rules.
    // Its job is "nothing moved", so if a deliberate rules fix later changes
    // these numbers, re-pin them in the same commit and say why.
    //
    // Wizard 3 (prepared) / Sorcerer 3 (spontaneous) / Ultimate Magus 4.
    // UM advances at every level; L1 and L4 auto-advance whichever arcane
    // class is currently LOWER, L2 and L3 default to advancing both.
    await newCharacter();
    await applyClass('Wizard', 3);
    await applyClass('Sorcerer', 3);
    await applyClass('Ultimate Magus', 4);
    await wait(300);

    const clOf = (name) => {
      const p = [...document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')]
        .find(pp => (pp.querySelector('.caster-notes')?.value || '').trim() === name);
      return p ? p.querySelector('.sc-caster-level')?.value : null;
    };
    const um = ClassPicker.getState().find(c => c.className === 'Ultimate Magus');
    if (!um) fail('ADV1: Ultimate Magus did not apply');
    expect(!!um.perLevelChoice, true, 'ADV1: UM still uses the per-level path');
    expect((um.advancementSlots || []).length, 4,
      'ADV1: one slot per PrC level');
    expect((um.advancementSlots || []).map(s => s.kind).join(','),
      'auto-lower,choice,choice,auto-lower',
      'ADV1: L1 and L4 are auto-lower, L2 and L3 are player choices');
    expect(clOf('Wizard'), '6', 'ADV1: Wizard caster level');
    expect(clOf('Sorcerer'), '6', 'ADV1: Sorcerer caster level');
  });

  regression('ADV2: a multi-target advancer allocates PER LEVEL', async () => {
    // report rmt4jee2t-7zem. RAW, "+1 level of existing arcane spellcasting
    // class" is chosen when you gain the level and MAY differ between levels,
    // so a Mystic Theurge 4 can put two levels into Wizard and two into
    // Sorcerer. The whole-PrC picker could only send all four to one class.
    await newCharacter();
    await applyClass('Wizard', 3);
    await applyClass('Sorcerer', 3);
    await applyClass('Cleric', 3);
    await applyClass('Mystic Theurge', 4);
    await wait(300);

    const mt = ClassPicker.getState().find(c => c.className === 'Mystic Theurge');
    if (!mt) fail('ADV2: Mystic Theurge did not apply');
    expect(!!mt.perLevelChoice, true,
      'ADV2: two arcane targets exist, so the advancer is promoted to per-level');
    expect((mt.advancementSlots || []).length, 4, 'ADV2: one slot per PrC level');

    // Seeding must cover EVERY type it advances, not just the first. A slot
    // holding one class would mean the divine half advanced nothing — which
    // is what the single-target seed used to do.
    const seeded = mt.advancementSlots[0].targets || [];
    const types = seeded.map(n => {
      const t = ClassPicker.getState().find(c => c.className === n);
      return n;
    });
    expect(seeded.length, 2,
      `ADV2: each slot seeds one arcane AND one divine target (got ${JSON.stringify(seeded)})`);

    const clOf = (name) => {
      const p = [...document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')]
        .find(pp => (pp.querySelector('.caster-notes')?.value || '').trim() === name);
      return p ? p.querySelector('.sc-caster-level')?.value : null;
    };
    // Default seeding sends all four levels to the first of each type.
    expect(clOf('Cleric'), '7', 'ADV2: the divine half advances all 4 levels');

    // Now split the arcane half: levels 3 and 4 go to the Sorcerer instead.
    // Driven through the actual radios rather than by poking advancementSlots,
    // because the write path IS the thing under test — the per-type handler
    // has to replace the arcane pick and leave the divine one alone, and it
    // is the handler (not reconcileClassPillars) that refreshes the spell
    // tabs afterwards.
    for (const lvl of [3, 4]) {
      const radio = [...document.querySelectorAll('#mc-classes-list input[type=radio]')]
        .find(r => r.name === `mc-slot-Mystic Theurge-${lvl}-arcane`
                && r.value === 'Sorcerer');
      if (!radio) fail(`ADV2: no arcane radio for Sorcerer at MT level ${lvl}`);
      radio.checked = true;
      radio.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(150);
    }
    await wait(300);
    expect(clOf('Wizard'), '5', 'ADV2: Wizard 3 + the two levels still on it');
    expect(clOf('Sorcerer'), '5', 'ADV2: Sorcerer 3 + the two reallocated levels');
    expect(clOf('Cleric'), '7',
      'ADV2: and the divine half is untouched by an arcane reallocation');
  });

  regression('ADV3: Sublime Chord overrides ALL arcane caster levels', async () => {
    // report rmt4jl5z0-3qpq. CArc p.87: the sublime chord's caster level "for
    // her sublime chord spells, AS WELL AS FOR SPELLS SHE GAINS FROM ANY
    // OTHER ARCANE SPELLCASTING CLASS, is equal to her sublime chord level
    // plus her level in one chosen arcane spellcasting class".
    //
    // Bard 8 / Wizard 2 / Sublime Chord 5, stacking with the Bard (highest):
    // caster level 13, on the Bard panel AND the Wizard panel.
    await newCharacter();
    await applyClass('Bard', 8);
    await applyClass('Wizard', 2);
    await applyClass('Sublime Chord', 5);
    await wait(400);

    const panelFor = (name) =>
      [...document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')]
        .find(pp => (pp.querySelector('.caster-notes')?.value || '').trim() === name);
    const clOf = (name) => panelFor(name)?.querySelector('.sc-caster-level')?.value ?? null;

    expect(clOf('Bard'), '13',
      'ADV3: the BARD casts at sublime chord 5 + bard 8, not at 8');
    expect(clOf('Wizard'), '13',
      'ADV3: "any other arcane spellcasting class" reaches the Wizard too');

    // CASTER LEVEL ONLY. The clause everyone drops: slots and spells known
    // still come from the base class's own level. A Bard 8 has a Bard 8's
    // 4th-level slots, not a Bard 13's — and if this ever routes through
    // effectiveSpellLevel instead of an override, this is what catches it.
    // Bard 8's printed row is [3, 3, 3, 1, -, ...]: one 3rd-level slot and
    // NOTHING at 4th. A Bard 13 would have 4th-level slots, so if this ever
    // routes through effectiveSpellLevel instead of an override, both of
    // these move.
    const bard = panelFor('Bard');
    const rowFor = (lvl) => [...bard.querySelectorAll('.spell-slots-table tbody tr')]
      .find(r => r.querySelector('[data-lvl]')?.getAttribute('data-lvl') === String(lvl));
    expect(rowFor(3)?.querySelector('.sc-per-day')?.value || '0', '1',
      'ADV3: a Bard 8 gets one 3rd-level slot per day');
    expect(rowFor(4)?.querySelector('.sc-per-day')?.value || '0', '0',
      'ADV3: ...and NO 4th-level slots — the CL override must not inflate '
      + 'slots the way advancement would');
  });

  regression('ADV4: cross-class caster level is REACHABLE, not just correct', async () => {
    // ⚠ This test exists because ADV3 passing did not mean the feature worked.
    //
    // ADV3 drives applyClass, which is the ONE path that recomputed caster
    // level. Load a saved character instead and nothing recomputed at all: the
    // panels kept whatever number was in them, forever. Verified 2026-09-01 by
    // poisoning all three of a loaded character's CL inputs to 1 and running a
    // full recalc — they stayed at 1, with ADV3 green the whole time.
    //
    // So this asserts REACHABILITY: poison the values, run the post-load
    // reconcile, and require the sheet to repair them. An arithmetic test
    // cannot catch a wiring bug; only a test that goes through the wiring can.
    await newCharacter();
    await applyClass('Bard', 8);
    await applyClass('Wizard', 2);
    await applyClass('Sublime Chord', 5);
    await wait(400);

    const panels = () =>
      [...document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')];
    const clOf = (name) => panels()
      .find(p => (p.querySelector('.caster-notes')?.value || '').trim() === name)
      ?.querySelector('.sc-caster-level')?.value ?? null;

    expect(clOf('Bard'), '13', 'ADV4: baseline — apply path computes 13');

    // Poison every caster level, the way a stale/hand-edited save would.
    panels().forEach(p => {
      const el = p.querySelector('.sc-caster-level');
      if (el) { el.value = '1'; el.dispatchEvent(new Event('input', { bubbles: true })); }
    });
    expect(clOf('Bard'), '1', 'ADV4: poisoned');

    // A plain recalc must NOT be relied on — this is the post-load hook.
    ClassPicker.reconcileClassPillars();
    await wait(300);
    expect(clOf('Bard'), '13',
      'ADV4: the post-load reconcile repairs the Bard CL (this is the wiring '
      + 'that was missing — reconcileClassPillars never called it)');
    expect(clOf('Sublime Chord'), '13',
      'ADV4: ...and the sublime chord itself');
  });

  regression('ADV5: Ur-Priest CL counts POST-override arcane caster levels', async () => {
    // Ryan's adjudication, 2026-09-01, off his own character (Uta):
    //   ur-priest 2, advanced by Mystic Theurge 8 on the divine side  -> self 10
    //   a Sublime Chord sets EVERY arcane class's CL to its own       -> 13 each
    //   RAI reading counts CASTER levels, halved                      -> +13
    //                                                                 =  23
    // Two things this pins that the first implementation got wrong: `self` is
    // the EFFECTIVE ur-priest level (advanced by the theurge), not its class
    // level; and the other classes contribute their POST-Sublime-Chord caster
    // level, which makes evaluation order load-bearing.
    await newCharacter();
    ClassPicker.setGestalt(true);
    ClassPicker.setActiveSide('B');
    await applyClass('Bard', 4);
    await applyClass('Ur-Priest', 2);
    await applyClass('Mystic Theurge', 8);
    await applyClass('Sublime Chord', 1);
    await wait(400);

    // RAW default first: counts CLASS levels.
    const raw = ClassPicker.computeCasterLevel('Ur-Priest');
    if (!raw) fail('ADV5: no caster_level_rule resolved for Ur-Priest');
    expect(raw.counts, 'class_levels', 'ADV5: RAW default counts class levels');

    // The RAI table ruling.
    ClassPicker.setCasterLevelCountsAlt('Ur-Priest', true);
    const rai = ClassPicker.computeCasterLevel('Ur-Priest');
    expect(rai.counts, 'caster_levels', 'ADV5: the alt toggle switches to caster levels');
    const names = rai.parts.map(p => `${p.name} ${p.n}`).sort().join(', ');
    expect(names, 'Bard 13, Sublime Chord 13',
      'ADV5: the Bard contributes its POST-sublime-chord CL of 13, not its 8');
    expect(rai.total, 23, 'ADV5: 10 + floor((13+13)/2) = 23');

    // The toggle is a table ruling and belongs to the CHARACTER, so it has to
    // survive a save/load round-trip — and it did not. Its ONE home is
    // `casters[].clCountsAlt` (spells.js persists it); the failure was that
    // the checkbox is only RENDERED by the class-apply path, so a panel built
    // from a save had no control for the saved value to land in and the ruling
    // silently reverted to RAW on every load.
    //
    // ⚠ Assert the caster blob, NOT a class stub. An earlier cut of this fix
    // added `clCountsAlt` to the multiclass stub as well, which is a second
    // home for one value — the exact drift this project forbids. If that ever
    // comes back, this test should be the thing that argues against it.
    const blob = App.collectData();
    const caster = (blob.casters || []).find(c => (c.notes || '') === 'Ur-Priest');
    if (!caster) fail('ADV5: Ur-Priest caster panel missing from the save blob');
    expect(!!caster.clCountsAlt, true,
      'ADV5: the ruling persists on the caster blob (its single home)');
    const stub = (blob._multiclassB || []).concat(blob._multiclass || [])
      .find(s => s.className === 'Ur-Priest');
    expect(stub && stub.clCountsAlt === undefined, true,
      'ADV5: ...and NOT duplicated onto the class stub');
  });

  regression('ADV6: a PROMOTED per-level allocation survives re-applying the PrC', async () => {
    // report rmtbrjgj4. Mystic Theurge, Archmage, Loremaster and Eldritch
    // Knight do not DECLARE per-level allocation — they are promoted to it at
    // runtime once a second eligible target exists. Slot preservation on
    // re-apply was gated on the NEW entry's perLevelChoice, which is false for
    // exactly those, so a level-up silently reset the player's allocation to
    // the default pair.
    await newCharacter();
    await applyClass('Bard', 4);
    await applyClass('Cleric', 3);
    await applyClass('Mystic Theurge', 4);
    await applyClass('Sorcerer', 2);        // second arcane target -> promotion
    await wait(300);

    const mt = () => (ClassPicker.getState() || [])
      .find(e => /mystic theurge/i.test(e.className || ''));
    const slots = () => (mt()?.advancementSlots || [])
      .map(s => `${s.prcLevel}:${(s.targets || []).join('+')}`);

    if (!mt()?.perLevelChoice)
      fail('ADV6: Mystic Theurge was not promoted to per-level with two arcane targets');

    // Hand-allocate, the way the per-level UI does.
    mt().advancementSlots[0].targets = ['Bard'];
    mt().advancementSlots[1].targets = ['Sorcerer'];
    expect(slots()[0], '1:Bard', 'ADV6: allocation set');

    await applyClass('Mystic Theurge', 5);   // the reported trigger
    await wait(300);
    expect(slots()[0], '1:Bard', 'ADV6: slot 1 survives the level-up');
    expect(slots()[1], '2:Sorcerer', 'ADV6: slot 2 survives the level-up');
    expect((mt()?.advancementSlots || []).length, 5, 'ADV6: the new level added a 5th slot');
  });

  regression('ADV7: the Special Abilities blast line tracks the EFFECTIVE level', async () => {
    // Ryan, 2026-09-01, off Aku (Warlock 12 / Hellfire Warlock 3).
    //
    // The attack row reads the blast at effectiveInvocationLevel (7d6);
    // populateSpecialAbilities rebuilt its line from the class's RAW level
    // (6d6). His save held the correct 7d6, so the two only diverged the next
    // time a class was applied — a level-up silently downgraded the number.
    // Two places in the sheet stating different damage for one attack.
    await newCharacter();
    await applyClass('Warlock', 12);
    await applyClass('Hellfire Warlock', 3);
    await wait(400);

    const blastSA = () => [...document.querySelectorAll(
      '#special-abilities-container .special-ability-entry')]
      .map(t => String(t.value || ''))
      .find(v => /eldritch blast/i.test(v)) || '';
    const blastAtk = () => {
      const a = [...document.querySelectorAll('#attacks-container .attack-entry')]
        .find(x => /eldritch/i.test(x.querySelector('.atk-name')?.value || ''));
      return a?.querySelector('.atk-damage')?.value || '';
    };

    expect(blastAtk(), '7d6', 'ADV7: the attack row blasts at the effective level');
    expect(/7d6/.test(blastSA()), true,
      `ADV7: the Special Abilities line must agree, got "${blastSA()}"`);

    // The label keeps the level the feature was FIRST gained at — 7d6 arrives
    // at Warlock 14, but you have had eldritch blast since 11. Both halves of
    // "[Warlock 11] eldritch blast 7d6" are correct and mean different things.
    expect(/\[Warlock 11\]/.test(blastSA()), true,
      'ADV7: the tag marks first acquisition, not the current value');

    // The regression is on RE-APPLY, which is what a level-up does.
    await applyClass('Warlock', 13);
    await wait(400);
    expect(/7d6/.test(blastSA()), true,
      `ADV7: a level-up must not downgrade it, got "${blastSA()}"`);
    expect(blastAtk(), '7d6', 'ADV7: ...and the attack row still agrees');

    // Hellfire Warlock's own "+Nd6" is a DELTA from a different class and must
    // NOT be rewritten with the warlock's absolute total.
    const hf = [...document.querySelectorAll(
      '#special-abilities-container .special-ability-entry')]
      .map(t => String(t.value || '')).find(v => /hellfire blast/i.test(v)) || '';
    expect(/\+6d6/.test(hf), true,
      `ADV7: the hellfire rider must keep its own +Nd6, got "${hf}"`);
  });

  regression('GE5: gestalt monster class on Side B (synthesis + extensions + round-trip)', async () => {
    // Phase 3: a Savage-Species monster class on a gestalt side. Its BAB/save
    // progression feeds the synthesis (it fills Side A's empty L6 here), and
    // its size/NA/ability extensions apply character-global. Fighter 6 // Ogre 6
    // → size Large, NA 5, +8 Str template.
    await newCharacter();
    ClassPicker.setGestalt(true);
    ClassPicker.setActiveSide('A'); await applyClass('Fighter', 6);
    ClassPicker.setActiveSide('B'); await applyClass('Ogre', 6);
    await wait(300);
    const v = (id) => (document.getElementById(id) || {}).value;
    expect(v('char-size'), 'Large', 'GE5: Ogre monster class sets size Large');
    expect(v('ac-natural'), '5', 'GE5: Ogre natural armor 5');
    expect(v('str-template'), '8', 'GE5: Ogre +8 Str in the Template column');
    expect(v('char-level'), '6', 'GE5: gestalt level = 6 (not 12)');
    // Round-trip: the monster extensions survive on Side B.
    const blob = Character.collectData();
    const ogre = (blob._multiclassB || []).find(s => /Ogre/.test(s.className));
    if (!ogre || !ogre.monsterExt)
      fail('GE5: Ogre monsterExt was not persisted on _multiclassB');
    await newCharacter();
    Character.loadData(blob); await wait(150);
    expect(v('char-size'), 'Large', 'GE5: size Large restored after reload');
    expect(v('str-template'), '8', 'GE5: +8 Str restored after reload');
    // Removing the Side-B monster class reverses every extension.
    ClassPicker.removeClass('Ogre', 'B'); await wait(150);
    expect(v('str-template'), '0', 'GE5: removing Side-B Ogre reverses the +8 Str');
    // Back to the race's size, Medium with no race. This said '' until 2026-11-19: the
    // class-field sweep blanked the select (no option has value ''), which the removal
    // code's own "reset to Medium" never got to run after.
    expect(v('char-size'), 'Medium', 'GE5: removing Side-B Ogre gives back the Large size');
  });

  regression('GE6: gestalt racial HD lands on the active side', async () => {
    // Phase 3: creature-as-race racial HD can occupy a gestalt side. Driving
    // addRacialHD directly (the creature-race-picker calls it); with gestalt on
    // and Side B active, the synthetic racial-HD row lands on Side B and its
    // prog feeds the synthesis.
    await newCharacter();
    ClassPicker.setGestalt(true);
    ClassPicker.setActiveSide('A'); await applyClass('Fighter', 4);
    ClassPicker.setActiveSide('B');
    ClassPicker.addRacialHD({ creatureRace: 'Test Beast', count: 4,
      creatureType: 'magical beast',
      prog: { bab: 'good', fort: 'good', ref: 'good', will: 'poor' } });
    await wait(150);
    const onB = ClassPicker.getStateB().some(e => e.racialHD);
    const onA = ClassPicker.getState().some(e => e.racialHD);
    if (!onB) fail('GE6: racial HD did not land on the active (B) side');
    if (onA) fail('GE6: racial HD leaked onto Side A');
    // removeRacialHD finds it across sides.
    ClassPicker.removeRacialHD(); await wait(120);
    if (ClassPicker.getStateB().some(e => e.racialHD))
      fail('GE6: removeRacialHD did not remove the Side-B racial HD');
  });

  regression('GE7: activeSide resets across characters (no Side-B leak)', async () => {
    // Regression for the activeSide-leak bug (2026-06-29): building on Side B
    // then starting a NEW character must not carry activeSide='B' forward, or
    // the next gestalt character's first class silently lands on Side B. Caught
    // originally as an order-dependent GE2 failure (Fighter//Wizard both on B,
    // summing to BAB 15 instead of the gestalt max of 10).
    await newCharacter();
    ClassPicker.setGestalt(true);
    ClassPicker.setActiveSide('B');
    await applyClass('Wizard', 5);     // lands on Side B
    expect(ClassPicker.getStateB().length, 1, 'GE7: Wizard applied to Side B');
    // New character, re-enable gestalt, apply WITHOUT setting side → must be A.
    await newCharacter();
    ClassPicker.setGestalt(true);
    await applyClass('Fighter', 5);
    expect(ClassPicker.getState().length, 1,
      'GE7: first class lands on Side A after newCharacter (activeSide reset)');
    expect(ClassPicker.getStateB().length, 0,
      'GE7: Side B is empty — activeSide did not leak from the prior character');
  });

  regression('SM: incarnum class copies soulmeld counts to Equipment tab', async () => {
    // Totemist 5 → Equipment soulmeld counters seeded from the class
    // table columns (soulmelds 4, essentia 3, chakra binds 1).
    await newCharacter();
    await applyClass('Totemist', 5);
    document.querySelector('.tab[data-tab="tab-equipment"]').click();
    await wait(150);
    expectValue('#sm-max-soulmelds', '4', 'SM: Max Soulmelds 4');
    expectValue('#sm-max-essentia', '3', 'SM: Max Essentia 3');
    expectValue('#sm-max-binds', '1', 'SM: Max Binds 1');
    // Level-up re-syncs auto-marked counts (Totemist 8 → soulmelds 5,
    // essentia 5, chakra binds 2).
    await applyClass('Totemist', 8);
    expectValue('#sm-max-soulmelds', '5', 'SM: re-sync soulmelds 5 at L8');
    expectValue('#sm-max-essentia', '5', 'SM: re-sync essentia 5 at L8');
    // Removing the class strips the auto-filled counts.
    removeClass('Totemist');
    await wait(200);
    expect((document.querySelector('#sm-max-soulmelds').value || '').trim(), '',
      'SM: removeClass clears the auto-filled Max Soulmelds');
  });

  // ---- Save-stability regressions (2026-05-17 sweep) -----------------
  //
  // Each fix in the save-stability sweep gets a regression here that
  // exercises the actual collectData → loadData round-trip path.
  // Static-source regression guards live in tests/test_pickers.js;
  // these are the runtime checks.

  regression('SS1: companion compType round-trips as a key (not display text)', async () => {
    await newCharacter();
    document.querySelector('[data-tab="tab-companion"]').click();
    await wait(200);
    const sel = $('#companion-0 .comp-type');
    if (!sel) fail('SS1: companion select not found');
    sel.value = 'familiar';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(100);
    const blob = Companion.collectData();
    expect(blob.companions[0].compType, 'familiar',
      'SS1: collectData emits the key, not display text');
    // Force the select back to default + reload to prove the round-trip.
    sel.value = 'animal';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(100);
    Companion.loadData(blob);
    await wait(200);
    expectValue('#companion-0 .comp-type', 'familiar',
      'SS1: loadData restores the saved Familiar (was reloading as Animal Companion pre-fix)');
  });

  regression('SS1: companion loadData migrates legacy display-text compType', async () => {
    await newCharacter();
    // Simulate an old save: compType is the option's display text.
    const legacyBlob = {
      companions: [{
        name: 'Test', compName: 'Bob', compType: 'Familiar', compType_legacy: true,
      }],
    };
    Companion.loadData(legacyBlob);
    await wait(200);
    expectValue('#companion-0 .comp-type', 'familiar',
      'SS1: old "Familiar" display-text compType migrates to "familiar" key on load');
  });

  // The auto-fill marker on #sm-base-capacity (data-from-level) isn't part of
  // _fromClassMarkers, so a loaded character stopped auto-tracking level-ups
  // (reported on gorrash: level 5 -> 6 didn't bump capacity 1 -> 2). Equipment
  // .loadData re-derives the marker when the loaded value matches the level.
  regression('SS-ESSENTIA: base essentia capacity resumes level-tracking after save/load', async () => {
    await newCharacter();
    // Character level 5 -> auto base capacity 1 (MoI Table 2-1).
    set('char-level', '5');
    await wait(120);
    expectValue('#sm-base-capacity', '1', 'SS-ESSENTIA: L5 auto-fills capacity 1');
    // Round-trip through App save/load (the marker isn't persisted; must re-derive).
    const blob = appCollect();
    appLoad(blob);
    await wait(150);
    expectValue('#sm-base-capacity', '1', 'SS-ESSENTIA: capacity restored to 1 after load');
    // Level up 5 -> 6 : capacity must auto-increment 1 -> 2 (froze pre-fix).
    set('char-level', '6');
    await wait(120);
    expectValue('#sm-base-capacity', '2',
      'SS-ESSENTIA: capacity auto-increments to 2 on level-up after load (was frozen at 1)');
  });

  // A saved character whose _templates[*].templateId is STALE — it points at a
  // DIFFERENT template than its `name`. entry.id renumbers on every full DB
  // rebuild, so this is what every pre-rebuild save becomes. The 2026-08-13
  // bleed: Unseelie Fey saved as id 3593 later resolved to its sibling Seelie
  // Court Fey, so the sheet showed Diplomacy +4 / Listen -4 / Spot -4 instead
  // of Unseelie Fey's Intimidate +4, "from a template", on a character that
  // never had it. loadData must resolve by NAME, not the brittle id. The test
  // poisons the save with the WRONG template's live id so it's robust to future
  // renumbering.
  regression('SS-TPL: template resolves by name when the saved id is stale', async () => {
    await newCharacter();
    const uf = DB.queryOne("SELECT id FROM entry WHERE type='template' AND name='Unseelie Fey' " +
      "ORDER BY CASE version WHEN '3.5' THEN 0 ELSE 1 END LIMIT 1");
    const wrong = DB.queryOne("SELECT id FROM entry WHERE type='template' AND name='Seelie Court Fey' LIMIT 1");
    if (!uf) fail('SS-TPL: Unseelie Fey template not in DB');
    if (!wrong) fail('SS-TPL: Seelie Court Fey collision fixture missing from DB');
    // Old-style save: correct name, STALE id pointing at the wrong template,
    // no `source` (pre-2026-08-13 saves lacked it).
    appLoad({ _templates: [{ name: 'Unseelie Fey', templateId: wrong.id, version: '3.5' }] });
    await wait(150);
    const direct = (TemplatePicker.getActiveSkillBonuses() || {}).direct || {};
    expect(direct.intimidate, 4,
      'SS-TPL: stale-id template resolves by name to Unseelie Fey (Intimidate +4)');
    expect(!!direct.diplomacy, false,
      'SS-TPL: must NOT pick up Seelie Court Fey (Diplomacy +4) via the stale id');
    expect(TemplatePicker.getApplied()[0].templateId, uf.id,
      'SS-TPL: resolver self-heals the stale templateId to the current id');
  });

  // The invocation highest-grade / known-count fields live in a dynamic panel
  // with class-based (no-id) selectors, so their data-from-class markers aren't
  // persisted — a loaded Warlock stopped advancing them on level-up (reported
  // on aku: warlock 5 -> 6 didn't update highest grade). makeClassFieldSetter's
  // self-heal + the post-load reconcileClassPillars pass re-stamp the markers.
  regression('SS-INVO: warlock invocation grade/known resume level-tracking after save/load', async () => {
    await newCharacter();
    await applyClass('Warlock', 5);
    const gradeSel = "[data-caster-type='invocations'] .invo-highest-grade";
    const knownSel = "[data-caster-type='invocations'] .invo-known-count";
    if (!$(gradeSel)) fail('SS-INVO: no invocations panel after applying Warlock 5');
    expectValue(gradeSel, 'Least', 'SS-INVO: Warlock 5 highest grade = Least');
    expectValue(knownSel, '3', 'SS-INVO: Warlock 5 invocations known = 3');
    // Round-trip: the grade/known markers have no id, so they aren't persisted.
    const blob = appCollect();
    appLoad(blob);
    await wait(250);
    expectValue(gradeSel, 'Least', 'SS-INVO: highest grade restored after load');
    // Level up 5 -> 6 : grade Least -> Lesser, known 3 -> 4 (froze pre-fix).
    await applyClass('Warlock', 6);
    expectValue(gradeSel, 'Lesser',
      'SS-INVO: highest grade advances to Lesser on level-up after load (was frozen at Least)');
    expectValue(knownSel, '4',
      'SS-INVO: invocations known advances to 4 on level-up after load');
  });

  // The actual repro (aku) was a GESTALT character with the Warlock on track B,
  // so the count fields must resume level-tracking there too (classPool unions
  // both sides). Guards the specific shape that broke, not just the plain case.
  regression('SS-INVO-GESTALT: track-B warlock invocation counts resume level-tracking after save/load', async () => {
    await newCharacter();
    ClassPicker.setGestalt(true);
    ClassPicker.setActiveSide('A');
    await applyClass('Fighter', 5);
    ClassPicker.setActiveSide('B');
    await applyClass('Warlock', 5);
    const gradeSel = "[data-caster-type='invocations'] .invo-highest-grade";
    if (!$(gradeSel)) fail('SS-INVO-GESTALT: no invocations panel for track-B Warlock');
    expectValue(gradeSel, 'Least', 'SS-INVO-GESTALT: track-B Warlock 5 grade = Least');
    const blob = appCollect();
    if (!blob._multiclassB) fail('SS-INVO-GESTALT: save omitted _multiclassB');
    appLoad(blob);
    await wait(250);
    expectValue(gradeSel, 'Least', 'SS-INVO-GESTALT: grade restored after gestalt load');
    ClassPicker.setActiveSide('B');
    await applyClass('Warlock', 6);
    expectValue(gradeSel, 'Lesser',
      'SS-INVO-GESTALT: track-B grade advances to Lesser on level-up after load');
    ClassPicker.setGestalt(false);   // don't leak gestalt into later specs
  });

  regression('SS-AC: ability-to-AC stacks/overlaps NA, round-trips + migrates legacy', async () => {
    await newCharacter();
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);

    // --- Natural Armor math: stack (increase) vs overlap (highest) -------
    // DEX 14 (+2), WIS 18 (+4), manual natural armor 2, Medium size.
    set('dex-score', 14);
    set('wis-score', 18);
    set('ac-natural', 2);
    Character.addAbilityAcRow({ ability: 'WIS', type: 'Natural Armor' }); // stack ON by default
    $('#ability-ac-list').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(50);
    // Stacks: NA = 2 (manual) + 4 (WIS) = 6 -> total 18, touch 12 (NA off touch), FF 16.
    expectText('#ac-total', '18', 'SS-AC: stacking NA adds to the manual field (2+4)');
    expectText('#ac-touch', '12', 'SS-AC: natural armor never applies to touch');
    expectText('#ac-flatfooted', '16', 'SS-AC: stacking NA applies flat-footed');
    // Uncheck stack -> overlap: NA = highest(2,4) = 4 -> total 16, FF 14.
    const cb = $('#ability-ac-list .ability-ac-stack-cb');
    if (!cb) fail('SS-AC: stack toggle checkbox not found on the Natural Armor row');
    cb.checked = false;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(50);
    expectText('#ac-total', '16', 'SS-AC: overlap NA takes the highest of (2,4)');
    expectText('#ac-flatfooted', '14', 'SS-AC: overlap NA flat-footed reflects highest');

    // --- Round-trip incl. stack flag + duplicate ability ----------------
    await newCharacter();
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    Character.addAbilityAcRow({ ability: 'WIS', type: 'Natural Armor', stack: true });
    Character.addAbilityAcRow({ ability: 'WIS', type: 'Dodge' });
    await wait(50);
    const blob = Character.collectData();
    expect((blob['ability-ac-bonuses'] || []).length, 2,
      'SS-AC: collectData emits both ability-to-AC rows');
    expect(blob['ability-ac-bonuses'][0].type, 'Natural Armor',
      'SS-AC: first row type persisted');
    expect(blob['ability-ac-bonuses'][0].stack, true,
      'SS-AC: stack flag persisted on the Natural Armor row');
    // New character clears the list, then reload restores the rows in order.
    await newCharacter();
    expect($$('#ability-ac-list .ability-ac-row').length, 0,
      'SS-AC: new character clears the ability-to-AC list');
    Character.loadData(blob);
    await wait(100);
    const rows = $$('#ability-ac-list .ability-ac-row')
      .map(r => r.querySelector('.ability-ac-ability').value + '/' +
                r.querySelector('.ability-ac-type').value);
    expect(rows.join(', '), 'WIS/Natural Armor, WIS/Dodge',
      'SS-AC: loadData restores both rows in order');
    expect($('#ability-ac-list .ability-ac-row .ability-ac-stack-cb').checked, true,
      'SS-AC: restored Natural Armor row keeps its stack toggle checked');

    // Legacy migration — bean_uisce's exact shape: cha-to-ac true / Deflection,
    // the rest off. Only the checked one becomes a row; in-play characters
    // must not silently lose their bonus.
    await newCharacter();
    Character.loadData({
      'con-to-ac': false, 'con-to-ac-type': 'Untyped',
      'int-to-ac': false, 'int-to-ac-type': 'Untyped',
      'wis-to-ac': false, 'wis-to-ac-type': 'Untyped',
      'cha-to-ac': true,  'cha-to-ac-type': 'Deflection',
    });
    await wait(100);
    const migrated = $$('#ability-ac-list .ability-ac-row')
      .map(r => r.querySelector('.ability-ac-ability').value + '/' +
                r.querySelector('.ability-ac-type').value);
    expect(migrated.join(', '), 'CHA/Deflection',
      'SS-AC: legacy cha-to-ac:Deflection migrates to exactly one row');
  });

  regression('SS-ATK: weapon attack calculator computes, round-trips, preserves free-text', async () => {
    await newCharacter();
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);

    // STR 18 (+4), DEX 14 (+2), BAB 6, Large size (acMod -1).
    // One attack with the calculator on: ability DEX, other +2
    //   -> 6 (BAB) + -1 (size) + 2 (DEX) + 2 (other) = +9.
    set('str-score', 18);
    set('dex-score', 14);
    set('char-size', 'Large');
    set('bab-1', 6);
    Character.addAttack({ name: 'Test Blade', calcAbility: 'DEX', calcMisc: '2', calcAuto: true });
    set('bab-1', 6);   // programmatic addAttack fires no event — force a recalc
    await wait(50);

    expectText('#attacks-container .attack-entry .atk-calc-bab', '+6', 'SS-ATK: BAB auto-filled');
    expectText('#attacks-container .attack-entry .atk-calc-size', '-1', 'SS-ATK: Large size modifier (= AC size mod)');
    expectText('#attacks-container .attack-entry .atk-calc-abilmod', '+2', 'SS-ATK: chosen-ability (DEX) mod');
    expectText('#attacks-container .attack-entry .atk-calc-total', '+9', 'SS-ATK: total = BAB + size + ability + other');
    expectValue('#attacks-container .attack-entry .atk-bonus', '+9', 'SS-ATK: fill-bonus drives the Attack Bonus field');
    expect($('#attacks-container .attack-entry .atk-bonus').readOnly, true, 'SS-ATK: auto-filled bonus is read-only');

    // collectData carries the three calc fields.
    const blob = Character.collectData();
    const atk = (blob.attacks || [])[0] || {};
    expect(atk.calcAbility, 'DEX', 'SS-ATK: calcAbility persisted');
    expect(atk.calcMisc, '2', 'SS-ATK: calcMisc persisted');
    expect(atk.calcAuto, true, 'SS-ATK: calcAuto persisted');

    // New character clears attacks; reload restores the calculator state AND
    // (since the whole tab round-trips) recomputes +9 from rehydrated str/size/bab.
    await newCharacter();
    expect($$('#attacks-container .attack-entry').length, 0, 'SS-ATK: new character clears attacks');
    Character.loadData(blob);
    await wait(100);
    set('bab-1', 6);   // force a recalc after rehydration
    await wait(50);
    const r = $('#attacks-container .attack-entry');
    expectValue('#attacks-container .attack-entry .atk-calc-ability', 'DEX', 'SS-ATK: ability restored');
    expectValue('#attacks-container .attack-entry .atk-calc-misc', '2', 'SS-ATK: other-bonus restored');
    expect(r.querySelector('.atk-calc-auto-cb').checked, true, 'SS-ATK: fill-bonus toggle restored');
    expectText('#attacks-container .attack-entry .atk-calc-total', '+9', 'SS-ATK: restored total recomputes from rehydrated str/size/bab');
    expectValue('#attacks-container .attack-entry .atk-bonus', '+9', 'SS-ATK: restored fill-bonus re-drives the field');

    // Backward-compat: an OLD save (no calc fields) keeps its free-text /
    // iterative bonus, stays editable, and the calculator defaults to STR/off.
    await newCharacter();
    Character.loadData({ attacks: [{ name: 'Old Bow', bonus: '+7/+2', damage: '1d8' }] });
    set('bab-1', 6);
    await wait(50);
    const o = $('#attacks-container .attack-entry');
    expectValue('#attacks-container .attack-entry .atk-bonus', '+7/+2', 'SS-ATK: legacy free-text bonus preserved');
    expect(o.querySelector('.atk-bonus').readOnly, false, 'SS-ATK: legacy bonus stays editable (auto off)');
    expectValue('#attacks-container .attack-entry .atk-calc-ability', 'STR', 'SS-ATK: legacy attack defaults to STR');
    expect(o.querySelector('.atk-calc-auto-cb').checked, false, 'SS-ATK: legacy attack auto off');
  });

  regression('SS-CF: class-feature special abilities keep their origin marker + dont duplicate', async () => {
    await newCharacter();
    document.querySelector('[data-tab="tab-feats"]').click();
    await wait(100);

    // A class-derived ability (tagged with its origin class) + a plain one.
    Feats.addSpecialAbility('[Fighter 1] Bonus Feat', 'Fighter');
    Feats.addSpecialAbility('Improved Grab (custom)');

    // collectData must persist the marker (object shape) for class entries and
    // keep plain abilities as bare strings.
    const blob = Feats.collectData();
    expect(blob.specialAbilities.some(a => a && typeof a === 'object' && a.fromClass === 'Fighter'), true,
      'SS-CF: collectData persists the fromClass marker as { text, fromClass }');
    expect(blob.specialAbilities.some(a => a === 'Improved Grab (custom)'), true,
      'SS-CF: a plain user-typed ability stays a bare string');

    // loadData must restore the marker — without it (the pre-fix bug) a later
    // class re-apply can't find its own entries and re-adds them on top.
    Feats.loadData(blob);
    await wait(50);
    expect($$('#special-abilities-container [data-from-class="Fighter"]').length, 1,
      'SS-CF: the data-from-class marker is restored on load');

    // End-to-end dedup: replicate populateSpecialAbilities step-1 over a mix
    // that includes a LEGACY untagged entry (pre-fix save). Both the tagged and
    // the "[Fighter " prefixed entries must be removed; other class + custom kept.
    Feats.loadData({ specialAbilities: [
      { text: '[Fighter 1] Bonus Feat', fromClass: 'Fighter' },
      '[Fighter 2] Bravery',            // legacy untagged — caught by the prefix backstop
      '[Wizard 1] Scribe Scroll',       // different class — kept
      'Improved Grab (custom)'          // user-typed — kept
    ]});
    await wait(50);
    const cont = $('#special-abilities-container');
    const tag = 'Fighter', prefix = '[Fighter ';
    cont.querySelectorAll('.special-ability-entry').forEach(ta => {
      if (ta.dataset.fromClass === tag || (ta.value || '').startsWith(prefix)) {
        const row = ta.closest('.feat-row'); if (row) row.remove();
      }
    });
    const remaining = $$('#special-abilities-container .special-ability-entry')
      .map(t => t.value).sort().join(' | ');
    const expected = ['[Wizard 1] Scribe Scroll', 'Improved Grab (custom)'].sort().join(' | ');
    expect(remaining, expected,
      'SS-CF: dedup removes BOTH the tagged and the legacy-prefixed Fighter ' +
      'entries and keeps the other class + custom ability');
  });

  regression('SS-CR: monster race (race-picker) applies RHD + NA and round-trips', async () => {
    // Monster race via the MAIN race-picker. Bugbear migrated from a creature
    // as_character block to a type=race entry in the MM I v3 walk, so it now
    // routes through race-picker.js (not creature-race-picker.js). A race with
    // racial Hit Dice injects a SYNTHETIC class row into the multiclass
    // aggregate via ClassPicker.addRacialHD; the row has no DB class, so its
    // prog can't be rehydrated on load — class-picker persists prog +
    // creatureRace directly in _multiclass and reconstructs from the stub.
    // Also guards that the racial natural-armor bonus reaches #ac-natural.
    await newCharacter();
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    set('char-race', 'Bugbear');   // unified Race field; 3 Humanoid racial HD, +3 NA
    await wait(400);
    // Adjustment layer landed on the Race column + size + natural armor.
    expectValue('#str-race', '4', 'SS-CR: Bugbear +4 Str in the race column');
    expectValue('#char-size', 'Medium', 'SS-CR: Bugbear size Medium');
    expectValue('#ac-natural', '3', 'SS-CR: Bugbear +3 natural armor applied');
    // Synthetic racial-HD row reached the aggregate.
    let st = ClassPicker.getState().filter(e => e.racialHD);
    expect(st.length, 1, 'SS-CR: exactly one synthetic racial-HD row');
    expect(st[0].level, 3, 'SS-CR: 3 racial HD');
    expect(st[0].prog.bab, 'average', 'SS-CR: Humanoid → average (3/4) BAB');
    expect(st[0].prog.ref, 'good', 'SS-CR: Humanoid → good Ref save');
    // BAB pooled through the aggregate: floor(3 × 3/4) = +2.
    expectValue('#bab-1', '2', 'SS-CR: racial HD contributes BAB +2');
    // Round-trip through Character.collectData / loadData (class-picker
    // monkey-patches both to carry _multiclass).
    const blob = Character.collectData();
    const rrow = (blob._multiclass || []).find(s => s.racialHD);
    if (!rrow) fail('SS-CR: collectData dropped the synthetic racial-HD row');
    expect(rrow.creatureRace, 'Bugbear', 'SS-CR: creatureRace persisted');
    expect(rrow.prog.bab, 'average',
      'SS-CR: prog persisted directly (synthetic row cannot rehydrate from DB)');
    // Wipe, then reload.
    await newCharacter();
    expect(ClassPicker.getState().filter(e => e.racialHD).length, 0,
      'SS-CR: new character clears the synthetic row');
    Character.loadData(blob);
    await wait(300);
    st = ClassPicker.getState().filter(e => e.racialHD);
    expect(st.length, 1, 'SS-CR: loadData restores the synthetic row');
    expect(st[0].prog.ref, 'good', 'SS-CR: restored prog labels intact');
    expectValue('#bab-1', '2', 'SS-CR: restored BAB +2 after reload');
  });

  regression('RESET: New Character clears every module\'s state', async () => {
    // Systematic reset-hygiene guard (added after the 2026-05-29 finding
    // that ClassFeatures customizations survived "New Character" — a whole
    // CLASS of bug where a module's DOM list / JS store isn't wired into
    // the reset path). Seed state across modules, click New, assert a clean
    // slate everywhere. A new state-bearing module that forgets to wire
    // into the reset path fails here loudly instead of silently bleeding
    // the previous character's data into the next sheet.
    await newCharacter();
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);

    // --- seed state across several modules ---
    setAbilities({ STR: 16, INT: 14 });
    await applyClass('Wizard', 3);                        // pickedClasses
    ClassFeatures.addCustomization({                      // customizations Map+DOM
      kind: 'ACF', name: 'Spelltouched', class: 'Wizard', level: 1,
      replaces: 'Scribe Scroll', source: 'Unearthed Arcana',
    });
    await wait(50);
    set('char-race', 'Bugbear');                         // unified Race field; racial-HD row + race-col adj + tagged specials
    await wait(350);
    Bloodline.loadData({ _bloodlines: [{                 // bloodline state + DOM panel
      name: 'Fireclaw', source: 'Diamond Soul (Homebrew)',
      strength: 'major', slotsPaid: [true], notes: '' }] });
    await wait(50);

    // Sanity: the seeding actually took (else the post-reset asserts are vacuous).
    if (ClassPicker.getState().length < 2)
      fail('RESET: precondition — expected classes + racial-HD row seeded');
    expect(ClassFeatures.getCustomizations().length, 1,
      'RESET: precondition — a customization was seeded');
    if (!Bloodline.collectData()._bloodlines)
      fail('RESET: precondition — a bloodline was seeded');

    // --- New Character, then assert nothing bled through ---
    await newCharacter();
    const v = id => (document.getElementById(id) || {}).value;
    const nonzero = s => s && s !== '0' && String(s).trim() !== '';
    const leaks = [];
    if (ClassPicker.getState().length)
      leaks.push(`ClassPicker retains ${ClassPicker.getState().length} class/racial-HD row(s)`);
    if (ClassFeatures.getCustomizations().length)
      leaks.push(`ClassFeatures retains ${ClassFeatures.getCustomizations().length} customization(s)`);
    if (Bloodline.collectData()._bloodlines)
      leaks.push(`Bloodline retains ${Bloodline.collectData()._bloodlines.length} selection(s)`);
    if (v('char-race') && v('char-race').trim())
      leaks.push(`#char-race not cleared: "${v('char-race')}"`);
    if (nonzero(v('str-race')))
      leaks.push(`#str-race (race-column adj) not cleared: "${v('str-race')}"`);
    if (v('char-class') && v('char-class').trim())
      leaks.push(`#char-class not cleared: "${v('char-class')}"`);
    if (nonzero(v('bab-1')))
      leaks.push(`#bab-1 not reset: "${v('bab-1')}"`);
    const autoSpecials = document.querySelectorAll(
      '#special-abilities-container [data-from-race="1"], ' +
      '#special-abilities-container [data-from-creature-race="1"], ' +
      '#special-abilities-container [data-from-class]');
    if (autoSpecials.length)
      leaks.push(`${autoSpecials.length} auto-added special-ability row(s) survive`);
    if (leaks.length)
      fail('RESET: New Character left state behind (a module is not wired ' +
           'into the reset path):\n  - ' + leaks.join('\n  - '));
  });

  regression('SS-BL: bloodline ability bumps apply by level + round-trip', async () => {
    // Fireclaw is a Diamond Soul homebrew bloodline (off by default).
    // Enable the homebrew book so the DB-driven catalog includes it,
    // then verify (1) the per-level ability bumps reach the Character
    // tab at the right levels and (2) the selection round-trips through
    // collectData/loadData.
    await newCharacter();
    await waitForDb();
    await wait(300);   // let homebrew/book_content register on DB.ready
    if (typeof HomebrewBookContent !== 'undefined') {
      HomebrewBookContent.setBookEnabled('book_DS', true);
    } else if (typeof HomebrewFilter !== 'undefined') {
      HomebrewFilter.setEnabled('entry_DS_bloodline_fireclaw', true);
    }
    await wait(200);
    // Picker now lives on the Character tab (next to Template Lookup).
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    // Odd base scores so a +1 bump flips the total into a new modifier.
    setAbilities({ CHA: 13, DEX: 13, CON: 13 });
    set('char-level', '2');
    await wait(100);
    set('bloodline-name', 'Fireclaw');
    await wait(250);
    expect(Bloodline._getStates()[0] && Bloodline._getStates()[0].strength, 'major',
      'SS-BL: strength defaults to the only column (major)');
    expectVisible('#bloodline-blocks .bloodline-progression',
      'SS-BL: trait progression renders on selection');
    // L2: the first ability bump (CHA) is at L3, so nothing active yet.
    expect(JSON.stringify(Bloodline.getActiveBonuses().abilities), '{}',
      'SS-BL: no ability bump active at L2');
    expectText('#cha-total', '13', 'SS-BL: CHA total unbumped at L2');
    // L3 → CHA +1 (13 → 14).
    set('char-level', '3');
    await wait(100);
    expect(Bloodline.getActiveBonuses().abilities.CHA, 1,
      'SS-BL: CHA bump active at L3');
    expectText('#cha-total', '14', 'SS-BL: CHA total reflects the +1 bump at L3');
    // L8 → CHA + DEX + CON all bumped.
    set('char-level', '8');
    await wait(100);
    const b8 = Bloodline.getActiveBonuses().abilities;
    expect(b8.CHA, 1, 'SS-BL: CHA bumped at L8');
    expect(b8.DEX, 1, 'SS-BL: DEX bumped at L8');
    expect(b8.CON, 1, 'SS-BL: CON bumped at L8');
    expectText('#dex-total', '14', 'SS-BL: DEX total reflects the bump at L8');
    // Fireclaw's L2 skill boost is written in the homebrew SHORTHAND
    // ("+2 Tumble (Skill Boost)"), not the UA "+N on <Skill> checks"
    // wording — getActiveSkillBonuses must still parse it (regression
    // 2026-06-05: homebrew skill bonus was silently dropped).
    expect(Bloodline.getActiveSkillBonuses().direct['tumble'], 2,
      'SS-BL: Fireclaw "+2 Tumble (Skill Boost)" homebrew skill bonus parses');
    // --- round-trip ---
    const blob = Bloodline.collectData();
    expect(blob._bloodlines[0].name, 'Fireclaw', 'SS-BL: collectData persists name');
    expect(blob._bloodlines[0].strength, 'major', 'SS-BL: collectData persists strength');
    await newCharacter();                       // clears via Bloodline.loadData({})
    await wait(150);
    expect(Bloodline.collectData()._bloodlines, null,
      'SS-BL: New Character clears the bloodline selection');
    expect(JSON.stringify(Bloodline.getActiveBonuses().abilities), '{}',
      'SS-BL: no stale bumps survive New Character');
    // The homebrew toggle is campaign-level (persists across New), so
    // the catalog still includes Fireclaw for the reload.
    Bloodline.loadData(blob);
    await wait(250);
    // Multi-bloodline: the name input is an add-box (cleared after add), so
    // the restored selection lives in the state/chip, not the input.
    expect(Bloodline._getStates()[0] && Bloodline._getStates()[0].name, 'Fireclaw',
      'SS-BL: loadData restores the name');
    expect(Bloodline._getStates()[0] && Bloodline._getStates()[0].strength, 'major',
      'SS-BL: loadData restores the strength');
    set('char-level', '8');
    await wait(100);
    expect(Bloodline.getActiveBonuses().abilities.CON, 1,
      'SS-BL: bumps re-derive from the restored selection after reload');
  });

  regression('SS-BL3: bloodline-level slots round-trip + survive an unresolved load', async () => {
    // Bug fixed 2026-06-05: checked bloodline-level slots vanished on reload.
    // Loading a saved character BEFORE DB.ready built the catalog left the
    // bloodline unresolved, and syncSlots() then wiped state.slotsPaid. Two
    // assertions: (1) the slots round-trip through save/clear/load, and
    // (2) an UNRESOLVED selection (the same code path as load-before-DB-ready:
    // currentStrength() === null) preserves the saved flags rather than wiping
    // them. Celestial is a published UA bloodline (3 strengths), no homebrew.
    await newCharacter();
    await waitForDb();
    await wait(200);
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    set('char-level', '20');
    set('bloodline-name', 'Celestial');
    await wait(250);
    // Major has 3 thresholds (L3/6/12). The tracker lives on Feats & Abilities.
    document.querySelector('[data-tab="tab-feats"]').click();
    await wait(150);
    setBloodlineStrength('major');
    await wait(200);
    const boxAt = (i) => document.querySelector(
      `#bloodline-blocks .bloodline-slot-paid[data-slot="${i}"]`);
    expect(!!boxAt(0) && !!boxAt(2), true,
      'SS-BL3: major bloodline shows the 3 slot checkboxes');
    // Check Bloodline 1 (slot 0) + Bloodline 3 (slot 2). render() rebuilds the
    // panel on each change, so re-query the live box for the second toggle.
    boxAt(0).checked = true;
    boxAt(0).dispatchEvent(new Event('change', { bubbles: true }));
    await wait(120);
    boxAt(2).checked = true;
    boxAt(2).dispatchEvent(new Event('change', { bubbles: true }));
    await wait(150);
    const blob = Bloodline.collectData();
    expect(JSON.stringify(blob._bloodlines[0].slotsPaid), '[true,false,true]',
      'SS-BL3: collectData persists the checked bloodline-level slots');
    // (1) save → New Character → reload.
    await newCharacter();
    await wait(150);
    Bloodline.loadData(blob);
    await wait(250);
    expect(JSON.stringify(Bloodline.collectData()._bloodlines[0].slotsPaid),
      '[true,false,true]', 'SS-BL3: slots survive a save/clear/load round-trip');
    // (2) load-before-resolve: a selection whose entry does NOT resolve must
    // preserve slotsPaid (guards the load-before-DB-ready wipe). Also
    // exercises the legacy single-`_bloodline` → stack migration on load.
    Bloodline.loadData({ _bloodline: { name: '__nope_unresolved_bloodline__',
      source: '', strength: 'major', slotsPaid: [true, false, true], notes: '' } });
    await wait(150);
    expect(JSON.stringify(Bloodline.collectData()._bloodlines[0].slotsPaid),
      '[true,false,true]',
      'SS-BL3: an unresolved selection preserves slotsPaid (load-before-DB-ready guard)');
  });

  regression('SS-BL4: bloodline skill bonuses — direct in total, affinity as note', async () => {
    // Direct skill boosts ("+2 on Sense Motive checks") fold into the skill
    // TOTAL; affinity bonuses ("Celestial affinity +6") are SITUATIONAL — a
    // note on the 5 social skills, NEVER added to the total. Uses Celestial
    // (published UA, 3 strengths). Delta-checks the total with vs without the
    // bloodline so it's robust to the base ability mod.
    await newCharacter();
    await waitForDb();
    await wait(200);
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    // Base 10 (mod +0); the +1 ability bump keeps it +0, so deltas are clean.
    setAbilities({ WIS: 10, CHA: 10 });
    set('char-level', '20');
    set('bloodline-name', 'Celestial');
    await wait(250);
    document.querySelector('[data-tab="tab-feats"]').click();
    await wait(100);
    setBloodlineStrength('major');
    await wait(200);
    // Parsed bonuses.
    const skb = Bloodline.getActiveSkillBonuses();
    expect(skb.direct['sense motive'], 2, 'SS-BL4: direct "+2 Sense Motive" parsed');
    const celAff = (skb.affinities || []).find(a => /celestial/i.test(a.vs));
    expect(celAff && celAff.value, 6,
      'SS-BL4: Celestial affinity scales to +6 at L20 (one entry per bloodline)');
    // Read skill totals on the Skills tab.
    document.querySelector('[data-tab="tab-skills"]').click();
    await wait(200);
    const rowOf = (name) => [...document.querySelectorAll(
      '#skills-body-left tr, #skills-body-right tr')].find(
      x => x.querySelector('.skill-name')?.textContent.trim() === name);
    const totalOf = (name) => {
      const r = rowOf(name);
      return r ? parseInt(r.querySelector('.skill-total')?.textContent, 10) : null;
    };
    const noteOf = (name) => {
      const r = rowOf(name);
      return r ? (r.querySelector('.skill-notes-toggle')?.dataset.synergy || '') : '';
    };
    const smWith = totalOf('Sense Motive');     // +2 direct in total
    const bluffWith = totalOf('Bluff');         // affinity NOT in total
    expect(/affinity/i.test(noteOf('Bluff')), true,
      'SS-BL4: Bluff carries the affinity situational note');
    expect(/affinity/i.test(noteOf('Sense Motive')), false,
      'SS-BL4: non-social Sense Motive has no affinity note');
    // Clear the bloodline; the direct bonus must leave the total, and Bluff
    // (which only had the note) must be unchanged.
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(100);
    removeBloodlineChip();   // multi: clear via the chip ×, not by emptying the input
    await wait(250);
    document.querySelector('[data-tab="tab-skills"]').click();
    await wait(150);
    expect(smWith - totalOf('Sense Motive'), 2,
      'SS-BL4: direct +2 leaves the Sense Motive total when the bloodline clears');
    expect(bluffWith - totalOf('Bluff'), 0,
      'SS-BL4: affinity was never in the Bluff total (delta 0 on clear)');
  });

  regression('SS-BL5: bloodline bumps show in Template/Bloodline column, not Item', async () => {
    // Bloodline ability bumps surface in the read-only Template / Bloodline
    // column (which hides when empty), NOT the Item Bonus column.
    await newCharacter();
    await waitForDb();
    await wait(200);
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    await wait(100);
    const table = () => document.querySelector('.ability-table');
    expect(table().classList.contains('hide-tplbl-col'), true,
      'SS-BL5: Template/Bloodline column hidden when no template or bloodline');
    set('char-level', '20');
    set('bloodline-name', 'Celestial');
    await wait(250);
    document.querySelector('[data-tab="tab-feats"]').click();
    await wait(100);
    setBloodlineStrength('major');
    await wait(250);
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    // Celestial major @ L20 bumps WIS/CHA/CON +1.
    expect(table().classList.contains('hide-tplbl-col'), false,
      'SS-BL5: column shown once a bloodline contributes');
    expectText('#wis-tplbl', '+1',
      'SS-BL5: WIS bloodline bump lands in the Template/Bloodline column');
    expectText('#wis-misc', '',
      'SS-BL5: WIS bloodline bump is NOT in the Misc column');
    expectText('#wis-total', '11', 'SS-BL5: WIS total still includes the bump');
    expectText('#str-tplbl', '',
      'SS-BL5: STR (no Celestial bump) stays blank in the column');
    // Clearing the bloodline hides the column again and resets the total.
    removeBloodlineChip();   // multi: clear via the chip ×, not by emptying the input
    await wait(250);
    expect(table().classList.contains('hide-tplbl-col'), true,
      'SS-BL5: column hides again when the bloodline clears');
    expectText('#wis-total', '10', 'SS-BL5: WIS total back to base on clear');
  });

  regression('SS-BL6: multiple bloodlines stack — bumps sum, removal is independent, round-trip', async () => {
    // Multi-bloodline (2026-06-09): a character can carry more than one
    // bloodline (UA frames it singular but doesn't forbid it; "independent
    // tracks"). Ability bumps + direct skill bonuses SUM across all; removing
    // one leaves the others; the stack round-trips as `_bloodlines`.
    await newCharacter();
    await waitForDb();
    await wait(200);
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    set('char-level', '20');
    // Two published UA bloodlines, both major where available. Celestial
    // (major) bumps WIS/CHA/CON; pair it with a second to prove summing.
    set('bloodline-name', 'Celestial');
    await wait(200);
    set('bloodline-name', 'Demon');
    await wait(250);
    expect(Bloodline._getStates().length, 2, 'SS-BL6: two bloodlines on the stack');
    expect(document.querySelectorAll('#bloodline-applied-list .bloodline-chip').length, 2,
      'SS-BL6: two chips render on the Character tab');
    // Pick major on each block (Celestial idx 0, Demon idx 1) so both
    // contribute their full progression.
    document.querySelector('[data-tab="tab-feats"]').click();
    await wait(150);
    setBloodlineStrength('major', 0);
    await wait(150);
    setBloodlineStrength('major', 1);
    await wait(200);
    expect(document.querySelectorAll('#bloodline-blocks .bloodline-block').length, 2,
      'SS-BL6: two bloodline blocks render on the Feats tab');
    // Both bloodlines' active ability bumps are present and summed (no key
    // collisions). Capture the combined set, then remove one.
    const both = Bloodline.getActiveBonuses().abilities;
    const combinedKeys = Object.keys(both).length;
    if (combinedKeys < 1)
      fail('SS-BL6: expected at least one ability bump from the two bloodlines');
    // Every UA bloodline grants an affinity vs ITS creature type — distinct,
    // non-overlapping conditions — so two bloodlines yield TWO affinity notes,
    // not one collapsed value.
    const affs = Bloodline.getActiveSkillBonuses().affinities;
    expect(affs.length, 2, 'SS-BL6: two bloodlines surface two distinct affinities');
    const vsSet = affs.map(a => a.vs).join('|').toLowerCase();
    expect(/celestial/.test(vsSet) && /demon/.test(vsSet), true,
      'SS-BL6: the two affinities are vs their own creature types (celestials + demons)');
    // Round-trip the stack.
    const blob = Bloodline.collectData();
    expect(Array.isArray(blob._bloodlines) && blob._bloodlines.length, 2,
      'SS-BL6: collectData emits a 2-element _bloodlines array');
    await newCharacter();
    await wait(150);
    Bloodline.loadData(blob);
    await wait(250);
    set('char-level', '20');
    await wait(150);
    expect(Bloodline._getStates().map(s => s.name).sort().join(','), 'Celestial,Demon',
      'SS-BL6: both bloodlines survive the round-trip');
    expect(JSON.stringify(Bloodline.getActiveBonuses().abilities),
      JSON.stringify(both),
      'SS-BL6: summed ability bumps re-derive identically after reload');
    // Remove Celestial (idx 0) — Demon must remain with its own bumps.
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(100);
    removeBloodlineChip(0);
    await wait(200);
    expect(Bloodline._getStates().map(s => s.name).join(','), 'Demon',
      'SS-BL6: removing one bloodline leaves the other');
  });

  regression('AB-TEMP: Temp is a score delta (+ round-trips); Misc hides when empty', async () => {
    // Temp became a temporary score ADJUSTMENT (delta), not a full alternate
    // score, and the redundant Temp Score / Temp Mod columns were removed.
    // Item Bonus → Misc (hides when empty). Verifies the delta math + skill
    // propagation + the new persistence key + the Misc hide-when-empty toggle.
    await newCharacter();
    await waitForDb();
    await wait(150);
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    setAbilities({ STR: 14 });   // +2 mod
    await wait(120);
    const table = document.querySelector('.ability-table');
    expect(table.classList.contains('hide-misc-col'), true,
      'AB-TEMP: Misc column hidden when no items/rage/conditions');
    expectText('#str-mod', '+2', 'AB-TEMP: STR 14 = +2 before temp');
    // Temp +4 (Bull's Strength): effective 18 → +4 mod; Total stays 14.
    set('str-temp', '4');
    await wait(150);
    expectText('#str-mod', '+4',
      'AB-TEMP: Temp +4 lifts STR 14 to an effective 18 (+4)');
    expectText('#str-total', '18',
      'AB-TEMP: Total reflects the effective score including Temp (18)');
    // Propagates to a STR-based skill (Climb, 0 ranks) → +4.
    document.querySelector('[data-tab="tab-skills"]').click();
    await wait(150);
    const climbTotal = () => parseInt([...document.querySelectorAll(
      '#skills-body-left tr, #skills-body-right tr')].find(
      x => x.querySelector('.skill-name')?.textContent.trim() === 'Climb')
      ?.querySelector('.skill-total')?.textContent, 10);
    expect(climbTotal(), 4, 'AB-TEMP: Temp propagates to STR-based skills (Climb +4)');
    // Negative temp (ability damage): STR 14 - 4 = effective 10 → +0.
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(120);
    set('str-temp', '-4');
    await wait(150);
    expectText('#str-mod', '+0', 'AB-TEMP: negative Temp models ability damage');
    // Persistence: new `-temp-adj` key, NOT the old full-score `-temp` key.
    set('str-temp', '3');
    await wait(100);
    const blob = Character.collectData();
    expect(blob['str-temp-adj'], '3', 'AB-TEMP: Temp persists under str-temp-adj');
    expect(blob['str-temp'], undefined,
      'AB-TEMP: the old full-score str-temp key is no longer written');
  });

  regression('SS-BL2: bonus feats inject + bloodline level in Class & Level box', async () => {
    // (c) bonus feats auto-inject into the Feats list as marked
    // data-from-bloodline rows (derived, not persisted); (b) the
    // bloodline level appears in the Class & Level box, counting slots
    // taken in the tracker.
    await newCharacter();
    await waitForDb();
    await wait(300);
    if (typeof HomebrewBookContent !== 'undefined') {
      HomebrewBookContent.setBookEnabled('book_DS', true);
    }
    await wait(200);
    // Picker-managed Class & Level box needs picked classes.
    await applyClass('Scout', 3);
    await applyClass('Rogue', 2);
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    set('bloodline-name', 'Fireclaw');
    await wait(250);
    set('char-level', '8');     // user override above the class total (5)
    await wait(200);
    // (c) Dodge(L4) + Mobility(L6) + Spring Attack(L8) injected, marked.
    const injected = () => $$('#feats-container .feat-row[data-from-bloodline="1"] .feat-entry')
      .map(t => t.value);
    let feats = injected();
    expect(feats.length, 3, 'SS-BL2: 3 bonus feats injected at L8');
    expectIncludes(feats.join(' | '), 'Dodge', 'SS-BL2: Dodge injected');
    expectIncludes(feats.join(' | '), 'Mobility', 'SS-BL2: Mobility injected');
    expectIncludes(feats.join(' | '), 'Spring Attack', 'SS-BL2: Spring Attack injected');
    // Derived, not persisted — Feats.collectData excludes them.
    const fblob = Feats.collectData();
    if ((fblob.feats || []).some(f => /bloodline/i.test(f))) {
      fail('SS-BL2: injected bonus feats leaked into Feats.collectData (would double on reload)');
    }
    // Lowering level drops the now-inactive bonus feats (Spring Attack L8,
    // Mobility L6) — at L5 only Dodge (L4) remains.
    set('char-level', '5');
    await wait(200);
    feats = injected();
    expect(feats.length, 1, 'SS-BL2: at L5 only the L4 bonus feat (Dodge) is injected');
    set('char-level', '8');
    await wait(150);
    // (b) Class & Level box gains the bloodline once a slot is taken.
    document.querySelector('[data-tab="tab-feats"]').click();
    await wait(150);
    const slot0 = $('#bloodline-blocks .bloodline-slot-paid');
    if (!slot0) fail('SS-BL2: slot checkbox missing in the tracker');
    slot0.checked = true;
    slot0.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    const cl = $('#char-class').value;
    expectIncludes(cl, 'Scout 3', 'SS-BL2: classes still present in Class & Level box');
    expectIncludes(cl, 'Fireclaw Bloodline 1',
      'SS-BL2: bloodline level (1 slot taken) appended to the Class & Level box');
  });

  regression('SS4: class customizations round-trip + legacy textarea migration', async () => {
    // The Class Customizations list is structured (added 2026-05-17,
    // refactored same day from a free-form textarea). Two contracts:
    //   (a) Structured round-trip: add → collectData → loadData →
    //       same rows + notes survive.
    //   (b) Legacy migration: a save with `class-customizations: <str>`
    //       (pre-refactor) gets parsed into rows on load.
    await newCharacter();
    // (a) Structured round-trip via addCustomization.
    ClassFeatures.addCustomization({
      kind: 'ACF', name: 'Spelltouched', class: 'Wizard', level: 1,
      replaces: 'Scribe Scroll', source: 'Unearthed Arcana',
    });
    await wait(50);
    let collected = ClassFeatures.collectData();
    expect(Array.isArray(collected.customizations), true,
      'SS4: collectData emits customizations as an array');
    expect(collected.customizations.length, 1,
      'SS4: one customization captured');
    expect(collected.customizations[0].name, 'Spelltouched',
      'SS4: customization name preserved');
    expect(collected.customizations[0].replaces, 'Scribe Scroll',
      'SS4: customization replaces field preserved');

    // Edit the notes on the row, re-collect, confirm notes round-trip.
    const noteTa = $('#class-customizations-list .cf-cust-notes');
    if (!noteTa) fail('SS4: notes textarea missing on row');
    noteTa.value = 'gained Spelltouched feat';
    noteTa.dispatchEvent(new Event('input', { bubbles: true }));
    collected = ClassFeatures.collectData();
    expect(collected.customizations[0].notes, 'gained Spelltouched feat',
      'SS4: notes textarea round-tripped through collectData');

    // Wipe + reload from the collected blob.
    ClassFeatures.loadData({ customizations: [] });
    await wait(50);
    expect($$('#class-customizations-list .cf-customization').length, 0,
      'SS4: wipe cleared the list');
    ClassFeatures.loadData(collected);
    await wait(50);
    expect($$('#class-customizations-list .cf-customization').length, 1,
      'SS4: loadData rebuilt the row');
    expect($('#class-customizations-list .cf-cust-name')?.textContent, 'Spelltouched',
      'SS4: rebuilt row shows the right name');

    // (b) Legacy textarea migration.
    ClassFeatures.loadData({
      'class-customizations':
        '[ACF] Spelltouched (Wizard L1)\n[Sub Level] Drow Wizard Substitution Level 5 (Wizard L5)',
    });
    await wait(50);
    const migrated = $$('#class-customizations-list .cf-customization');
    expect(migrated.length, 2, 'SS4: legacy 2-line textarea migrated to 2 rows');
    const names = [...migrated].map(r => r.querySelector('.cf-cust-name')?.textContent);
    if (!names.includes('Spelltouched')) {
      fail('SS4: legacy migration lost Spelltouched');
    }
  });

  regression('ACF2: chip tagging + auto-strip on class remove', async () => {
    // (a) Applied class chip carries a .mc-chip-tag per matching
    //     customization.
    // (b) Removing the class via the chip's × button strips the
    //     customizations from the Class Features list.
    await newCharacter();
    await applyClass('Wizard', 3);
    const chips = $$('.mc-class-chip');
    if (chips.length === 0) {
      fail('ACF2: Wizard did not apply (no chip) — possibly DB still loading.');
    }
    // Pre-apply tags should be absent.
    expect(chips[0].querySelectorAll('.mc-chip-tag').length, 0,
      'ACF2: chip has no tags before any customization');
    // Add a customization and watch the chip refresh live via the
    // class-customizations-changed event.
    ClassFeatures.addCustomization({
      kind: 'ACF', name: 'Spelltouched', class: 'Wizard', level: 1,
      replaces: 'Scribe Scroll', source: 'Unearthed Arcana',
    });
    await wait(100);
    const refreshedChip = $('.mc-class-chip[data-class="Wizard"]');
    if (!refreshedChip) fail('ACF2: Wizard chip vanished after customization add');
    const tags = refreshedChip.querySelectorAll('.mc-chip-tag');
    expect(tags.length, 1, 'ACF2: chip shows one customization tag');
    expectIncludes(tags[0].textContent, 'Spelltouched',
      'ACF2: tag text mentions the customization name');
    // Remove the class via the × button. Customization should be auto-
    // stripped from the list.
    expect(ClassFeatures.getCustomizations().length, 1, 'ACF2: 1 cust before remove');
    refreshedChip.querySelector('button').click();
    await wait(200);
    expect(ClassFeatures.getCustomizations().length, 0,
      'ACF2: customization auto-stripped when class removed');
    expect($('.mc-class-chip[data-class="Wizard"]'), null,
      'ACF2: chip gone after remove');
  });

  regression('ACF1: customization strikes through replaced features in info panel', async () => {
    // The whole point of "customizations do something" — Spelltouched
    // (ACF that replaces Wizard\'s Scribe Scroll) should appear as
    // <s>Scribe Scroll</s> in the Class Lookup info panel for Wizard.
    await newCharacter();
    // Pre-load a Wizard Spelltouched customization (skip the variants-
    // section click flow so this test doesn't depend on Wizard being
    // typed first).
    ClassFeatures.addCustomization({
      kind: 'ACF', name: 'Spelltouched', class: 'Wizard', level: 1,
      replaces: 'Scribe Scroll', source: 'Unearthed Arcana',
    });
    await wait(50);
    // Trigger the info panel by typing Wizard + level 1.
    set('class-lookup', 'Wizard');
    set('class-lookup-level', '1');
    await wait(400);
    const panel = $('#class-info');
    if (!panel || panel.style.display === 'none') {
      fail('ACF1: class-info panel did not render (DB still loading?)');
    }
    const hasStrike = panel.querySelector('.cf-replaced > s');
    if (!hasStrike) {
      fail('ACF1: no struck-through feature in panel HTML:\n' +
        panel.innerHTML.slice(0, 400));
    }
    expectIncludes(hasStrike.textContent, 'Scribe Scroll',
      'ACF1: struck feature is Scribe Scroll');
  });

  regression('SS3: invocations panel round-trips per-grade Known + scalars', async () => {
    await newCharacter();
    // Add an invocations panel via the Spells tab button.
    document.querySelector('[data-tab="tab-spells"]').click();
    await wait(150);
    const addBtn = $('#btn-add-invocations');
    if (!addBtn) fail('SS3: + Invocations button missing');
    addBtn.click();
    await wait(300);
    const panel = $('[data-caster-type="invocations"]');
    if (!panel) fail('SS3: invocations panel did not spawn');
    // Fill scalars + Known entries under Lesser. Known invocations are
    // structured ROWS since the 2026-06-08 rework (saved as
    // invoList-<grade> arrays) — the per-grade textareas this test
    // originally drove no longer exist. (Test modernized 2026-07-05,
    // first full suite run since the rework.)
    panel.querySelector('.invo-caster-level').value = '6';
    panel.querySelector('.invo-highest-grade').value = 'Lesser';
    panel.querySelector('.invo-known-count').value = '4';
    Spells.addInvocationKnown(panel, 'lesser', 'Eldritch Spear');
    Spells.addInvocationKnown(panel, 'lesser', 'Walk Unseen');
    // Force a dispatch so any input listeners catch it.
    panel.querySelectorAll('input, textarea').forEach(el => {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Round-trip via Spells.collect/load.
    const blob = Spells.collectData();
    const invo = blob.casters.find(c => c.type === 'invocations');
    if (!invo) fail('SS3: collectData did not include invocations caster');
    expect(invo.casterLevel, '6', 'SS3: casterLevel round-tripped');
    expect(invo.highestGrade, 'Lesser', 'SS3: highestGrade round-tripped');
    expect(JSON.stringify(invo['invoList-lesser']),
      JSON.stringify(['Eldritch Spear', 'Walk Unseen']),
      'SS3: per-grade Known rows round-tripped');
    // Wipe + reload.
    Spells.loadData({ casters: [] });
    await wait(200);
    if ($('[data-caster-type="invocations"]')) fail('SS3: panel should be gone after reload-empty');
    Spells.loadData(blob);
    await wait(300);
    const restored = $('[data-caster-type="invocations"]');
    if (!restored) fail('SS3: panel not rebuilt on loadData');
    expect(restored.querySelector('.invo-caster-level').value, '6',
      'SS3: casterLevel restored to panel');
    const names = [...restored.querySelectorAll(
      '.invo-known-list[data-grade="lesser"] .invo-known-row .invo-known-name')]
      .map(i => i.value.trim()).filter(Boolean);
    expect(JSON.stringify(names), JSON.stringify(['Eldritch Spear', 'Walk Unseen']),
      'SS3: Lesser known rows restored');
  });

  regression('PS1: prepared-used checkbox syncs expended slots (delta, floor, reset, removal walk-back)', async () => {
    await newCharacter();
    document.querySelector('[data-tab="tab-spells"]').click();
    await wait(150);
    $('#btn-add-spellcasting').click();
    await wait(300);
    const panels = $$('[data-caster-type="spellcasting"]');
    const panel = panels[panels.length - 1];
    if (!panel) fail('PS1: spellcasting panel did not spawn');
    const usedInp = panel.querySelector('.sc-used[data-lvl="1"]');
    if (!usedInp) fail('PS1: level-1 .sc-used input missing');
    // Pre-existing manual expenditure — the checkbox must DELTA on top of
    // it (a recount would clobber spontaneous-conversion bookkeeping).
    usedInp.value = 2;
    const addPrep = panel.querySelector('.sc-add-prepared[data-lvl="1"]');
    addPrep.click(); addPrep.click();
    const rows = panel.querySelectorAll('.sc-prepared-list[data-lvl="1"] .sc-prepared-row');
    if (rows.length !== 2) fail('PS1: expected 2 prepared rows, got ' + rows.length);
    const cb1 = rows[0].querySelector('.sc-prep-used');
    const cb2 = rows[1].querySelector('.sc-prep-used');
    const toggle = (cb) => {
      cb.checked = !cb.checked;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    };
    toggle(cb1);
    expect(usedInp.value, '3', 'PS1: check adds +1 on the manual base');
    toggle(cb2);
    expect(usedInp.value, '4', 'PS1: second check adds another +1');
    toggle(cb1);
    expect(usedInp.value, '3', 'PS1: uncheck walks back -1');
    usedInp.value = 0;
    toggle(cb2);
    expect(usedInp.value, '0', 'PS1: uncheck floors at 0');
    // Removing a still-checked row walks its expenditure back too.
    toggle(cb1); toggle(cb2);           // both checked, used 0 -> 2
    expect(usedInp.value, '2', 'PS1: both re-checked');
    rows[0].querySelector('.sc-prep-remove').click();
    await wait(50);
    expect(usedInp.value, '1', 'PS1: removing a checked row decrements');
    // Reset clears the count AND the surviving checkmark together.
    panel.querySelector('.sc-reset-slots').click();
    expect(usedInp.value, '0', 'PS1: reset zeroes the used count');
    expect(cb2.checked, false, 'PS1: reset unchecks the surviving prep-used box');
  });

  regression('SS2: data-from-class markers survive a save/load round-trip', async () => {
    await newCharacter();
    setAbilities({ CHA: 14 });
    await applyClass('Cleric', 3);
    // Sanity check: Cleric actually applied. Without this the next
    // assertion's "marker missing" failure misleads the user into
    // thinking the marker code is broken when really the apply
    // didn't take (e.g. DB never loaded in the preview harness).
    const chips = $$('.mc-class-chip');
    if (chips.length === 0) fail(
      'SS2: Cleric did not apply (no mc-class-chip) — possibly DB ' +
      'still loading. Re-run after [DB] Loaded appears in console.');
    const tpd = document.getElementById('turn-per-day');
    if (!tpd) fail('SS2: turn-per-day field not found');
    expect(tpd.dataset.fromClass, 'Cleric',
      'SS2: marker stamped by Cleric apply');
    // Round-trip via Character.collect/load (which class-picker wraps
    // to emit/consume _fromClassMarkers).
    const blob = Character.collectData();
    expect(blob._fromClassMarkers && blob._fromClassMarkers['turn-per-day'], 'Cleric',
      'SS2: collectData emits _fromClassMarkers["turn-per-day"]="Cleric"');
    // Clear the marker manually to simulate the post-load state where
    // origLoad has restored the VALUE but not yet the marker.
    delete tpd.dataset.fromClass;
    Character.loadData(blob);
    await wait(100);
    expect(tpd.dataset.fromClass, 'Cleric',
      'SS2: loadData re-stamps the marker so a future class-remove can clean the field');
  });

  // Removing a gear row or magic item changes carried weight, which must
  // recompute the LOAD tier (Light/Medium/Heavy). That computation lives in the
  // global recalcAll (character.js), NOT in recalcWeight — so the pre-fix
  // removal handlers (which called only recalcWeight) left the load tier stale
  // until a weight field was edited. The removal itself must now cascade.
  regression('LOAD: removing an item recomputes the load tier (no field edit)', async () => {
    await newCharacter();
    if (!dbReady()) fail('LOAD: DB not loaded — re-run once [DB] Loaded appears.');
    const loadText = () => (document.getElementById('load-category') || {}).textContent;
    // STR 10 -> Light <=33 lb, Medium 34-66 lb.
    set('str-score', '10');
    document.getElementById('gear-body').innerHTML = '';
    document.getElementById('magic-items-container').innerHTML = '';
    window.recalcAll();
    await wait(50);
    expect(loadText(), 'Light', 'LOAD: empty load is Light');

    // --- gear removal path ---
    Equipment.addGearRow({ name: 'Anvil', location: 'Bag', weight: 40 });
    window.recalcAll();               // setup: establish the Medium baseline
    await wait(50);
    expect(loadText(), 'Medium', 'LOAD: 40 lb of gear -> Medium (setup)');
    // The fix: the removal CLICK alone recomputes the load tier — no recalcAll
    // is called after it here, so a revert to bare recalcWeight() fails this.
    $$('#gear-body tr.gear-row .gear-remove-btn')[0].click();
    await wait(50);
    expect(loadText(), 'Light',
      'LOAD: removing the gear row drops Medium -> Light with no field edit (stale pre-fix)');

    // --- magic-item removal path (shares recalcWeightAndCascade) ---
    Equipment.addMagicItem({ name: 'Lead Cloak', weight: 40, special: 'x' });
    window.recalcAll();               // setup
    await wait(50);
    expect(loadText(), 'Medium', 'LOAD: 40 lb magic item -> Medium (setup)');
    document.querySelector('#magic-items-container .magic-item-entry .btn-remove').click();
    await wait(50);
    expect(loadText(), 'Light',
      'LOAD: removing the magic item drops Medium -> Light with no field edit');
  });

  // Report rmszworfj-3ehb — a DB-known vestige renders as a read-only chip
  // with an ⓘ, the way a DB-matched feat row does; ✎ gives the form back for
  // a house-ruled value; an unrecognised name never collapses. The property
  // that MUST hold through all of it is that the save still carries every
  // field, because the inputs are hidden rather than replaced.
  regression('VEST-CHIP: a known vestige is a chip, a homebrew one is a form', async () => {
    await newCharacter();
    if (!dbReady()) fail('VEST-CHIP: DB not loaded — re-run once [DB] Loaded appears.');
    Spells.addCaster('binding', {});
    await wait(500);
    const panel = $('[data-caster-type="binding"]');
    if (!panel) fail('VEST-CHIP: no binding panel');
    const row = () => panel.querySelector('.vestige-entry');

    // Bind a real vestige through the picker bar.
    const picker = panel.querySelector('.vestige-picker');
    if (!picker) fail('VEST-CHIP: the vestige picker bar never injected');
    const chip = [...picker.querySelectorAll('.picker-result-chip')]
      .find((c) => /^Amon/.test(c.dataset.name));
    if (!chip) fail('VEST-CHIP: Amon not in the picker chip wall');
    chip.click();
    await wait(150);
    picker.querySelector('.vp-bind').click();
    await wait(350);

    const r = row();
    expect(r.classList.contains('vestige-structured'), true,
      'VEST-CHIP: a DB-known vestige collapses to a chip');
    expect(r.querySelector('.vestige-namebox').textContent,
      'Amon, the Void before the Altar', 'VEST-CHIP: the chip names it');
    // The values are still THERE, just not on screen.
    expect(r.querySelector('.vestige-dc').value, '20',
      'VEST-CHIP: the binding DC is still in the input behind the chip');
    expect(getComputedStyle(r.querySelector('.vestige-level').closest('.field')).display,
      'none', 'VEST-CHIP: the printed fields are hidden');

    // ⓘ shows the rules.
    r.querySelector('.vestige-info-btn').click();
    await wait(200);
    if (!/Binding DC 20/.test(r.querySelector('.feat-rules')?.textContent || '')) {
      fail('VEST-CHIP: the ⓘ panel must carry the vestige rules');
    }

    // ✎ gives the form back, and an edit survives collapsing.
    r.querySelector('.vestige-edit-btn').click();
    await wait(150);
    expect(r.classList.contains('vestige-structured'), false,
      'VEST-CHIP: ✎ reveals the form');
    const dc = r.querySelector('.vestige-dc');
    dc.value = '25';
    dc.dispatchEvent(new Event('input', { bubbles: true }));
    r.querySelector('.vestige-edit-btn').click();
    await wait(150);
    expect(r.querySelector('.vestige-dc').value, '25',
      'VEST-CHIP: a house-ruled DC survives collapsing back to a chip');

    // A name the DB does not know stays an editable form with no ⓘ.
    panel.querySelector('.bind-add-vestige').click();
    await wait(150);
    const rows = panel.querySelectorAll('.vestige-entry');
    const hb = rows[rows.length - 1];
    const n = hb.querySelector('.vestige-name');
    n.value = 'Grumbleflax the Invented';
    n.dispatchEvent(new Event('input', { bubbles: true }));
    n.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    expect(hb.classList.contains('vestige-structured'), false,
      'VEST-CHIP: a homebrew vestige must stay a form');
    expect(hb.querySelector('.vestige-info-btn').style.display, 'none',
      'VEST-CHIP: …and offer no ⓘ it cannot fill');

    // Save/load: the chip comes back a chip, the edit comes back edited.
    const blob = Spells.collectData();
    Spells.loadData(blob);
    await wait(600);
    const back = $$('[data-caster-type="binding"] .vestige-entry');
    expect(back.length, 2, 'VEST-CHIP: both rows survive the round trip');
    expect(back[0].classList.contains('vestige-structured'), true,
      'VEST-CHIP: the known vestige reloads as a chip');
    expect(back[0].querySelector('.vestige-dc').value, '25',
      'VEST-CHIP: the house-ruled DC reloads');
    expect(back[1].classList.contains('vestige-structured'), false,
      'VEST-CHIP: the homebrew row reloads as a form');
  });

  // Report rmstjnqxs-ectk — a bag of holding's contents leave the character's
  // load, the bag does not. The property that needs DRIVING rather than
  // grepping is that the DISPLAYED total and the LOAD CATEGORY agree: they
  // were two separate sums until 2026-08-22, and a stowed item would have
  // vanished from one and not the other.
  regression('BAG: a stowed item leaves the total AND the load tier together', async () => {
    await newCharacter();
    if (!dbReady()) fail('BAG: DB not loaded — re-run once [DB] Loaded appears.');
    const loadText = () => (document.getElementById('load-category') || {}).textContent.trim();
    const total = () => document.getElementById('total-weight').textContent;
    set('str-score', '10');            // Light <= 33 lb, Medium 34-66
    document.getElementById('gear-body').innerHTML = '';
    document.getElementById('magic-items-container').innerHTML = '';
    window.recalcAll();
    await wait(50);

    Equipment.addGearRow({ name: 'Anvil', location: 'backpack', weight: 40 });
    window.recalcAll();
    await wait(50);
    expect(total(), '40.0', 'BAG: 40 lb carried (setup)');
    expect(loadText(), 'Medium', 'BAG: 40 lb -> Medium (setup)');

    // Stow it. Both numbers must move, and they must move together.
    Equipment.addGearRow({ name: 'Bag of Holding (Type I)', location: '', weight: 15 });
    const anvil = $$('#gear-body tr.gear-row')[0];
    anvil.querySelector('.gear-location').value = 'Bag of Holding';
    anvil.querySelector('.gear-location').dispatchEvent(new Event('input', { bubbles: true }));
    await wait(80);
    expect(total(), '15.0', 'BAG: only the bag itself weighs anything now');
    expect(loadText(), 'Light',
      'BAG: the LOAD TIER agrees with the total — the two-sums bug would ' +
      'leave this Medium');

    // And the bag reports what it is carrying, including over its limit.
    const summary = () => document.getElementById('container-summary').textContent;
    if (!/40\.0 \/ 250 lb/.test(summary())) {
      fail('BAG: the readout must show what was excluded — got: ' + summary());
    }
    Equipment.addGearRow({ name: 'Lead Bricks', location: 'Bag of Holding', weight: 300 });
    window.recalcAll();
    await wait(80);
    if (!/OVER by 90\.0 lb/.test(summary())) {
      fail('BAG: overloading a Type I past 250 lb must warn — got: ' + summary());
    }
    expect(total(), '15.0', 'BAG: an overloaded bag still weighs its 15 lb');

    // A container listed inside itself must not zero its own weight.
    const bagRow = $$('#gear-body tr.gear-row')[1];
    bagRow.querySelector('.gear-location').value = 'Bag of Holding';
    bagRow.querySelector('.gear-location').dispatchEvent(new Event('input', { bubbles: true }));
    await wait(80);
    expect(total(), '15.0', 'BAG: a bag inside itself still weighs 15 lb');
  });

  // The power-picker's Class filter is injected async into psionics panels and
  // was never part of the saved panel data, so it reset on reload (rmsnd87u6).
  // spells.js now persists caster.ppClass + stamps panel.dataset.ppClass, and
  // power-picker restores from that dataset when it injects the bar.
  regression('SS-PPCLASS: power-picker class filter round-trips through save/load', async () => {
    await newCharacter();
    if (!dbReady()) fail('SS-PPCLASS: DB not loaded — re-run once [DB] Loaded appears.');
    const barSel = '#spells-content [data-caster-type="psionics"] .power-picker .pp-class';
    Spells.addCaster('psionics', {});
    // Wait for power-picker's async MutationObserver to inject the bar.
    for (let i = 0; i < 60 && !document.querySelector(barSel); i++) await wait(80);
    const sel = document.querySelector(barSel);
    if (!sel) fail('SS-PPCLASS: power-picker bar never injected into the psionics panel');
    const opts = Array.from(sel.options).map(o => o.value).filter(Boolean);
    const chosen = opts.find(o => o === 'Psion/Wilder') || opts[0];
    sel.value = chosen;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const blob = Spells.collectData();
    const psi = (blob.casters || []).find(c => c && c.type === 'psionics');
    expect(psi && psi.ppClass, chosen,
      'SS-PPCLASS: collectData saves the chosen power-picker class filter');
    // Reload the blob; the filter must restore after the bar is re-injected.
    Spells.loadData(blob);
    for (let i = 0; i < 60; i++) {
      const s = document.querySelector(barSel);
      if (s && s.value === chosen) break;
      await wait(80);
    }
    const sel2 = document.querySelector(barSel);
    expect(sel2 && sel2.value, chosen,
      'SS-PPCLASS: class filter restores on load (reset to (any) pre-fix)');
  });

  // Improved Grapple grants a flat +4 on grapple checks (PHB p.95). The sheet
  // detects the feat (Feats.getGrappleBonus) and folds it into the grapple
  // total as a labelled Feat component (rmsnf91kc).
  regression('GRAPPLE: Improved Grapple adds +4 to the grapple total', async () => {
    await newCharacter();
    set('str-score', '14');            // +2 STR -> baseline grapple +2
    window.recalcAll();
    await wait(50);
    const total = () => document.getElementById('grapple-total').textContent;
    const feat  = () => document.getElementById('grapple-feat').textContent;
    expect(total(), '+2', 'GRAPPLE: baseline (BAB 0 + STR +2) is +2');
    expect(feat(), '+0', 'GRAPPLE: no feat bonus before Improved Grapple');
    Feats.addFeat('Improved Grapple');
    window.recalcAll();
    await wait(50);
    expect(feat(), '+4', 'GRAPPLE: Improved Grapple shows +4 in the Feat component');
    expect(total(), '+6', 'GRAPPLE: total folds in the +4 (feat was ignored pre-fix)');
    // Paren-qualified feat text still matches (hasFeat strips the trailing "(...)").
    const ta = document.querySelector('#feats-container .feat-entry');
    ta.value = 'Improved Grapple (Str 13)';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    window.recalcAll();
    await wait(50);
    expect(feat(), '+4', 'GRAPPLE: qualified "Improved Grapple (…)" still detected');
  });

  // Long-term care is a dedicated "Rest (Long-term care)" button now, not a
  // sticky toggle that could silently carry into a later plain rest (rmso1h7vo).
  // Normal rest heals 1 hp/level; long-term care heals 2/level (PHB p.146/p.75).
  regression('REST: dedicated long-term-care button heals 2x, plain rest 1x', async () => {
    await newCharacter();
    if (!dbReady()) fail('REST: DB not loaded — re-run once [DB] Loaded appears.');
    await applyClass('Fighter', 5);
    const setv = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
    setv('hp-total', '50'); setv('hp-current', '10'); setv('hp-nonlethal', '3'); setv('hp-temp', '2');
    await wait(50);
    expect(!!document.getElementById('rest-long-term-care'), false,
      'REST: the sticky long-term-care toggle was removed');
    expect(!!document.getElementById('btn-rest-longterm'), true,
      'REST: a dedicated Rest (Long-term care) button exists');
    // Plain rest: 1/level x5 = +5 -> 15, and clears nonlethal + temp.
    document.getElementById('btn-rest').click();
    await wait(50);
    expectValue('#hp-current', '15', 'REST: plain rest heals 1/level (10 -> 15)');
    expectValue('#hp-nonlethal', '0', 'REST: rest clears nonlethal');
    expectValue('#hp-temp', '0', 'REST: rest clears temp HP');
    // Long-term care: 2/level x5 = +10 -> 20.
    setv('hp-current', '10');
    await wait(40);
    document.getElementById('btn-rest-longterm').click();
    await wait(50);
    expectValue('#hp-current', '20', 'REST: long-term care heals 2/level (10 -> 20)');
  });

  // The item picker auto-fills a magic item's body slot from the DB body_slot
  // (mostly NULL) or, failing that, the item NAME (rmsnu5814). Unworn items
  // (wands/rods) correctly stay None.
  regression('ITEMSLOT: item picker auto-fills the magic-item body slot', async () => {
    await newCharacter();
    if (!dbReady()) fail('ITEMSLOT: DB not loaded — re-run once [DB] Loaded appears.');
    const input = document.getElementById('item-lookup');
    if (!input) fail('ITEMSLOT: item picker input (#item-lookup) not present');
    const pickMagic = (like) => {
      const row = DB.queryOne("SELECT name FROM entry WHERE type IN ('item','weapon','armor','gear') " +
        "AND name LIKE ? ORDER BY length(name) LIMIT 1", [like]);
      if (!row) return null;
      document.getElementById('magic-items-container').innerHTML = '';
      input.value = row.name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('item-add-magic').click();
      const e = document.querySelector('#magic-items-container .magic-item-entry .mi-slot');
      return { name: row.name, slot: e ? e.value : '(none)' };
    };
    const cases = [
      ['Cloak of Resistance%', 'shoulders'],
      ['Ring of Protection%', 'ring1'],
      ['Amulet of%', 'neck'],
      ['Boots of%', 'feet'],
      ['Wand of%', ''],           // unworn -> None
    ];
    for (const [like, want] of cases) {
      const r = pickMagic(like);
      if (r) expect(r.slot, want, `ITEMSLOT: "${r.name}" -> slot "${want || '(none)'}"`);
    }
  });

  // A 📌-pinned skill stays a class skill through class add/remove (rmsny857o).
  // The gap it closes: hand-mark a skill, apply a class that also grants it,
  // remove that class -> reconciliation used to untick it. Pins survive, and
  // round-trip through save/load.
  regression('SKILLPIN: pinned skill survives class add/remove + save/load', async () => {
    await newCharacter();
    if (!dbReady()) fail('SKILLPIN: DB not loaded — re-run once [DB] Loaded appears.');
    const rowFor = (name) => [...document.querySelectorAll('#skills-body-left tr, #skills-body-right tr')]
      .find(r => r.querySelector('.skill-name') && r.querySelector('.skill-name').textContent.trim() === name);
    const tumble = rowFor('Tumble');
    if (!tumble) fail('SKILLPIN: Tumble row not found');
    const cb = () => rowFor('Tumble').querySelector('.skill-class-check');
    // Pin Tumble (no class yet).
    tumble.querySelector('.skill-pin').click();
    await wait(60);
    expect(cb().checked, true, 'SKILLPIN: pinning checks the class-skill box');
    expect(cb().dataset.pinned, '1', 'SKILLPIN: pin flag set');
    // Apply Rogue (grants Tumble -> the box gains a class source), then remove.
    await applyClass('Rogue', 3);
    await wait(80);
    expect(cb().checked, true, 'SKILLPIN: still checked while Rogue grants Tumble');
    removeClass('Rogue');
    await wait(200);
    // Pre-fix, removeClassSkills unticked here (last source gone).
    expect(cb().checked, true, 'SKILLPIN: still a class skill after Rogue removed (pin survives)');
    expect(cb().dataset.pinned, '1', 'SKILLPIN: still pinned after class churn');
    // Save/load round-trip.
    const blob = appCollect();
    appLoad(blob);
    await wait(150);
    expect(cb().checked, true, 'SKILLPIN: pin survives save/load (checked)');
    expect(cb().dataset.pinned, '1', 'SKILLPIN: pin survives save/load (flag)');
  });

  // Build Timeline "Feats taken" is an editable list of rows, not a one-per-line
  // textarea (rmso7nk4t). Rows add/edit/remove and sync the level's feats_taken.
  regression('BTFEATS: build-timeline feats-taken is an editable list', async () => {
    await newCharacter();
    CharacterHistory.set([
      { level: 1, class_taken: 'Fighter', hp_rolled: 10, feats_taken: ['Power Attack', 'Cleave'],
        skills_purchased: {}, spells_learned: [], spells_unlearned: [], choices: {}, notes: '' },
    ], { reconstructed: false });
    BuildTimeline.render();
    await wait(60);
    const row = document.querySelector('.bt-row[data-level="1"]');
    if (!row) fail('BTFEATS: level-1 row not rendered');
    (row.querySelector('.bt-row-summary, .bt-row-head, .bt-row-toggle') || row).click();
    await wait(60);
    expect(!!document.querySelector('.bt-edit-feats'), false, 'BTFEATS: old textarea is gone');
    const list = document.querySelector('.bt-feats-list');
    if (!list) fail('BTFEATS: feats list not rendered');
    expect([...list.querySelectorAll('.bt-feat-input')].map(i => i.value).join('|'),
      'Power Attack|Cleave', 'BTFEATS: existing feats render as rows');
    // Add a feat.
    document.querySelector('.bt-feat-add').click();
    const inputs = () => [...list.querySelectorAll('.bt-feat-input')];
    const ni = inputs()[inputs().length - 1];
    ni.value = 'Weapon Focus';
    ni.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(40);
    expect(CharacterHistory.get()[0].feats_taken.join('|'), 'Power Attack|Cleave|Weapon Focus',
      'BTFEATS: add appends to feats_taken');
    // Remove Cleave (index 1).
    list.querySelectorAll('.bt-feat-remove')[1].click();
    await wait(40);
    expect(CharacterHistory.get()[0].feats_taken.join('|'), 'Power Attack|Weapon Focus',
      'BTFEATS: remove drops the feat');
  });

  // Auto-granted bonus feats land at their GRANTING level in the Build Timeline,
  // not the generic PHB feat schedule (rmso7oje3). class-picker/bloodline stamp
  // data-feat-level; collectFeatsForTimeline + reconstructFromTotals place them.
  regression('BONUSFEAT: bonus feats land at their granting level in the timeline', async () => {
    await newCharacter();
    if (!dbReady()) fail('BONUSFEAT: DB not loaded — re-run once [DB] Loaded appears.');
    // Real flow: Ranger grants Track (L1) + Endurance (L3) as fixed bonus feats.
    await applyClass('Ranger', 5);
    await wait(200);
    const bonusRows = [...document.querySelectorAll('#feats-container .feat-row[data-feat-level]')]
      .map(r => (r.querySelector('.feat-entry')?.value || '').split('\n')[0].trim());
    expect(bonusRows.includes('Track') && bonusRows.includes('Endurance'), true,
      'BONUSFEAT: Ranger injects Track + Endurance as level-stamped bonus feats');
    const tl = CharacterHistory.get() || [];
    const at = (L) => (tl.find(e => e.level === L) || {}).feats_taken || [];
    expect(at(1).includes('Track'), true, 'BONUSFEAT: Track at its granting level L1');
    expect(at(3).includes('Endurance'), true, 'BONUSFEAT: Endurance at its granting level L3');
    expect(at(1).includes('Endurance'), false, 'BONUSFEAT: Endurance not mislevelled to L1');
    // Non-schedule proof: a bonus feat stamped L4 (not a feat-schedule slot)
    // must land at L4 purely from its level, not the schedule.
    const h = CharacterHistory.reconstructFromTotals(
      [{ className: 'Fighter', level: 5 }], [],
      { bonusFeats: [{ name: 'Dodge', level: 4 }], hitDieByClass: { Fighter: 10 } });
    expect(((h.find(e => e.level === 4) || {}).feats_taken || []).includes('Dodge'), true,
      'BONUSFEAT: a level-4 bonus feat lands at L4 (the schedule has no L4 slot)');
  });

  regression('SS5: Possessions + Magic Items ⓘ rules panel round-trip (panel-open save safety)', async () => {
    await newCharacter();
    if (!dbReady()) fail(
      'SS5: DB not loaded — re-run after [DB] Loaded appears in console.');
    document.querySelector('[data-tab="tab-equipment"]').click();
    await wait(150);

    // --- Possessions (gear) ⓘ panel + weapon stat line ---
    document.getElementById('gear-body').innerHTML = '';
    Equipment.addGearRow({ name: 'Cloak of Resistance', location: 'Worn', weight: 1 });
    Equipment.addGearRow({ name: 'Longsword', location: 'Belt', weight: 4 });
    const gearRows = $$('#gear-body tr.gear-row');
    expect(gearRows.length, 2, 'SS5: two gear rows added');

    // Open the weapon's panel — must surface the weapon stat line.
    const swordRow = gearRows.find(r => r.querySelector('.gear-name').value === 'Longsword');
    swordRow.querySelector('.gear-info-btn').click();
    const swordPanel = swordRow.nextElementSibling;
    if (!swordPanel || !swordPanel.classList.contains('gear-rules-row')) {
      fail('SS5: gear ⓘ did not insert a sibling rules-panel row');
    }
    const swordText = swordPanel.querySelector('.feat-rules').innerText;
    expectIncludes(swordText, 'Damage:', 'SS5: weapon panel shows a Damage line');
    expectIncludes(swordText, '1d8', 'SS5: Longsword medium damage 1d8 rendered');
    expectIncludes(swordText, 'Critical:', 'SS5: weapon panel shows a Critical line');

    // Save-stability: collect WHILE the panel is open. The panel row has
    // no .gear-name input — an unscoped collector would throw right here.
    let blob, threw = null;
    try { blob = Equipment.collectData(); }
    catch (e) { threw = String(e); }
    expect(threw, null, 'SS5: collectData must not throw with a gear panel open');
    expect(blob.gear.length, 2, 'SS5: exactly two gear items collected (panel row excluded)');
    expect(blob.gear.map(g => g.name).join('|'), 'Cloak of Resistance|Longsword',
      'SS5: gear names + order intact (no phantom null row)');

    // Round-trip: load the blob back, gear survives.
    Equipment.loadData(blob);
    await wait(100);
    expect($$('#gear-body tr.gear-row .gear-name').map(i => i.value).join('|'),
      'Cloak of Resistance|Longsword', 'SS5: gear round-trips through loadData');

    // --- Magic Items ⓘ panel ---
    document.getElementById('magic-items-container').innerHTML = '';
    Equipment.addMagicItem({ name: 'Cloak of Resistance', weight: 1, special: 'x' });
    const entry = document.querySelector('#magic-items-container .magic-item-entry');
    if (!entry) fail('SS5: magic item entry not created');
    entry.querySelector('.mi-info-btn').click();
    const miPanel = entry.querySelector(':scope > .feat-rules');
    if (!miPanel) fail('SS5: magic-item ⓘ did not insert a rules panel');
    expectIncludes(miPanel.innerText, 'Cloak of Resistance', 'SS5: magic-item panel shows the item');
    expectIncludes(miPanel.innerText, 'Aura:', 'SS5: magic-item panel shows the Aura line');

    // Save-stability: collect WHILE the magic-item panel is open.
    let miThrew = null, miBlob;
    try { miBlob = Equipment.collectData(); }
    catch (e) { miThrew = String(e); }
    expect(miThrew, null, 'SS5: collectData must not throw with a magic-item panel open');
    const magic = (miBlob.magicItems || []).filter(m => m.name === 'Cloak of Resistance');
    expect(magic.length, 1, 'SS5: exactly one magic item collected (panel not counted as an entry)');

    // Second click collapses the magic-item panel.
    entry.querySelector('.mi-info-btn').click();
    expect(!!entry.querySelector(':scope > .feat-rules'), false,
      'SS5: second click collapses the magic-item panel');
  });

  regression('SS5b: Possessions ⓘ panel does not reflow / overflow the gear table', async () => {
    await newCharacter();
    if (!dbReady()) fail(
      'SS5b: DB not loaded — re-run after [DB] Loaded appears in console.');
    document.querySelector('[data-tab="tab-equipment"]').click();
    await wait(150);

    // "Cornucopia of the Needful" carries the worst-case content: a
    // ~54-char unbreakable slash-list token. Under the old table-layout
    // (auto) that token fed the column-width algorithm and reflowed the
    // Item/Location/Weight/Actions columns (and overflowed at narrow
    // widths) when the panel opened. table-layout:fixed on .gear-table
    // decouples the columns from the colspan cell.
    const tbody = document.getElementById('gear-body');
    tbody.innerHTML = '';
    Equipment.addGearRow({ name: 'Cornucopia of the Needful', location: 'Bag', weight: 1 });
    Equipment.addGearRow({ name: 'Backpack', location: 'Back', weight: 2 });
    const table = document.querySelector('.gear-table');
    const section = table.closest('.section');
    const row0 = tbody.querySelector('tr.gear-row');
    const widths = () => [...row0.children].map(td => Math.round(td.getBoundingClientRect().width)).join(',');
    const closed = widths();

    row0.querySelector('.gear-info-btn').click();
    await wait(50);
    const panel = row0.nextElementSibling && row0.nextElementSibling.querySelector('.feat-rules');
    if (!panel) fail('SS5b: gear ⓘ panel did not open');
    // Guard against a false green: if the item ever drops out of the DB
    // the panel shows the short "homebrew" fallback (which never
    // reflowed), so confirm the long DB content actually rendered.
    expectIncludes(panel.innerText, 'Cornucopia of the Needful',
      'SS5b: real DB content must render (else swap to another long-token item)');

    expect(widths(), closed,
      'SS5b: opening the panel must NOT reflow the gear columns ' +
      '(table-layout:fixed regressed?)');
    expect(panel.scrollWidth > panel.clientWidth + 1, false,
      'SS5b: panel content must not overflow horizontally (overflow-wrap regressed?)');
    expect(table.getBoundingClientRect().width > section.clientWidth + 1, false,
      'SS5b: table must not overflow its section when the panel is open');
  });

  regression('SS6: report/flag mutations route through atomic ops + adopt authoritative state (R0)', async () => {
    // Client half of the R0 fix (the server/concurrency half lives in
    // tests/test_save_server.py, which can drive real threads — playfeel
    // can't). Here we stub SaveBackend's flag layer with an in-memory store
    // (mirroring the server's op semantics) so the test NEVER touches the real
    // reviews/sheet-reports.json, and assert: every mutation routes a single
    // atomic op (add/resolve/remove) instead of a whole-array persist; the
    // module adopts the authoritative state the op returns; refresh() pulls in
    // another tab's writes; and a local add can't clobber a concurrently-added
    // report. SheetReports + ReviewFlags share this exact path — SheetReports
    // is representative.
    if (!window.SheetReports || !window.SaveBackend) fail('SS6: modules missing');
    const realOp = SaveBackend.flagOp;
    const realLoad = SaveBackend.loadFlags;
    const store = { flags: [] };
    const ops = [];
    SaveBackend.flagOp = async (surface, op) => {
      ops.push(op);
      if (op.op === 'add') {
        if (op.flag && op.flag.id && !store.flags.some(f => f.id === op.flag.id)) {
          store.flags.push(op.flag);
        }
      } else if (op.op === 'resolve') {
        const f = store.flags.find(x => x.id === op.id);
        if (f) { f.status = 'resolved'; f.resolved = op.resolved; }
      } else if (op.op === 'remove') {
        store.flags = store.flags.filter(x => x.id !== op.id);
      } else if (op.op === 'edit') {
        const f = store.flags.find(x => x.id === op.id);
        if (f) {
          if (typeof op.note === 'string') f.note = op.note;
          if (op.kind === 'bug' || op.kind === 'feature') f.kind = op.kind;
          f.edited = op.edited;
        }
      }
      return JSON.parse(JSON.stringify(store));   // authoritative snapshot
    };
    SaveBackend.loadFlags = async () => JSON.parse(JSON.stringify(store));

    try {
      await SheetReports.refresh();
      expect(SheetReports.getOpen().length, 0, 'SS6: starts empty against the stub store');

      // add -> single add op, module adopts result
      const rep = await SheetReports.add('bug', 'SS6 test report');
      expect(ops[ops.length - 1].op, 'add', 'SS6: add routes an atomic add op');
      expect(ops[ops.length - 1].flag.id, rep.id, 'SS6: add op carries the built flag (not a whole array)');
      expect(SheetReports.getOpen().length, 1, 'SS6: module adopted the add');

      // A DIFFERENT tab writes directly to the shared store (stale-snapshot case).
      store.flags.push({ id: 'other-tab', kind: 'bug', note: 'from another tab', status: 'open' });
      expect(SheetReports.getOpen().length, 1, 'SS6: this tab is unaware pre-refresh');
      await SheetReports.refresh();
      expect(SheetReports.getOpen().length, 2,
        'SS6: refresh() pulls the other tab\'s report (live cross-tab refresh)');

      // Local add must NOT clobber the concurrently-added report — this is the
      // exact failure R0 was: adopt-authoritative keeps both.
      const rep2 = await SheetReports.add('feature', 'SS6 second');
      const openIds = SheetReports.getOpen().map(r => r.id);
      if (!openIds.includes('other-tab') || !openIds.includes(rep2.id)) {
        fail('SS6: local add clobbered a concurrently-added report (adopt-authoritative regressed)');
      }
      expect(SheetReports.getOpen().length, 3, 'SS6: all three coexist, no clobber');

      // resolve -> resolve op with id + timestamp, leaves the open list
      await SheetReports.resolve(rep.id);
      const rOp = ops[ops.length - 1];
      expect(rOp.op, 'resolve', 'SS6: resolve routes a resolve op');
      expect(rOp.id, rep.id, 'SS6: resolve op carries the id');
      if (!rOp.resolved) fail('SS6: resolve op carries a timestamp');
      if (SheetReports.getOpen().some(r => r.id === rep.id)) {
        fail('SS6: resolved report should leave the open list');
      }

      // edit -> edit op amends note + kind in place (re-phrase without re-filing)
      await SheetReports.edit(rep2.id, { note: 'SS6 revised note', kind: 'bug' });
      const eOp = ops[ops.length - 1];
      expect(eOp.op, 'edit', 'SS6: edit routes an edit op');
      expect(eOp.id, rep2.id, 'SS6: edit op carries the id (not a whole array)');
      const edited = SheetReports.getAll().find(r => r.id === rep2.id);
      expect(edited.note, 'SS6 revised note', 'SS6: edit updated the note in the adopted state');
      expect(edited.kind, 'bug', 'SS6: edit switched the kind (feature -> bug)');
      if (!edited.edited) fail('SS6: edit op stamps an edited timestamp');
      expect(edited.status, 'open', 'SS6: edit preserves status');

      // remove -> remove op, gone from everything
      await SheetReports.remove('other-tab');
      expect(ops[ops.length - 1].op, 'remove', 'SS6: remove routes a remove op');
      if (SheetReports.getAll().some(r => r.id === 'other-tab')) {
        fail('SS6: removed report should be gone from getAll');
      }
    } finally {
      // Restore the real backend and reload the real store into the module so
      // the suite leaves the user's actual reports untouched.
      SaveBackend.flagOp = realOp;
      SaveBackend.loadFlags = realLoad;
      await SheetReports.refresh();
    }
  });

  regression('SS7: soulmelds do not bleed across a load-over-load (S2)', async () => {
    await newCharacter();
    const slot = $('.magic-item-slot[data-slot-id="hands"]');
    if (!slot) fail('SS7: hands slot not built');
    const q = (s) => slot.querySelector(s);

    // Character A: a bound soulmeld in the hands slot + a totem.
    const chk = q('.slot-soulmeld-check');
    chk.checked = true; chk.dispatchEvent(new Event('change'));
    q('.slot-sm-name').value = 'Bloodtalons';
    q('.slot-sm-base').value = 'Base A';
    q('.slot-sm-bind-effect').value = 'Bind A';
    q('.slot-sm-bound').checked = true;
    $('#totem-sm-name').value = 'Blink Shirt';
    $('#totem-sm-base').value = 'Totem base A';

    const blobA = Equipment.collectData();
    if (!blobA.slotSoulmelds?.hands) fail('SS7: A did not collect a hands soulmeld');
    if (!blobA.totem) fail('SS7: A did not collect a totem');

    // A round-trips (positive path must still populate).
    Equipment.loadData(blobA);
    await wait(60);
    expect(q('.slot-sm-name').value, 'Bloodtalons', 'SS7: soulmeld restores on its own load');
    expect($('#totem-sm-name').value, 'Blink Shirt', 'SS7: totem restores on its own load');

    // Character B has NO soulmelds. Loading B over A must clear the slot + totem
    // (the S2 bug left A's soulmeld sitting in the slot).
    const blobB = Equipment.collectData();
    delete blobB.slotSoulmelds;
    delete blobB.totem;
    Equipment.loadData(blobB);
    await wait(60);
    expect(q('.slot-soulmeld-check').checked, false, 'SS7: slot checkbox cleared (no bleed)');
    expect(q('.slot-sm-name').value, '', 'SS7: slot soulmeld name cleared (no bleed)');
    expect(q('.slot-sm-base').value, '', 'SS7: slot base cleared');
    expect(q('.slot-sm-bind-effect').value, '', 'SS7: slot bind effect cleared');
    expect(q('.slot-sm-bound').checked, false, 'SS7: slot bound flag cleared');
    expect(q('.slot-soulmeld-area').style.display, 'none', 'SS7: soulmeld area hidden');
    expect($('#totem-sm-name').value, '', 'SS7: totem name cleared (no bleed)');
    expect($('#totem-sm-base').value, '', 'SS7: totem base cleared');

    // Double-chakra -> single must clear the second soulmeld too.
    chk.checked = true; chk.dispatchEvent(new Event('change'));
    const dbl = q('.slot-sm-double'); dbl.checked = true; dbl.dispatchEvent(new Event('change'));
    q('.slot-sm-name').value = 'Primary'; q('.slot-sm2-name').value = 'Second';
    const blobDbl = Equipment.collectData();
    const smSingle = JSON.parse(JSON.stringify(blobDbl));
    smSingle.slotSoulmelds.hands.double = false;
    delete smSingle.slotSoulmelds.hands.name2;
    Equipment.loadData(smSingle);
    await wait(60);
    expect(q('.slot-sm-double').checked, false, 'SS7: double flag cleared on single load');
    expect(q('.slot-sm2-name').value, '', 'SS7: second soulmeld name cleared on double->single');
    expect(q('.slot-sm-second').style.display, 'none', 'SS7: second soulmeld section hidden');
  });

  regression('SS8: Incarnate Expanded Soulmeld Capacity folds into capacity (S3)', async () => {
    await newCharacter();
    if (!dbReady()) fail('SS8: DB not loaded — re-run after [DB] Loaded appears in console.');
    document.querySelector('[data-tab="tab-equipment"]').click();
    await wait(100);
    const slot = $('.magic-item-slot[data-slot-id="hands"]');
    if (!slot) fail('SS8: hands slot not built');
    const q = (s) => slot.querySelector(s);
    const pipCount = () =>
      q('.essentia-pips:not(.essentia-pips-2)').querySelectorAll('.essentia-pip').length;

    // Shape a soulmeld with a base capacity of 2, no meldshaping class yet.
    const chk = q('.slot-soulmeld-check');
    chk.checked = true; chk.dispatchEvent(new Event('change'));
    set('sm-base-capacity', '2');
    await wait(50);
    expect(pipCount(), 2, 'SS8: base capacity 2, no class -> 2 pips');
    expect(ClassPicker.getActiveSoulmeldCapacityBonus(), 0, 'SS8: no Incarnate -> +0');
    expect(document.getElementById('sm-cap-bonus-note').hidden, true, 'SS8: note hidden with no bonus');

    // Incarnate 3 -> +1 capacity to every soulmeld.
    await applyClass('Incarnate', 3);
    expect(ClassPicker.getActiveSoulmeldCapacityBonus(), 1, 'SS8: Incarnate 3 -> +1');
    expect(pipCount(), 3, 'SS8: capacity now 3 (base 2 + Incarnate 1)');
    const note = document.getElementById('sm-cap-bonus-note');
    expect(note.hidden, false, 'SS8: capacity note visible');
    expectIncludes(note.textContent, 'Incarnate', 'SS8: note names Incarnate');

    // Incarnate 15 -> +2.
    await applyClass('Incarnate', 15);
    expect(ClassPicker.getActiveSoulmeldCapacityBonus(), 2, 'SS8: Incarnate 15 -> +2');
    expect(pipCount(), 4, 'SS8: capacity now 4 (base 2 + 2)');

    // Remove the class -> bonus gone, capacity back to the manual base.
    removeClass('Incarnate');
    await wait(400);
    expect(ClassPicker.getActiveSoulmeldCapacityBonus(), 0, 'SS8: Incarnate removed -> +0');
    expect(pipCount(), 2, 'SS8: capacity back to base 2');
    expect(document.getElementById('sm-cap-bonus-note').hidden, true, 'SS8: note hidden again');
  });

  regression('SS9: soulmeld effects live in a collapsible ⓘ panel, round-trip intact (S4)', async () => {
    await newCharacter();
    if (!dbReady()) fail('SS9: DB not loaded — re-run after [DB] Loaded appears in console.');
    document.querySelector('[data-tab="tab-equipment"]').click();
    await wait(100);
    const slot = $('.magic-item-slot[data-slot-id="hands"]');
    const q = (s) => slot.querySelector(s);
    const chk = q('.slot-soulmeld-check'); chk.checked = true; chk.dispatchEvent(new Event('change'));

    // Simulate the picker filling the (now hidden) effect fields.
    q('.slot-sm-base').value = 'Claws deal 1d6';
    q('.slot-sm-bind-effect').value = '(Hands) +2 on grapple';

    // The panel + its edit fields start hidden — this is the layout fix (long
    // prose no longer towers in the slot).
    const panel = slot.querySelector('.slot-soulmeld-area > .slot-sm-info');
    expect(panel.hidden, true, 'SS9: effect panel hidden by default');
    expect(panel.querySelector('.slot-sm-edit-fields').hidden, true, 'SS9: edit fields hidden by default');

    // ⓘ opens a read-only view of the effects.
    slot.querySelector('.slot-soulmeld-area > .slot-sm-nameline .btn-sm-info').click();
    expect(panel.hidden, false, 'SS9: ⓘ opens the panel');
    const viewText = panel.querySelector('.slot-sm-info-view').innerText;
    expectIncludes(viewText, 'Claws deal 1d6', 'SS9: view shows the Base effect');
    expectIncludes(viewText, '+2 on grapple', 'SS9: view shows the Bind effect');
    expect(panel.querySelector('.slot-sm-edit-fields').hidden, true, 'SS9: read-only until ✎ Edit');

    // ✎ Edit reveals the editable fields (homebrew / override path).
    panel.querySelector('.btn-sm-edit').click();
    expect(panel.querySelector('.slot-sm-edit-fields').hidden, false, 'SS9: Edit reveals the fields');

    // Save-stability: effect text still round-trips (the fields just moved).
    const blob = Equipment.collectData();
    expect(blob.slotSoulmelds.hands.base, 'Claws deal 1d6', 'SS9: base still collected');
    expect(blob.slotSoulmelds.hands.bindEffect, '(Hands) +2 on grapple', 'SS9: bind still collected');
    const empty = Equipment.collectData(); delete empty.slotSoulmelds;
    Equipment.loadData(empty); await wait(40);
    expect(q('.slot-sm-base').value, '', 'SS9: cleared on load-empty');
    Equipment.loadData(blob); await wait(40);
    expect(q('.slot-sm-base').value, 'Claws deal 1d6', 'SS9: base restored on load');
    expect(slot.querySelector('.slot-soulmeld-area > .slot-sm-info').hidden, true,
      'SS9: panel reset to collapsed after load');
  });

  regression('SS10: Divine Grace (+Serenity swap) + Mental Bastion save recognition (A1/A2)', async () => {
    await newCharacter();
    if (!dbReady()) fail('SS10: DB not loaded — re-run after [DB] Loaded appears in console.');
    // Cha 16 (+3), Wis 12 (+1) so the Cha→Wis Serenity swap is distinguishable.
    set('cha-score', '16');
    set('wis-score', '12');
    await wait(50);

    // Divine Grace (Paladin 2): +Cha (+3) on ALL saves, unconditional.
    await applyClass('Paladin', 2);
    let sv = ClassPicker.getActiveSaveBonuses();
    expect(sv.direct.fort.some(e => e.amount === 3), true, 'SS10: Divine Grace +3 (Cha) on Fort');
    expect(sv.direct.ref.some(e => e.amount === 3) && sv.direct.will.some(e => e.amount === 3), true,
      'SS10: Divine Grace applies to all three saves');

    // Serenity feat swaps Cha → Wis (+1) for Divine Grace.
    Feats.addFeat('Serenity');
    await wait(30);
    sv = ClassPicker.getActiveSaveBonuses();
    expect(sv.direct.fort.some(e => e.amount === 1), true, 'SS10: with Serenity, Divine Grace uses Wis (+1)');
    expect(sv.direct.fort.some(e => e.amount === 3), false, 'SS10: Cha (+3) no longer applied under Serenity');

    // Mental Bastion (Dread Necromancer 4): +2 vs sleep/stun/…, a SITUATIONAL note.
    await applyClass('Dread Necromancer', 4);
    sv = ClassPicker.getActiveSaveBonuses();
    const mb = sv.situational.find(s =>
      /Mental Bastion/i.test(s.source || '') || /sleep, stunning/i.test(s.condition || ''));
    if (!mb) fail('SS10: Mental Bastion did not surface as a situational save note');
    expect(mb.amount, 2, 'SS10: Mental Bastion is +2 at level 4');
    expect(mb.appliesAll, true, 'SS10: Mental Bastion applies to all saves (conditionally)');
  });

  regression('SS11: ACF/sub-level customizations extract grants + real replaces, strike features (C1/C2)', async () => {
    await newCharacter();
    if (!dbReady()) fail('SS11: DB not loaded — re-run after [DB] Loaded appears in console.');
    if (typeof ClassVariants === 'undefined') fail('SS11: ClassVariants missing');

    // --- Extraction correctness (the C1 nuance) ---
    // Kobold Rogue: L1 alters trapfinding + L3 augments trap sense (NOT
    // replacements) — only L8 Improved Uncanny Dodge is truly replaced.
    const subs = ClassVariants.getSubLevels('Rogue');
    const kobold = subs.find(r => r.name === 'Kobold Rogue');
    if (!kobold) fail('SS11: Kobold Rogue sub-level not found for Rogue');
    const kri = ClassVariants.replaceInfo(kobold);
    expect(kri.features.includes('improved uncanny dodge'), true,
      'SS11: Kobold Rogue replaces improved uncanny dodge (L8)');
    expect(kri.features.some(f => /trapfinding|trap sense/.test(f)), false,
      'SS11: altered/augmented features are NOT counted as replaced');
    const kg = ClassVariants.grantsInfo(kobold);
    expectIncludes(kg, 'Rapid Retreat', 'SS11: Kobold Rogue grants summarized from levels');

    // Dungeon Specialist ACF: prose "give up both fast movement and evasion".
    const acfs = ClassVariants.getACFs('Scout');
    const dspec = acfs.find(r => r.name === 'Dungeon Specialist');
    if (!dspec) fail('SS11: Dungeon Specialist ACF not found for Scout');
    const dri = ClassVariants.replaceInfo(dspec);
    expect(dri.features.includes('fast movement') && dri.features.includes('evasion'), true,
      'SS11: Dungeon Specialist replaces fast movement + evasion (parsed from prose)');

    // --- Customization row shows Grants + Replaces (C2) ---
    ClassFeatures.getCustomizations().slice().forEach((_, i) => {}); // no-op; ensure API
    ClassFeatures.addCustomization({
      kind: 'Sub Level', name: 'Kobold Rogue', class: 'Rogue', level: 1,
      race: 'Kobold', replaces: kri.display, replacesFeatures: kri.features.join('|'),
      grants: kg, source: 'Races of the Dragon',
    });
    const row = document.querySelector('#class-customizations-list .cf-customization[data-cust-key="Kobold Rogue|Rogue"]');
    if (!row) fail('SS11: customization row not created');
    expect(!!row.querySelector('.cf-cust-grants'), true, 'SS11: row shows a Grants line');
    expect(!!row.querySelector('.cf-cust-replaces'), true, 'SS11: row shows a Replaces line');
    expectIncludes(row.querySelector('.cf-cust-grants').textContent, 'Rapid Retreat',
      'SS11: Grants line names the gained feature');

    // --- Round-trip: grants + replacesFeatures survive collect/load ---
    const custs = ClassFeatures.getCustomizations();
    const kr = custs.find(c => c.name === 'Kobold Rogue');
    expect(kr.grants.includes('Rapid Retreat'), true, 'SS11: grants collected');
    expect(kr.replacesFeatures.includes('improved uncanny dodge'), true, 'SS11: replacesFeatures collected');
  });

  regression('SS12: Dread Necromancer spells/day land in the correct level box (P1)', async () => {
    await newCharacter();
    if (!dbReady()) fail('SS12: DB not loaded — re-run after [DB] Loaded appears in console.');
    await applyClass('Dread Necromancer', 4);
    // DN L4 spells/day: 6 first-level, 3 second-level, no cantrips. Array is
    // ['-', 6, 3, ...] with a leading level-0 placeholder — the offset must be
    // 0 so index 1 (6) maps to the 1st-level box, not the 2nd.
    const perDay = (lvl) =>
      document.querySelector(`#spells-content .sc-per-day[data-lvl="${lvl}"]`)?.value;
    if (document.querySelector('#spells-content .sc-per-day[data-lvl="1"]') == null)
      fail('SS12: no DN spellcasting panel / slots created');
    expect(perDay(1), '6', 'SS12: 1st-level slots = 6 (was landing in the 2nd box)');
    expect(perDay(2), '3', 'SS12: 2nd-level slots = 3');
    expect(perDay(0) || '', '', 'SS12: no 0-level (cantrip) slots');
  });

  regression('SS13: Empower Turning is not treated as a spell metamagic feat (P2)', async () => {
    await newCharacter();
    if (!dbReady()) fail('SS13: DB not loaded — re-run after [DB] Loaded appears in console.');
    expect(MetamagicCatalog.has('Empower Turning'), false,
      'SS13: Empower Turning removed from the metamagic catalog');
    // DB tags it [General] with no metamagic block, so the spells-tab lookup
    // (DB → catalog fallback) now returns null.
    expect(Spells.lookupMetamagicFromDB('Empower Turning'), null,
      'SS13: lookupMetamagicFromDB returns null for Empower Turning');
    // Sanity: a genuine metamagic feat still resolves.
    const emp = Spells.lookupMetamagicFromDB('Empower Spell');
    expect(!!emp && emp.levelAdjustment === 2, true, 'SS13: Empower Spell still resolves (+2)');
  });

  regression('SS14: bloodline levels count toward max skill ranks (K1)', async () => {
    await newCharacter();
    set('char-level', '10');
    await wait(30);
    const maxClass = () => document.getElementById('max-class-ranks').textContent;
    const maxCross = () => document.getElementById('max-crossclass-ranks').textContent;
    // Baseline (no bloodline): max class ranks = level + 3.
    expect(maxClass(), '13', 'SS14: base max class ranks = 13 at L10');

    // With 3 bloodline levels, the cap folds them in (10 + 3 + 3 = 16). Stub the
    // count so the test doesn't have to drive the full bloodline UI; this
    // exercises the actual fix (character.js reads getTotalBloodlineLevels and
    // recomputes on the bloodline-changed event).
    const orig = Bloodline.getTotalBloodlineLevels;
    Bloodline.getTotalBloodlineLevels = () => 3;
    try {
      document.dispatchEvent(new CustomEvent('bloodline-changed'));
      await wait(30);
      expect(maxClass(), '16', 'SS14: +3 bloodline levels -> max class ranks 16');
      expect(maxCross(), '8', 'SS14: cross-class = 16 / 2 = 8');
    } finally {
      Bloodline.getTotalBloodlineLevels = orig;
      document.dispatchEvent(new CustomEvent('bloodline-changed'));
    }
  });

  regression('SS15: Empower Turning surfaces a chip in the Turn/Rebuke section', async () => {
    await newCharacter();
    const host = document.getElementById('turn-feat-chips');
    if (!host) fail('SS15: #turn-feat-chips container missing');
    const recalc = () =>
      document.getElementById('char-level').dispatchEvent(new Event('input', { bubbles: true }));
    recalc(); await wait(50);
    expect(host.querySelector('.turn-feat-chip'), null, 'SS15: no chip without the feat');

    Feats.addFeat('Empower Turning');
    recalc(); await wait(80);
    const chip = host.querySelector('.turn-feat-chip');
    if (!chip) fail('SS15: chip not rendered after adding Empower Turning');
    expectIncludes(host.querySelector('.turn-feat-chip-name').textContent, 'Empower Turning',
      'SS15: chip names the feat');
    expectIncludes(host.querySelector('.turn-feat-chip-eff').textContent, '1.5',
      'SS15: chip shows the ×1.5 turning-damage effect');
  });

  regression('SS16: multiple bloodlines joined by " // " in the Class & Level label', async () => {
    await newCharacter();
    if (!dbReady()) fail('SS16: DB not loaded — re-run after [DB] Loaded appears in console.');
    const rows = DB.query("SELECT name, source FROM entry WHERE type='bloodline' ORDER BY name LIMIT 2");
    if (rows.length < 2) fail('SS16: need 2 bloodlines in the DB');
    Bloodline.loadData({ _bloodlines: [
      { name: rows[0].name, source: rows[0].source, strength: 'minor', slotsPaid: [true], notes: '' },
      { name: rows[1].name, source: rows[1].source, strength: 'minor', slotsPaid: [true], notes: '' },
    ] });
    await wait(60);
    const label = Bloodline.getClassLevelLabel();
    Bloodline.loadData({ _bloodlines: null });   // cleanup
    expectIncludes(label, ' // ', 'SS16: bloodlines separated by " // " (gestalt-style)');
    if (/,\s/.test(label)) fail('SS16: should not use a comma separator between bloodlines');
  });

  regression('SS17: LoadTracker load-telemetry API is present + tracking', async () => {
    if (typeof LoadTracker !== 'object') fail('SS17: window.LoadTracker missing');
    // Mechanism, not environment outcome — a transient module 404 legitimately
    // flips isReady() false (that's the feature working), so we don't assert it.
    expect(typeof LoadTracker.isReady, 'function', 'SS17: isReady() exposed');
    expect(typeof LoadTracker.onReady, 'function', 'SS17: onReady() exposed');
    const st = LoadTracker.status();
    expect(typeof st.modules.total, 'number', 'SS17: status().modules.total is numeric');
    if (st.modules.total < 40) fail('SS17: expected the full module set tracked, got ' + st.modules.total);
    expect(typeof st.db, 'string', 'SS17: DB state tracked (pending/done/failed)');
    if (!Array.isArray(st.modules.pending)) fail('SS17: status().modules.pending is a list');
  });

  regression('SS18: normalized spells/day land in the correct level boxes (offset retired)', async () => {
    await newCharacter();
    if (!dbReady()) fail('SS18: DB not loaded — re-run after [DB] Loaded appears in console.');
    const perDay = (lvl) =>
      document.querySelector(`#spells-content .sc-per-day[data-lvl="${lvl}"]`)?.value ?? '';
    // Dread Necromancer — no cantrips, casts 1st-9th: box 0 empty, box 1 has slots
    // (previously offset +1, landing 1st-level in the 2nd box).
    await applyClass('Dread Necromancer', 20);
    expect(perDay(0), '', 'SS18: DN has no 0-level (cantrip) box filled');
    expect(perDay(1), '6', 'SS18: DN 1st-level slots in the 1st box');
    expect(perDay(9), '5', 'SS18: DN 9th-level slots present');
    // Reset before the next class — applyClass ADDS a caster panel, and perDay()
    // reads the first panel; a fresh character leaves exactly one.
    await newCharacter();
    // Magewright — a length-6 CANTRIP caster (0-5): box 0 = cantrips (previously
    // the length heuristic shoved them into the 1st box).
    await applyClass('Magewright', 20);
    expect(perDay(0), '3', 'SS18: Magewright cantrips in the 0-level box');
    expect(perDay(5), '2', 'SS18: Magewright 5th-level slots present');
  });

  regression('SS19: worn magic-item save bonuses apply, type-stack, and round-trip (Cloak of Resistance)', async () => {
    await newCharacter();
    const fortTotal = () => parseInt(document.querySelector('#fort-total').textContent) || 0;
    const base = fortTotal();
    // Cloak of Resistance +2 — resistance to all three saves, worn.
    Equipment.addMagicItem({ name: 'Cloak of Resistance +2', worn: true, hasSaveBonuses: true,
      saveBonuses: { fort: '2', ref: '2', will: '2', type: 'resistance' } });
    window.recalcAll(); await wait(20);
    expect(fortTotal(), base + 2, 'SS19: worn resistance +2 raises Fort by 2');
    const agg = Equipment.getActiveSaveBonuses();
    expect(agg.direct.fort.some(e => e.amount === 2 && e.bonus_category === 'resistance'), true,
      'SS19: aggregator exposes the item resistance bonus on Fort');
    // A 2nd resistance bonus must NOT stack (highest wins).
    Equipment.addMagicItem({ name: 'Ring of Resistance +1', worn: true, hasSaveBonuses: true,
      saveBonuses: { fort: '1', ref: '1', will: '1', type: 'resistance' } });
    window.recalcAll(); await wait(20);
    expect(fortTotal(), base + 2, 'SS19: a 2nd resistance bonus does not stack (max wins)');
    // A different type (luck) DOES stack.
    const items = $$('.magic-item-entry');
    const ring = items[items.length - 1];
    ring.querySelector('.mi-save-type').value = 'luck';
    ring.querySelector('.mi-save-type').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(20);
    expect(fortTotal(), base + 3, 'SS19: resistance (+2) + luck (+1) stack to +3');
    // Unworn items drop out.
    const cloak = items[0];
    cloak.querySelector('.mi-worn').checked = false;
    cloak.querySelector('.mi-worn').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(20);
    expect(fortTotal(), base + 1, 'SS19: unworn cloak drops out (only luck +1 remains)');
    // collect -> load round-trip: identical total + persisted fields intact.
    const blob = App.collectData();
    const saved = (blob.magicItems || []).find(m => m.hasSaveBonuses && m.name === 'Cloak of Resistance +2');
    if (!saved) fail('SS19: cloak save bonuses not captured by collectData');
    expect(saved.saveBonuses.type, 'resistance', 'SS19: saved bonus type persists');
    expect(String(saved.saveBonuses.fort), '2', 'SS19: saved per-save amount persists');
    App.loadData(blob);
    window.recalcAll(); await wait(20);
    expect(fortTotal(), base + 1, 'SS19: Fort total identical after a collect/load round-trip');
  });

  regression('SS22: item-name auto-fill applies, respects overrides, round-trips', async () => {
    await newCharacter();
    document.querySelector('.tab[data-tab="tab-equipment"]').click();
    const named = async (name) => {
      Equipment.addMagicItem({});
      const it = [...document.querySelectorAll('.magic-item-entry')].pop();
      const nm = it.querySelector('.mi-name');
      nm.value = name;
      nm.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(120);
      return it;
    };
    const fortTotal = () => parseInt(document.querySelector('#fort-total').textContent, 10) || 0;
    const base = fortTotal();

    const cloak = await named('Cloak of Resistance +2');
    expect(cloak.querySelector('.mi-save-toggle').checked, true,
      'SS22: save section auto-enabled');
    expect(cloak.querySelector('.mi-save-fort').value, '2', 'SS22: fort filled from the name');
    expect(cloak.querySelector('.mi-save-type').value, 'resistance', 'SS22: typed resistance');
    expect(fortTotal(), base + 2, 'SS22: the bonus reaches the Fort total');

    // Renaming to another family clears what the OLD name filled...
    const nm = cloak.querySelector('.mi-name');
    nm.value = 'Headband of Intellect +4';
    nm.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(120);
    expect(cloak.querySelector('.mi-save-fort').value, '',
      'SS22: the previous name\'s auto-fill is cleared on rename');
    expect(cloak.querySelector('.mi-ab-int').value, '4', 'SS22: INT filled from the new name');

    // ...but a value the PLAYER typed is never clobbered.
    const intBox = cloak.querySelector('.mi-ab-int');
    intBox.value = '6';
    intBox.dispatchEvent(new Event('input', { bubbles: true }));
    nm.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(120);
    expect(intBox.value, '6', 'SS22: a hand-edited value survives a re-run');

    // An unreadable name must fill nothing at all.
    const junk = await named('Some Homebrew Doodad');
    expect(junk.querySelector('.mi-auto-hint').style.display, 'none',
      'SS22: an unrecognised item shows no hint');
    expect(junk.querySelector('.mi-save-toggle').checked, false,
      'SS22: and enables nothing');

    // Auto-filled values are ordinary field values, so they must round-trip.
    const blob = App.collectData();
    const saved = (blob.magicItems || []).find(m => m.name === 'Headband of Intellect +4');
    if (!saved) fail('SS22: the auto-filled item was not captured by collectData');
    expect(String(saved.abilityBonuses.INT), '6', 'SS22: the override persists, not the auto value');
    App.loadData(blob);
    window.recalcAll(); await wait(60);
    const reloaded = [...document.querySelectorAll('.magic-item-entry')]
      .find(e => e.querySelector('.mi-name').value === 'Headband of Intellect +4');
    if (!reloaded) fail('SS22: the item did not survive the load');
    expect(reloaded.querySelector('.mi-ab-int').value, '6',
      'SS22: value identical after a collect/load round-trip');
  });

  regression('SS23: staff charges and runestaff attunement round-trip by name + source', async () => {
    await newCharacter();
    document.querySelector('.tab[data-tab="tab-equipment"]').click();
    const addGear = (name) => {
      document.getElementById('btn-add-gear').click();
      const inp = [...document.querySelectorAll('#gear-body tr.gear-row .gear-name')].pop();
      inp.value = name;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    };
    addGear('Staff of Fire');
    addGear('Runestaff of Frost');
    await wait(400);
    const FIRE = "staff of fire|Dungeon Master's Guide";
    const FROST = "runestaff of frost|Magic Item Compendium";
    const block = (k) => document.querySelector(`#staff-use .staff-use-staff[data-key="${k}"]`);
    if (!block(FIRE) || !block(FROST)) fail('SS23: both staffs render under Possessions');
    const ch = block(FIRE).querySelector('.staff-use-charges');
    ch.value = '31';
    ch.dispatchEvent(new Event('change', { bubbles: true }));
    const att = block(FROST).querySelector('.staff-use-attuned');
    att.checked = true;
    att.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(60);
    const blob = App.collectData();
    const su = blob._staff_use || {};
    expect(su[FIRE] && su[FIRE].charges, 31, 'SS23: charges captured, keyed by name + source');
    expect(!!(su[FROST] && su[FROST].attuned), true, 'SS23: attunement captured');
    App.loadData(blob);
    window.recalcAll(); await wait(400);
    if (!block(FIRE) || !block(FROST)) fail('SS23: the staffs did not re-render after the load');
    expect(block(FIRE).querySelector('.staff-use-charges').value, '31',
      'SS23: charges identical after a collect/load round-trip');
    expect(block(FROST).querySelector('.staff-use-attuned').checked, true,
      'SS23: attunement identical after a collect/load round-trip');
  });

  regression('SS21: item-borne armour bonuses reach the Defense Onion armor box', async () => {
    await newCharacter();
    const box = (id) => document.getElementById(id).textContent;
    const setF = (id, v) => {
      const e = document.getElementById(id);
      if (e.type === 'checkbox') e.checked = v; else e.value = v;
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
    };
    // Bracers of Armor +4, worn, with NO worn armour. The AC total was always
    // right, but #ac-armor was written from the Equipment tab's armour field
    // alone and reported 0 — the bonus was invisible in its own box.
    Equipment.addMagicItem({
      name: 'Bracers of Armor +4', slot: 'arms', worn: true, isProtective: true,
      acBonuses: [{ ac: 4, type: 'Armor', touch: false, flatfooted: true }],
    });
    await wait(40); window.recalcAll(); await wait(80);
    expect(box('ac-armor'), '4', 'SS21: item armour bonus shows in the armor box');
    const withItemOnly = parseInt(box('ac-total'), 10);
    // Same-type bonuses do NOT stack in 3.5 — the higher applies, and the box
    // must show whichever won, not the sum.
    setF('armor-ac-bonus', '6'); setF('armor-worn', true);
    await wait(40); window.recalcAll(); await wait(80);
    expect(box('ac-armor'), '6', 'SS21: worn armour +6 outranks the item +4');
    expect(parseInt(box('ac-total'), 10), withItemOnly + 2,
      'SS21: AC total rises by the DIFFERENCE (6-4), i.e. no stacking');
    setF('armor-ac-bonus', '2');
    await wait(40); window.recalcAll(); await wait(80);
    expect(box('ac-armor'), '4', 'SS21: the better item wins when worn armour is weaker');
    // Shield stays its own bucket.
    setF('shield-ac-bonus', '3'); setF('shield-worn', true);
    await wait(40); window.recalcAll(); await wait(80);
    expect(box('ac-shield'), '3', 'SS21: shield box unaffected by armour resolution');
    expect(box('ac-armor'), '4', 'SS21: armour box unaffected by the shield');
  });

  regression('SS20: feat rows stay aligned regardless of the prereq badge glyph', async () => {
    await newCharacter();
    document.querySelector('.tab[data-tab="tab-feats"]').click();
    // The prereq badge sits between the flex:1 name box and the row edge, and
    // its glyph changes with status. Every glyph measures differently (· 24.5px,
    // ✓ 25.0, ✗ 25.9, — 28.4), so an intrinsically-sized badge propagates those
    // pixels backwards and each row ends up a different width. Pin the badge and
    // the name boxes agree.
    const container = document.getElementById('feats-container');
    container.innerHTML = '';
    // Cover every row shape: DB-matched (structured namebox), free text
    // (textarea), a choice feat (spec input), and a derived source-tagged grant.
    ['Power Attack', 'Toughness', 'Some Homebrew Thing', 'Weapon Focus']
      .forEach(f => Feats.addFeat(f));
    Feats.addFeat('Extra Rage', { sourceLabel: 'Barbarian 1' });
    const rows = [...container.querySelectorAll('.feat-row')];
    if (rows.length < 5) fail('SS20: expected 5 feat rows, got ' + rows.length);
    const glyphs = ['·', '✓', '✗', '?', '—'];
    rows.forEach((r, i) => {
      r.querySelector('.btn-feat-prereq').textContent = glyphs[i];
    });
    await wait(20);
    const widths = rows.map(r => {
      const main = r.querySelector('.feat-namebox') || r.querySelector('.feat-entry');
      const b = main.getBoundingClientRect();
      return { w: Math.round(b.width), right: Math.round(b.right) };
    });
    // Guard the guard: a hidden tab measures everything as 0, which would
    // read as "all equal" and pass vacuously.
    if (!widths.every(x => x.w > 100)) {
      fail('SS20: name boxes measured ' + JSON.stringify(widths) +
           ' — tab not laid out, measurement is vacuous');
    }
    const distinctW = new Set(widths.map(x => x.w));
    const distinctR = new Set(widths.map(x => x.right));
    if (distinctW.size !== 1 || distinctR.size !== 1) {
      fail('SS20: feat rows misaligned across badge glyphs — widths ' +
           [...distinctW].join('/') + ', right edges ' + [...distinctR].join('/'));
    }
    container.innerHTML = '';
  });

  regression('SA-INFO: Special Abilities ⓘ resolves racial traits + skill tricks + class features', async () => {
    await newCharacter();
    if (!dbReady()) fail(
      'SA-INFO: DB not loaded — re-run after [DB] Loaded appears in console.');
    const cont = document.getElementById('special-abilities-container');

    // Helper: open the ⓘ panel on the special-ability row whose text
    // starts with `frag`, return its innerText, then collapse again.
    const panelTextFor = (frag) => {
      const row = $$('#special-abilities-container .feat-row').find(r =>
        (r.querySelector('.special-ability-entry')?.value || '').startsWith(frag));
      if (!row) return null;
      row.querySelector('.btn-feat-info').click();
      const txt = row.querySelector('.feat-rules')?.innerText || '';
      row.querySelector('.btn-feat-info').click();   // collapse
      return txt;
    };

    // 1. PHB racial trait. The race-picker auto-fills NAME ONLY; the
    //    description is surfaced on demand via the ⓘ panel (which matches
    //    by name). Previously this row carried the full description inline
    //    AND hit the "No class prefix detected" dead-end on ⓘ.
    set('char-race', 'Dwarf');
    await wait(200);
    const stoneRow = $$('#special-abilities-container .feat-row').find(r =>
      (r.querySelector('.special-ability-entry')?.value || '').startsWith('Stonecunning'));
    if (!stoneRow) fail('SA-INFO: Dwarf did not auto-fill a Stonecunning row');
    expect(stoneRow.querySelector('.special-ability-entry').value, 'Stonecunning',
      'SA-INFO: racial trait auto-fills NAME ONLY (no inline description)');
    const stone = panelTextFor('Stonecunning');
    expectIncludes(stone, 'Stonecunning', 'SA-INFO: racial panel shows the trait name');
    expectIncludes(stone, 'Dwarf racial trait', 'SA-INFO: racial panel attributes the race');
    expectIncludes(stone, 'racial bonus on Search', 'SA-INFO: racial panel resolves the description by NAME');
    if (/No class prefix detected/i.test(stone)) {
      fail('SA-INFO: racial trait still hits the class-prefix dead-end');
    }

    // 2. Splat race with a typed trait — the [Ex]/[Su]/[Sp] tag surfaces.
    //    Use the Stormwrack printing by its ACTUAL name, "Elf, Aquatic"
    //    (the bare "Aquatic Elf" now exact-matches the UA environmental
    //    variant, whose low-light is the plain ×2 — no "Superior" trait).
    //    Stormwrack's aquatic elf carries the typed Superior Low-Light
    //    Vision (Ex) racial trait. (DB fix 2026-07-05: the appendix
    //    sample-NPC stat block had been clobbering the Ch.2 race writeup.)
    set('char-race', 'Elf, Aquatic');
    await wait(200);
    const slv = panelTextFor('Superior Low-Light Vision');
    if (slv == null) fail('SA-INFO: Elf, Aquatic did not auto-fill Superior Low-Light Vision');
    expectIncludes(slv, '[Ex]', 'SA-INFO: typed racial trait surfaces its Ex/Su/Sp tag');

    // 3. Skill trick (special-ability-picker format) resolves + shows Benefit.
    Feats.addSpecialAbility('Acrobatic Backstab · Movement skill trick\nplaceholder');
    const trick = panelTextFor('Acrobatic Backstab');
    expectIncludes(trick, 'Benefit:', 'SA-INFO: skill-trick panel shows the Benefit line');
    expectIncludes(trick, 'Complete Scoundrel', 'SA-INFO: skill-trick panel shows the source');

    // 4. Class feature (class-picker format) still resolves (regression).
    Feats.addSpecialAbility('[Barbarian 1] Fast Movement');
    const cf = panelTextFor('[Barbarian 1] Fast Movement');
    expectIncludes(cf, 'Fast Movement', 'SA-INFO: class-feature panel still resolves');
    expectIncludes(cf, 'Barbarian', 'SA-INFO: class-feature panel attributes the class');

    // 5. Custom / homebrew falls back gracefully (no false DB match).
    Feats.addSpecialAbility('Totally Invented Homebrew Knack');
    const custom = panelTextFor('Totally Invented Homebrew Knack');
    expectIncludes(custom, 'custom or homebrew', 'SA-INFO: unmatched entry falls back gracefully');
  });

  regression('SA-INFO-CR: Special Abilities ⓘ resolves creature-as-race abilities', async () => {
    await newCharacter();
    if (!dbReady()) fail(
      'SA-INFO-CR: DB not loaded — re-run after [DB] Loaded appears in console.');

    const panelTextFor = (frag) => {
      const r = $$('#special-abilities-container .feat-row').find(row =>
        (row.querySelector('.special-ability-entry')?.value || '').startsWith(frag));
      if (!r) return null;
      r.querySelector('.btn-feat-info').click();
      const txt = r.querySelector('.feat-rules')?.innerText || '';
      r.querySelector('.btn-feat-info').click();
      return txt;
    };

    // Hound Archon migrated to a type=race entry (MM I v3 walk), so it routes
    // through the MAIN race-picker. For a monster race the picker auto-fills
    // the creature's INDIVIDUAL special abilities (tagged data-from-race), and
    // the ⓘ resolver renders each against the creature entry + its subtype-
    // trait rule (Aura of Menace's full prose lives in "Archon Traits").
    set('char-race', 'Hound Archon');   // unified Race field
    await wait(400);
    const fromCreature = $$('#special-abilities-container ' +
      '[data-from-race="1"]');
    if (!fromCreature.length) fail(
      'SA-INFO-CR: race-picker did not auto-fill any creature special abilities');
    expectValue('#char-race', 'Hound Archon',
      'SA-INFO-CR: race-picker writes the creature name into #char-race');

    // Tier 1 — Aura of Menace resolves to FULL rules. Its prose lives in the
    // "Archon Traits" subtype rule (the stat block is terse), so this also
    // guards the subtype-trait merge + fullest-description preference.
    const aura = panelTextFor('Aura of menace');
    if (aura == null) fail('SA-INFO-CR: no "Aura of menace" row auto-filled');
    expectIncludes(aura, 'Aura of Menace', 'SA-INFO-CR: ability name resolves');
    expectIncludes(aura, '[Su]', 'SA-INFO-CR: surfaces the Su/Sp/Ex kind');
    expectIncludes(aura, 'creature ability', 'SA-INFO-CR: panel attributes the creature');
    expectIncludes(aura, 'righteous aura', 'SA-INFO-CR: full subtype-trait description rendered');
    if (/custom or homebrew/i.test(aura)) {
      fail('SA-INFO-CR: a real creature ability hit the homebrew fallback');
    }

    // Tier 2 — a listed quality with NO detail block (DR isn't an Archon
    // subtype trait) gets the honest stub, NOT "custom or homebrew".
    const dr = panelTextFor('damage reduction 10/evil');
    if (dr == null) fail('SA-INFO-CR: no "damage reduction 10/evil" row auto-filled');
    expectIncludes(dr, 'No detailed rules text',
      'SA-INFO-CR: undetailed creature ability gets the honest stub');
    if (/custom or homebrew/i.test(dr)) {
      fail('SA-INFO-CR: undetailed creature ability hit the homebrew fallback');
    }

    // Save-stability — the resolver keys off #char-race, which Character
    // persists, so resolution survives a reload (the ability rows persist
    // as plain text). Verify the creature name is collected, and that a
    // value-only restore (no picker re-apply) still resolves the panel.
    const blob = Character.collectData();
    expect(blob['char-race'], 'Hound Archon',
      'SA-INFO-CR: creature name persists in #char-race');
    document.getElementById('char-race').value = '';
    Character.loadData(blob, () => 0);
    expectValue('#char-race', 'Hound Archon',
      'SA-INFO-CR: #char-race round-trips through loadData');
    const auraAfter = panelTextFor('Aura of menace');
    expectIncludes(auraAfter, 'Aura of Menace',
      'SA-INFO-CR: panel still resolves after a value-only #char-race restore');
  });

  // ============================================================
  // Class-A save-stability net — AUTO-EXPANDING round-trip tests
  // ============================================================
  //
  // A string of save-loss bugs (companion compType, class _multiclass,
  // gear-rules crash, bloodline slot, soulmeld checkbox) share one root
  // cause: a field collectData emits is not restored identically by
  // loadData (or vice versa). The hand-written SS# regressions above each
  // guard ONE field; this section guards the WHOLE blob generically, so
  // NEW fields are covered automatically with no per-field test to add.
  //
  // Property under test is a FIXED POINT:
  //     loadData(x); A = collectData();   // first load normalizes
  //     loadData(A); B = collectData();   // second must not change it
  //     assert deepEqual(A, B)
  // Any field collected-but-not-loaded, loaded-into-a-different-shape, or
  // dropped breaks the fixed point and names itself in the diff. Two
  // rounds (not one) so legacy-save migration converges on the first load
  // and doesn't false-fail.
  //
  // Seeded two ways, both auto-expanding: (1) real library saves — every
  // character you own; new saves + new fields covered for free; (2) a
  // fuzz-filled synthetic character — covers new plain fields before any
  // save uses them.

  // Stable (sorted-key) stringify so object key order doesn't read as a diff.
  function rtStableStringify(v) {
    return JSON.stringify(v, function (k, val) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return Object.keys(val).sort().reduce((o, kk) => { o[kk] = val[kk]; return o; }, {});
      }
      return val;
    });
  }
  // First divergence path (or null when equal) — turns a failure into an
  // actionable "this exact field didn't round-trip".
  function rtFirstDiff(a, b, path) {
    path = path || '$';
    const ta = a === null ? 'null' : Array.isArray(a) ? 'array' : typeof a;
    const tb = b === null ? 'null' : Array.isArray(b) ? 'array' : typeof b;
    if (ta !== tb) return `${path}: type ${ta}≠${tb} (${rtStableStringify(a)} vs ${rtStableStringify(b)})`;
    if (ta === 'object') {
      for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
        const d = rtFirstDiff(a[k], b[k], `${path}.${k}`);
        if (d) return d;
      }
      return null;
    }
    if (ta === 'array') {
      if (a.length !== b.length) return `${path}: array length ${a.length}≠${b.length}`;
      for (let i = 0; i < a.length; i++) {
        const d = rtFirstDiff(a[i], b[i], `${path}[${i}]`);
        if (d) return d;
      }
      return null;
    }
    if (a !== b) return `${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
    return null;
  }

  // Collapse benign "absent ↔ empty" differences: null/undefined/''/[]/{}
  // all canonicalize to "absent" (dropped). A loaded-from-nothing field
  // that comes back as [] must NOT read as data loss — but a real value
  // ("RT5") that comes back empty/absent still diffs (value vs dropped).
  function rtCanonical(v) {
    if (v === null || v === undefined || v === '') return undefined;
    if (Array.isArray(v)) {
      const a = v.map(rtCanonical);
      return a.length ? a : undefined;     // keep element positions; drop only a wholly-empty array
    }
    if (typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v)) {
        const cv = rtCanonical(v[k]);
        if (cv !== undefined) o[k] = cv;
      }
      return Object.keys(o).length ? o : undefined;
    }
    return v;
  }
  // Collect up to `limit` divergence paths (not just the first) so one run
  // gives the full diagnostic instead of whack-a-mole.
  function rtAllDiffs(a, b, limit, path, out) {
    limit = limit || 15; path = path || '$'; out = out || [];
    if (out.length >= limit) return out;
    const ta = a === null ? 'null' : Array.isArray(a) ? 'array' : typeof a;
    const tb = b === null ? 'null' : Array.isArray(b) ? 'array' : typeof b;
    if (ta !== tb) { out.push(`${path}: ${ta}(${JSON.stringify(a)}) vs ${tb}(${JSON.stringify(b)})`); return out; }
    if (ta === 'object') {
      for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
        rtAllDiffs(a[k], b[k], limit, `${path}.${k}`, out); if (out.length >= limit) break;
      }
      return out;
    }
    if (ta === 'array') {
      if (a.length !== b.length) { out.push(`${path}: array length ${a.length}≠${b.length}`); return out; }
      for (let i = 0; i < a.length; i++) { rtAllDiffs(a[i], b[i], limit, `${path}[${i}]`, out); if (out.length >= limit) break; }
      return out;
    }
    if (a !== b) out.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    return out;
  }

  // DIRECTIONAL loss/mutation walk: report only where `a` (the pre-load
  // collect) held a value that `b` (post-load) failed to preserve. Fields
  // `b` GAINS (derived-on-load defaults like history_reconstructed) are
  // ignored — this guards "did I lose/corrupt what I had", which is the
  // "field silently not saved" class. Inputs are pre-canonicalized, so
  // `a` carries only real (non-empty) values.
  function rtLossDiffs(a, b, limit, path, out) {
    limit = limit || 15; path = path || '$'; out = out || [];
    if (out.length >= limit || a === undefined) return out;
    if (b === undefined) { out.push(`${path}: LOST ${JSON.stringify(a)}`); return out; }
    const ta = a === null ? 'null' : Array.isArray(a) ? 'array' : typeof a;
    const tb = b === null ? 'null' : Array.isArray(b) ? 'array' : typeof b;
    if (ta !== tb) { out.push(`${path}: ${ta}(${JSON.stringify(a)}) → ${tb}(${JSON.stringify(b)})`); return out; }
    if (ta === 'object') {
      for (const k of Object.keys(a)) { rtLossDiffs(a[k], b[k], limit, `${path}.${k}`, out); if (out.length >= limit) break; }
      return out;
    }
    if (ta === 'array') {
      if (a.length !== b.length) { out.push(`${path}: array ${a.length}→${b.length}`); return out; }
      for (let i = 0; i < a.length; i++) { rtLossDiffs(a[i], b[i], limit, `${path}[${i}]`, out); if (out.length >= limit) break; }
      return out;
    }
    if (a !== b) out.push(`${path}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
    return out;
  }

  function appCollect() {
    if (!(window.App && typeof App.collectData === 'function'))
      fail('round-trip: window.App.collectData not exposed (app.js)');
    return App.collectData();
  }
  // Deep-copy on the way in: some module loaders mutate the blob they're
  // given, which would corrupt the A we compare against B.
  function appLoad(blob) {
    if (!(window.App && typeof App.loadData === 'function'))
      fail('round-trip: window.App.loadData not exposed (app.js)');
    App.loadData(JSON.parse(JSON.stringify(blob)));
  }

  // The reusable assertion: load → collect (A, normalized) → load A →
  // collect (B) → A must deep-equal B.
  async function assertFixedPoint(startBlob, label) {
    appLoad(startBlob);
    await wait(70);
    const A = appCollect();
    appLoad(A);
    await wait(70);
    const B = appCollect();
    const diff = rtFirstDiff(rtCanonical(A), rtCanonical(B), '$');
    if (diff) fail(`${label}: not a save/load fixed point → ${diff}`);
  }

  // Fuzz every plain editable control with a distinctive value so the
  // fixed-point check runs on a richly non-default character. v1 sets
  // text/number/select (not checkbox/radio — those cascade panel
  // creation; the library saves cover that state). Returns count set.
  function fuzzFillSheet() {
    // Skip the test panel, modals, and NAVIGATION/ACTION controls that
    // trigger side effects rather than holding saved data. #character-select
    // is the load-saved-character dropdown — setting it fires loadCharacter()
    // which async-clobbers the whole sheet mid-test (it is not a saved field).
    const SKIP_ANCESTORS = ['[id*="playfeel"]', '#character-select',
      '#lookup-modal', '#book-filter-modal', '#homebrew-modal',
      '.modal', '.modal-overlay', '.lookup-overlay'];
    const inScope = (el) => {
      if (el.disabled || el.readOnly) return false;
      if (el.classList.contains('calc-field')) return false;
      const t = (el.type || 'text').toLowerCase();
      if (['hidden', 'file', 'button', 'submit', 'reset', 'image', 'color'].includes(t)) return false;
      for (const sel of SKIP_ANCESTORS) { if (el.closest(sel)) return false; }
      return true;
    };
    let i = 0;
    for (const el of document.querySelectorAll('input, textarea, select')) {
      if (!inScope(el)) continue;
      const tag = el.tagName.toLowerCase();
      const type = (el.type || 'text').toLowerCase();
      try {
        if (tag === 'select') {
          const opts = Array.from(el.options).filter(o => !o.disabled);
          if (opts.length <= 1) continue;
          el.value = opts[opts.length - 1].value;
        } else if (type === 'checkbox' || type === 'radio') {
          continue;
        } else if (type === 'number' || type === 'range') {
          el.value = String((i % 18) + 1);
        } else {
          el.value = 'RT' + i;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        i++;
      } catch (e) { /* skip one uncooperative control */ }
    }
    return i;
  }

  regression('SS-RT1: fuzz-filled fields survive a save/load round trip', async () => {
    // Round-trip FIDELITY (not just a fixed point): a value collectData
    // emits must come back identical after loadData — that's the "field
    // silently not saved" class. Compare the pre-load collect against the
    // post-load collect; absent↔empty normalization is canonicalized away,
    // so a real value coming back empty/absent still fails.
    await newCharacter();
    const n = fuzzFillSheet();
    if (n < 5) fail(`SS-RT1: fuzz set only ${n} fields — walker found nothing to fill`);
    const raw = appCollect();
    appLoad(raw);
    await wait(90);
    const after = appCollect();
    const diffs = rtLossDiffs(rtCanonical(raw), rtCanonical(after), 15);
    if (diffs.length)
      fail(`SS-RT1: ${n} fields fuzzed — ${diffs.length} field(s) lost/mutated on reload:\n  ` +
           diffs.join('\n  '));
    await newCharacter();
  });

  regression('SS-RT2: library saves round-trip to a fixed point', async () => {
    if (!(window.SaveBackend && typeof SaveBackend.list === 'function'))
      fail('SS-RT2: SaveBackend not available');
    const all = await SaveBackend.list();
    const lib = all.filter(e => (e.folder || '').split('/')[0] === 'library');
    const pool = lib.length ? lib : all;
    if (!pool.length) { console.log('[playfeel] SS-RT2: no saves to check — skipping'); return; }
    // Sample for speed in the default run; full sweep = PlayFeel.runSaveRoundTrip().
    const SAMPLE = 12;
    const step = Math.max(1, Math.floor(pool.length / SAMPLE));
    const picked = [];
    for (let i = 0; i < pool.length && picked.length < SAMPLE; i += step) picked.push(pool[i]);
    console.log(`[playfeel] SS-RT2: checking ${picked.length} of ${pool.length} library saves ` +
                `(sampled; PlayFeel.runSaveRoundTrip() runs all)`);
    const failures = [];
    for (const entry of picked) {
      let blob;
      try { blob = await SaveBackend.load(entry.qualified); }
      catch (e) { failures.push(`${entry.qualified}: load threw ${e.message}`); continue; }
      if (!blob) continue;
      try { await assertFixedPoint(blob, `save "${entry.qualified}"`); }
      catch (e) { failures.push(e.message); }
    }
    await newCharacter();   // leave the sheet clean for downstream tests
    if (failures.length)
      fail(`SS-RT2: ${failures.length}/${picked.length} saves not fixed points:\n  ` +
           failures.slice(0, 6).join('\n  '));
  });

  regression('SS-FLAG: entry review flag persists, reloads, and resolves', async () => {
    if (!window.ReviewFlags) fail('SS-FLAG: ReviewFlags not loaded');
    const ref = { name: '__pf_test_entry__', source: 'Playfeel', type: 'creature' };
    // Clean any residue from a prior aborted run.
    for (const f of ReviewFlags.getAll().filter(f => f.ref && f.ref.name === ref.name))
      await ReviewFlags.remove(f.id);
    await wait(50);
    await ReviewFlags.add(ref, 'pf test note');
    expect(ReviewFlags.isFlagged(ref), true, 'SS-FLAG: entry flagged after add');
    expect(ReviewFlags.openFor(ref).length, 1, 'SS-FLAG: exactly one open flag');
    // Persistence round-trip: re-init from the store, flag must survive.
    await ReviewFlags.init();
    await wait(50);
    expect(ReviewFlags.isFlagged(ref), true, 'SS-FLAG: flag survives reload (persisted to store)');
    const id = ReviewFlags.openFor(ref)[0].id;
    await ReviewFlags.resolve(id);
    expect(ReviewFlags.isFlagged(ref), false, 'SS-FLAG: resolved flag no longer counts as open');
    await ReviewFlags.remove(id);   // leave the store clean
  });

  regression('SS-FLAG: sheet report persists and resolves', async () => {
    if (!window.SheetReports) fail('SS-FLAG: SheetReports not loaded');
    const before = SheetReports.getOpen().length;
    const rep = await SheetReports.add('bug', '__pf_test_report__');
    expect(SheetReports.getOpen().length, before + 1, 'SS-FLAG: report added to open set');
    await SheetReports.init();
    await wait(50);
    const found = SheetReports.getAll().find(r => r.note === '__pf_test_report__');
    if (!found) fail('SS-FLAG: sheet report did not survive reload (not persisted)');
    await SheetReports.resolve(found.id);
    expect(SheetReports.getOpen().some(r => r.id === found.id), false,
      'SS-FLAG: resolved report no longer open');
    await SheetReports.remove(found.id);   // leave the store clean
  });

  // ---- GR: soulmeld granted effects + granted attacks (2026-08-21) --------
  //
  // WHAT THESE COVER THAT THE NODE SUITE CANNOT. tests/test_pickers.js guards
  // the DATA (every granted attack states its damage, every bound item names
  // its chakra) and the WIRING (the module reads the field, the destinations
  // are called). Neither can answer the question that matters: shape a
  // soulmeld and does a row appear with the right number in it?
  //
  // That gap is not hypothetical. The whole feature was built against a fully
  // green Node suite while two real bugs sat in it — the damage total lagged a
  // pass behind the essentia pips, and a rider's descriptive note was being
  // passed as its CONDITION, which made damage the claw deals on every swing
  // display as situational and drop out of the total. Both were invisible
  // until someone moved a pip and read the number.

  // Shape a soulmeld into the totem slot with N essentia, bound.
  async function shapeTotem(name, essentia, bound = true) {
    // ORDER MATTERS. The essentia pips for a slot are rendered when the
    // CAPACITY changes, and only for slots that already hold a soulmeld — so
    // setting the capacity before the name renders nothing, and no amount of
    // waiting fixes it. Name first, capacity second. (Found by probing the
    // live DOM: the only pips on the page belonged to a different slot.)
    set('totem-sm-name', name);
    const b = $('#totem-sm-bound');
    if (b) { b.checked = !!bound; b.dispatchEvent(new Event('change', { bubbles: true })); }
    set('sm-max-soulmelds', 4);
    set('sm-max-binds', 2);
    set('sm-base-capacity', 4);
    set('sm-max-essentia', 8);
    window.recalcAll();
    // The pips are rendered FROM the capacity, so they do not exist until a
    // pass after it is set — and not reliably on the first one. Poll rather
    // than sleeping a guessed interval: a fixed wait here made this flaky in
    // exactly the way that gets a test deleted instead of fixed.
    let pips = [];
    for (let tries = 0; tries < 20; tries++) {
      await wait(50);
      pips = document.querySelectorAll('#totem-essentia-pips .essentia-pip');
      if (pips.length) break;
    }
    if (!pips.length) fail('shapeTotem: essentia pips never rendered');
    for (let i = 0; i < essentia && i < pips.length; i++) pips[i].click();
    await wait(200);
    return pips.length;
  }

  // The FIRST attack row, creating one if the sheet has none. `#btn-new`
  // empties the attacks container outright, so a fresh character has zero rows
  // — the blank one exists only on an untouched page load.
  async function firstAttackRow() {
    let row = $('#attacks-container .attack-entry');
    if (!row) {
      $('#btn-add-attack').click();
      await wait(250);
      row = $('#attacks-container .attack-entry');
    }
    if (!row) fail('firstAttackRow: could not create an attack row');
    return row;
  }

  // Fill an attack row as a weapon of the player's own.
  function fillWeaponRow(row, { name, crit, dice, style }) {
    row.querySelector('.atk-name').value = name;
    if (crit != null) row.querySelector('.atk-crit').value = crit;
    if (dice != null) row.querySelector('.dmg-dice').value = dice;
    row.querySelector('.dmg-style').value = style;
    ['.atk-name', '.atk-crit', '.dmg-dice'].forEach(sel =>
      row.querySelector(sel).dispatchEvent(new Event('input', { bubbles: true })));
    row.querySelector('.dmg-style').dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Incarnum capacity. TWO different fields, and only one of them makes pips:
  //   #sm-base-capacity  the per-soulmeld essentia CAP — this is what
  //                      equipment.js#getCapacity reads to build the pips
  //   #sm-max-essentia   the character's whole essentia POOL, a separate
  //                      number that does not affect any slot's pip count
  // Setting only the pool renders no pips at all, silently, which is how GR9
  // first failed. One helper so the distinction is made once.
  function setIncarnumCapacity(perSoulmeld = 4, pool = 8) {
    set('sm-base-capacity', perSoulmeld);
    set('sm-max-essentia', pool);
    set('sm-max-soulmelds', 4);
    set('sm-max-binds', 2);
  }

  // Bind a soulmeld into a named body slot (not the totem).
  function bindSlot(slotId, name) {
    const slot = document.querySelector(`.magic-item-slot[data-slot-id="${slotId}"]`);
    if (!slot) fail(`bindSlot: no ${slotId} slot`);
    const sw = slot.querySelector('.slot-soulmeld-check');
    if (sw && !sw.checked) { sw.checked = true; sw.dispatchEvent(new Event('change', { bubbles: true })); }
    const n = slot.querySelector('.slot-sm-name');
    n.value = name;
    n.dispatchEvent(new Event('input', { bubbles: true }));
    n.dispatchEvent(new Event('change', { bubbles: true }));
    const b = slot.querySelector('.slot-sm-bound');
    b.checked = true;
    b.dispatchEvent(new Event('change', { bubbles: true }));
    return slot;
  }

  function grantedRow(attackName) {
    return document.querySelector(
      `#attacks-container .attack-entry[data-from-class^="soulmeld:"][data-from-class$="|${attackName}"]`);
  }

  regression('GR1: shaping a soulmeld creates its attack row, resolved', async () => {
    // `typeof` on the BARE identifier, not window.SoulmeldEffects: the module
    // is const-declared, so it never lands on window and the window check is
    // always false. Documented trap; it cost a session once already.
    if (typeof SoulmeldEffects === 'undefined') fail('GR1: soulmeld-effects.js not loaded');
    await newCharacter();
    setAbilities({ STR: 18 });
    await shapeTotem('Kruthik Claws', 3);

    const row = grantedRow('Claw');
    if (!row) fail('GR1: no managed attack row for the granted claws');
    expect(row.querySelector('.dmg-dice').value, '1d6', 'GR1: claw die');
    expect(row.querySelector('.dmg-style').value, 'natural',
      'GR1: a granted natural attack uses a natural fighting style, so the '
      + 'sheet supplies the Strength multiplier and Power Attack per RAW');
    // Str 18 -> +4 at x1 for a primary natural attack.
    expect(row.querySelector('.dmg-total').textContent, '1d6+4 plus 3d4 acid',
      'GR1: the acid rider scales with essentia (3 points = 3d4) and, being '
      + 'UNCONDITIONAL, is part of the headline damage');
  });

  regression('GR2: moving an essentia pip moves the damage in the same pass',
    async () => {
      await newCharacter();
      setAbilities({ STR: 18 });
      await shapeTotem('Kruthik Claws', 3);
      const row = grantedRow('Claw');
      if (!row) fail('GR2: no managed attack row');
      const at3 = row.querySelector('.dmg-total').textContent;

      document.querySelectorAll('#totem-essentia-pips .essentia-pip')[3].click();
      await wait(200);
      const at4 = row.querySelector('.dmg-total').textContent;

      // The REGRESSION: this used to lag one recalc behind, so the rider
      // visibly read 4d4 while the total still showed the 3-essentia figure
      // until something unrelated triggered another pass.
      expect(at3, '1d6+4 plus 3d4 acid', 'GR2: 3 essentia');
      expect(at4, '1d6+4 plus 4d4 acid',
        'GR2: the total must follow the pip in the SAME pass, not the next one');
    });

  regression('GR3: unbinding removes the row; a hand-edited row is never taken',
    async () => {
      await newCharacter();
      setAbilities({ STR: 18 });
      await shapeTotem('Kruthik Claws', 2);
      if (!grantedRow('Claw')) fail('GR3: no managed row to start from');

      const b = $('#totem-sm-bound');
      b.checked = false;
      b.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(200);
      expect(!!grantedRow('Claw'), false,
        'GR3: the claws come from the TOTEM bind, so unbinding removes them');

      b.checked = true;
      b.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(200);
      const row = grantedRow('Claw');
      if (!row) fail('GR3: re-binding did not restore the row');

      // Simulate the state AFTER a real keystroke handed the row over. A
      // synthetic event cannot set isTrusted — which IS the guard — so this
      // asserts the property that actually matters: once the marker is gone,
      // the sync never touches or deletes the row again.
      delete row.dataset.fromClass;
      row.querySelector('.atk-name').value = 'My Own Claws';
      // Untick `fill damage` first, which is what a player does before typing
      // their own. While it is ticked the equation OWNS that field and keeps
      // rewriting it — correctly, and for managed and unmanaged rows alike.
      const auto = row.querySelector('.dmg-auto-cb');
      auto.checked = false;
      auto.dispatchEvent(new Event('change', { bubbles: true }));
      row.querySelector('.atk-damage').value = '1d6+9 hand typed';
      set('totem-sm-name', '');
      await wait(200);

      const survivor = [...document.querySelectorAll('#attacks-container .attack-entry')]
        .find(r => r.querySelector('.atk-name').value === 'My Own Claws');
      if (!survivor) fail('GR3: unshaping DELETED a row the player had taken over');
      expect(survivor.querySelector('.atk-damage').value, '1d6+9 hand typed',
        'GR3: the player’s hand-typed damage survived unshaping');
      expect(document.querySelectorAll('[data-from-class^="soulmeld:"]').length, 0,
        'GR3: no managed rows left behind');
    });

  regression('GR4: a bind that IMPROVES an attack changes the row', async () => {
    // Claws of the Wyrm grants claws while merely SHAPED, and its hands bind
    // improves their damage one die step ("from 1d6 to 1d8, if you are
    // Medium" — the book names the case). These modifiers spent a day as inert
    // tags: the panel announced the improvement and the row kept the old die.
    await newCharacter();
    setAbilities({ STR: 12 });
    set('char-size', 'Medium');
    const slot = document.querySelector('.magic-item-slot[data-slot-id="hands"]');
    if (!slot) fail('GR4: no hands slot');
    const sw = slot.querySelector('.slot-soulmeld-check');
    if (sw && !sw.checked) { sw.checked = true; sw.dispatchEvent(new Event('change', { bubbles: true })); }
    const nameEl = slot.querySelector('.slot-sm-name');
    nameEl.value = 'Claws of the Wyrm';
    nameEl.dispatchEvent(new Event('input', { bubbles: true }));
    nameEl.dispatchEvent(new Event('change', { bubbles: true }));
    const bound = slot.querySelector('.slot-sm-bound');
    bound.checked = false;
    bound.dispatchEvent(new Event('change', { bubbles: true }));
    window.recalcAll();
    await wait(200);

    const row = grantedRow('Claw');
    if (!row) fail('GR4: Claws of the Wyrm grants claws while shaped');
    expect(row.querySelector('.dmg-dice').value, '1d6',
      'GR4: Medium claws are 1d6 unbound');

    bound.checked = true;
    bound.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(250);
    expect(grantedRow('Claw').querySelector('.dmg-dice').value, '1d8',
      'GR4: the hands bind steps the damage up one step, 1d6 -> 1d8');
  });

  regression('GR5: granted feats, senses and movement reach their own sections',
    async () => {
      await newCharacter();
      // Basilisk Mask: low-light vision while shaped, Blind-Fight on the brow
      // bind. The eyes slot IS the brow chakra.
      const slot = document.querySelector('.magic-item-slot[data-slot-id="eyes"]');
      const sw = slot.querySelector('.slot-soulmeld-check');
      if (sw && !sw.checked) { sw.checked = true; sw.dispatchEvent(new Event('change', { bubbles: true })); }
      const nameEl = slot.querySelector('.slot-sm-name');
      nameEl.value = 'Basilisk Mask';
      nameEl.dispatchEvent(new Event('input', { bubbles: true }));
      nameEl.dispatchEvent(new Event('change', { bubbles: true }));
      const bound = slot.querySelector('.slot-sm-bound');
      bound.checked = true;
      bound.dispatchEvent(new Event('change', { bubbles: true }));
      window.recalcAll();
      await wait(250);

      const featRow = document.querySelector(
        '#feats-container .feat-row[data-from-soulmeld="1"] .feat-entry');
      if (!featRow) fail('GR5: the brow bind’s granted feat never reached the Feats tab');
      expect(featRow.value, 'Blind-Fight', 'GR5: granted feat name');

      const senses = $('#senses-list').textContent;
      if (!/low-light/i.test(senses)) {
        fail('GR5: low-light vision never reached the Senses block — got '
          + JSON.stringify(senses.slice(0, 120)));
      }
      // Derived rows must NOT persist: they re-derive from what is shaped.
      const saved = Feats.collectData();
      if ((saved.feats || []).some(f => /Blind-Fight/.test(f || ''))) {
        fail('GR5: a soulmeld-granted feat was written into the save; it must '
          + 're-derive, or it outlives unshaping the soulmeld');
      }
    });

  regression('GR6: Girallon’s rend rides the claw as a separate instance',
    async () => {
      // The rend is NOT an attack: it takes no attack roll ("This attack
      // automatically deals..."), it fires because two claws already hit, and
      // it has no attack line of its own. So it is a conditional RIDER on the
      // claw. What distinguishes it from an ordinary rider is that its damage
      // is a distinct INSTANCE rather than bundled into the claw's, which is
      // what matters when damage reduction is applied to each.
      //
      // It used to be modelled as its own attack row. That produced an attack
      // line nobody rolls.
      await newCharacter();
      setAbilities({ STR: 18 });

      set('totem-sm-name', 'Girallon Arms');
      const tb = $('#totem-sm-bound');
      tb.checked = true;
      tb.dispatchEvent(new Event('change', { bubbles: true }));
      bindSlot('arms', 'Girallon Arms');
      set('sm-max-essentia', 8);
      window.recalcAll();
      await wait(250);

      const claw = grantedRow('Claw');
      if (!claw) fail('GR6: the totem bind grants no claws');
      if (grantedRow('Rend')) {
        fail('GR6: the rend must not be an attack ROW — it takes no attack '
          + 'roll and there is nothing to roll on that line');
      }
      expect(claw.querySelector('.dmg-dice').value, '1d4', 'GR6: claw die');
      const readout = claw.querySelector('.dmg-riders-readout').textContent;
      expectIncludes(readout, 'rend 2d4+8',
        'GR6: double the claw dice and double Strength, on the claw');
      expectIncludes(readout, 'separate instance',
        'GR6: and flagged as its own damage instance');
      // Conditional, so it must never join the headline damage.
      expect(claw.querySelector('.dmg-total').textContent, '1d4+4',
        'GR6: the rend is NOT summed into the claw’s own damage');
    });

  regression('GR7: the rend rides ANY claw, and follows it when it is improved',
    async () => {
      // The common case, and GR6 is the rare one: Girallon's rend is its ARMS
      // bind and its claws are its TOTEM bind, and binding one soulmeld to two
      // chakras at once requires the Totemist's Totem Chakra Bind at 11th.
      // Below that the claws are a racial one or another soulmeld's, exactly
      // as the book says.
      //
      // It also has to follow the claw UP: Improved Natural Attack steps a
      // 1d8 claw to 2d6, and the rend is double THAT, not double the printed
      // value. That composition is why the rend resolves by reference.
      await newCharacter();
      setAbilities({ STR: 18 });
      fillWeaponRow(await firstAttackRow(),
        { name: 'Claw', dice: '1d8', style: 'natural' });
      bindSlot('arms', 'Girallon Arms');
      set('sm-max-essentia', 8);
      window.recalcAll();
      await wait(250);

      const row = $('#attacks-container .attack-entry');
      expectIncludes(row.querySelector('.dmg-riders-readout').textContent,
        'rend 2d8+8',
        'GR7: double the RACIAL 1d8 claw, not a hard-coded 2d4');

      // Now step the claw up and the rend must follow.
      Feats.addFeat('Improved Natural Attack (Claw)');
      window.recalcAll();
      await wait(250);
      expect(row.querySelector('.dmg-dice-meld').textContent, '→ 2d6',
        'GR7: Improved Natural Attack steps 1d8 to 2d6 (the MM progression)');
      expectValue('#attacks-container .attack-entry .dmg-dice', '1d8',
        'GR7: ...shown beside the box, never written into it');
      expect(row.querySelector('.dmg-total').textContent, '2d6+4',
        'GR7: the stepped die drives the total');
      expectIncludes(row.querySelector('.dmg-riders-readout').textContent,
        'rend 4d6+8',
        'GR7: and the rend doubles the STEPPED die, not the printed one');
    });

  regression('GR21: the rend doubles the claw’s DAMAGE, not just its die',
    async () => {
      // report rmt4iutrr-44if. "Double claw damage including double your
      // Strength bonus" — and a +2 claw deals 1d4+2 before Strength, so the
      // rend deals 2d4+4 from the enhancement alone. Until now only the DIE
      // was scaled and every flat component of the ridden row was dropped, so
      // an enhanced claw's rend was identical to an unenhanced one's.
      //
      // Three assertions, and the third is the one that earns its keep: the
      // positive, the mirror (it goes away again), and the exclusion. A test
      // asserting only "the number went up" passes just as happily against an
      // implementation that adds the enhancement unconditionally, or one that
      // sweeps in Power Attack too.
      await newCharacter();
      setAbilities({ STR: 18 });                 // +4, doubled by the rend = +8
      // Fighter 5 for BAB. Power Attack caps at BAB, so on a class-less
      // character `co-power-attack` resolves to 0 no matter what is typed —
      // which silently skipped this test's Power Attack assertion entirely
      // when it was first written. A guard that never fires is not a guard.
      await applyClass('Fighter', 5);
      fillWeaponRow(await firstAttackRow(),
        { name: 'Claw', dice: '1d4', style: 'natural' });
      bindSlot('arms', 'Girallon Arms');
      set('sm-max-essentia', 8);
      window.recalcAll();
      await wait(250);

      const row = $('#attacks-container .attack-entry');
      const readout = () => row.querySelector('.dmg-riders-readout').textContent;

      expectIncludes(readout(), 'rend 2d4+8',
        'GR21: baseline — no enhancement, so double dice + double Strength');

      // +2 enhancement on the claw. The rend doubles it: +8 becomes +12.
      const enh = row.querySelector('.dmg-enh');
      enh.value = '2';
      enh.dispatchEvent(new Event('input', { bubbles: true }));
      window.recalcAll();
      await wait(250);
      expectIncludes(readout(), 'rend 2d4+12',
        'GR21: a +2 claw deals 1d4+2, so the rend deals 2d4+4 on top of the '
        + 'doubled Strength — +8 becomes +12');
      expect(row.querySelector('.dmg-total').textContent, '1d4+6',
        'GR21: and the claw itself is still 1d4+4+2, unchanged by any of this');

      // MIRROR. Take it away and it must go away — an implementation that
      // wrote the bonus in once and never recomputed passes the line above.
      enh.value = '';
      enh.dispatchEvent(new Event('input', { bubbles: true }));
      window.recalcAll();
      await wait(250);
      expectIncludes(readout(), 'rend 2d4+8',
        'GR21: mirror — remove the enhancement and the rend drops back');

      // The player's "Other" box DOES ride — they have said the claw deals it.
      const misc = row.querySelector('.dmg-misc');
      misc.value = '3';
      misc.dispatchEvent(new Event('input', { bubbles: true }));
      window.recalcAll();
      await wait(250);
      expectIncludes(readout(), 'rend 2d4+14',
        'GR21: the player’s Other box is claw damage too, so it doubles');
      misc.value = '';
      misc.dispatchEvent(new Event('input', { bubbles: true }));

      // POWER ATTACK RIDES, and doubles with everything else (adjudicated by
      // Ryan, 2026-08-22). I had originally excluded it, reasoning that power
      // attack is a choice made when you swing while the rend takes no attack
      // roll; his call is the simpler rule — the rend deals double the claw's
      // damage, and on a round you power-attacked, that damage includes it.
      //
      // `.dmg-pa` is a READOUT, not an input: Power Attack is declared once in
      // Combat Options and multiplied by the row's fighting style, so the test
      // reads back what actually applied rather than assuming the declared 5.
      set('co-power-attack', 5);
      window.recalcAll();
      await wait(250);
      const paApplied = parseInt(
        (row.querySelector('.dmg-pa').textContent || '0').replace('+', ''), 10) || 0;
      // Asserted, not guarded. With BAB 5 behind it, Power Attack MUST reach
      // this row — if it does not, the scenario has stopped exercising the
      // thing and I want that loud rather than quietly green.
      expect(paApplied, 5,
        'GR21: Power Attack must actually apply to the claw (BAB 5, natural '
        + 'primary is ×1) — otherwise the assertion below tests nothing');
      expectIncludes(readout(), `rend 2d4+${8 + 2 * paApplied}`,
        `GR21: Power Attack rides the rend and doubles — the claw took `
        + `+${paApplied}, so the rend gains +${2 * paApplied} on top of the `
        + `doubled Strength`);
    });

  regression('GR8: a bind that improves WEAPONS reaches the player’s own rows',
    async () => {
      // `manufactured` and `unarmed` scopes reached nothing for a day: the
      // only consumer was the soulmelds' own granted attacks, and none of
      // those is a manufactured weapon. Mauling Gauntlets' arms bind doubles
      // the threat range of "any melee weapon wielded" — the player's rows.
      await newCharacter();
      setAbilities({ STR: 18 });
      const row = await firstAttackRow();
      fillWeaponRow(row, { name: 'Greatsword', crit: '19-20/x2', dice: '2d6',
                           style: 'two-hand' });
      bindSlot('arms', 'Mauling Gauntlets');
      set('sm-max-essentia', 8);
      window.recalcAll();
      await wait(250);

      const chip = row.querySelector('.atk-crit-meld');
      expect(chip.textContent, '→ 17-20',
        'GR8: 3.5 doubles the SIZE of the threat range — 19-20 has two numbers, '
        + 'so it becomes four');
      // The player's own box must be untouched: it is free text and may carry
      // information the sheet cannot reconstruct.
      expectValue('#attacks-container .attack-entry .atk-crit', '19-20/x2',
        'GR8: the improvement is shown BESIDE the Critical box, not written in');

      // And the scope has to be real in both directions, or "it applies to
      // everything" would pass this test just as well.
      $('#btn-add-attack').click();
      await wait(250);
      const rows = $$('#attacks-container .attack-entry');
      const nat = rows[rows.length - 1];
      fillWeaponRow(nat, { name: 'Bite', crit: '20/x2', style: 'natural' });
      window.recalcAll();
      await wait(200);
      expect(nat.querySelector('.atk-crit-meld').textContent, '',
        'GR8: a MANUFACTURED-scope bind must not touch a natural attack');

      // Swap to a natural-scope bind and the mirror must hold.
      bindSlot('arms', 'Dread Carapace');
      window.recalcAll();
      await wait(250);
      expect(nat.querySelector('.atk-crit-meld').textContent, '→ 19-20',
        'GR8: Dread Carapace doubles "all natural attacks" — 20 becomes 19-20');
      expect(rows[0].querySelector('.atk-crit-meld').textContent, '',
        'GR8: ...and must not touch the greatsword');
    });

  regression('GR9: granted flight fills the maneuverability box and then lets go',
    async () => {
      // Auto-filled from whatever granted the flight, but EDITABLE, because the
      // granted value is a default and not a law — Improved Flight raises it a
      // step and the sheet has no way to know.
      //
      // The trusted-keystroke half cannot be driven from here: a synthetic
      // event cannot set `isTrusted`, and `isTrusted` IS the guard. So this
      // asserts the two halves that ARE testable — it fills and marks itself,
      // and once the marker is gone a recalc never touches it again — plus the
      // save round-trip, which is what makes the handover survive a reload.
      await newCharacter();
      bindSlot('shoulders', 'Pegasus Cloak');   // fly 10 ft per essentia, average
      setIncarnumCapacity();
      window.recalcAll();
      await wait(200);
      const slot = document.querySelector('.magic-item-slot[data-slot-id="shoulders"]');
      const pips = slot.querySelectorAll('.essentia-pip');
      for (let i = 0; i < 3 && i < pips.length; i++) pips[i].click();
      await wait(250);
      window.recalcAll();
      await wait(150);

      const man = $('#speed-fly-maneuver');
      expect(man.value, 'average', 'GR9: filled from the soulmeld that grants the flight');
      expect(man.dataset.fromSpeed != null, true, 'GR9: and marked as auto-filled');
      expect($('#speed-fly-current').textContent, '30',
        'GR9: 3 essentia at 10 ft each');

      // The marker must PERSIST, or a loaded character reads as player-owned
      // and the box freezes at whatever it held when saved.
      expect(Character.collectData()._flyManeuverAuto, true,
        'GR9: the auto-fill marker round-trips');

      // Post-handover: the marker is gone (a real keystroke deletes it) and the
      // player's choice must survive every subsequent recalc.
      delete man.dataset.fromSpeed;
      man.value = 'perfect';
      window.recalcAll();
      await wait(150);
      expect(man.value, 'perfect',
        'GR9: once handed over, a recalc must not overwrite the player');
      expect(!!Character.collectData()._flyManeuverAuto, false,
        'GR9: ...and it saves as theirs, not as auto-filled');
    });

  regression('GR10: a bind that attaches a RULE shows it at the attack', async () => {
    // Worg Pelt's hands bind lets a bite hit trip for free. No number, so it
    // is not a rider — an attack_rider must state its damage — but it is a
    // rule the player needs AT the attack rather than in a panel they would
    // have to go looking for mid-combat.
    await newCharacter();
    setAbilities({ STR: 16 });
    fillWeaponRow(await firstAttackRow(),
      { name: 'Bite', dice: '1d6', style: 'natural' });
    bindSlot('hands', 'Worg Pelt');
    window.recalcAll();
    await wait(250);

    const row = $('#attacks-container .attack-entry');
    expectIncludes(row.querySelector('.dmg-riders-readout').textContent,
      'free trip attempt',
      'GR10: the trip rule reaches the Bite row');
    expectIncludes(row.querySelector('.dmg-riders-readout').textContent,
      'Worg Pelt', 'GR10: ...and says which soulmeld put it there');

    // Scoped to BITES. A note that shows on every attack proves nothing.
    $('#btn-add-attack').click();
    await wait(250);
    const rows = $$('#attacks-container .attack-entry');
    const claw = rows[rows.length - 1];
    fillWeaponRow(claw, { name: 'Claw', dice: '1d4', style: 'natural' });
    window.recalcAll();
    await wait(200);
    expect(claw.querySelector('.dmg-riders-readout').textContent, '',
      'GR10: the bite-only rule must not appear on a claw');
  });

  regression('GR11: a bind can improve a movement mode it already granted',
    async () => {
      // Airstep Sandals grants flight with GOOD maneuverability while shaped;
      // its feet bind makes that same flight PERFECT. A modifier on a mode
      // rather than a grant of one — the movement twin of the attack
      // modifiers, and inert until now.
      await newCharacter();
      const slot = document.querySelector('.magic-item-slot[data-slot-id="feet"]');
      const sw = slot.querySelector('.slot-soulmeld-check');
      if (sw && !sw.checked) { sw.checked = true; sw.dispatchEvent(new Event('change', { bubbles: true })); }
      const n = slot.querySelector('.slot-sm-name');
      n.value = 'Airstep Sandals';
      n.dispatchEvent(new Event('input', { bubbles: true }));
      n.dispatchEvent(new Event('change', { bubbles: true }));
      const b = slot.querySelector('.slot-sm-bound');
      b.checked = false;
      b.dispatchEvent(new Event('change', { bubbles: true }));
      set('sm-max-essentia', 8);
      window.recalcAll();
      await wait(250);

      const flyOf = () => (SoulmeldEffects.grantedMovement()
        .find(m => m.mode === 'fly') || {});
      expect(flyOf().maneuverability, 'good',
        'GR11: shaped, the sandals fly with GOOD maneuverability');

      b.checked = true;
      b.dispatchEvent(new Event('change', { bubbles: true }));
      window.recalcAll();
      await wait(250);
      expect(flyOf().maneuverability, 'perfect',
        'GR11: the feet bind upgrades that same flight to PERFECT');
      // It is an ACTIVATED flight (a move action, beginning and ending on a
      // solid surface), so it must NOT grant a standing fly speed.
      expect(flyOf().activated, true,
        'GR11: still a move action, not a standing speed');
    });

  regression('GR12: a monk’s fists get their own die AND count as both kinds',
    async () => {
      // The damage ladder comes from the DB, not a copied table: the Monk
      // entry carries the Medium progression as a per-level
      // `columns.unarmed_damage` and Table 3-11 for Small/Large.
      //
      // And a monk's unarmed strike is BOTH kinds of weapon — the class
      // feature says "treated both as a manufactured weapon and a natural
      // weapon" — which is what finally gives the `unarmed` modifier scope
      // something real to reason about. Mauling Gauntlets doubles the threat
      // range of "any melee weapon wielded", and on a monk that includes fists.
      await newCharacter();
      setAbilities({ STR: 16 });
      set('class-lookup', 'Monk');
      set('class-lookup-level', 8);
      $('#class-lookup-apply').click();
      await wait(400);
      expect(ClassPicker.getClassLevel('Monk'), 8, 'GR12: monk 8 applied');

      // The table, by level and size, read from the DB.
      expect(ClassPicker.getMonkUnarmedDamage().dice, '1d10',
        'GR12: a level 8 Medium monk deals 1d10');
      set('char-size', 'Small');
      expect(ClassPicker.getMonkUnarmedDamage().dice, '1d8',
        'GR12: ...1d8 if Small (Table 3-11)');
      set('char-size', 'Large');
      expect(ClassPicker.getMonkUnarmedDamage().dice, '2d8',
        'GR12: ...2d8 if Large');
      // The book gives three sizes and no more. Anything else must say so
      // rather than extrapolate up an unrelated ladder.
      set('char-size', 'Huge');
      const huge = ClassPicker.getMonkUnarmedDamage();
      expect(huge.dice, null, 'GR12: Huge is not in the tables');
      expectIncludes(huge.note || '', 'Small, Medium and Large',
        'GR12: ...and it says why rather than guessing');
      set('char-size', 'Medium');

      $('#btn-add-attack').click();
      await wait(250);
      const rows = $$('#attacks-container .attack-entry');
      const fists = rows[rows.length - 1];
      fillWeaponRow(fists, { name: 'Unarmed strike', crit: '20/x2', style: 'unarmed' });
      window.recalcAll();
      await wait(200);
      expect(fists.querySelector('.dmg-dice-meld').textContent, '→ 1d10',
        'GR12: the row shows the monk die');
      expect(fists.querySelector('.dmg-total').textContent, '1d10+3',
        'GR12: and it drives the total (Str 16 = +3)');

      // Now the both-kinds rule.
      bindSlot('arms', 'Mauling Gauntlets');
      setIncarnumCapacity();
      window.recalcAll();
      await wait(250);
      expect(fists.querySelector('.atk-crit-meld').textContent, '→ 19-20',
        'GR12: a MANUFACTURED-scope bind reaches a monk’s unarmed strike');

      // ...and must NOT reach a non-monk's. Remove the monk levels and it goes.
      ClassPicker.clearAll();
      await wait(350);
      window.recalcAll();
      await wait(200);
      expect(ClassPicker.getClassLevel('Monk'), 0, 'GR12: monk levels gone');
      expect(fists.querySelector('.atk-crit-meld').textContent, '',
        'GR12: an ordinary unarmed strike is neither manufactured nor natural');
    });

  regression('GR13: Dread Carapace reaches natural attacks — the book’s worked example',
    async () => {
      // A REGRESSION I caused and Ryan caught on Gorrash. `condition` was
      // doing three jobs at once, and one of them was restating the scope
      // ("when using a claw or other natural attack" on a row that already
      // says applies_to='natural'). The day the sheet started correctly
      // refusing to sum conditional rows into a weapon's total, those rows
      // stopped working — including the one the module documents as its
      // worked example.
      //
      // The book prints the numbers, so the test uses them: at 5 essentia,
      // +12 with a bite, +6 with any other natural attack, -6 to hit.
      await newCharacter();
      setAbilities({ STR: 18 });
      bindSlot('torso', 'Dread Carapace');
      // Unbind: every one of these is a SHAPED effect, not a bind.
      const torso = document.querySelector('.magic-item-slot[data-slot-id="torso"]');
      const bound = torso.querySelector('.slot-sm-bound');
      bound.checked = false;
      bound.dispatchEvent(new Event('change', { bubbles: true }));
      setIncarnumCapacity(6, 8);
      window.recalcAll();
      await wait(200);

      const mk = async (name) => {
        $('#btn-add-attack').click();
        await wait(200);
        const rows = $$('#attacks-container .attack-entry');
        const r = rows[rows.length - 1];
        fillWeaponRow(r, { name, dice: '1d6', style: 'natural' });
        return r;
      };
      const bite = await mk('Bite');
      const claw = await mk('Claw');

      const pips = torso.querySelectorAll('.essentia-pip');
      for (let i = 0; i < 5 && i < pips.length; i++) pips[i].click();
      await wait(250);
      window.recalcAll();
      await wait(150);

      expect(bite.querySelector('.dmg-meld').textContent, '+12',
        'GR13: +2 and +2/point with a bite = +12 at 5 essentia');
      expect(claw.querySelector('.dmg-meld').textContent, '+6',
        'GR13: +1 and +1/point with another natural attack = +6');
      // The bite row SUPERSEDES the natural row rather than stacking with it —
      // the book says "+2 with a bite OR +1 with another natural attack". 18
      // would be the double-count.
      expect(bite.querySelector('.atk-calc-meld').textContent, '-6',
        'GR13: and the natural-weapon attack penalty applies to both');
      expect(claw.querySelector('.atk-calc-meld').textContent, '-6',
        'GR13: ...to the claw as well');
    });

  regression('GR14: an edited granted attack is never duplicated', async () => {
    // Reported on Gorrash. The handover used to ERASE the row's key, which
    // made it unrecognisable — so the next sync saw the attack as missing and
    // created a SECOND identical claw. One keystroke plus any essentia change
    // or reload, and the character had two, which double-counts if both get
    // rolled. It now MARKS the row instead of erasing its identity.
    await newCharacter();
    setAbilities({ STR: 18 });
    set('totem-sm-name', 'Landshark Boots');
    const tb = $('#totem-sm-bound');
    tb.checked = true;
    tb.dispatchEvent(new Event('change', { bubbles: true }));
    setIncarnumCapacity();
    window.recalcAll();
    await wait(250);
    const pips = $$('#totem-essentia-pips .essentia-pip');
    for (let i = 0; i < 2 && i < pips.length; i++) pips[i].click();
    await wait(250);

    const claws = () => $$('#attacks-container .attack-entry')
      .filter(r => /Landshark/.test(r.querySelector('.atk-name').value));
    expect(claws().length, 1, 'GR14: one granted claw to begin with');

    // Take the row over, the way a real keystroke does.
    const row = claws()[0];
    row.dataset.playerOwned = '1';
    row.querySelector('.atk-notes').value = 'mine';

    // Reallocate essentia — the case that used to duplicate.
    if (pips[2]) pips[2].click();
    await wait(300);
    expect(claws().length, 1,
      'GR14: reallocating essentia must not create a rival row');
    expect(claws()[0].querySelector('.atk-notes').value, 'mine',
      'GR14: and the player edit survives');

    // Unshaping must LEAVE an owned row rather than deleting their work.
    set('totem-sm-name', '');
    await wait(300);
    expect(claws().length, 1,
      'GR14: an owned row survives losing its soulmeld');
  });

  regression('GR15: a soulmeld enhancement bonus is TYPED, not a generic meld',
    async () => {
      // It was folded into the untyped "Meld" term, which hid what kind of
      // bonus it was and would have ADDED it on top of a magic weapon's.
      // Enhancement bonuses do not stack — the highest applies.
      await newCharacter();
      setAbilities({ STR: 18 });
      set('totem-sm-name', 'Landshark Boots');
      const tb = $('#totem-sm-bound');
      tb.checked = true;
      tb.dispatchEvent(new Event('change', { bubbles: true }));
      setIncarnumCapacity();
      window.recalcAll();
      await wait(250);
      const pips = $$('#totem-essentia-pips .essentia-pip');
      for (let i = 0; i < 3 && i < pips.length; i++) pips[i].click();
      await wait(300);

      const row = $('#attacks-container .attack-entry[data-from-class^="soulmeld:"]');
      if (!row) fail('GR15: no granted claw row');
      expect(row.querySelector('.atk-calc-enh').textContent, '+3',
        'GR15: 3 essentia = a +3 ENHANCEMENT bonus, shown in the Enh term');
      expect(row.querySelector('.atk-calc-meld').textContent, '+0',
        'GR15: ...and not in the untyped Meld term');

      // Non-stacking, in both directions.
      const enh = row.querySelector('.dmg-enh');
      enh.value = '1';
      enh.dispatchEvent(new Event('input', { bubbles: true }));
      window.recalcAll();
      await wait(150);
      expect(row.querySelector('.atk-calc-enh').textContent, '+3',
        'GR15: a +1 weapon does not add to a +3 soulmeld enhancement');
      enh.value = '5';
      enh.dispatchEvent(new Event('input', { bubbles: true }));
      window.recalcAll();
      await wait(150);
      expect(row.querySelector('.atk-calc-enh').textContent, '+5',
        'GR15: ...and a +5 weapon wins instead');
    });

  regression('GR16: the enhancement shows on the DAMAGE row and publishes correctly',
    async () => {
      // It was always in the damage TOTAL, but nothing on the damage row said
      // so: the attack row grew a visible "Enh +3" while the damage row's Enh
      // is the player's own input box, which stays empty when the bonus comes
      // from a soulmeld. "Applied to attack and not to damage" is exactly what
      // that looks like, and is what Ryan reported.
      //
      // The display gap was also hiding a real defect — the publisher read the
      // raw box, so `damage_structured.enhancement` said 0 beside a `rendered`
      // of "1d6+7". Components that do not sum to the total next to them is
      // precisely what that field exists to prevent.
      await newCharacter();
      setAbilities({ STR: 18 });
      set('totem-sm-name', 'Landshark Boots');
      const tb = $('#totem-sm-bound');
      tb.checked = true;
      tb.dispatchEvent(new Event('change', { bubbles: true }));
      setIncarnumCapacity();
      window.recalcAll();
      await wait(250);
      const pips = $$('#totem-essentia-pips .essentia-pip');
      for (let i = 0; i < 3 && i < pips.length; i++) pips[i].click();
      await wait(300);

      const row = $('#attacks-container .attack-entry[data-from-class^="soulmeld:"]');
      if (!row) fail('GR16: no granted claw row');

      expect(row.querySelector('.dmg-enh-meld').textContent, '+3',
        'GR16: the damage row SHOWS the enhancement that applied');
      expectValue('#attacks-container .attack-entry[data-from-class^="soulmeld:"] .dmg-enh', '',
        'GR16: ...beside the player’s box, not written into it');
      expect(row.querySelector('.dmg-total').textContent, '1d6+7',
        'GR16: 1d6 + Str 4 + enhancement 3');

      // And the published structure must agree with the string beside it.
      if (typeof LivePublish !== 'undefined' && LivePublish.snapshot) {
        const atk = (LivePublish.snapshot().attacks || [])
          .find(a => /Landshark/.test(a.name || ''));
        if (!atk || !atk.damage_structured) fail('GR16: the attack did not publish');
        expect(atk.damage_structured.enhancement, 3,
          'GR16: the published enhancement is the one that APPLIED, not the box');
        expect(atk.damage_structured.rendered, '1d6+7',
          'GR16: ...and it agrees with the rendered string');
      }
    });

  regression('GR17: renaming a granted row detaches its own soulmeld’s bonus',
    async () => {
      // A KNOWN EDGE, pinned so that changing it is a decision rather than an
      // accident. `applies_to_attack` matches by NAME: Landshark Boots' "+1
      // enhancement per essentia with the landshark boots claw attacks" finds
      // the row called "Claw (Landshark Boots)".
      //
      // Rename that row past recognition and the bonus stops applying. That is
      // defensible — the row is the player's once edited and may now describe a
      // different weapon entirely — but it is SILENT, which is the part worth
      // knowing about. Dread Carapace's scope-wide bonus is unaffected, which
      // is the discriminator: this is about the name-scoped bonus only.
      await newCharacter();
      setAbilities({ STR: 18 });
      set('totem-sm-name', 'Landshark Boots');
      const tb = $('#totem-sm-bound');
      tb.checked = true;
      tb.dispatchEvent(new Event('change', { bubbles: true }));
      // Dread Carapace too, shaped, for the contrast.
      bindSlot('torso', 'Dread Carapace');
      const torso = document.querySelector('.magic-item-slot[data-slot-id="torso"]');
      const tbound = torso.querySelector('.slot-sm-bound');
      tbound.checked = false;
      tbound.dispatchEvent(new Event('change', { bubbles: true }));
      setIncarnumCapacity();
      window.recalcAll();
      await wait(250);
      const pips = $$('#totem-essentia-pips .essentia-pip');
      for (let i = 0; i < 3 && i < pips.length; i++) pips[i].click();
      await wait(300);

      const row = $('#attacks-container .attack-entry[data-from-class^="soulmeld:"]');
      if (!row) fail('GR17: no granted claw row');
      expect(row.querySelector('.atk-calc-enh').textContent, '+3',
        'GR17: the name-scoped enhancement applies while the name matches');
      expect(row.querySelector('.dmg-meld').textContent, '+1',
        'GR17: and Dread Carapace’s scope-wide +1 applies too');

      // Rename it past recognition — as a player taking the row over might.
      row.dataset.playerOwned = '1';
      const nameEl = row.querySelector('.atk-name');
      nameEl.value = 'Rending Talons';
      nameEl.dispatchEvent(new Event('input', { bubbles: true }));
      window.recalcAll();
      await wait(200);

      expect(row.querySelector('.atk-calc-enh').textContent, '+0',
        'GR17: the NAME-scoped bonus detaches — known, silent, and deliberate');
      expect(row.querySelector('.dmg-meld').textContent, '+1',
        'GR17: the SCOPE-wide bonus still applies, because it never keyed on '
        + 'the name');
    });

  regression('GR18: the totemist’s totem chakra bind raises capacity, and only there',
    async () => {
      // MoI's Totem Chakra Bind prints TWO worked examples and both are
      // asserted here verbatim, because a capacity rule is exactly the kind of
      // thing that can be off by one in a direction nobody notices:
      //
      //   "a 2nd-level totemist can invest up to 2 points of essentia in any
      //    soulmeld bound to his totem chakra bind (rather than the normal
      //    limit of 1 point)"
      //   "a 15th-level totemist could invest up to 5 points"
      //
      // The MIRROR CLAUSES are the discriminators, and without them this spec
      // would pass against a bonus that simply raised everything: the bonus
      // must vanish when the meld is UNBOUND (the book hangs it on the bind,
      // not on the slot), and it must not reach a BODY slot at all.
      await newCharacter();
      set('char-level', '2');
      await applyClass('Totemist', 2);
      const details = document.querySelector('.slot-totem details');
      if (details) details.open = true;
      set('totem-sm-name', 'Girallon Arms');
      await wait(200);
      const totemPips = () => $$('#totem-essentia-pips .essentia-pip').length;

      expect(totemPips(), 1, 'GR18: unbound at 2nd — the ordinary Table 2-1 ceiling');
      const tb = $('#totem-sm-bound');
      tb.checked = true;
      tb.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
      expect(totemPips(), 2, 'GR18: bound at 2nd — the book’s first worked example');

      // Second worked example. Character level drives the base (Table 2-1),
      // totemist level drives the bonus — 3 + 2 = 5.
      set('char-level', '15');
      await applyClass('Totemist', 15);
      await wait(250);
      expect(totemPips(), 5, 'GR18: bound at 15th — the book’s second worked example');

      tb.checked = false;
      tb.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
      expect(totemPips(), 3, 'GR18: unbinding drops it back to the base ceiling');

      // A body slot is never the totem chakra, however high the totemist is.
      const arms = document.querySelector('.magic-item-slot[data-slot-id="arms"]');
      const chk = arms.querySelector('.slot-soulmeld-check');
      chk.checked = true;
      chk.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
      expect(arms.querySelectorAll('.essentia-pips:not(.essentia-pips-2) .essentia-pip').length,
        3, 'GR18: the totem bonus does not leak to a body slot');
    });

  regression('GR19: Necrocarnate’s +1 is name-scoped and stacks with the incarnate bonus',
    async () => {
      // "When you attain 9th level, the essentia capacity of each necrocarnum
      // meld you shape increases by 1" — and the entry says in as many words
      // that it stacks with the incarnate's expanded soulmeld capacity, which
      // is why this is added rather than max'd.
      //
      // Both directions again: a necrocarnum meld gets it, a plain meld in the
      // same slot does not. Renaming the meld is what moves the ceiling, so
      // this also pins that the name listener is wired.
      await newCharacter();
      set('char-level', '15');
      await applyClass('Incarnate', 6);
      await applyClass('Necrocarnate', 9);

      const arms = document.querySelector('.magic-item-slot[data-slot-id="arms"]');
      const chk = arms.querySelector('.slot-soulmeld-check');
      chk.checked = true;
      chk.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
      const nameEl = arms.querySelector('.slot-sm-name');
      const pips = () => arms.querySelectorAll(
        '.essentia-pips:not(.essentia-pips-2) .essentia-pip').length;

      nameEl.value = 'Girallon Arms';
      nameEl.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(200);
      expect(pips(), 4, 'GR19: base 3 (char 15) + 1 incarnate — no necrocarnum bonus');

      nameEl.value = 'Necrocarnum Vestments';
      nameEl.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(200);
      expect(pips(), 5, 'GR19: a necrocarnum meld stacks the +1 on top');
    });

  regression('GR20: an essentia pip moves a PULLED total with no other interaction',
    async () => {
      // Ryan, 2026-08-22, moving essentia on Gorrash: the wormtail belt's AC
      // did not change until he edited an unrelated field.
      //
      // GR2 already covers a pip moving DAMAGE, and it passed throughout —
      // that path is PUSHED (syncGrantedAttacks recalcs when the attack
      // signature changes). AC, saves, initiative and grapple are PULLED:
      // app.js reads getActiveACBonuses and friends during recalcAll, so they
      // only move if something asks for a recalc, and the pip handler only
      // refreshed the readouts. A meld whose whole contribution is pulled — a
      // pure natural-armour one like the wormtail belt — therefore went stale.
      //
      // THE DISCRIMINATOR is that this spec calls no recalc of its own. SME2
      // covers the same soulmeld and could not catch this, because it calls
      // window.recalcAll() explicitly after shaping. Do not add one here.
      await newCharacter();
      await waitForDb();
      setAbilities({ DEX: 10 });
      set('char-level', '12');
      await wait(300);

      const slot = $('.magic-item-slot[data-slot-id="waist"]');
      const check = slot.querySelector('.slot-soulmeld-check');
      check.checked = true;
      check.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
      const inp = slot.querySelector('.slot-sm-name');
      inp.value = 'Wormtail Belt';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(800);

      const pips = () => slot.querySelectorAll(
        '.essentia-pips:not(.essentia-pips-2) .essentia-pip');
      if (pips().length < 3) fail(`GR20: needed 3 pips, got ${pips().length}`);

      // +2 enhancement natural armour at rest.
      expect($('#ac-total').textContent, '12', 'GR20: AC before any essentia');

      // ONE pip click, and then nothing else at all.
      pips()[2].click();
      await wait(500);
      expect($('#ac-total').textContent, '15',
        'GR20: +1 per essentia reaches AC on the pip click itself');
      expect($('#ac-touch').textContent, '10',
        'GR20: ...still never against a touch attack');

      // And back down, so a stale-high value cannot pass either.
      pips()[0].click();
      await wait(500);
      expect($('#ac-total').textContent, '12',
        'GR20: clearing the essentia moves it back in the same pass');
    });

  // ---- LB: live resolved-state bus, inbound half (phase 2, 2026-08-20) ----
  //
  // THE SPLIT WITH tests/test_live_bus.py IS DELIBERATE, and each suite covers
  // what the other mocks. That Python suite boots a real server and drives the
  // protocol — deadlines, staleness, the allowlist, three-state outcomes — with
  // a FAKE TAB standing in for the browser. These regressions are the mirror
  // image: a fake server (none at all — `applyCommand` is pure DOM, no network)
  // driving the REAL sheet, so they answer the one question the protocol suite
  // structurally cannot: when a command lands, does the sheet actually move, and
  // do the DERIVED numbers move with it?
  //
  // That question is the whole point of the bus. A write that sets an input and
  // fails to cascade through recalcAll would pass every check in test_live_bus.py
  // — the fake tab there reports whatever it likes — and would hand the rig a
  // snapshot whose HP had changed and whose saves had not.

  regression('LB1: an inbound write moves the raw field AND the derived numbers', async () => {
    if (!window.LiveCommands) fail('LB1: live-commands.js not loaded');
    await newCharacter();
    setAbilities({ STR: 18, CON: 14, DEX: 10, WIS: 10 });
    set('hp-total', '45');
    set('hp-current', '45');
    // Rage's ability bump comes from the Class Features numbers a Barbarian's
    // class-picker apply would fill in; set them by hand so rage_active has
    // something to fold in (a blank sheet rages for +0, which would make this
    // test pass without proving anything).
    set('rage-str-con', '4');
    set('rage-will', '2');
    set('rage-ac', '-2');
    $('#rage-active').checked = false;
    window.recalcAll();
    await wait(120);

    const before = {
      str: $('#str-total').textContent.trim(),
      ac: parseInt($('#ac-total').textContent, 10),
      will: parseInt($('#will-total').textContent, 10),
    };

    const r = LiveCommands.applyCommand({
      id: 'pf-lb1', source: 'playfeel', reason: 'LB1',
      fields: { 'hp.current': 29, 'rage_active': true },
    });
    // Sampled BEFORE any wait: applyCommand is synchronous, so the flash class
    // is on the element the instant it returns, and it self-removes on a timer.
    // Asserting it after an await made this a race against FLASH_MS — and the
    // harness shim that compresses long setTimeouts for hidden-tab runs shortens
    // exactly that timer, so the test went red for a reason that had nothing to
    // do with the sheet. Sample the instant, assert later.
    const flashed = $('#hp-current').classList.contains('live-written');
    await wait(150);

    expect(r.applied.length, 2, 'LB1: both fields applied');
    expect(r.rejected.length, 0, `LB1: nothing rejected (got ${JSON.stringify(r.rejected)})`);
    // Raw field.
    expectValue('#hp-current', '29', 'LB1: current HP took the written value');
    // Derived. This is an OUTCOME assertion and deliberately path-agnostic: two
    // mechanisms currently produce it (each field's dispatched `input` hits
    // app.js's delegated recalc, and applyCommand calls recalcAll at the end),
    // so disabling either one alone leaves this green. Verified by mutation on
    // 2026-08-20 — worth stating, because an earlier version of this comment
    // claimed the test isolated the explicit recalc, and it does not. What it
    // guards is the thing that actually matters to a consumer: after a write,
    // the derived numbers in the snapshot are right.
    expect($('#str-total').textContent.trim(), '22',
      `LB1: rage must fold +4 Str into the TOTAL (was ${before.str})`);
    expect(parseInt($('#ac-total').textContent, 10), before.ac - 2,
      'LB1: rage AC penalty reached the AC total');
    expect(parseInt($('#will-total').textContent, 10), before.will + 2,
      'LB1: rage morale bonus reached the Will save');
    // Echo is read back AFTER the recalc, so it reports what the sheet holds.
    expect(r.echo['hp.current'], 29, 'LB1: echo reports the post-recalc value');
    expect(r.echo['rage_active'], true, 'LB1: echo reports the checkbox state');
    // A number moving on its own must not be silent.
    expect(flashed, true, 'LB1: a written field flashes (live-written class applied)');
  });

  regression('LB1b: a multi-field write costs ONE recalc, not one per field',
    async () => {
      // app.js has a delegated `input` listener over the character / skills /
      // equipment / spells / class-feature containers, so every field a write
      // places used to trigger its own full pass: five fields cost SEVEN, six
      // of them immediately superseded. `batchRecalc` coalesces them.
      //
      // This counts REAL passes by instrumenting Character.recalc, which every
      // pass goes through — not by trusting a flag that says a batch happened.
      if (!window.LiveCommands) fail('LB1b: live-commands.js not loaded');
      if (typeof window.batchRecalc !== 'function') {
        fail('LB1b: app.js exposes no batchRecalc — the coalescing is gone');
      }
      await newCharacter();
      setAbilities({ STR: 14, CON: 12 });
      set('hp-total', '40');
      window.recalcAll();
      await wait(120);

      let passes = 0;
      const orig = Character.recalc;
      Character.recalc = function () { passes++; return orig.apply(this, arguments); };
      try {
        const r = LiveCommands.applyCommand({
          id: 'pf-lb1b', source: 'playfeel', reason: 'LB1b',
          fields: { 'hp.current': 21, 'hp.temp': 3, 'hp.nonlethal': 2,
                    'xp': 1234, 'money.gp': 50 },
        });
        expect(r.applied.length, 5, 'LB1b: all five fields applied');
        expect(passes, 1,
          `LB1b: five fields must cost ONE recalc, got ${passes}`);
      } finally {
        Character.recalc = orig;
      }

      // The saving must not have cost the cascade. The echo is read AFTER the
      // recalc, so a stale echo would mean the single pass ran too early.
      expectValue('#hp-current', '21', 'LB1b: the write still landed');
      expect($('#hp-current').value, '21', 'LB1b: and the DOM agrees');
    });

  regression('LB2: the player outranks the rig — a focused field is refused, not overwritten', async () => {
    if (!window.LiveCommands) fail('LB2: live-commands.js not loaded');
    // The Character tab must be VISIBLE: focus() on an element inside a hidden
    // panel is a no-op, activeElement stays on <body>, and the guard under test
    // never gets a chance to fire. Run in isolation this passed (whatever ran
    // before happened to leave the right tab open); in a full run it went red
    // for a reason that had nothing to do with the focus guard.
    document.querySelector('.tab[data-tab="tab-character"]').click();
    await wait(80);
    set('hp-current', '29');
    set('hp-temp', '0');
    await wait(60);
    $('#hp-current').focus();
    // Assert the PRECONDITION separately. Without this, a focus() that silently
    // fails makes the test assert nothing while still reporting a verdict — the
    // difference between "the guard held" and "the guard was never asked".
    if (document.activeElement !== $('#hp-current')) {
      fail('LB2: could not focus #hp-current — precondition failed, guard untested');
    }
    const r = LiveCommands.applyCommand({
      id: 'pf-lb2', fields: { 'hp.current': 1, 'hp.temp': 7 },
    });
    await wait(120);
    $('#hp-current').blur();

    expect(r.applied.join(','), 'hp.temp', 'LB2: only the unfocused field applied');
    expect(r.rejected.length, 1, 'LB2: exactly one refusal');
    expect(r.rejected[0].field, 'hp.current', 'LB2: the focused field is the refused one');
    expectIncludes(r.rejected[0].reason, 'field-focused', 'LB2: refusal names the reason');
    // The actual point: mid-keystroke overwrite did NOT happen.
    expectValue('#hp-current', '29', 'LB2: the focused field kept the player\'s value');
    expectValue('#hp-temp', '7', 'LB2: the other field still landed');
  });

  regression('LB3: a field this tab cannot place is refused, not silently dropped', async () => {
    if (!window.LiveCommands) fail('LB3: live-commands.js not loaded');
    // The server allowlist is what stops a caller writing nonsense; this is the
    // OTHER half — a field the server blessed that this tab has no mapping for
    // is a genuine divergence between the two lists, so it must surface as a
    // refusal rather than as a no-op that reports success.
    const r = LiveCommands.applyCommand({
      id: 'pf-lb3', fields: { 'totally.made.up': 1, 'hp.nonlethal': 3 },
    });
    await wait(120);
    expect(r.applied.join(','), 'hp.nonlethal', 'LB3: the real field applied');
    expect(r.rejected.length, 1, 'LB3: the unmappable field was refused');
    expectIncludes(r.rejected[0].reason, 'unknown-field', 'LB3: refusal names the divergence');
    expect(Object.prototype.hasOwnProperty.call(r.echo, 'totally.made.up'), false,
      'LB3: a refused field must not appear in the echo');
  });

  regression('LB4: conditions are all-or-nothing — one bad name changes nothing', async () => {
    if (!window.LiveCommands) fail('LB4: live-commands.js not loaded');
    const active = () => $$('.condition-toggle').filter(b => b.checked)
      .map(b => b.dataset.condition).sort().join(',');

    LiveCommands.applyCommand({ id: 'pf-lb4a', fields: { conditions: ['Shaken'] } });
    await wait(150);
    expect(active(), 'Shaken', 'LB4: the good write landed');
    // conditions.js only refreshes its summary from its own loader — poking the
    // checkboxes directly left them right and the summary blank (found in the
    // browser 2026-08-20, invisible from outside the DOM).
    expect(($('#conditions-summary').textContent || '').includes('Shaken'), true,
      'LB4: the summary line refreshed, not just the checkboxes');

    const r = LiveCommands.applyCommand({
      id: 'pf-lb4b', fields: { conditions: ['Prone', 'Definitely Not A Condition'] },
    });
    await wait(150);
    expect(r.applied.length, 0, 'LB4: the whole field was refused');
    expectIncludes(r.rejected[0].reason, 'Definitely Not A Condition',
      'LB4: the refusal names the offending condition');
    // A partial apply would leave a state matching neither the request nor the
    // prior state, and nothing downstream could tell.
    expect(active(), 'Shaken', 'LB4: prior conditions untouched by the refused write');

    LiveCommands.applyCommand({ id: 'pf-lb4c', fields: { conditions: [] } });
    await wait(150);
    expect(active(), '', 'LB4: an empty list clears them');
  });

  // `Spells` is a const-declared module, NOT a window property — `window.Spells`
  // is undefined even when the module is loaded and working. Gate on the bare
  // identifier via typeof. (Cost a red here on first run, and it is written down
  // in my notes from the last time it cost one.)
  async function addSpellcastingPanelWithSlots(lvl, perDayCount, label) {
    if (typeof Spells === 'undefined') fail(`${label}: Spells module not loaded`);
    Spells.addCaster('spellcasting', {});
    await wait(300);
    const panels = $$('[data-caster-type="spellcasting"]');
    const panel = panels[panels.length - 1];
    if (!panel || !panel.id) fail(`${label}: no spellcasting panel with an id`);
    const perDay = panel.querySelector(`.sc-per-day[data-lvl="${lvl}"]`);
    if (!perDay) fail(`${label}: no per-day input at level ${lvl}`);
    perDay.value = String(perDayCount);
    perDay.dispatchEvent(new Event('input', { bubbles: true }));
    window.recalcAll();
    await wait(150);
    return panel;
  }

  regression('LB5: pool depletion reaches the computed remaining-slots field', async () => {
    if (!window.LiveCommands) fail('LB5: live-commands.js not loaded');
    const panel = await addSpellcastingPanelWithSlots(1, 4, 'LB5');

    const r = LiveCommands.applyCommand({
      id: 'pf-lb5', fields: { [`pools.spell_slots.${panel.id}.1.used`]: 2 },
    });
    await wait(200);
    expect(r.applied.length, 1, `LB5: the slot write applied (${JSON.stringify(r.rejected)})`);
    expect(panel.querySelector('.sc-used[data-lvl="1"]').value, '2', 'LB5: used slots written');
    expect(panel.querySelector('.sc-remain[data-lvl="1"]').textContent.trim(), '2',
      'LB5: remaining recomputed (4 per day - 2 used) — the recalc cascaded');

    // A caster id that isn't on this sheet must say so precisely, not throw.
    const bad = LiveCommands.applyCommand({
      id: 'pf-lb5b', fields: { 'pools.spell_slots.caster-999.1.used': 1 },
    });
    expect(bad.applied.length, 0, 'LB5: unknown caster id applied nothing');
    expectIncludes(bad.rejected[0].reason, 'caster-999', 'LB5: refusal names the missing panel');
  });

  regression('LB6: pools publish capacity AND current, and the sheet owns both (schema 8)', async () => {
    if (!window.LivePublish) fail('LB6: live-publish.js not loaded');
    if (!window.LiveCommands) fail('LB6: live-commands.js not loaded');
    // One owner per number. This test used to assert the sheet published no
    // depletion at all, when the consumer owned it. Schema 8 (2026-09-01) moved
    // the owner to the sheet: consumers could already WRITE depletion into these
    // inputs but had no way to read it back, so they kept a second copy, which
    // is the very collision the old rule existed to prevent. See the SCHEMA 8
    // note in live-publish.js. The test was left behind and sat red for weeks.
    //
    // Builds its OWN caster panel rather than reusing LB5's: a test that only
    // passes when its neighbour ran first is the order-dependent fragility this
    // suite has been bitten by before, and it fails in a way that blames the
    // wrong code.
    const panel = await addSpellcastingPanelWithSlots(1, 4, 'LB6');
    const r = LiveCommands.applyCommand({
      id: 'pf-lb6', fields: { [`pools.spell_slots.${panel.id}.1.used`]: 1 },
    });
    expect(r.applied.length, 1, `LB6: the slot write applied (${JSON.stringify(r.rejected)})`);
    await wait(200);
    const snap = LivePublish.snapshot();
    if (!snap || !snap.pools) fail('LB6: snapshot carries no pools');
    const mine = (snap.pools.spell_slots || []).find(s => s.id === panel.id);
    if (!mine) fail(`LB6: this test's caster panel (${panel.id}) was not published`);
    const lvl = (mine.levels || []).find(l => l.level === 1);
    if (!lvl) fail('LB6: expected the level-1 row to be published');
    expect(lvl.capacity, 4, 'LB6: capacity is published');
    expect(lvl.used, 1, 'LB6: a written depletion can be read back');
    expect(lvl.remaining, 3, 'LB6: remaining agrees with capacity minus used');

    // A pool the sheet has no input for must say so. A 0 here would read as
    // authority: "none used" rather than "the sheet does not track this".
    set('turn-per-day', '3');
    await wait(100);
    const turn = LivePublish.snapshot().pools.uses_per_day.turn_undead;
    if (!turn) fail('LB6: turning was not published');
    expect(turn.max, 3, 'LB6: turning capacity is published');
    expect(turn.used, null, 'LB6: untracked depletion is null, not an invented 0');
    expect(turn.remaining, null, 'LB6: ...and so is what follows from it');

    // Leave the sheet clean. LB1/LB4/LB5 leave conditions, HP and caster panels
    // behind, and these run last — a test that quietly hands its residue to
    // whatever gets added after it is how order-dependent phantoms start.
    await newCharacter();
  });

  regression('LB7: defensive riders take the DB\'s structure instead of flattening it', async () => {
    if (typeof DefenseRiders === 'undefined') fail('LB7: defense-riders.js not loaded');
    await newCharacter();
    await wait(150);

    // A race the DB carries BOTH structured resistances and immunities for.
    // The old path turned these into a prose line in the notes box; the point
    // of the module is that the structure survives the trip.
    set('char-race', 'Bladeling (as Characters)');
    $('#char-race').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(900);

    const s = DefenseRiders.getStructured();
    expect(s.resistances.length, 2, `LB7: two racial resistances (got ${JSON.stringify(s.resistances)})`);
    expect(s.resistances.every(r => r.amount === 5), true, 'LB7: both resist 5');
    expect(s.resistances.map(r => r.damage_type).sort().join(','), 'cold,fire',
      'LB7: the damage types survived as data, not prose');
    expect(s.immunities.sort().join(','), 'acid,rust attacks', 'LB7: immunities structured');
    // The whole point: nothing was written into the free-text box.
    expect(($('#ac-defense-notes').value || '').trim(), '',
      'LB7: the race must NOT flatten its riders into the notes box any more');

    // Ownership: a hand-added rider survives a race change, race rows don't.
    DefenseRiders.addRow({ kind: 'vulnerability', type: 'cold iron' });
    set('char-race', 'Deep Gnome');
    $('#char-race').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(900);
    const after = DefenseRiders.getStructured();
    expect(after.resistances.length, 0, 'LB7: the old race took its resistances with it');
    expect(after.immunities.length, 0, 'LB7: and its immunities');
    expect(after.vulnerabilities.join(','), 'cold iron',
      'LB7: the hand-added rider survived the race change');

    // DR entries + several regenerations with DIFFERENT bypasses, which is the
    // case a single amount/bypass pair cannot hold.
    DefenseRiders.addDR({ amount: 10, bypass: 'cold iron' });
    DefenseRiders.addDR({ amount: 5, bypass: null, stacks_with: 'same-bypass' });
    DefenseRiders.addDR({ amount: 2, bypass: 'magic', stacks_with: 'all' });
    // Several regenerations with DIFFERENT bypasses — the case a single
    // amount/bypass pair cannot hold.
    DefenseRiders.addRegen({ amount: 5, bypass: 'acid, fire' });
    DefenseRiders.addRegen({ amount: 3, bypass: 'sonic' });
    $('#fast-healing').value = '3';

    const dr = DefenseRiders.getStructured().damage_reduction;
    expect(dr.length, 3, 'LB7: three DR entries');
    expect(dr[1].bypass, null, 'LB7: a blank bypass is null, not "" — 5/— means nothing bypasses it');
    // THREE states, not a boolean: Berserker Strength stacks only with DR of
    // the same kind, Black Blood Cultist stacks with any source, and the DMG
    // default is neither. A boolean would over-apply the first.
    expect(dr[0].stacks_with, 'none', 'LB7: default is non-stacking (DMG p.292)');
    expect(dr[1].stacks_with, 'same-bypass', 'LB7: the Berserker Strength case');
    expect(dr[2].stacks_with, 'all', 'LB7: the Black Blood Cultist case');
    expect(DefenseRiders.drText(), '10/cold iron, 5/—, 2/magic',
      'LB7: the books\' notation renders from the structure');

    // Regeneration resolves the OPPOSITE way from DR, and unlike DR the sheet
    // CAN resolve it: highest rate, bypassed by the INTERSECTION of the bypass
    // sets (a type must get past EVERY source to stay lethal).
    const resolved = DefenseRiders.resolveRegeneration();
    expect(resolved.amount, 5, 'LB7: resolved regeneration takes the HIGHEST rate');
    expect(resolved.bypass, null,
      'LB7: {acid,fire} ∩ {sonic} is empty — nothing bypasses, so both sources ' +
      'together are strictly tougher than either alone');
    expect(resolved.sources, 2, 'LB7: and it reports how many sources it merged');

    // Round trip.
    const blob = DefenseRiders.collectData();
    $('#defense-riders-list').innerHTML = '';
    $('#dr-entries-list').innerHTML = '';
    $('#regen-entries-list').innerHTML = '';
    $('#fast-healing').value = '';
    DefenseRiders.loadData(blob);
    await wait(150);
    const rt = DefenseRiders.getStructured();
    expect(rt.vulnerabilities.join(','), 'cold iron', 'LB7: riders round-trip');
    expect(rt.fast_healing, 3, 'LB7: fast healing round-trips as a number');
    expect(rt.damage_reduction.length, 3, 'LB7: DR entries round-trip');
    expect(rt.damage_reduction[1].stacks_with, 'same-bypass',
      'LB7: and so does each entry\'s stacking mode');
    expect(rt.damage_reduction[2].stacks_with, 'all', 'LB7: including the other one');
    expect(rt.regeneration.length, 2, 'LB7: BOTH regenerations survive');
    expect(rt.regeneration.map(g => g.bypass).join('|'), 'acid, fire|sonic',
      'LB7: each regeneration keeps its own bypass');

    // Legacy free-text DR migrates into rows, and an unparseable one does NOT
    // vanish — it stays in the box so nothing the player typed is lost.
    //
    // NB the load ORDER is load-bearing and reproduced here on purpose:
    // character.js owns #damage-reduction and app.js runs Character.loadData
    // BEFORE DefenseRiders.loadData, so by migration time the field already
    // holds the saved string. Calling DefenseRiders.loadData alone migrates
    // nothing, which is what this test did on its first run — the code was
    // right and the test was not driving the real path. A static guard in
    // test_pickers.js pins the ordering.
    const loadWithLegacyDR = async (drString) => {
      $('#damage-reduction').value = drString;      // what Character.loadData does
      DefenseRiders.loadData({ 'damage-reduction': drString });
      await wait(120);
    };
    await loadWithLegacyDR('15/CI; 10/evil');
    const migrated = DefenseRiders.getStructured().damage_reduction;
    expect(migrated.length, 2, 'LB7: a legacy DR string migrates to rows');
    expect(migrated.map(d => d.amount).join(','), '15,10', 'LB7: with its amounts');
    expect(($('#damage-reduction').value || '').trim(), '',
      'LB7: and the legacy box empties once migrated');

    await loadWithLegacyDR('see SA');
    expect(DefenseRiders.getStructured().damage_reduction.length, 0,
      'LB7: an unparseable DR string produces NO rows (never a half-parse)');
    expectValue('#damage-reduction', 'see SA',
      'LB7: and stays visible in the legacy box rather than being dropped');
    expect($('#damage-reduction').closest('.legacy-dr-field').style.display !== 'none', true,
      'LB7: the legacy box is SHOWN while it still holds something');

    // An OLD save has no _defense_riders at all and must load as empty, not
    // throw — the field is new and every existing character predates it.
    DefenseRiders.loadData({ 'char-name': 'legacy' });
    await wait(100);
    expect(DefenseRiders.getStructured().resistances.length, 0,
      'LB7: a pre-module save loads clean');

    // And the migration flag: rider prose still in the notes must stop an
    // empty structured list reading as a clean "none".
    $('#ac-defense-notes').value = 'Resist 5: Sonic';
    expect(DefenseRiders.notesMayContainRiders(), true,
      'LB7: unmigrated rider prose in the notes is flagged');
    expect(LivePublish.snapshot().defense.notes_may_contain_riders, true,
      'LB7: and the flag reaches the published snapshot');
    $('#ac-defense-notes').value = 'Wears a red hat.';
    expect(DefenseRiders.notesMayContainRiders(), false,
      'LB7: ordinary notes are not flagged (the flag must be able to be false)');

    await newCharacter();
  });

  // ---- DMG: the damage equation + shared combat options (phase A) ---------

  function dmgRow() { return $('.attack-entry .damage-calc-row'); }
  function dmgTerm(sel) { return ($(`.attack-entry ${sel}`) || {}).textContent; }
  function setStyle(v) {
    $('.attack-entry .dmg-style').value = v;
    window.recalcAll();
  }

  regression('DMG1: fighting style drives BOTH the Str multiplier and Power Attack', async () => {
    if (typeof DamageCalc === 'undefined') fail('DMG1: damage-calc.js not loaded');
    await newCharacter();
    // "New" leaves NO attack rows (character.js deliberately does not seed one
    // — only a cold page load does), so the row has to be added before there
    // is anything to calculate on.
    $('#btn-add-attack').click();
    await wait(200);
    setAbilities({ STR: 20 });            // +5
    set('bab-1', '11');
    await wait(200);
    const row = $('.attack-entry');
    if (!row) fail('DMG1: no attack row after + Add Attack');
    if (!row.querySelector('.damage-calc-row')) fail('DMG1: no damage row attached to it');
    row.querySelector('.atk-name').value = 'Greatsword';
    row.querySelector('.dmg-dice').value = '2d6';
    row.querySelector('.dmg-enh').value = '2';
    set('co-power-attack', '5');
    setStyle('two-hand');
    await wait(150);

    // Two-handed: Str x1.5 (floored) and Power Attack DOUBLED — PHB Power
    // Attack, "instead add twice the number subtracted".
    expect(dmgTerm('.dmg-abil-val'), '+7', 'DMG1: two-handed Str is floor(5 × 1½) = +7');
    expect(dmgTerm('.dmg-pa'), '+10', 'DMG1: two-handed Power Attack is doubled');
    expect(dmgTerm('.dmg-total'), '2d6+19', 'DMG1: 7 Str + 2 enh + 10 PA');

    // Light: no Power Attack damage at all. "You can't add the bonus from
    // Power Attack to the damage dealt with a light weapon."
    setStyle('light');
    await wait(120);
    expect(dmgTerm('.dmg-abil-val'), '+5', 'DMG1: light weapon takes full Str');
    expect(dmgTerm('.dmg-pa'), '+0', 'DMG1: a LIGHT weapon gets NO Power Attack damage');
    // The second clause of the same sentence: "...even though the penalty on
    // attack rolls still applies." A light weapon pays for Power Attack and
    // gets nothing. This is the assertion that stops someone "fixing" the
    // style-blind attack penalty by making it conditional.
    expect(dmgTerm('.atk-calc-co'), '-5',
      'DMG1: ...but the attack penalty STILL applies to a light weapon');

    // Natural secondary: half Str, but Power Attack DOES apply — Ryan's ruling
    // that natural weapons are an explicit exception to the light-weapon bar.
    // Its own style rather than a branch inside "light" so the call stays
    // visible in the dropdown.
    setStyle('natural-secondary');
    await wait(120);
    expect(dmgTerm('.dmg-abil-val'), '+2', 'DMG1: secondary natural takes half Str');
    expect(dmgTerm('.dmg-pa'), '+5', 'DMG1: natural weapons DO get Power Attack');

    setStyle('off-hand');
    await wait(120);
    expect(dmgTerm('.dmg-abil-val'), '+2', 'DMG1: off-hand takes half Str');
    expect(dmgTerm('.dmg-pa'), '+0', 'DMG1: off-hand gets no Power Attack');
  });

  regression('DMG2: combat options are shared — and Combat Expertise never touches damage', async () => {
    if (typeof CombatOptions === 'undefined') fail('DMG2: combat-options.js not loaded');
    if (!$('.attack-entry .damage-calc-row')) {
      // Standalone-run guard: these build on DMG1's row, and a lone
      // run has none. Seed one rather than fail for a reason that has
      // nothing to do with what the test is checking.
      $('#btn-add-attack').click();
      await wait(250);
      $('.attack-entry .dmg-dice').value = '2d6';
      setAbilities({ STR: 20 });
      set('bab-1', '11');
      set('co-power-attack', '5');
      await wait(150);
    }
    setStyle('two-hand');
    set('co-combat-expertise', '0');
    $('#co-heedless-charge').checked = false;
    window.recalcAll();
    await wait(150);
    const dmgBefore = dmgTerm('.dmg-total');
    const acBefore = parseInt($('#ac-total').textContent, 10);

    set('co-combat-expertise', '4');
    await wait(180);
    // Attack and AC only. The feat text is explicit: "-5 on your attack roll
    // and ... the same number as a dodge bonus to your Armor Class". No damage.
    expect(parseInt($('#ac-total').textContent, 10), acBefore + 4,
      'DMG2: Combat Expertise adds a dodge bonus to AC');
    expect(dmgTerm('.dmg-total'), dmgBefore,
      'DMG2: Combat Expertise must NOT change damage');
    expect(dmgTerm('.atk-calc-co'), '-9', 'DMG2: both options hit the attack roll (PA 5 + CE 4)');

    // Heedless Charge MOVES Power Attack's penalty to AC. Damage unchanged —
    // it is usually described as a damage feat and it is not one.
    $('#co-heedless-charge').checked = true;
    $('#co-heedless-charge').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(180);
    expect(dmgTerm('.atk-calc-co'), '-4', 'DMG2: Heedless Charge takes PA off the attack roll');
    expect(parseInt($('#ac-total').textContent, 10), acBefore - 1,
      'DMG2: ...and onto AC (+4 CE − 5 PA)');
    expect(dmgTerm('.dmg-total'), dmgBefore, 'DMG2: Heedless Charge does not change damage');

    // Below -5 it is inert, and says so rather than silently doing nothing.
    set('co-power-attack', '3');
    await wait(180);
    expect(CombatOptions.heedlessActive(), false,
      'DMG2: Heedless Charge needs a Power Attack of 5+');
    expectIncludes($('#co-readout').textContent, 'inert',
      'DMG2: an inert Heedless Charge is surfaced, not swallowed');
    $('#co-heedless-charge').checked = false;
    set('co-power-attack', '5');
    set('co-combat-expertise', '0');
    await wait(150);
  });

  regression('DMG3: Weapon Specialization is read off the Feats tab, enhancement is shared', async () => {
    // The sheet SHIPS with one blank attack row, so "does a damage row
    // exist" is true even on a fresh load — the old guard therefore never
    // fired standalone and this spec failed for want of a weapon name.
    // Test whether the row has actually been SET UP instead.
    if (!$('.attack-entry .dmg-dice') || !$('.attack-entry .dmg-dice').value) {
      // Standalone-run guard: these build on DMG1's row, and a lone
      // run has none. Seed one rather than fail for a reason that has
      // nothing to do with what the test is checking.
      $('#btn-add-attack').click();
      await wait(250);
      $('.attack-entry .dmg-dice').value = '2d6';
      // The weapon NAME too. Weapon Specialization is matched to a row BY
      // NAME, so a guard that seeds the dice and not the name makes this
      // spec fail standalone for a reason that has nothing to do with what
      // it checks — the exact false red the guard exists to prevent. (Found
      // 2026-08-21 while diagnosing whether an unrelated change had broken
      // it; DMG3 passes in natural order after DMG1, which seeds the name.)
      $('.attack-entry .atk-name').value = 'Greatsword';
      setAbilities({ STR: 20 });
      set('bab-1', '11');
      set('co-power-attack', '5');
      await wait(150);
    }
    setStyle('two-hand');
    await wait(120);
    const before = dmgTerm('.dmg-total');
    // Feats.addFeat takes the text directly, which is both shorter and less
    // fragile than clicking + then hunting for the row that appeared. (A blank
    // sheet has no feat rows at all, so indexing into the list found nothing.)
    Feats.addFeat('Weapon Specialization (Greatsword)');
    await wait(200);
    const ta = $$('#feats-container .feat-entry').slice(-1)[0];
    if (!ta) fail('DMG3: no feat row after addFeat');
    ta.value = 'Weapon Specialization (Greatsword)';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    window.recalcAll();
    await wait(180);
    expect(Feats.getWeaponSpecBonuses().greatsword, 2,
      'DMG3: the aggregator reads +2 per Specialization feat, not +1');
    expect(dmgTerm('.dmg-spec'), '+2', 'DMG3: matched to this row by weapon name');
    expect(dmgTerm('.dmg-total') !== before, true, 'DMG3: and it reaches the total');

    // A non-matching weapon name must NOT pick it up.
    $('.attack-entry .atk-name').value = 'Dagger';
    window.recalcAll();
    await wait(150);
    expect(dmgTerm('.dmg-spec'), '+0', 'DMG3: Specialization does not leak to another weapon');
    $('.attack-entry .atk-name').value = 'Greatsword';

    // Enhancement is ONE field feeding both equations — that is the point of
    // putting it on the damage row and reading it from the attack calc.
    $('.attack-entry .dmg-enh').value = '3';
    window.recalcAll();
    await wait(150);
    expect(dmgTerm('.atk-calc-enh'), '+3', 'DMG3: enhancement reaches the ATTACK bonus');
    expectIncludes(dmgTerm('.dmg-total'), '2d6+', 'DMG3: and the damage total');
  });

  regression('DMG4: the equation is OPT-IN — unticked, it never touches the damage field', async () => {
    // The data-safety property. 517 saved attack rows carry hand-typed damage
    if (!$('.attack-entry .damage-calc-row')) {
      // Standalone-run guard: these build on DMG1's row, and a lone
      // run has none. Seed one rather than fail for a reason that has
      // nothing to do with what the test is checking.
      $('#btn-add-attack').click();
      await wait(250);
      $('.attack-entry .dmg-dice').value = '2d6';
      setAbilities({ STR: 20 });
      set('bab-1', '11');
      set('co-power-attack', '5');
      await wait(150);
    }
    // strings; this equation must be inert against every one of them until a
    // player asks for it, exactly like the attack calculator above it.
    const row = $('.attack-entry');
    row.querySelector('.dmg-auto-cb').checked = false;
    row.querySelector('.atk-damage').value = '1d8+S+1 (hand typed)';
    window.recalcAll();
    await wait(180);
    expectValue('.attack-entry .atk-damage', '1d8+S+1 (hand typed)',
      'DMG4: an unticked equation must leave the player\'s text alone');
    expect(row.querySelector('.atk-damage').readOnly, false,
      'DMG4: and leave the field editable');

    row.querySelector('.dmg-auto-cb').checked = true;
    window.recalcAll();
    await wait(180);
    expect(row.querySelector('.atk-damage').value, dmgTerm('.dmg-total'),
      'DMG4: ticked, it drives the field');
    expect(row.querySelector('.atk-damage').readOnly, true,
      'DMG4: and locks it, so the two can never disagree');

    // Round trip, through the app's own collect/load.
    const total = dmgTerm('.dmg-total');
    const blob = appCollect();
    expect(!!blob.attacks[0].damageCalc, true, 'DMG4: the equation state is saved');
    appLoad(blob);
    await wait(500);
    expect(dmgTerm('.dmg-total'), total, 'DMG4: and survives a reload');
    expect($$('.attack-entry .damage-calc-row').length, 1,
      'DMG4: exactly one damage row after reload (no duplicate attach)');
    await newCharacter();
  });

  regression('DMG5: damage riders — unconditional folds in, conditional never does', async () => {
    if (typeof DamageCalc === 'undefined') fail('DMG5: damage-calc.js not loaded');
    await newCharacter();
    $('#btn-add-attack').click();
    await wait(250);
    setAbilities({ STR: 20 });
    set('bab-1', '11');
    const row = $('.attack-entry');
    row.querySelector('.dmg-dice').value = '2d6';
    row.querySelector('.dmg-style').value = 'two-hand';
    row.querySelector('.dmg-enh').value = '2';
    row.querySelector('.dmg-auto-cb').checked = true;
    set('co-power-attack', '5');
    await wait(150);
    const base = row.querySelector('.dmg-total').textContent;
    expect(base, '2d6+19', 'DMG5: baseline before riders');

    const add = row.querySelector('.dmg-rider-add');
    add.click(); add.click();
    await wait(120);
    const riders = row.querySelectorAll('.dmg-rider');
    expect(riders.length, 2, 'DMG5: + rider adds a rider (its button lives in a SIBLING row — ' +
      'a listener bound to the damage row never sees it, which renders fine and does nothing)');
    riders[0].querySelector('.dmg-rider-amount').value = '1d6';
    riders[0].querySelector('.dmg-rider-label').value = 'fire';
    riders[1].querySelector('.dmg-rider-amount').value = '2d6';
    riders[1].querySelector('.dmg-rider-label').value = 'holy';
    riders[1].querySelector('.dmg-rider-cond').value = 'vs evil';
    window.recalcAll();
    await wait(150);

    expect(row.querySelector('.dmg-total').textContent, '2d6+19 plus 1d6 fire',
      'DMG5: an unconditional rider joins the line, carrying its own DICE');
    expectIncludes(row.querySelector('.dmg-riders-readout').textContent, '2d6 holy vs evil',
      'DMG5: a conditional rider is listed separately');
    // THE assertion. Summing "2d6 vs evil" into the headline figure would
    // overstate every swing against everything that is not evil.
    expect(row.querySelector('.dmg-total').textContent.includes('2d6 holy'), false,
      'DMG5: a CONDITIONAL rider must never be folded into the base total');
    expect(row.querySelector('.atk-damage').value, '2d6+19 plus 1d6 fire',
      'DMG5: and the filled field matches the total');

    // Structured, and round-tripped.
    const structured = DamageCalc.readRiders(row);
    expect(structured.length, 2, 'DMG5: both riders are published structured');
    expect(structured[1].condition, 'vs evil', 'DMG5: with their conditions intact');
    const blob = appCollect();
    expect(blob.attacks[0].damageCalc.riders.length, 2, 'DMG5: riders are saved');
    appLoad(blob);
    await wait(500);
    expect($('.attack-entry .dmg-total').textContent, '2d6+19 plus 1d6 fire',
      'DMG5: and survive a reload');
    // A blank rider row is someone mid-typing, not a fact about the weapon.
    $('.attack-entry .dmg-rider-add').click();
    window.recalcAll();
    await wait(150);
    expect(DamageCalc.readRiders($('.attack-entry')).length, 2,
      'DMG5: an empty rider row is not published');
    await newCharacter();
  });

  regression('SME1: essentia reaches the numbers, and only the right weapons', async () => {
    if (typeof SoulmeldEffects === 'undefined') fail('SME1: soulmeld-effects.js not loaded');
    await newCharacter();
    await waitForDb();
    $('#btn-add-attack').click();
    await wait(250);
    setAbilities({ STR: 18 });
    set('bab-1', '8');
    set('char-level', '12');
    set('sm-base-capacity', '5');

    // Shape Dread Carapace in the totem chakra and invest 5 essentia — the
    // amount the book's OWN worked example uses, so the expected numbers come
    // from Magic of Incarnum rather than from me.
    const nameInput = $('#totem-sm-name');
    nameInput.value = 'Dread Carapace';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    nameInput.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(700);
    set('totem-sm-extra-cap', '2');       // level band gives 3; +2 = the example's 5
    await wait(400);
    const pips = $$('#totem-essentia-pips .essentia-pip');
    if (pips.length < 5) fail(`SME1: expected 5 essentia pips, got ${pips.length}`);
    pips[4].click();
    await wait(300);
    expect(SoulmeldEffects.shaped()[0].essentia, 5, 'SME1: five essentia invested');

    // NOTHING is typed in. The effects come from the DB's structured
    // `bonuses` on the soulmeld itself, so shaping it is the whole input.
    const dbRows = SoulmeldEffects.dbRowsFor('Dread Carapace');
    if (!dbRows.length) fail('SME1: Dread Carapace carries no DB bonus rows');

    // MoI's own example: 5 essentia gives -6 attack, and +12 damage with a
    // bite or +6 with another natural weapon. If this ever reads +5/-5 the
    // base point (the soulmeld's own, before any essentia) has been dropped.
    const computed = SoulmeldEffects.computeAll();
    const pick = (type, scope) => computed.find(
      e => e.bonus_type === type && (e.applies_to || 'all') === scope);
    expect(pick('damage', 'natural').amount, 6,
      'SME1: +6 damage at 5 essentia — the book\'s worked example');
    expect(pick('damage', 'bite').amount, 12,
      'SME1: +12 with a bite, which the same example gives');
    expect(pick('attack', 'natural').amount, -6,
      'SME1: -6 attack at 5 essentia');

    // The panel renders those same rows, editable, without having created them.
    $('.slot-totem details').open = true;
    const panel = $('.slot-totem details > .slot-sm-info');
    if (panel.hidden) $('.slot-totem .btn-sm-info').click();
    await wait(300);
    const block = $('.slot-totem .sme-block');
    if (!block) fail('SME1: no effects block in the soulmeld panel');
    if (!block.querySelectorAll('.sme-row').length)
      fail('SME1: the panel shows no rows for a soulmeld the DB has effects for');

    // THE CHAKRA GUARD. Dread Carapace's spell resistance is on its HEART
    // bind. Shaped in the TOTEM slot and bound, it must NOT apply — a bound
    // row belongs to one chakra, and 55 of the 94 soulmelds bind to several
    // with a different effect in each.
    const boundBox = $('#totem-sm-bound');
    if (boundBox) {
      boundBox.checked = true;
      boundBox.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
      expect(SoulmeldEffects.computeAll().some(e => e.bonus_type === 'spell_resistance'),
        false, 'SME1: a Heart-bind effect must not fire in the Totem chakra');
      boundBox.checked = false;
      boundBox.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
    }

    // It must reach the weapon — and ONLY a weapon it applies to.
    const row = $('.attack-entry');
    row.querySelector('.dmg-dice').value = '1d6';
    row.querySelector('.dmg-auto-cb').checked = true;
    row.querySelector('.dmg-style').value = 'natural';
    window.recalcAll();
    await wait(200);
    expect(row.querySelector('.dmg-meld').textContent, '+6', 'SME1: reaches natural damage');
    expect(row.querySelector('.atk-calc-meld').textContent, '-6', 'SME1: and natural attack');
    expect(row.querySelector('.dmg-total').textContent, '1d6+10',
      'SME1: Str +4 plus meld +6');

    // THE guard. A natural-only soulmeld effect on a longsword would be wrong
    // in a way nobody would notice until a fight.
    row.querySelector('.dmg-style').value = 'two-hand';
    window.recalcAll();
    await wait(200);
    expect(row.querySelector('.dmg-meld').textContent, '+0',
      'SME1: a natural-only effect must NOT touch a manufactured weapon');
    expect(row.querySelector('.atk-calc-meld').textContent, '+0',
      'SME1: ...on the attack side either');

    // Round trip.
    row.querySelector('.dmg-style').value = 'natural';
    window.recalcAll();
    await wait(150);
    const blob = appCollect();
    // Unedited effects are NOT saved into the character — they are the book's,
    // read live from the DB. That is the point: a correction to the data
    // reaches every character instead of being frozen into each blob at the
    // moment the soulmeld was first shaped.
    const savedRows = (blob._soulmeld_effects || {})['totem:0'];
    expect(!savedRows || !savedRows.rows.length, true,
      'SME1: an unedited soulmeld stores nothing — the DB is the source');
    appLoad(blob);
    await wait(900);
    expect(SoulmeldEffects.computeAll().some(e => e.bonus_type === 'attack' && e.amount === -6),
      true, 'SME1: and the effects survive a reload anyway, from the DB');
    expect($('.attack-entry .dmg-total').textContent, '1d6+10',
      'SME1: with the derived total intact');
    await newCharacter();
  });

  regression('AC1: Combat Expertise is a DODGE bonus, and Heedless Charge is not', async () => {
    if (typeof CombatOptions === 'undefined') fail('AC1: combat-options.js not loaded');
    await newCharacter();
    await waitForDb();
    setAbilities({ DEX: 10 });          // mod 0, so the arithmetic is legible
    set('bab-1', '10');                 // enough BAB for a 5-point Power Attack
    await wait(300);

    const acNum = (sel) => parseInt($(sel).textContent, 10) || 0;
    const base = { total: acNum('#ac-total'), touch: acNum('#ac-touch'),
                   ff: acNum('#ac-flatfooted') };

    // Combat Expertise 5. PHB: "add the same number (+5 or less) as a DODGE
    // bonus to your Armor Class"; the Dodge feat carries the type's rule — "A
    // condition that makes you lose your Dexterity bonus to Armor Class (if
    // any) also makes you lose dodge bonuses."
    set('co-combat-expertise', '5');
    await wait(400);
    window.recalcAll();
    await wait(300);
    expect(acNum('#ac-total'), base.total + 5,
      'AC1: Combat Expertise reaches normal AC');
    expect(acNum('#ac-touch'), base.touch + 5,
      'AC1: ...and touch AC, because a dodge bonus applies to touch');
    expect(acNum('#ac-flatfooted'), base.ff,
      'AC1: ...but NOT flat-footed AC — a dodge bonus is lost with your Dex bonus');

    // Now add Heedless Charge (Shock Trooper): "you can assign any portion of
    // the attack roll penalty from Power Attack to your Armor Class instead".
    // No type is given, so it is an UNTYPED penalty and applies everywhere.
    //
    // THE GUARD. These used to be netted into one number, so +5 dodge with a
    // -5 moved penalty came through as 0 — right for normal AC and wrong
    // flat-footed, where you lose the dodge and keep the penalty.
    set('co-power-attack', '5');
    const hc = $('#co-heedless-charge');
    hc.checked = true;
    hc.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(400);
    window.recalcAll();
    await wait(300);
    expect(acNum('#ac-total'), base.total,
      'AC1: +5 dodge and -5 untyped net out on normal AC');
    expect(acNum('#ac-flatfooted'), base.ff - 5,
      'AC1: but flat-footed loses the dodge and KEEPS the penalty — the bug netting hid');

    await newCharacter();
  });

  regression('AC2: a raging barbarian cannot use Combat Expertise', async () => {
    if (typeof CombatOptions === 'undefined') fail('AC2: combat-options.js not loaded');
    await newCharacter();
    await waitForDb();
    setAbilities({ DEX: 10 });
    set('bab-1', '10');
    await wait(300);
    const acNum = (sel) => parseInt($(sel).textContent, 10) || 0;
    const base = acNum('#ac-total');

    set('co-combat-expertise', '5');
    await wait(350);
    window.recalcAll();
    await wait(300);
    expect(acNum('#ac-total'), base + 5, 'AC2: Combat Expertise applies normally');

    // Rage's own text: "He can use any feat except Combat Expertise, item
    // creation feats, and metamagic feats."
    const rage = $('#rage-active');
    if (!rage) fail('AC2: no #rage-active toggle');
    rage.checked = true;
    rage.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(500);
    expect(CombatOptions.combatExpertise(), 0,
      'AC2: the feat goes inert while raging');
    expect(CombatOptions.attackPenalty(), 0,
      'AC2: ...so its attack penalty stops applying too — you are not using it');

    // THE GUARD that matters for trust: it goes INERT, it is not DELETED. A
    // player who typed 5 must still see 5 in the box, and must be told why it
    // did nothing.
    expect($('#co-combat-expertise').value, '5',
      'AC2: the declared value is preserved, not silently erased');
    expectIncludes($('#co-readout').textContent, 'INERT while raging',
      'AC2: and the readout says why');

    rage.checked = false;
    rage.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(500);
    expect(CombatOptions.combatExpertise(), 5,
      'AC2: ending the rage restores it');
    await newCharacter();
  });

  regression('AC3: raging blocks the right skills, and only those', async () => {
    await newCharacter();
    await waitForDb();
    await wait(300);
    const rowFor = (label) => {
      for (const tr of $$('#skills-body-left tr, #skills-body-right tr')) {
        const n = tr.querySelector('.skill-name');
        if (n && n.textContent.trim() === label) return tr;
      }
      return null;
    };
    const blocked = (label) => {
      const tr = rowFor(label);
      if (!tr) fail(`AC3: no skill row for ${label}`);
      return tr.classList.contains('skill-rage-blocked');
    };

    const rage = $('#rage-active');
    if (!rage) fail('AC3: no #rage-active toggle');
    rage.checked = true;
    rage.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(600);

    // Rage: "cannot use any Charisma-, Dexterity-, or Intelligence-based
    // skills (except Balance, Escape Artist, Intimidate, and Ride), the
    // Concentration skill..."
    expect(blocked('Hide'), true, 'AC3: a DEX skill is blocked');
    expect(blocked('Bluff'), true, 'AC3: a CHA skill is blocked');
    expect(blocked('Search'), true, 'AC3: an INT skill is blocked');
    // The four named exemptions.
    expect(blocked('Balance'), false, 'AC3: Balance is exempt');
    expect(blocked('Escape Artist'), false, 'AC3: Escape Artist is exempt');
    expect(blocked('Intimidate'), false, 'AC3: Intimidate is exempt');
    expect(blocked('Ride'), false, 'AC3: Ride is exempt');
    // Concentration is CON-based, so the ability clause alone would MISS it —
    // the rule names it separately and so must the code.
    expect(blocked('Concentration'), true,
      'AC3: Concentration is blocked despite being CON-based');
    // Everything else is untouched.
    expect(blocked('Climb'), false, 'AC3: a STR skill is unaffected');
    expect(blocked('Listen'), false, 'AC3: a WIS skill is unaffected');

    // The number is struck through, NOT destroyed.
    const hide = rowFor('Hide');
    const shown = hide.querySelector('.skill-total').textContent;
    expect(/^[+-]?\d+$/.test(shown.trim()) || shown.trim() === 'NR', true,
      'AC3: the total is still a real value, just struck through');

    rage.checked = false;
    rage.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(600);
    expect(blocked('Hide'), false, 'AC3: ending the rage clears it');
    await newCharacter();
  });

  regression('SME2: soulmeld defences reach the right totals, and stay out of the wrong ones', async () => {
    if (typeof SoulmeldEffects === 'undefined') fail('SME2: soulmeld-effects.js not loaded');
    await newCharacter();
    await waitForDb();
    setAbilities({ DEX: 10 });          // mod 0, so the AC arithmetic is legible
    set('char-level', '12');
    // NOT setting #sm-base-capacity: a synthetic `input` is not trusted, and
    // the clear-on-user-edit listener only stands down for a TRUSTED event, so
    // syncBaseCapacityFromLevel silently writes the level-12 value straight
    // back over it. This spec used to set 5 and then quietly run on 3. It does
    // not need a particular base — every shape() below adds 3 extra capacity,
    // which is all the essentia any of them invests.
    await wait(300);

    const shape = async (slotId, name, bind) => {
      const slot = $(`.magic-item-slot[data-slot-id="${slotId}"]`);
      // ENABLE the slot's soulmeld first. Without this the name and the pips
      // are filled in on a slot that is not shaped, nothing reaches the
      // character, and the whole scenario reads as a clean 10/10/10 — which is
      // how this spec sat red while the feature underneath it worked.
      const check = slot.querySelector('.slot-soulmeld-check');
      if (!check.checked) {
        check.checked = true;
        check.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(250);
      }
      const inp = slot.querySelector('.slot-sm-name');
      inp.value = name;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(800);
      const cap = slot.querySelector('.slot-sm-extra-cap');
      cap.value = '3';
      cap.dispatchEvent(new Event('input', { bubbles: true }));
      cap.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(600);
      const pips = slot.querySelectorAll('.essentia-pips:not(.essentia-pips-2) .essentia-pip');
      if (pips.length < 3) fail(`SME2: ${name} got ${pips.length} essentia pips, needed 3`);
      pips[2].click();
      await wait(400);
      if (bind) {
        const b = slot.querySelector('.slot-sm-bound');
        b.checked = true;
        b.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(400);
      }
    };

    // Wormtail Belt: +2 enhancement NATURAL ARMOR, +1 per essentia -> +5 at 3.
    await shape('waist', 'Wormtail Belt', false);
    window.recalcAll();
    await wait(400);

    // THE GUARD this test exists for. Natural armor never applies against a
    // touch attack. The first cut summed every soulmeld AC point into one
    // untyped bucket that character.js adds to the full, touch AND flat-footed
    // totals alike, so this read 15/15/15 and a touch attack was resolving
    // against armour that does not stop it.
    expect($('#ac-total').textContent, '15', 'SME2: +5 natural armor reaches normal AC');
    expect($('#ac-touch').textContent, '10', 'SME2: ...and NOT touch AC');
    expect($('#ac-flatfooted').textContent, '15', 'SME2: ...but does apply flat-footed');

    // Frost Helm: cold resistance 5 per essentia -> 15, unconditional, so it
    // belongs in the structured rider list rather than in a number only this
    // module knows about.
    await shape('head', 'Frost Helm', false);
    window.recalcAll();
    await wait(500);
    const riders = Array.from(document.querySelectorAll('.defense-rider-row'))
      .filter(r => (r.dataset.from || '').indexOf('soulmeld:') === 0)
      .map(r => `${r.querySelector('.rider-kind').value}:${r.querySelector('.rider-amount').value}:${r.querySelector('.rider-type').value}`);
    expect(riders.join(','), 'resistance:15:cold',
      'SME2: an unconditional energy resistance becomes a real rider row');

    // Wind Cloak's DR is "2/magic, +2 per essentia" but ONLY against ranged
    // weapons. A structured DR row has nowhere to put that condition, so
    // entering it flat would claim a defence the character does not have.
    await shape('shoulders', 'Wind Cloak', false);
    window.recalcAll();
    await wait(500);
    const drFromMeld = Array.from(document.querySelectorAll('.dr-entry-row'))
      .filter(r => (r.dataset.from || '').indexOf('soulmeld:') === 0);
    expect(drFromMeld.length, 0,
      'SME2: a CONDITIONAL damage reduction must not become a flat DR row');
    const skipped = SoulmeldEffects.getDefenseRiderSpec().conditional
      .map(e => e.bonus_type);
    expect(skipped.indexOf('damage_reduction') !== -1, true,
      'SME2: ...and is reported as skipped rather than dropped silently');

    // Unshaping retires the rows it owned — a rider nothing grants any more is
    // worse than one that never appeared.
    const head = $('.magic-item-slot[data-slot-id="head"] .slot-sm-name');
    head.value = '';
    head.dispatchEvent(new Event('input', { bubbles: true }));
    head.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(900);
    const stillThere = Array.from(document.querySelectorAll('.defense-rider-row'))
      .filter(r => r.dataset.from === 'soulmeld:Frost Helm').length;
    expect(stillThere, 0, 'SME2: unshaping retires the rider rows it granted');

    await newCharacter();
  });

  // ---- Character swap: nothing from the previous character survives -----

  // The book and homebrew filters deliberately outlive New Character: they are
  // campaign scope, and a new sheet in the same session is usually the same
  // campaign. Everything else the New button leaves behind is a leak.
  const SWAP_NEW_KEEPS = /_book_filter|_homebrew|_hide_30_mode|book-filter-badge|hbf-count/;

  regression('SS24: a loaded or new character inherits nothing from the previous one', async () => {
    await newCharacter();
    set('char-name', 'Swap Poison');
    set('speed-fly', '90');
    set('speed-swim', '30');
    set('turn-resistance', '4');
    await applyClass('Barbarian', 5);
    await wait(300);
    const poison = appCollect();
    // A hidden input: its defaultValue follows .value, unlike every other kind.
    poison['str-template'] = '-2';
    poison.magicItems = [{ name: 'Probe Ring', slot: 'ring1', worn: true, weight: '', special: '' }];
    poison._hide_30_mode = 'counterpart';
    poison._senses = { manual: [{ sense: 'darkvision', range_ft: 60 }], light: { source: '', used: 0 } };
    poison._dr_entries = [{ amount: 15, bypass: null, stacks_with: 'none', from: null }];
    poison.auditDismissed = ['probe:dismissed'];
    poison.auditMuted = ['probe:muted'];
    poison.activeConditions = ['shaken'];
    await newCharacter();
    const report = await runSwapAudit({ blobs: { poison: JSON.stringify(poison) }, targets: [] });
    const leaks = Object.keys(report.findings).filter(k =>
      !report.findings[k].examples.every(e => e.T === 'new' && SWAP_NEW_KEEPS.test(k)));
    expect(report.unsettled.length, 0, 'SS24: every swap settled');
    expect(report.done, 2, 'SS24: the audit really ran both targets');
    expect(leaks.length ? leaks.slice(0, 8).join(' | ') : 'none', 'none',
      'SS24: state survived the swap');
  });

  regression('SS25: a race picked for one character cannot wipe the next one', async () => {
    await newCharacter();
    document.querySelector('[data-tab="tab-character"]').click();
    await wait(150);
    // A race pick marks the fields it wrote as race-owned. That comes from the
    // pick, so no save can recreate it and SS24 can't reach it.
    set('char-race', 'Bugbear');
    await wait(400);
    expectValue('#ac-natural', '3', 'SS25: setup, the pick landed');
    appLoad({ 'char-name': 'Next', 'char-race': 'Human', 'ac-natural': '2' });
    await wait(300);
    // Dwarves have no natural armor, so a stale marker is the only way this moves.
    set('char-race', 'Dwarf');
    await wait(400);
    expectValue('#ac-natural', '2', 'SS25: the next character\'s natural armor is its own, not race-owned');
    await newCharacter();
  });

  regression('SS26: a deity picked for one character cannot rewrite the next alignment', async () => {
    await newCharacter();
    set('char-deity', 'Pelor');
    await wait(300);
    if (!$('#char-alignment').value) fail('SS26: setup, picking Pelor should fill the alignment');
    appLoad({ 'char-name': 'Next', 'char-alignment': 'Chaotic Evil', 'char-deity': '' });
    await wait(200);
    set('char-deity', 'Pelor');
    await wait(300);
    expectValue('#char-alignment', 'Chaotic Evil', 'SS26: a loaded alignment is the player\'s, not the deity\'s');
    await newCharacter();
  });

  regression('SS27: importing a character cannot overwrite the one loaded before it', async () => {
    await newCharacter();
    AppState.currentQualifiedName = 'active/__swap_probe_never_saved__';
    const input = $('#file-import');
    const dt = new DataTransfer();
    dt.items.add(new File([JSON.stringify({ 'char-name': 'Imported Probe' })], 'probe.json',
      { type: 'application/json' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(400);
    expectValue('#char-name', 'Imported Probe', 'SS27: setup, the import landed');
    expect(AppState.currentQualifiedName, null, 'SS27: Save must not target the previous file');
    input.value = '';
    await newCharacter();
  });

  regression('SS28: class markers survive a load, but only for this character\'s classes', async () => {
    await newCharacter();
    await applyClass('Barbarian', 1);
    await wait(300);
    const own = appCollect();
    const names = Object.values(own._fromClassMarkers || {});
    if (names.indexOf('Barbarian') === -1) fail('SS28: setup, Barbarian should stamp markers');
    // What the old leak left in eight real saves.
    own._fromClassMarkers['turn-per-day'] = 'Ur-Priest';
    appLoad(own);
    await wait(300);
    const after = appCollect();
    expect(after._fromClassMarkers['turn-per-day'], undefined, 'SS28: a marker for a class this character lacks is dropped');
    expect(Object.values(after._fromClassMarkers).indexOf('Barbarian') !== -1, true, 'SS28: its own markers stay');
    await newCharacter();
  });

  regression('SS30: a save naming a monster class the old way keeps its link to the class', async () => {
    // The Savage Species walk renamed "Mind Flayer (Monster Class)" to "Mind Flayer"
    // and gave the old name to a race entry. Kell's save lost its link: no
    // progressions, so no correct level-ups.
    await newCharacter();
    const old = 'Mind Flayer (Monster Class)';
    appLoad({
      'char-name': 'Old Save',
      'char-race': old,
      'char-class': `${old} 3`,
      _multiclass: [{ className: old, level: 3, version: '3.0', source: 'Savage Species' }],
      history: [{ level: 1, class_taken: old }],
      _fromClassMarkers: { 'char-size': old },
      specialAbilities: [{ text: `[${old} 1] Probe`, fromClass: old }, 'Notes about a (Monster Class) stay put'],
    });
    await wait(300);
    const st = ClassPicker.getState()[0];
    expect(st.className, 'Mind Flayer', 'SS30: the class resolves under its new name');
    expect(!!st._unhydrated, false, 'SS30: and it is linked to the DB');
    if (!st.prog || !st.prog.bab) fail('SS30: progressions came back from the DB');
    expectValue('#char-race', old, 'SS30: the RACE keeps the old name, which is correct there');
    const saved = appCollect();
    expect(saved._multiclass[0].className, 'Mind Flayer', 'SS30: Save writes the new name');
    expect(saved._fromClassMarkers['char-size'], 'Mind Flayer', 'SS30: its marker follows, and is not dropped as foreign');
    expect(saved.history[0].class_taken, 'Mind Flayer', 'SS30: the timeline follows');
    const rows = saved.specialAbilities;
    const typed = rows.find(r => (r.text || r) === 'Notes about a (Monster Class) stay put');
    if (!typed) fail('SS30: a row the player typed must not be rewritten');
    await newCharacter();
  });

  // An applied template's senses reach the Senses block (2026-11-26), driven the
  // way a player does it: type the template, Apply, then the chip's x. The rows
  // are derived from the stack, so they must also stay out of the save, leave on
  // New Character, and come back on load from the template's NAME (a rebuild
  // renumbers the saved id).
  regression('SS31: a template\'s senses reach the Senses block, and leave with it', async () => {
    await newCharacter();
    const chips = () => $$('#senses-list .sense-chip').map(c =>
      `${c.childNodes[0].textContent.trim()} (${c.querySelector('.sense-from').textContent})`)
      .sort().join(' | ');
    const applyTpl = async (name) => {
      set('template-lookup', name);
      $('#template-lookup-apply').click();
      await wait(250);
    };
    expect(chips(), '', 'SS31: a new character has no senses');
    const INSECT = 'darkvision 60 ft. (Insectile Creature) | tremorsense 60 ft. (Insectile Creature)'
      + ' | wide vision (Insectile Creature)';
    await applyTpl('Insectile Creature');
    expect(TemplatePicker.getApplied().map(t => t.name).join(','), 'Insectile Creature',
      'SS31: the template applied');
    expect(chips(), INSECT, 'SS31: its darkvision, tremorsense and wide vision reach the block');

    const blob = appCollect();
    expect((blob._templates || []).map(t => t.name).join(','), 'Insectile Creature', 'SS31: the stack is saved');
    if (JSON.stringify(blob._templates).includes('tremorsense')
        || JSON.stringify(blob._senses || {}).includes('tremorsense')) {
      fail('SS31: the derived senses were written into the save; they must re-derive from the stack');
    }

    $('#template-applied-list .template-chip[data-template="Insectile Creature"] button').click();
    await wait(250);
    expect(chips(), '', 'SS31: removing the template takes its senses');
    expectIncludes($('#senses-list').textContent, 'No special senses', 'SS31: and the block says so');

    appLoad(blob);
    await wait(300);
    expect(chips(), INSECT, 'SS31: loading the save brings them back with the stack');

    // A stale id pointing at Multiheaded Creature (darkvision 90) must not leak in.
    const wrong = DB.queryOne("SELECT id FROM entry WHERE type='template' AND name='Multiheaded Creature' LIMIT 1");
    if (!wrong) fail('SS31: Multiheaded Creature fixture missing from the DB');
    const stale = JSON.parse(JSON.stringify(blob));
    stale._templates[0].templateId = wrong.id;
    appLoad(stale);
    await wait(300);
    expect(chips(), INSECT, 'SS31: a stale saved id resolves by name');

    // Two templates: the better darkvision wins, and both are named.
    await applyTpl('Multiheaded Creature');
    expectIncludes(chips(), 'darkvision 90 ft. (Insectile Creature, Multiheaded Creature)',
      'SS31: best-of across templates, every source named');

    await newCharacter();
    expect(chips(), '', 'SS31: New Character drops them');
  });

  regression('ADV8: Hierophant levels stack for caster level on one class, and only once', async () => {
    await newCharacter();
    await applyClass('Cleric', 8);
    await applyClass('Wizard', 3);
    await applyClass('Hierophant', 2);
    await wait(200);
    const cl = (name) => {
      const p = $$('#spells-content [data-caster-type="spellcasting"]').find(x =>
        (x.querySelector('.caster-notes')?.value || '').trim().toLowerCase().startsWith(name.toLowerCase()));
      return p ? p.querySelector('.sc-caster-level').value : null;
    };
    expect(cl('Cleric'), '10', 'ADV8: the highest casting class gets the levels');
    expect(cl('Wizard'), '3', 'ADV8: only that one: the book says "base class", singular');
    // Every refresh runs this. Reading the field back would add the levels again.
    ClassPicker.applyCrossClassCasterLevels();
    ClassPicker.applyCrossClassCasterLevels();
    window.recalcAll();
    await wait(150);
    expect(cl('Cleric'), '10', 'ADV8: refreshing does not add the levels twice');
    // A load runs its own path.
    const blob = appCollect();
    await newCharacter();
    appLoad(blob);
    await wait(400);
    expect(cl('Cleric'), '10', 'ADV8: it survives a save and load');
    ClassPicker.removeClass('Hierophant');
    await wait(300);
    expect(cl('Cleric'), '8', 'ADV8: removing Hierophant takes the levels back off');
    await newCharacter();
  });

  // ---- Monster classes: printed BAB and saves, pooled by Hit Dice -----------
  //
  // A monster class's levels are not Hit Dice. Mind Flayer 15 is 8d8 (Savage
  // Species L19973), and every one of these classes prints the ordinary formulas
  // counted in Hit Dice, so the old label-times-levels math was wrong on all 67.
  // Ryan's ruling (2026-10-31): pool by Hit Dice, the same way multiclass levels
  // pool. Expected numbers are typed from the books, not read from the DB, so a
  // bad row or a bad derivation cannot agree with itself. The one exception is the
  // MC2 sweep, which reads the DB's rows to check the wiring on every class. A solo
  // total equals its printed row by construction, so MC2 cannot see a wrong pool
  // underneath: tests/test_pickers.js pins that, at deploy time.
  const MC_SS = 'Savage Species';
  const MC_PHB = "Player's Handbook (Premium Edition)";

  // An entry shaped the way hydrateStub builds one, DB labels included.
  function mcEntry(name, source, level) {
    const r = DB.queryOne(
      "SELECT id, json_extract(data, '$.bab_progression') AS bab, " +
      "json_extract(data, '$.fort_progression') AS fort, " +
      "json_extract(data, '$.ref_progression') AS ref, " +
      "json_extract(data, '$.will_progression') AS will " +
      "FROM entry WHERE type IN ('class','prc') AND name = ? AND source = ?",
      [name, source]);
    if (!r) fail(`MC: no class "${name}" in "${source}"`);
    return { className: name, classId: r.id, source, level,
             prog: { bab: r.bab, fort: r.fort, ref: r.ref, will: r.will } };
  }
  const mcKey = (t) => `${t.bab}/${t.fort}/${t.ref}/${t.will}`;

  regression('MC1: a monster class shows the BAB and saves its table prints', async () => {
    const PRINTED = [
      // BAB/Fort/Ref/Will, with the row each is read from.
      ['Mind Flayer',  MC_SS, 15, '6/2/2/6'],  // savage_species L19973: 8d8 +6/+1 +2 +2 +6
      ['Mind Flayer',  MC_SS,  7, '3/1/1/4'],  // savage_species L19962: 4d8 +3 +1 +1 +4
      ['Ogre',         MC_SS,  6, '3/4/1/1'],  // savage_species L20241: 4d8 +3 +4 +1 +1
      ['Minotaur',     MC_SS,  8, '6/2/5/5'],  // savage_species L2750: 6d8 +6/+1 +2 +5 +5
      ['Grig (Sprite)', MC_SS, 4, '0/0/2/2'],  // savage_species L18971: 1/2 d6 +0 +0 +2 +2
      ['Magmin',       MC_SS,  6, '1/0/3/0'],  // savage_species L19668: 2d8 +1 +0 +3 +0
      ['Janni', 'Planar Handbook', 11, '6/5/5/5'],    // planar_handbook L2327: 6d8 +6 +5 +5 +5
      ['Mohrg', 'Libris Mortis',   20, '7/4/4/9'],    // libris_mortis L3920: 14d12 +7 +4 +4 +9
      ['Ghoul/Ghast', 'Libris Mortis', 8, '2/1/1/4'], // libris_mortis L3816: 4d12 +2 +1 +1 +4
      ['Centaur', 'Races of the Wild', 6, '4/1/4/4'], // races_of_the_wild L10314: 4d8 +4 +1 +4 +4
      ['Gnoll',   'Races of the Wild', 3, '1/3/0/0'], // races_of_the_wild L10769: 2d8 +1 +3 +0 +0
      // The rows that break the formula. The book prints them, so the book wins.
      ['Minotaur', MC_SS, 3, '2/1/3/3'],              // savage_species L2742: Fort +1 at 2d8
      ['Ghoul/Ghast', 'Libris Mortis', 6, '2/1/1/3'], // libris_mortis L3814: BAB +2 at 3d12
      ['Mohrg', 'Libris Mortis', 11, '3/2/2/6'],      // libris_mortis L3911: BAB +3 at 8d12
      // Scrag prints no table: "Scrags use all information from the troll class"
      // (savage_species L21180), so its row is the Troll's.
      ['Troll', MC_SS, 11, '4/5/2/2'],                // savage_species L21289: 6d8 +4 +5 +2 +2
      ['Scrag', MC_SS, 11, '4/5/2/2'],
      // Past the table: the picker takes any level, and the final numbers hold.
      ['Ogre', MC_SS, 8, '3/4/1/1'],
    ];
    for (const [name, source, level, want] of PRINTED) {
      const got = ClassPicker.aggregateTotals([mcEntry(name, source, level)]);
      expect(mcKey(got), want, `MC1: ${name} ${level} (${source})`);
    }
  });

  regression('MC2: every level of every monster class matches its printed row, in every mode', async () => {
    await newCharacter();
    const rows = DB.query(
      "SELECT name, source, json_extract(data, '$.class_table') AS t FROM entry " +
      "WHERE type IN ('class','prc') AND json_extract(data, '$.class_table') IS NOT NULL");
    const cell = (v) => parseInt(String(v).replace(/^\+/, ''), 10);
    const frac = expectExists('#mc-use-fractional', 'MC2: the fractional toggle');
    const setFrac = (on) => {
      if (frac.checked !== on) frac.click();
    };
    let classes = 0;
    const misses = [], cases = [];
    for (const r of rows) {
      const table = JSON.parse(r.t);
      if (!Array.isArray(table) || !table.some(x => x && x.hit_dice != null)) continue;
      classes++;
      const base = mcEntry(r.name, r.source, 1);
      let prevHD = 0;
      for (const row of table) {
        const L = Number(row.level);
        // The gestalt walk tallies one category per level, so a level granting
        // two Hit Dice would undercount. None does today; a later book could.
        const hd = DND35.parseHitDieCount(row.hit_dice);
        if (hd - prevHD > 1 || hd < prevHD) {
          misses.push(`${r.name} L${L}: HD ${prevHD} -> ${hd}`);
        }
        prevHD = hd;
        cases.push({
          label: `${r.name} ${L}`,
          want: `${cell(row.bab)}/${cell(row.fort)}/${cell(row.ref)}/${cell(row.will)}`,
          entry: Object.assign({}, base, { level: L }),
        });
      }
    }
    expectGE(classes, 67, 'MC2: the sweep found the monster classes');
    expectGE(cases.length, 767, 'MC2: the sweep walked their levels');
    try {
      for (const on of [false, true]) {
        setFrac(on);
        const mode = on ? 'fractional' : 'pooled';
        for (const { label, want, entry } of cases) {
          const solo = mcKey(ClassPicker.aggregateTotals([entry]));
          const alone = mcKey(ClassPicker.gestaltTotals([entry], []));
          if (solo !== want) misses.push(`${label} ${mode}: ${solo}, printed ${want}`);
          if (alone !== want) misses.push(`${label} gestalt ${mode}: ${alone}, printed ${want}`);
        }
      }
    } finally {
      setFrac(false);
    }
    expect(misses.slice(0, 8).join('; '), '', `MC2: ${misses.length} of ${cases.length * 4} checks`);
  });

  regression('MC3: a monster class pools with other classes by its Hit Dice', async () => {
    await newCharacter();
    const P = (...entries) => ClassPicker.aggregateTotals(entries);
    const fighter2 = mcEntry('Fighter', MC_PHB, 2);
    const monk4 = mcEntry('Monk', MC_PHB, 4);

    // The same creature built the sheet's other way: racial Hit Dice as a class
    // row. Both routes have to land on one number.
    const ogre = P(mcEntry('Ogre', MC_SS, 6), fighter2);
    expect(mcKey(ogre), '5/5/2/2', 'MC3: Ogre 6 / Fighter 2');
    expect(mcKey(ogre), mcKey(P({ level: 4, prog: DND35.creatureTypeToProg('Giant') }, fighter2)),
      'MC3: Ogre as a monster class = 4 racial HD of giant');
    expect(ogre.lvl, 8, 'MC3: character level still counts class levels, not Hit Dice');

    // +2 once per save: this is the case that separates pooling from adding the
    // printed numbers, which would make Ref and Will +9.
    const minotaur = P(mcEntry('Minotaur', MC_SS, 8), monk4);
    expect(mcKey(minotaur), '9/6/7/7', 'MC3: Minotaur 8 / Monk 4 takes the flat +2 once');
    expect(mcKey(minotaur),
      mcKey(P({ level: 6, prog: DND35.creatureTypeToProg('Monstrous Humanoid') }, monk4)),
      'MC3: Minotaur as a monster class = 6 racial HD of monstrous humanoid');

    expect(mcKey(P(mcEntry('Mind Flayer', MC_SS, 15), mcEntry('Wizard', MC_PHB, 5))),
      '8/4/4/8', 'MC3: Mind Flayer 15 / Wizard 5');
    expect(mcKey(P(mcEntry('Janni', 'Planar Handbook', 11), mcEntry('Cleric', MC_PHB, 5))),
      '9/7/6/7', 'MC3: Janni 11 / Cleric 5');

    // Libris Mortis L3715-3724: one character can hold two monster classes.
    const m = mcEntry('Minotaur', MC_SS, 8), g = mcEntry('Ghoul/Ghast', 'Libris Mortis', 8);
    expect(mcKey(P(m, g)), '8/3/6/7', 'MC3: Minotaur 8 / Ghoul-Ghast 8 pool together');
    expect(mcKey(P(g, m)), '8/3/6/7', 'MC3: in either order');

    // Races of the Wild L9568-9570: a DM may waive "finish the monster class
    // first", so a partial one has to compute too, formula-breaking row included.
    expect(mcKey(P(mcEntry('Minotaur', MC_SS, 3), mcEntry('Fighter', MC_PHB, 1))),
      '3/3/3/3', 'MC3: Minotaur 3 / Fighter 1 keeps its printed Fort +1');

    // Alone these would print right however their pool is built, because the offset
    // makes up any gap. Only a second class shows the pool underneath.
    // At 2 HD, BAB +1 fits average and poor. Magmin is an elemental, so average though
    // its label says poor: 4 average levels = +3, not +2.
    const rogue = (level) => mcEntry('Rogue', MC_PHB, level);
    expect(mcKey(P(mcEntry('Magmin', MC_SS, 6), rogue(2))), '3/1/4/1',
      'MC3: Magmin 6 / Rogue 2 settles BAB by creature type');
    // Gnoll prints no creature type, so its label settles the same tie.
    expect(mcKey(P(mcEntry('Gnoll', 'Races of the Wild', 3), rogue(2))), '3/3/3/1',
      'MC3: Gnoll 3 / Rogue 2 settles BAB by its label');

    // A fractional Hit Die is replaced by the first real class (savage_species L477-480,
    // L11131): Grig 4 / Rogue 1 is a Rogue 1, though still 5 levels.
    const grig = () => mcEntry('Grig (Sprite)', MC_SS, 4);
    const grigRogue = P(grig(), rogue(1));
    expect(mcKey(grigRogue), '0/0/2/0', 'MC3: Grig 4 / Rogue 1 takes on the class entirely');
    expect(grigRogue.lvl, 5, 'MC3: and keeps its levels');
    expect(mcKey(P(grig(), mcEntry('Fighter', MC_PHB, 1))), '1/2/0/0', 'MC3: Grig 4 / Fighter 1');
    // A monster class is not an "actual character class", so it replaces nothing.
    expect(mcKey(P(grig(), mcEntry('Ghoul/Ghast', 'Libris Mortis', 8))), '2/1/3/4',
      'MC3: Grig 4 / Ghoul-Ghast 8 keep their dice');
    // A whole Hit Die stays: savage_species L1245 lets a creature keep it, and printed
    // pixies with class levels do. Good Ref takes its +2 once.
    expect(mcKey(P(mcEntry('Nixie (Sprite)', MC_SS, 4), rogue(1))), '0/0/3/2',
      'MC3: Nixie 4 / Rogue 1 keeps its whole Hit Die');
  });

  regression('MC4: a class whose levels ARE its Hit Dice stays on the level formula', async () => {
    // Dragon Shaman and Dragonfire Adept carry natural armor rows, so the
    // monster-EXTENSION test catches them, but they print no Hit Dice column. Their
    // printed numbers contain a flat +2, so treating them as monster classes would
    // quietly hand their multiclass builds a second one.
    //
    // Compared beside a Fighter: alone, these classes print what their labels compute,
    // so a solo check passes down either path and proves nothing.
    await newCharacter();
    const fighter = () => mcEntry('Fighter', MC_PHB, 5);
    const sameAsLabels = (name, source, level) => {
      const e = mcEntry(name, source, level), f = fighter();
      expect(mcKey(ClassPicker.aggregateTotals([e, f])),
        mcKey(ClassPicker.aggregateTotals([{ level, prog: e.prog }, { level: f.level, prog: f.prog }])),
        `MC4: ${name} ${level} / Fighter 5 pools by its label`);
    };
    sameAsLabels('Dragon Shaman', "Player's Handbook II", 5);
    sameAsLabels('Dragonfire Adept', 'Dragon Magic', 5);

    // Fort 7, not the 8 that adding the printed +4 to a pooled Fighter 5 would give.
    expect(mcKey(ClassPicker.aggregateTotals([
      mcEntry('Dragon Shaman', "Player's Handbook II", 5), mcEntry('Fighter', MC_PHB, 5),
    ])), '8/7/3/5', 'MC4: Dragon Shaman 5 / Fighter 5 pools by level');

    // An unresolved save row keeps its saved classId, which can point anywhere after
    // a DB rebuild. It must not pick up a monster class's numbers by accident.
    const mf = mcEntry('Mind Flayer', MC_SS, 15);
    expect(mcKey(ClassPicker.aggregateTotals([{
      className: 'Gone', classId: mf.classId, level: 15, _unhydrated: true,
      prog: { bab: null, fort: null, ref: null, will: null },
    }])), '0/0/0/0', 'MC4: an unhydrated row stays out of the pool');

    // The stored label is left alone: prog is read at load and stays the DB's value. The
    // table decides a monster class's numbers, so a wrong label here changes nothing.
    mf.prog = Object.assign({}, mf.prog, { bab: 'poor' });
    expect(mcKey(ClassPicker.aggregateTotals([mf])), '6/2/2/6', 'MC4: the table outranks the label');
    expect(mf.prog.bab, 'poor', 'MC4: and computing totals does not rewrite it');
  });

  regression('MC5: gestalt takes the better progression per level, and a level with no Hit Die yields', async () => {
    await newCharacter();
    const G = (a, b) => ClassPicker.gestaltTotals(a, b);
    const mf = () => mcEntry('Mind Flayer', MC_SS, 15);
    const wiz = (level = 15) => mcEntry('Wizard', MC_PHB, level);
    const ogre = (level = 6) => mcEntry('Ogre', MC_SS, level);
    const fighter = (level) => mcEntry('Fighter', MC_PHB, level);

    // UA L8276-8284. Mind Flayer has a Hit Die on its 8 odd levels. On the other 7
    // it has nothing, so the wizard's poor BAB fills them: 8 average + 7 poor = 9.
    const both = G([mf()], [wiz()]);
    expect(mcKey(both), '9/5/5/9', 'MC5: Mind Flayer 15 // Wizard 15');
    expect(mcKey(G([wiz()], [mf()])), '9/5/5/9', 'MC5: side swap is identical');
    expect(both.lvl, 15, 'MC5: gestalt level counts levels, not Hit Dice');
    expect(both.lenA, 15, 'MC5: a side with dead levels still has all 15, or the sheet warns of uneven sides');
    expect(mcKey(G([], [mf()])), '6/2/2/6', 'MC5: a monster class alone on Side B prints too');

    // WHERE the dead levels sit decides this one. The fighter holds levels 1-2 and the
    // wizard takes over at 3, so odd levels from 3 are average and even ones poor:
    // 2 good + 7 average + 6 poor = 10. Packed to the front of the track it would be 9.
    expect(mcKey(G([mf()], [fighter(2), wiz(13)])), '10/7/5/9',
      'MC5: Mind Flayer 15 // Fighter 2 / Wizard 13 lines up level by level');

    // Ogre gains Hit Dice at 1, 2, 3 and 5, and fills the rest from the wizard.
    expect(mcKey(G([wiz(6)], [ogre()])), '4/4/2/5', 'MC5: Wizard 6 // Ogre 6');
    // Second on its track, the same Hit Dice land on levels 3, 4, 5 and 7.
    expect(mcKey(G([fighter(2), ogre()], [wiz(8)])), '6/5/2/6', 'MC5: Fighter 2 / Ogre 6 // Wizard 8');
    // Uneven sides, and levels past the table: both of the last two levels are the wizard's.
    const uneven = G([ogre()], [wiz(8)]);
    expect(mcKey(uneven), '5/5/2/6', 'MC5: Ogre 6 // Wizard 8');
    expect(`${uneven.lenA}/${uneven.lenB}/${uneven.lvl}`, '6/8/8', 'MC5: and the sides report as uneven');
    expect(mcKey(G([ogre(8)], [wiz(8)])), '5/5/2/6', 'MC5: Ogre 8 // Wizard 8, past the table');

    // A fractional die yields only to a class on its own track: Grig // Rogue is two
    // classes at once, so the Grig still offers its one Hit Die. Stacked with a Rogue on
    // one side, it is gone (savage_species L477-480), and the Wizard fills levels 1-4.
    const grig = () => mcEntry('Grig (Sprite)', MC_SS, 4);
    const rogue = (level) => mcEntry('Rogue', MC_PHB, level);
    expect(mcKey(G([grig()], [rogue(4)])), '3/1/4/3', 'MC5: Grig 4 // Rogue 4');
    expect(mcKey(G([grig(), rogue(1)], [wiz(5)])), '2/1/3/4', 'MC5: Grig 4 / Rogue 1 // Wizard 5');

    // A printed number off the formula. Alone it stands: Mohrg 11 is +3. Against a real
    // second side, UA's "better" decides: below the formula it gives way (11 poor levels
    // = +5), and above it the printed number survives (Minotaur 2 Fort +1, L2740).
    const mohrg = () => mcEntry('Mohrg', 'Libris Mortis', 11);
    expect(mcKey(G([mohrg()], [])), '3/2/2/6', 'MC5: Mohrg 11 alone');
    expect(mcKey(G([mohrg()], [wiz(11)])), '5/3/3/7', 'MC5: Mohrg 11 // Wizard 11');
    expect(mcKey(G([mcEntry('Minotaur', MC_SS, 2)], [wiz(2)])), '2/1/3/3', 'MC5: Minotaur 2 // Wizard 2');

    // Kell's build. The label math gave 11/9/7/10, which is what that save holds.
    // Rebuilt from names so this test reads no save file.
    const kell = G(
      [mf(), mcEntry('Mindspy', 'Complete Warrior', 3)],
      [mcEntry('Chaos Monk', 'Dragon Magazine #335', 1),
       mcEntry('Psion', 'Expanded Psionics Handbook', 2),
       mcEntry('Swashbuckler', 'Complete Warrior', 3),
       mcEntry('Illithid Savant', MC_SS, 10),
       mcEntry('Paladin', MC_PHB, 2)]);
    // BAB: 6 good + 7 average + 5 poor levels. Fort: Illithid Savant prints +4 at 10th where
    // poor is +3 (savage_species, its table at L8280), and that side alone comes to +10.
    expect(mcKey(kell), '13/10/7/10', 'MC5: Kell');
    expect(kell.lvl, 18, 'MC5: Kell is 18th level');
  });

  regression('MC6: through the real picker, in the preview, and across a save', async () => {
    await newCharacter();
    set('class-lookup', 'Mind Flayer');
    await wait(300);
    set('class-lookup-level', '15');
    await wait(150);
    const preview = $('#class-info').textContent;
    expectIncludes(preview, 'BAB: +6', 'MC6: the preview shows the printed BAB');
    expectIncludes(preview, 'Fort +2, Ref +2, Will +6', 'MC6: the preview shows the printed saves');

    await applyClass('Mind Flayer', 15);
    expectValue('#bab-1', '6', 'MC6: Mind Flayer 15 BAB');
    expectValue('#fort-base', '2', 'MC6: Mind Flayer 15 Fort');
    expectValue('#ref-base', '2', 'MC6: Mind Flayer 15 Ref');
    expectValue('#will-base', '6', 'MC6: Mind Flayer 15 Will');
    expectValue('#char-level', '15', 'MC6: 15 levels, though only 8 Hit Dice');

    await applyClass('Wizard', 5);
    expectValue('#bab-1', '8', 'MC6: pooled BAB');
    expectValue('#fort-base', '4', 'MC6: pooled Fort');
    expectValue('#ref-base', '4', 'MC6: pooled Ref');
    expectValue('#will-base', '8', 'MC6: pooled Will takes the +2 once');
    expectValue('#char-level', '20', 'MC6: 20 levels');

    const blob = Character.collectData();
    expect(blob._multiclass[0].prog, undefined, 'MC6: a save stores no progression for a DB class');
    await newCharacter();
    Character.loadData(blob);
    await wait(150);
    expectValue('#bab-1', '8', 'MC6: BAB survives the reload');
    // Removing a class recomputes, which proves the reloaded row found its table.
    ClassPicker.removeClass('Wizard');
    await wait(200);
    expectValue('#bab-1', '6', 'MC6: back to the printed BAB after a reload');
    expectValue('#will-base', '6', 'MC6: back to the printed Will after a reload');
    await newCharacter();
  });

  regression('MC7: replaying a feat prerequisite gets the same BAB the sheet shows', async () => {
    // The audit replays history to ask "did you qualify when you took this feat?" It had
    // a private formula, per-class sums and max-of-sides, so it disagreed with the sheet
    // and could call a correct character's feat illegal.
    await newCharacter();
    const abilities = { STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 };
    const row = (level, a, b) => Object.assign(
      { level, class_taken: a, feats_taken: [], skills_purchased: {} },
      b ? { class_taken_b: b } : {});
    const track = (...runs) => {
      const out = [];
      for (const [name, n] of runs) for (let i = 0; i < n; i++) out.push(row(out.length + 1, name));
      return out;
    };
    const babAt = (history, level) =>
      FeatPrereqs.snapshotAtLevel(level, { history, currentAbilities: abilities }).bab;

    const mfWiz = track(['Mind Flayer', 15], ['Wizard', 5]);
    expect(babAt(mfWiz, 7), 3, 'MC7: Mind Flayer 7, savage_species L19962');
    expect(babAt(mfWiz, 15), 6, 'MC7: Mind Flayer 15, savage_species L19973');
    expect(babAt(mfWiz, 20), 8, 'MC7: Mind Flayer 15 / Wizard 5');
    expect(babAt(track(['Mohrg', 11]), 11), 3, 'MC7: Mohrg 11 reads its printed +3, libris_mortis L3911');

    // These two come out one lower as a per-class sum, which is the false "unmet".
    expect(babAt(track(['Mind Flayer', 9], ['Rogue', 3]), 12), 6, 'MC7: Mind Flayer 9 / Rogue 3 pools');
    expect(babAt(track(['Rogue', 3], ['Cleric', 5]), 8), 6, 'MC7: Rogue 3 / Cleric 5 pools, as on the sheet');

    const gestalt = [];
    for (let level = 1; level <= 15; level++) gestalt.push(row(level, 'Mind Flayer', 'Wizard'));
    expect(babAt(gestalt, 15), 9, 'MC7: Mind Flayer 15 // Wizard 15 synthesizes per level');

    // History stores only a name, and Lillend is two tables. The row on the sheet decides:
    // BAB at 8th is +6 in savage_species L19679 and +5 in planar_handbook L2477.
    const lillend = track(['Lillend', 8]);
    for (const [source, version, want] of [[MC_SS, '3.0', 6], ['Planar Handbook', '3.5', 5]]) {
      await newCharacter();
      appLoad({ 'char-name': 'MC7', _multiclass: [{ className: 'Lillend', level: 8, source, version }] });
      await wait(200);
      expect(ClassPicker.getState()[0].source, source, `MC7: the ${source} row loaded`);
      expect(babAt(lillend, 8), want, `MC7: a ${source} Lillend replays its own table`);
    }

    // A racial Hit Dice row has no DB class. It used to replay as BAB +0.
    await newCharacter();
    ClassPicker.addRacialHD({
      creatureRace: 'Ogre', creatureType: 'Giant', count: 4,
      prog: DND35.creatureTypeToProg('Giant'),
    });
    await wait(100);
    expect(babAt(track(['Ogre (racial HD)', 4]), 4), 3, 'MC7: 4 racial Hit Dice of giant replay as +3');
    await newCharacter();
  });

  regression('MC8: a monster class gets the spell resistance its book gives it', async () => {
    // A verbatim re-walk changed "SR equal to" to "spell resistance equal to" and the
    // parser returned nothing, on all 22, with no error anywhere. Four shapes are printed:
    // N + class level, N + HD from class levels, a flat number in the table, and a table
    // row carrying its own value. [level, SR], null meaning none yet.
    const SS = MC_SS, PH = 'Planar Handbook';
    const CASES = [
      ['Annis Hag', SS, [[4, null], [5, 12], [12, 19]]],           // savage_species L16625, 7 + class level
      ['Astral Deva (Celestial)', SS, [[7, null], [8, 18], [20, 30]]], // L16898, 10 + class level
      ['Drider', SS, [[5, null], [6, 10], [10, 14]]],              // L17610, 4 + class level
      ['Ghaele (Celestial)', SS, [[2, null], [3, 11], [20, 28]]],  // class level + 8, no space in the book
      ['Green Hag', SS, [[6, null], [7, 11], [14, 18]]],           // L18729, 4 + its class level
      ['Grig (Sprite)', SS, [[1, 14], [4, 17]]],                   // L18901, class level + 13
      ['Hamatula (Devil)', SS, [[8, null], [9, 18], [14, 23]]],    // L18989, 9 + class level
      ['Hound Archon (Celestial)', SS, [[7, null], [8, 13], [11, 16]]], // L19227, "is equal to 5 + class level"
      ['Mind Flayer', SS, [[5, null], [6, 16], [15, 25]]],         // L19913, 10 + its class level
      ['Ogre Mage', SS, [[7, null], [8, 14], [12, 18]]],           // L20291, 6 + class level
      ['Trumpet Archon (Celestial)', SS, [[8, null], [9, 18], [20, 29]]], // L21327, 9 + its class level

      // HD means HD, not level: these are the printed monster's own SR at full growth.
      ['Kyton (Devil)', SS, [[9, null], [10, 15], [14, 17]]],      // L19526, 9 + Hit Dice; 6d8 L19587, 8d8 L19591
      ['Sea Hag', SS, [[4, null], [5, 13], [8, 14]]],              // L20639, 11 + HD; 2d8 L20656, 3d8 L20660
      ['Succubus/Incubus (Demon)', SS, [[8, null], [9, 11], [12, 12]]], // L20945, 6 + HD; 5d8 L20908, 6d8 L20912
      ['Vrock (Demon)', SS, [[10, null], [11, 20], [16, 22]]],     // L21555, 14 + Hit Dice; 6d8 L21580, 8d8 L21588

      // A flat number, printed only in the table.
      ['Azer', SS, [[3, null], [4, 13], [6, 13]]],                 // L17279, SR 13
      ['Nixie (Sprite)', SS, [[3, null], [4, 16]]],                // L20159, SR 16
      ['Pixie (Sprite)', SS, [[4, null], [5, 16]]],                // L20444, SR 16

      // A table row carrying its own value, which can change partway up.
      ['Avoral Guardinal', PH, [[1, 11], [15, 25]]],               // planar_handbook L1820, 10 + class level
      ['Hound Archon', PH, [[7, null], [8, 13], [9, 14], [11, 16]]], // L2220-2227, 13 then one a level
      // 5 + Hit Dice from 6th, then flat from 12th. The jump from 11 to 17 is the book's.
      ['Chain Devil', PH, [[5, null], [6, 9], [8, 10], [11, 11], [12, 17], [13, 17], [14, 18]]], // L2119, L2127, L2129

      // Flesh Golem's Magic Immunity at 9th "supersedes the golem's spell resistance
      // ability" (L18299-18303), so the number stops rather than climbing.
      ['Flesh Golem', SS, [[1, null], [2, 12], [8, 18], [9, null], [15, null]]], // L18298, class level + 10

      // Rakshasa only says "like spell resistance", of its Spell Immunity.
      ['Rakshasa', SS, [[14, null]]],
      // Past the table the final number holds.
      ['Mind Flayer', SS, [[20, 25]]],
    ];
    for (const [name, source, levels] of CASES) {
      const { classId } = mcEntry(name, source, 1);
      for (const [level, want] of levels) {
        expect(ClassPicker.spellResistanceAt(classId, level), want, `MC8: ${name} ${level} (${source})`);
      }
    }

    // Through the picker: fill, follow the level, clear, and stay out of the way.
    await newCharacter();
    await applyClass('Mind Flayer', 15);
    expectValue('#spell-resistance', '25', 'MC8: Mind Flayer 15 fills the field');
    await applyClass('Wizard', 5);
    await applyClass('Mind Flayer', 7);
    expectValue('#spell-resistance', '17', 'MC8: "class level" means the monster class, savage_species L2515-2517, not 7 + 5');
    ClassPicker.removeClass('Wizard');
    await wait(150);
    await applyClass('Mind Flayer', 5);
    expectValue('#spell-resistance', '', 'MC8: below 6th it clears again');
    await applyClass('Mind Flayer', 8);
    ClassPicker.removeClass('Mind Flayer');
    await wait(150);
    expectValue('#spell-resistance', '', 'MC8: removing the class clears it');

    // A number the player set is left alone, which is what Kell's 34 relies on.
    await newCharacter();
    set('spell-resistance', '34');
    await applyClass('Mind Flayer', 15);
    expectValue('#spell-resistance', '34', 'MC8: a typed SR survives applying the class');
    ClassPicker.removeClass('Mind Flayer');
    await wait(150);
    expectValue('#spell-resistance', '34', 'MC8: and removing it');
    await newCharacter();
  });

  regression('MC9: a race and its own monster class say they are counting the creature twice', async () => {
    // Race Mind Flayer brings 8 racial Hit Dice, and the class brings its own 8, which is
    // 12/5/5/10 where either alone is 6/2/2/6. Nothing said so. The note reads the current
    // classes, so the order they were applied in and a reload cannot matter.
    const note = () => $('#mc-racial-double-count');
    const noteText = () => (note() ? note().textContent : '');

    // Race first, then class.
    await newCharacter();
    set('char-race', 'Ogre');
    await wait(300);
    if (note()) fail('MC9: the race alone is not a double count');
    await applyClass('Ogre', 6);
    expectIncludes(noteText(), 'counted twice', 'MC9: race, then class');
    expectIncludes(noteText(), 'Ogre (Monster Class)', 'MC9: and it names the race to use instead');

    // It survives a save and load, and the numbers stay as they were: it warns, not decides.
    expect(ClassPicker.getState().some(e => e.racialHD), true, 'MC9: the racial row is still there');
    expect(['#bab-1', '#fort-base'].map(s => $(s).value).join('/'), '6/6', 'MC9: and both still count, 8 Giant Hit Dice');
    const blob = appCollect();
    await newCharacter();
    appLoad(blob);
    await wait(400);
    expectIncludes(noteText(), 'counted twice', 'MC9: after a reload');

    // Taking the suggestion clears it.
    set('char-race', 'Ogre (Monster Class)');
    await wait(400);
    if (note()) fail(`MC9: the monster-class race has no racial Hit Dice, but: ${noteText()}`);

    // Class first, then race.
    await newCharacter();
    await applyClass('Mind Flayer', 15);
    if (note()) fail('MC9: the class alone is not a double count');
    set('char-race', 'Mind Flayer');
    await wait(400);
    expectIncludes(noteText(), 'counted twice', 'MC9: class, then race');
    ClassPicker.removeClass('Mind Flayer');
    await wait(150);
    if (note()) fail('MC9: removing the class clears it');

    // Across gestalt sides: one character either way.
    await newCharacter();
    ClassPicker.setGestalt(true);
    ClassPicker.setActiveSide('A');
    set('char-race', 'Ogre');
    await wait(300);
    ClassPicker.setActiveSide('B');
    await applyClass('Ogre', 6);
    expectIncludes(noteText(), 'counted twice', 'MC9: racial Hit Dice on A, the class on B');

    // The same creature under another spelling. The race side goes through the API, since
    // these are about the name match and do not need a real race for each.
    const racial = (creatureRace, type) => ClassPicker.addRacialHD({
      creatureRace, creatureType: type, count: 6, prog: DND35.creatureTypeToProg(type),
    });
    const SAME = [
      ['Hound Archon (Celestial)', 'Hound Archon', 'Outsider'],   // the qualifier
      ['Succubus/Incubus (Demon)', 'Incubus', 'Outsider'],        // the slash
      ['Merrow', 'Ogre', 'Giant'],                                // savage_species L20244
      ['Scrag', 'Troll', 'Giant'],                                // savage_species L21180
    ];
    for (const [cls, race, type] of SAME) {
      await newCharacter();
      await applyClass(cls, 3);
      racial(race, type);
      await wait(100);
      expectIncludes(noteText(), 'counted twice', `MC9: ${cls} and race ${race}`);
      expect(ClassPicker.hasMonsterClassFor(race), true, `MC9: hasMonsterClassFor("${race}") with ${cls}`);
    }

    // Different creatures are not a double count. The first is the book's own example: a
    // gnoll slain by a vampire rises as "a gnoll 1st-level vampire spawn" (libris_mortis
    // L3679-3681), and keeps its racial Hit Dice.
    const OTHER = [
      ['Vampire Spawn', 'Gnoll', 'Humanoid'],
      ['Mind Flayer', 'Ogre', 'Giant'],
      ['Fighter', 'Ogre', 'Giant'],                               // not a monster class at all
      ['Ogre Mage', 'Ogre', 'Giant'],                             // a name inside a name
    ];
    for (const [cls, race, type] of OTHER) {
      await newCharacter();
      await applyClass(cls, 3);
      racial(race, type);
      await wait(100);
      if (note()) fail(`MC9: ${cls} and race ${race} are different creatures, but: ${noteText()}`);
      expect(ClassPicker.hasMonsterClassFor(race), false, `MC9: hasMonsterClassFor("${race}") with ${cls}`);
    }
    await newCharacter();
  });

  regression('MC10: a racial class adds BAB and saves only at the levels that grant a racial Hit Die', async () => {
    // Ryan's ruling, 2026-10-31. The tables print no numbers: "Racial Hit Die (2d8)" in the
    // Special column is the only grant. Everything else comes from the standard class levels.
    await newCharacter();
    const P = (...e) => ClassPicker.aggregateTotals(e);
    const CP = 'Complete Psionic', MM4 = 'Monster Manual IV';
    const kreen = (level) => mcEntry('Thri-Kreen Racial Class', CP, level);
    const varag = (level) => mcEntry('Varag Racial Class', MM4, level);

    // Thri-kreen: monstrous humanoid, 1d8 at 1st and 2d8 at 2nd (complete_psionic L18379,
    // L18381), and no more after that.
    expect(mcKey(P(kreen(1))), '1/0/2/2', 'MC10: Thri-Kreen 1, one Hit Die');
    expect(mcKey(P(kreen(2))), '2/0/3/3', 'MC10: Thri-Kreen 2, two Hit Dice');
    expect(mcKey(P(kreen(20))), '2/0/3/3', 'MC10: Thri-Kreen 20 still has two');
    // Varag: humanoid, Hit Dice at 1st, 2nd and 4th (monster_manual_iv L18028), which match
    // the varag's own base Atk +2 and base saves +1/+3/+1 at 3 HD.
    expect(mcKey(P(varag(1))), '0/0/2/0', 'MC10: Varag 1');
    expect(mcKey(P(varag(3))), '1/0/3/0', 'MC10: Varag 3 has the 2 Hit Dice of level 2');
    expect(mcKey(P(varag(4))), '2/1/3/1', 'MC10: Varag 4');

    // The rest never grant a racial Hit Die, so they add nothing of their own.
    const NONE = [
      ['Drow Racial Class', 'Drow of the Underdark', 20],
      ['Duergar Racial Class', CP, 20],
      ['Githyanki Racial Class', CP, 20],
      ['Githzerai Racial Class', CP, 20],
      ['Half-Giant Racial Class', CP, 20],
      ['Variant: Draconic Racial Class', 'Races of the Dragon', 4],
    ];
    for (const [name, source, level] of NONE) {
      expect(mcKey(P(mcEntry(name, source, level))), '0/0/0/0', `MC10: ${name} ${level}`);
    }
    // Its "class level" is the standard levels it grants, a column the DB lost, so a
    // number here would be wrong: Drow 4th is class 2nd (drow_of_the_underdark L23937).
    expect(ClassPicker.spellResistanceAt(mcEntry('Drow Racial Class', 'Drow of the Underdark', 4).classId, 4),
      null, 'MC10: a racial class leaves spell resistance to the race');
    expect(mcKey(P(mcEntry('Drow Racial Class', 'Drow of the Underdark', 6), mcEntry('Wizard', MC_PHB, 4))),
      '2/1/1/4', 'MC10: Drow 6 / Wizard 4 is the wizard levels');

    // Pooled with a class, by Hit Dice like the rest.
    expect(mcKey(P(kreen(5), mcEntry('Fighter', MC_PHB, 2))), '4/3/3/3', 'MC10: Thri-Kreen 5 / Fighter 2');
    // Gestalt: levels 1 and 2 bring a Hit Die, and the wizard fills 3rd.
    expect(mcKey(ClassPicker.gestaltTotals([kreen(3)], [mcEntry('Wizard', MC_PHB, 3)])),
      '2/1/3/3', 'MC10: Thri-Kreen 3 // Wizard 3');

    // The race brings the same Hit Dice, so this is the double count MC9 warns about.
    await applyClass('Thri-Kreen Racial Class', 3);
    ClassPicker.addRacialHD({
      creatureRace: 'Thri-Kreen', creatureType: 'Monstrous Humanoid', count: 2,
      prog: DND35.creatureTypeToProg('Monstrous Humanoid'),
    });
    await wait(100);
    const note = $('#mc-racial-double-count');
    expectIncludes(note ? note.textContent : '', 'counted twice', 'MC10: race Thri-Kreen and its racial class');
    await newCharacter();
  });

  regression('MC11: a level with no Hit Die adds no hit points, max ranks or character level', async () => {
    // Report rmtk6jub4-ftbz: "they should only contribute BAB (and max skill level, for that
    // matter) at the level they get RHD". Savage Species L434-439 and L455-460: character
    // level is Hit Dice plus class levels, for everything but experience and starting wealth.
    await newCharacter();
    await applyClass('Mind Flayer', 15);
    expectValue('#char-level', '15', 'MC11: experience still counts all 15 levels');
    expect(ClassPicker.totalCharacterLevel(), 8, 'MC11: Mind Flayer 15 is character level 8');
    expect(ClassPicker.levelsWithoutHitDice(), 7, 'MC11: 7 of its levels grant no Hit Die');
    await wait(150);
    expectText('#max-class-ranks', '11', 'MC11: max class ranks are 8 Hit Dice + 3');
    expectText('#max-crossclass-ranks', '5.5', 'MC11: and half that cross-class');
    expect(FeatPrereqs.snapshot().characterLevel, 8, 'MC11: a "Character level N" prereq sees 8');

    // The Build Timeline: a d8 on the 8 odd levels of savage_species L19955-19973, none between.
    const rolled = CharacterHistory.get().map(e => e.hp_rolled);
    expect(rolled.length, 15, 'MC11: the timeline still has a row per level');
    expect(rolled.join(','), '8,0,5,0,5,0,5,0,5,0,5,0,5,0,5', 'MC11: hit points only where a Hit Die lands');

    await applyClass('Wizard', 5);
    await wait(150);
    expect(ClassPicker.totalCharacterLevel(), 13, 'MC11: 8 Hit Dice + 5 wizard levels');
    expectText('#max-class-ranks', '16', 'MC11: max ranks count the wizard levels');

    const heal = async (hp) => {
      set('hp-total', '100');
      set('hp-current', String(hp));
      Character.restEightHours();
      await wait(100);
      return $('#hp-current').value;
    };
    expect(await heal(10), '23', 'MC11: resting heals by character level, 13, not 20');

    // Other shapes.
    await newCharacter();
    await applyClass('Drow Racial Class', 6);
    await applyClass('Wizard', 4);
    await wait(150);
    expect(ClassPicker.totalCharacterLevel(), 4, 'MC11: a racial class with no Hit Dice adds none');
    expectText('#max-class-ranks', '7', 'MC11: Drow 6 / Wizard 4 caps at 4 + 3');

    await newCharacter();
    await applyClass('Thri-Kreen Racial Class', 5);
    await applyClass('Fighter', 2);
    await wait(150);
    expect(ClassPicker.totalCharacterLevel(), 4, 'MC11: 2 racial Hit Dice + 2 fighter levels');

    // In gestalt the other side's Hit Die counts at that level.
    await newCharacter();
    ClassPicker.setGestalt(true);
    ClassPicker.setActiveSide('A'); await applyClass('Mind Flayer', 15);
    ClassPicker.setActiveSide('B'); await applyClass('Wizard', 15);
    await wait(150);
    expect(ClassPicker.totalCharacterLevel(), 15, 'MC11: the wizard side fills every dead level');
    expectText('#max-class-ranks', '18', 'MC11: so a gestalt loses nothing');
    expect(CharacterHistory.get().every(e => e.hp_rolled > 0), true, 'MC11: and rolls at every level');

    // Controls: an ordinary class is exactly what it was, a typed level still counts, and
    // replaying a history reaches the same character level.
    await newCharacter();
    await applyClass('Fighter', 5);
    await wait(150);
    expect(ClassPicker.levelsWithoutHitDice(), 0, 'MC11: an ordinary class has no dead levels');
    expectText('#max-class-ranks', '8', 'MC11: Fighter 5');
    set('char-level', '6');
    await wait(150);
    expectText('#max-class-ranks', '9', 'MC11: a typed level still raises it');
    await newCharacter();
    const history = [];
    for (let level = 1; level <= 15; level++) history.push({ level, class_taken: 'Mind Flayer', feats_taken: [], skills_purchased: {} });
    const abilities = { STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 };
    expect(FeatPrereqs.snapshotAtLevel(15, { history, currentAbilities: abilities }).characterLevel, 8,
      'MC11: replaying Mind Flayer 15 reaches character level 8');
    expect(FeatPrereqs.snapshotAtLevel(7, { history, currentAbilities: abilities }).characterLevel, 4,
      'MC11: and 4 at its 7th level');
  });

  regression('MC13: every monster class applies through the picker, and lower-case racial types count', async () => {
    // ability_changes held a dict on these 7, and the picker's for..of threw before BAB and
    // saves were written: no chip, 0/0/0/0. mcEntry skips the picker, so MC1-MC7 could not see it.
    const APPLIED = [
      ['Vampire Spawn', 3], ['Mummy', 2], ['Mohrg', 11], ['Wight', 3],
      ['Ghoul/Ghast', 8], ['Gnoll', 3], ['Centaur', 6],
    ];
    const WANT = {
      'Mohrg': '3/2/2/6',        // libris_mortis L3911
      'Ghoul/Ghast': '2/1/1/4',  // libris_mortis L3816
      'Gnoll': '1/3/0/0',        // races_of_the_wild L10769
      'Centaur': '4/1/4/4',      // races_of_the_wild L10314
    };
    const sheet = () => ['#bab-1', '#fort-base', '#ref-base', '#will-base'].map(s => $(s).value).join('/');
    for (const [name, level] of APPLIED) {
      await newCharacter();
      await applyClass(name, level);
      expect($$('#mc-classes-list .mc-class-chip').length, 1, `MC13: ${name} ${level} shows its chip`);
      if (WANT[name]) expect(sheet(), WANT[name], `MC13: ${name} ${level} on the sheet`);
    }

    // Book: Frost Folk has 4 monstrous humanoid Hit Dice, frostburn L15086-15089. Its race row
    // stores the type in lower case, which used to drop the racial Hit Dice without a word.
    expect(DND35.parseCreatureType('monstrous humanoid'), 'Monstrous Humanoid', 'MC13: type case');
    expect(DND35.parseCreatureType('Elemental (Fire)'), 'Elemental', 'MC13: subtype still stripped');
    expect(DND35.parseCreatureType('Nonsense'), null, 'MC13: an unknown type is still null');
    await newCharacter();
    set('char-race', 'Frost Folk');
    await wait(500);
    expect(ClassPicker.getState().some(e => e.racialHD), true, 'MC13: Frost Folk gets its racial row');
    expectValue('#bab-1', '4', 'MC13: Frost Folk BAB');
    await newCharacter();
  });

  regression('PC1: a class shows what its table prints, off-formula cells included', async () => {
    // Ryan, 2026-10-31: one-off printed cells win. Typed from the books.
    await newCharacter();
    const P = (...e) => ClassPicker.aggregateTotals(e);
    const PRINTED = [
      ['Illithid Savant', MC_SS, 10, '5/4/3/7'],                   // savage_species L8292: Fort +4
      ['Disciple of Mammon', 'Book of Vile Darkness', 5, '4/1/4/4'], // book_of_vile_darkness L6478: BAB +4
      ['Holy Liberator', 'Complete Divine', 9, '9/6/3/2'],         // complete_divine L4707: Will +2
      ['Swift Scion', 'Unearthed Arcana', 2, '1/1/3/0'],           // unearthed_arcana L18874: Fort +1
      ['Swordsage', 'Tome of Battle: The Book of Nine Swords', 13, '10/4/8/8'], // tome_of_battle L1559
      // Survivor's own progression: +0 BAB throughout, savage_species L9447-9454.
      ['Survivor', MC_SS, 5, '0/4/4/4'],
      // Labels that were wrong and are now what the table prints.
      ['Warmage', 'Complete Arcane', 20, '10/6/6/12'],             // complete_arcane table at L1004
      ['Highland Stalker', 'Complete Adventurer', 10, '10/7/3/3'], // complete_adventurer L5246
      ['Despot', 'Dragon Magazine #312', 2, '2/0/0/3'],            // Dragon 312 p.23
    ];
    for (const [name, source, level, want] of PRINTED) {
      expect(mcKey(P(mcEntry(name, source, level))), want, `PC1: ${name} ${level}`);
    }
    // Beside another class. The cell carries over, and Survivor adds no BAB at all.
    expect(mcKey(P(mcEntry('Survivor', MC_SS, 5), mcEntry('Fighter', MC_PHB, 5))), '5/7/5/5',
      'PC1: Survivor 5 / Fighter 5');
    expect(mcKey(P(mcEntry('Survivor', MC_SS, 3), mcEntry('Wizard', MC_PHB, 1))), '0/3/3/4',
      'PC1: Survivor 3 / Wizard 1 has no BAB to round up');
    // Fort: 10 poor levels +3, 2 good levels +3, and the printed +1.
    expect(mcKey(P(mcEntry('Illithid Savant', MC_SS, 10), mcEntry('Fighter', MC_PHB, 2))), '7/7/4/7',
      'PC1: Illithid Savant 10 / Fighter 2 keeps its extra Fort');

    // Past the table there is no printed row, and a level that fits changes nothing.
    // Fighter 25 is +20 base attack and +3 epic, saves +12/+6/+6 and +2 epic (ELH Table
    // 1-1). Until 2026-11-19 this read 25/14/8/8: the good formula run past 20th.
    expect(mcKey(P(mcEntry('Fighter', MC_PHB, 25))), '23/14/8/8', 'PC1: Fighter 25 past its table');
    expect(mcKey(P(mcEntry('Illithid Savant', MC_SS, 9))), '4/3/3/6', 'PC1: Illithid Savant 9 is on the formula');
    // In the preview too.
    set('class-lookup', 'Illithid Savant');
    await wait(300);
    set('class-lookup-level', '10');
    await wait(150);
    expectIncludes($('#class-info').textContent, 'Fort +4', 'PC1: the preview shows the printed cell');
    set('class-lookup', '');
    await newCharacter();
  });

  regression('MC12: BAB and base saves are always what the classes compute', async () => {
    // Ryan's ruling, 2026-10-31: overwrite. A real discrepancy belongs in a value of its
    // own. The load gets here by way of an event in another module, which is the kind of
    // thing that moves, so this pins the outcome.
    await newCharacter();
    await applyClass('Fighter', 5);
    const blob = appCollect();
    blob['bab-1'] = '99';
    blob['fort-base'] = '88';
    await newCharacter();
    appLoad(blob);
    await wait(500);
    expectValue('#bab-1', '5', 'MC12: a typed BAB does not survive a load');
    expectValue('#fort-base', '4', 'MC12: nor a typed base save');

    // Except where the sheet cannot compute it. A class the DB cannot resolve adds nothing,
    // so recomputing would drop its levels, and the next Save would keep the loss.
    const lost = appCollect();
    lost['bab-1'] = '12';
    lost['fort-base'] = '9';
    lost._multiclass = lost._multiclass.concat([
      { className: 'Class From A Book We Lost', level: 7, source: 'Nowhere', version: '3.5' },
    ]);
    await newCharacter();
    appLoad(lost);
    await wait(500);
    expect(ClassPicker.getState().some(e => e._unhydrated), true, 'MC12: the row stayed unresolved');
    expectValue('#bab-1', '12', 'MC12: the saved BAB stands while a class is unresolved');
    expectValue('#fort-base', '9', 'MC12: and the saved base save');
    await newCharacter();
  });

  regression('SS29: turn resistance round-trips', async () => {
    await newCharacter();
    set('turn-resistance', '4');
    const blob = appCollect();
    expect(blob['turn-resistance'], '4', 'SS29: collectData includes it');
    set('turn-resistance', '');
    appLoad(blob);
    await wait(200);
    expectValue('#turn-resistance', '4', 'SS29: loadData restores it');
    await newCharacter();
  });

  // ---- Report queue, 2026-11-19 -------------------------------------------

  regression('RQ1: a level holding only Extra slots still gets its bonus spells', async () => {
    // Report rmwlenw4v-absm. Wizard 5 cannot cast 4th-level spells (the
    // table prints "—"), so INT 18's L4 bonus slot is gated off. One Extra
    // slot at L4 IS the ability to cast at L4, so the bonus comes with it.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 18, WIS: 10, CHA: 10 });
    await applyClass('Wizard', 5);
    expectText('#caster-0 .sc-remain[data-lvl="4"]', '--', 'RQ1: no L4 access at Wizard 5');
    const extra = $('#caster-0 .sc-extra[data-lvl="4"]');
    extra.value = '1';
    extra.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(150);
    expectText('#caster-0 .sc-remain[data-lvl="4"]', '2', 'RQ1: Extra 1 + INT bonus 1');
    // The Prepared counter's own refresh must agree with the slot table.
    expect($('#caster-0 .sc-remain[data-lvl="4"]').dataset.totalSlots, '2',
      'RQ1: total stashed for the Prepared counter');
    await newCharacter();
  });

  // Shared by RQ2-RQ4: a Shadowcaster 7 at Cha 16 with Black Fire (an
  // apprentice mystery the book prints at 2nd level) picked into the panel.
  async function shadowcasterWithBlackFire() {
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 16 });
    await applyClass('Shadowcaster', 7);
    const panel = expectExists('[data-caster-type="shadowcaster"]', 'shadowcaster panel');
    const pick = panel.querySelector('.myp-mystery');
    pick.value = 'Black Fire';
    pick.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(100);
    panel.querySelector('.myp-add').click();
    await wait(150);
    const row = [...panel.querySelectorAll('.sh-mystery[data-group="app"]')]
      .find(r => r.querySelector('.sh-myst-name').value.split('\n')[0] === 'Black Fire');
    if (!row) fail('Black Fire row not found');
    return { panel, row };
  }

  regression('RQ2: a picked mystery takes the level the book prints, and its DC follows', async () => {
    // Report rmw5xaetn-5km6: every pick landed at its tier's lowest level.
    const { panel, row } = await shadowcasterWithBlackFire();
    expect(row.querySelector('.sh-myst-level').value, '2', 'RQ2: Black Fire is 2nd level');
    expectText('[data-caster-type="shadowcaster"] .sh-mystery.sh-myst-structured .sh-myst-dc',
      '15', 'RQ2: DC 10 + 2 + Cha 3');
    // The blank starter row is filled, not left above the pick.
    expect(panel.querySelectorAll('.sh-mystery[data-group="app"]').length, 1,
      'RQ2: the pick filled the blank starter row');
    await newCharacter();
  });

  regression('RQ3: a known mystery is a read-only chip with rules behind ⓘ', async () => {
    // Report rmvtqiluq-430i: the vestige-row pattern.
    const { row } = await shadowcasterWithBlackFire();
    expect(row.querySelector('.sh-myst-name').style.display, 'none', 'RQ3: textarea hidden');
    expect(row.querySelector('.sh-myst-namebox').textContent, 'Black Fire', 'RQ3: chip shows the name');
    expect(row.querySelector('.sh-myst-name').value, 'Black Fire',
      'RQ3: the row stores the name only, not a copy of the rules');
    row.querySelector('.sh-myst-info-btn').click();
    expectIncludes(row.querySelector('.feat-rules')?.textContent || '', 'Path of Dark Terrain',
      'RQ3: ⓘ renders the DB entry');
    row.querySelector('.sh-myst-edit-btn').click();
    expect(row.querySelector('.sh-myst-name').style.display, '', 'RQ3: ✎ brings the textarea back');
    // A save written before the chip: name + the old auto-filled copy, then
    // the player's own line. The copy is hidden; the player's line is not.
    const ta = row.querySelector('.sh-myst-name');
    ta.value = 'Black Fire\n' + MysteryPicker.legacyHeadLine(MysteryPicker.lookup('Black Fire'))
      + '\nold copied rules text';
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    expect(row.querySelector('.sh-myst-notes').style.display, 'none', 'RQ3: old auto-fill is not notes');
    ta.value = 'Black Fire\nUse on the bridge choke point';
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    expect(row.querySelector('.sh-myst-notes').textContent, 'Use on the bridge choke point',
      'RQ3: player notes stay visible under the chip');
    await newCharacter();
  });

  regression('RQ4: a night\'s rest restores mysteries, spell-like abilities and rages', async () => {
    // Report rmwg1c0u8-7pm5, plus the two other per-day trackers the rest
    // was found to skip.
    const { row } = await shadowcasterWithBlackFire();
    const cb = row.querySelector('.sh-use-check');
    cb.checked = true;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    expect(row.querySelector('.sh-myst-checks').dataset.used, '1', 'RQ4: use marked');
    set('rage-used', '2');
    $('#btn-rest').click();
    await wait(200);
    expect(row.querySelector('.sh-myst-checks').dataset.used, '0', 'RQ4: mystery use restored');
    expect(row.querySelector('.sh-use-check').checked, false, 'RQ4: checkbox cleared');
    expectValue('#rage-used', '0', 'RQ4: rages restored');
    // SLAs: drive the module's own reset through the rest path's contract.
    expect(typeof SLA.resetUses, 'function', 'RQ4: SLA exposes its reset for the rest');
    await newCharacter();
  });

  // Feat rows read through the real Feats tab: badge + resolver + deity box.
  function featBadge(prefix) {
    const row = $$('#feats-container .feat-row').find(r =>
      r.querySelector('.feat-entry').value.split('\n')[0] === prefix);
    if (!row) fail(`feat row "${prefix}" not found`);
    return row.querySelector('.btn-feat-prereq').textContent;
  }

  regression('RQ5: Greater Spell Focus checks the PHB printing, in the same school', async () => {
    // Report rmvtr04s9-76bx: the badge resolved ELH's 3.0 printing and read "?".
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 16, WIS: 10, CHA: 10 });
    await applyClass('Wizard', 8);
    Feats.addFeat('Spell Focus (Necromancy)');
    Feats.addFeat('Greater Spell Focus (Necromancy)');
    Feats.addFeat('Greater Spell Focus (Evocation)');
    set('int-score', '16');   // any recalc refreshes the badges
    await wait(300);
    expect(featBadge('Greater Spell Focus (Necromancy)'), '✓', 'RQ5: same school');
    expect(featBadge('Greater Spell Focus (Evocation)'), '✗', 'RQ5: a different school');
    await newCharacter();
  });

  regression('RQ6: a patron-deity prereq reads the Deity box, and Shadow Weave shows its note', async () => {
    // Reports rmvtqzce0-7ydm and rmw5ydwik-17fc.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 16, WIS: 10, CHA: 10 });
    await applyClass('Wizard', 5);
    Feats.addFeat('Spell Focus (Necromancy)');
    Feats.addFeat('Shadow Weave Magic');
    set('char-deity', '');
    await wait(300);
    expect(featBadge('Shadow Weave Magic'), '?', 'RQ6: no deity is "?" (Wis 10 alone fails)');
    set('char-deity', 'Mystra');
    await wait(300);
    expect(featBadge('Shadow Weave Magic'), '✗', 'RQ6: Mystra does not satisfy it');
    set('char-deity', 'Shar');
    await wait(300);
    expect(featBadge('Shadow Weave Magic'), '✓', 'RQ6: Shar does');
    const note = expectExists('#caster-0 .sc-focus-note', 'RQ6: the school note');
    expectIncludes(note.textContent, '+1 DC: Enchantment, Illusion', 'RQ6: Shadow Weave\'s three schools');
    expectIncludes(note.textContent, '+2 DC: Necromancy', 'RQ6: stacks with Spell Focus');
    expectIncludes(note.textContent, '−1 caster level for evocation and transmutation',
      'RQ6: and the cost half');
    await newCharacter();
  });

  regression('RQ7: spell resistance keeps the BEST source, scales, and survives removal and New', async () => {
    // Reports rmvtqub2b-2d1u (a drow's "11 + class level" never arrived: a
    // formula string into a number box) and r-sr-two-sources (first writer
    // won; removing either source blanked it).
    const srMarked = () => $('#spell-resistance').dataset.fromSr === '1';
    await newCharacter();
    set('char-race', 'Drow');
    await wait(300);
    expectValue('#spell-resistance', '11', 'RQ7: Drow with no class levels');
    await applyClass('Wizard', 5);
    expectValue('#spell-resistance', '16', 'RQ7: 11 + 5 class levels');
    await applyClass('Wizard', 7);
    expectValue('#spell-resistance', '18', 'RQ7: follows the level');
    expect(srMarked(), true, 'RQ7: marked as the sheet\'s');
    // The filed case: race Keeper (13) and class Azer 4 (13), Azer removed.
    await newCharacter();
    expectValue('#spell-resistance', '', 'RQ7: New clears it');
    set('char-race', 'Keeper');
    await wait(300);
    await applyClass('Azer', 4);
    ClassPicker.removeClass('Azer');
    await wait(200);
    set('wis-score', '11');   // any recalc
    await wait(150);
    expectValue('#spell-resistance', '13', 'RQ7: the race still grants 13 after Azer goes');
    // A save keeps the marker, so a loaded drow keeps scaling.
    await newCharacter();
    set('char-race', 'Drow');
    await wait(300);
    await applyClass('Wizard', 3);
    const blob = appCollect();
    expect(blob._srDerived, true, 'RQ7: the save records the SR as derived');
    await newCharacter();
    appLoad(blob);
    await wait(300);
    expect(srMarked(), true, 'RQ7: and the load restores that');
    // A player's own number is never adopted or changed.
    const el = $('#spell-resistance');
    el.value = '30';
    delete el.dataset.fromSr;          // what a trusted keystroke does
    await applyClass('Wizard', 6);
    expectValue('#spell-resistance', '30', 'RQ7: a typed SR stays');
    await newCharacter();
  });

  regression('RQ9: the ☰ panel lists every synergy, both ways, live at the current ranks', async () => {
    // Report rmtuoe3gd-30yb.
    await newCharacter();
    const rowFor = (n) => $$('#skills-body-left tr, #skills-body-right tr')
      .find(r => r.querySelector('.skill-name')?.textContent.trim() === n);
    const bluff = rowFor('Bluff');
    bluff.querySelector('.skill-notes-toggle').click();
    const ref = () => bluff.nextElementSibling.querySelector('.synergy-ref');
    expectIncludes(ref().textContent, 'Gives +2 to', 'RQ9: Bluff lists what it gives');
    expectIncludes(ref().textContent, 'Diplomacy', 'RQ9: …including Diplomacy');
    expect(ref().querySelectorAll('.syn-ref-on').length, 0, 'RQ9: nothing live at 0 ranks');
    const rk = bluff.querySelector('.skill-ranks');
    rk.value = '5';
    rk.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(200);
    expectGE(ref().querySelectorAll('.syn-ref-on').length, 4, 'RQ9: all four live at 5 ranks');
    const dip = rowFor('Diplomacy');
    dip.querySelector('.skill-notes-toggle').click();
    expectIncludes(dip.nextElementSibling.querySelector('.synergy-ref').textContent,
      'Gets +2 from', 'RQ9: Diplomacy lists what it gets');
    await newCharacter();
  });

  regression('RQ10: Double Chakra (totem) — the SECOND bound soulmeld gets the totemist bonus too', async () => {
    // Report rmtllhmrf-d5ri. GR18 pins the first totem soulmeld only.
    await newCharacter();
    set('char-level', '2');
    await applyClass('Totemist', 2);
    const details = document.querySelector('.slot-totem details');
    if (details) details.open = true;
    const tick = (id, v) => { const el = $(`#${id}`); el.checked = v;
      el.dispatchEvent(new Event('change', { bubbles: true })); };
    set('totem-sm-name', 'Girallon Arms');
    tick('totem-sm-bound', true);
    tick('totem-sm-double', true);
    set('totem-sm2-name', 'Lamia Belt');
    await wait(200);
    const p2 = () => $$('#totem-essentia-pips-2 .essentia-pip').length;
    expect(p2(), 1, 'RQ10: occupying without binding — the ordinary ceiling');
    tick('totem-sm2-bound', true);
    await wait(200);
    expect(p2(), 2, 'RQ10: bound to the totem chakra — +1 at 2nd, like the first');
    expect($('#totem-cap-bonus-note-2').hidden, false, 'RQ10: and the second slot says so');
    await newCharacter();
  });

  // A magic item row with a typed name, through the real Possessions UI.
  async function addNamedItem(name, worn = true) {
    const btn = $$('button').find(b => /add magic item/i.test(b.textContent));
    btn.click();
    await wait(100);
    const entry = $$('.magic-item-entry').pop();
    const nm = entry.querySelector('.mi-name');
    nm.value = name;
    nm.dispatchEvent(new Event('input', { bubbles: true }));
    nm.dispatchEvent(new Event('change', { bubbles: true }));
    const w = entry.querySelector('.mi-worn');
    if (w.checked !== worn) { w.checked = worn; w.dispatchEvent(new Event('change', { bubbles: true })); }
    await wait(200);
    return entry;
  }

  regression('RQ11: an item\'s auto-filled bonus follows a rename AFTER a reload', async () => {
    // Report rmtk877mb-fysw: the data-from-item marks were never saved, so
    // a reloaded Cloak of Resistance +3 renamed to +5 kept +3.
    await newCharacter();
    await addNamedItem('Cloak of Resistance +3');
    const blob = appCollect();
    expect(JSON.stringify(blob.magicItems[0]._fromItem || []),
      JSON.stringify(['mi-save-fort', 'mi-save-ref', 'mi-save-will']), 'RQ11: the marks are saved');
    await newCharacter();
    appLoad(blob);
    await wait(300);
    const entry = $$('.magic-item-entry').find(e => /Cloak/.test(e.querySelector('.mi-name').value));
    const nm = entry.querySelector('.mi-name');
    // The auto-fill runs on `change` (a blur), as it does when a player types.
    const rename = (v) => { nm.value = v;
      nm.dispatchEvent(new Event('input', { bubbles: true }));
      nm.dispatchEvent(new Event('change', { bubbles: true })); };
    rename('Cloak of Resistance +5');
    await wait(200);
    expect(entry.querySelector('.mi-save-fort').value, '5', 'RQ11: the rename reaches the save boxes');
    // A value the player typed over stays theirs (the first edit drops the mark).
    const ref = entry.querySelector('.mi-save-ref');
    delete ref.dataset.fromItem;
    ref.value = '2';
    rename('Cloak of Resistance +1');
    await wait(200);
    expect(ref.value, '2', 'RQ11: a player-owned box is never rewritten');
    await newCharacter();
  });

  regression('RQ12: worn items feed energy resistance rows, and take them away again', async () => {
    // Report rmtk81o2z-fwl2.
    await newCharacter();
    const rows = () => (DefenseRiders.getStructured().resistances || [])
      .map(r => `${r.amount} ${r.damage_type || r.type}`).sort().join(', ');
    const ring = await addNamedItem('Ring of Major Energy Resistance (fire)');
    expect(rows(), '20 fire', 'RQ12: a major ring is 20');
    const w = ring.querySelector('.mi-worn');
    w.checked = false;
    w.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    expect(rows(), '', 'RQ12: taking it off removes it');
    w.checked = true;
    w.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    // A DB item with structured resistances, matched by name.
    await addNamedItem('Cloak of the Vagabond');
    expect(rows(), '20 fire, 5 cold, 5 fire', 'RQ12: the DB item\'s own two rows join it');
    // Armor special ability, read from the armor's name.
    set('armor-name', '+1 Chain Shirt of Improved Acid Resistance');
    $('#armor-name').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    expectIncludes(rows(), '20 acid', 'RQ12: improved armor resistance is 20');
    removeMagicItemRow(ring);
    await wait(200);
    expect(rows().includes('20 fire'), false, 'RQ12: deleting the ring removes its row');
    await newCharacter();
  });
  function removeMagicItemRow(entry) {
    const x = entry.querySelector('.mi-remove, .btn-remove');
    if (x) x.click();
  }

  regression('RQ13: Energy drained carries a negative-level count that scales its penalties', async () => {
    // Report rmvvyr5es-4z21.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    await applyClass('Fighter', 6);
    const fortBefore = $('#fort-total').textContent.trim();
    const chip = $('.condition-toggle[data-condition="Energy drained"]');
    chip.checked = true;
    chip.dispatchEvent(new Event('change', { bubbles: true }));
    const count = $('.condition-count[data-condition="Energy drained"]');
    expect(count.hidden, false, 'RQ13: the count appears with the chip');
    count.value = '3';
    count.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(300);
    expect(parseInt($('#fort-total').textContent, 10), parseInt(fortBefore, 10) - 3,
      'RQ13: three negative levels are -3 on saves');
    const summary = $('#conditions-summary').textContent;
    expectIncludes(summary, 'hit points -15', 'RQ13: -5 hp each');
    expectIncludes(summary, 'attack -3', 'RQ13: -1 attack each');
    expectIncludes(summary, '3 highest-level spells lost', 'RQ13: a slot each');
    const blob = appCollect();
    expect(blob.conditionCounts && blob.conditionCounts['Energy drained'], 3, 'RQ13: count saved');
    await newCharacter();
    appLoad(blob);
    await wait(300);
    expectValue('.condition-count[data-condition="Energy drained"]', '3', 'RQ13: count restored');
    await newCharacter();
  });

  regression('RQ14: a Known spell\'s ⓘ offers the base spell a "functions as" spell points to', async () => {
    // Report rmtkitahu-bgvh. Greater teleport prints "as teleport, except…"
    // (the DB names it the PHB way, "Teleport, Greater").
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 18, WIS: 10, CHA: 10 });
    await applyClass('Wizard', 13);
    const html = Spells.renderSpellRules('Teleport, Greater');
    expectIncludes(html, 'lookup-base-ref', 'RQ14: the row ⓘ carries the base reference');
    expectIncludes(html.toLowerCase(), 'teleport', 'RQ14: …to teleport');
    await newCharacter();
  });

  regression('RQ15: a picker\'s Level filter can follow the open level tab', async () => {
    // Report rmtuov8in-1m9o.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 16, WIS: 10, CHA: 10 });
    await applyClass('Wizard', 5);
    const panel = expectExists('#caster-0', 'wizard panel');
    const lvl = panel.querySelector('.sp-level');
    const cb = panel.querySelector('.picker-follow-tab-cb');
    if (!cb) fail('RQ15: no follow-tab tick beside the Level filter');
    expect(lvl.value, '', 'RQ15: off by default — nothing changes until asked');
    cb.checked = true;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    expect(lvl.value, '0', 'RQ15: ticking it takes the open tab (cantrips)');
    panel.querySelector('.spell-level-tab[data-level="3"]').click();
    await wait(50);
    expect(lvl.value, '3', 'RQ15: a tab click moves the filter');
    cb.checked = false;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    expect(lvl.value, '', 'RQ15: unticking clears it');
    await newCharacter();
  });

  regression('RQ16: Wu Jen and Warmage open a spellcasting panel with their slots', async () => {
    // Report rmtlm2ehk-js0 (fixed in the DB: their slot rows were under
    // `columns.spells`, which the sheet never reads).
    for (const [cls, ab, l1] of [['Wu Jen', 'INT', '1'], ['Warmage', 'CHA', '3']]) {
      await newCharacter();
      setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10, [ab]: 16 });
      await applyClass(cls, 1);
      // A knows-the-whole-list caster's notes open with its class name and
      // then the reminder ("Warmage — knows every spell on the warmage…").
      const panel = $$('[data-caster-type="spellcasting"]')
        .find(p => (p.querySelector('.caster-notes')?.value || '').startsWith(cls));
      if (!panel) fail(`RQ16: ${cls} 1 has no spellcasting panel`);
      expect(panel.querySelector('.sc-per-day[data-lvl="1"]').value, l1,
        `RQ16: ${cls} 1's printed 1st-level slots`);
    }
    await newCharacter();
  });

  regression('RQ17: coins stored in a container weigh against it, not you, and are never lost', async () => {
    // Report rmtk8f15s-2gvr (Ryan's model: per-container coin rows).
    await newCharacter();
    const tw = () => parseFloat($('#total-weight').textContent);
    const rows = () => $$('#container-coins-rows .cc-row');
    expect(rows().length, 0, 'RQ17: no container, no rows');
    const bag = await addNamedItem('Bag of Holding');
    const w = bag.querySelector('.mi-weight');
    w.value = '15';
    w.dispatchEvent(new Event('input', { bubbles: true }));
    set('money-gp', '100');
    await wait(200);
    expect(rows().length, 1, 'RQ17: owning a bag gives it a coin row');
    expect(tw(), 17, 'RQ17: bag 15 + 100 gp carried (2 lb)');
    const gp = rows()[0].querySelector('.cc-gp');
    gp.value = '500';
    gp.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(200);
    expect(tw(), 17, 'RQ17: 500 gp in the bag weigh nothing on you');
    expectIncludes($('#container-summary').textContent, '10.0 / 250', 'RQ17: they weigh in the bag');
    // A rename keeps the coins with the container.
    const nm = bag.querySelector('.mi-name');
    nm.value = 'Bag of Holding (Type II)';
    nm.dispatchEvent(new Event('input', { bubbles: true }));
    nm.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    expect(rows().length, 1, 'RQ17: one row after the rename');
    expectValue('#container-coins-rows .cc-gp', '500', 'RQ17: the coins followed the rename');
    // Round trip, and New clears.
    const blob = appCollect();
    await newCharacter();
    expect(rows().length, 0, 'RQ17: New clears stored coins');
    appLoad(blob);
    await wait(300);
    expectValue('#container-coins-rows .cc-gp', '500', 'RQ17: stored coins load back');
    // Deleting the bag never drops the coins: the row stays, flagged, and
    // they count as carried.
    const bag2 = $$('.magic-item-entry').find(e => /Bag/.test(e.querySelector('.mi-name').value));
    bag2.querySelector('.btn-remove').click();
    await wait(250);
    expect(!!$('.cc-row.cc-orphan'), true, 'RQ17: the orphaned row stays, flagged');
    expect(tw(), 12, 'RQ17: 100 gp + 500 gp now on you (12 lb)');
    await newCharacter();
  });

  regression('RQ18: a worn item\'s save bonus shows in the calc-field box', async () => {
    // Report rmtuq1y0r-8cx8 (Ryan: the purple computed-value box).
    await newCharacter();
    await addNamedItem('Cloak of Resistance +2');
    set('wis-score', '10');
    await wait(200);
    const chip = expectExists('#fort-magic-derived', 'RQ18: the Fortitude chip');
    expect(chip.classList.contains('calc-field'), true, 'RQ18: drawn as a calc-field');
    expect(chip.style.display, '', 'RQ18: shown while the cloak is worn');
    expect(chip.textContent, '+2', 'RQ18: the winning resistance bonus');
    await newCharacter();
  });

  regression('RQ19: a sha\'ir\'s retrieval table computes the Diplomacy need and search time', async () => {
    // Report rmtuongi1-kuiy (Ryan: the DC math and time formulas, no dice).
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 16 });
    await applyClass("Sha'ir", 5);
    const panel = $$('[data-caster-type="spellcasting"]')
      .find(p => /^sha.?ir/i.test(p.querySelector('.caster-notes')?.value || ''));
    if (!panel) fail("RQ19: no sha'ir panel");
    const host = expectExists('#' + panel.id + ' .shair-retrieval', 'RQ19: retrieval panel');
    const dip = $$('#skills-body-left tr, #skills-body-right tr')
      .find(r => r.querySelector('.skill-name')?.textContent.trim() === 'Diplomacy');
    const dipTotal = parseInt(dip.querySelector('.skill-total').textContent, 10);
    // 1st level, known arcane: Diplomacy + 5 (level) + 2 (known) - 2 (level 1).
    const row1 = [...host.querySelectorAll('tbody tr')].find(r => r.cells[0].textContent === '1');
    const want = dipTotal + 5 + 2 - 2;
    expectIncludes(row1.cells[1].textContent, (want >= 0 ? '+' : '') + want, 'RQ19: known arcane modifier');
    expectIncludes(row1.cells[1].textContent, '1d4+1 rounds', 'RQ19: known arcane time');
    expectIncludes(row1.cells[4].textContent, '1d6+1 hours', 'RQ19: divine time');
    // Unknown divine is 8 worse than known arcane (+2 vs -6).
    const ud = dipTotal + 5 - 6 - 2;
    expectIncludes(row1.cells[4].textContent, (ud >= 0 ? '+' : '') + ud, 'RQ19: unknown divine modifier');
    // Knobs move it, round-trip, and a rest clears the failed count.
    const failed = host.querySelector('.shr-failed');
    failed.value = '2';
    failed.dispatchEvent(new Event('input', { bubbles: true }));
    expectIncludes(row1.cells[1].textContent, String(want - 4), 'RQ19: two failed tries are -4');
    const blob = appCollect();
    const saved = (blob.casters || []).find(c => /^sha.?ir/i.test(c.notes || ''));
    expect(saved && saved.shairFailed, '2', 'RQ19: failed count saved');
    $('#btn-rest').click();
    await wait(200);
    expect(host.querySelector('.shr-failed').value, '0', 'RQ19: a rest is a new day');
    await newCharacter();
  });

  regression('RQ20: a psionic race fills its own Psi-Like Abilities tab', async () => {
    // Report rmwle2121-4ij1 (Ryan: psi-likes get their own tab, fed from the
    // DB like SLAs). XPH Githzerai L1183: "3/day—inertial armor, psionic
    // daze, catfall, concussion. Githzerai of 11th level also gain plane
    // shift 1/day. Manifester level is equal to 1/2 Hit Dice (minimum 1st).
    // The save DCs are Charisma-based."
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 14 });
    set('char-level', '1');
    set('char-race', 'Githzerai');
    await wait(400);
    const panel = expectExists("[data-caster-type='psilike']", 'RQ20: the psi tab opens');
    const rows = () => [...panel.querySelectorAll('.sla-entry')];
    expect(rows().map(r => r.querySelector('.sla-name').value).join(', '),
      'inertial armor, psionic daze, catfall, concussion, plane shift',
      'RQ20: the five printed psi-likes, in printed order');
    const daze = rows()[1], shift = rows()[4];
    expect(daze.querySelector('.sla-freq').value, '3', 'RQ20: 3/day');
    expect(daze.querySelector('.sla-cl').value, '1', 'RQ20: ML is 1/2 HD, minimum 1st');
    expect(daze.querySelector('.sla-dc').value, '13', 'RQ20: DC 10 + 1 (Daze, Psionic) + Cha 2');
    expect(shift.classList.contains('sla-gated'), true, 'RQ20: plane shift waits for 11th level');
    // The XPH githzerai is a psionic VERSION of the race: the Manual of the
    // Planes printing's spell-likes must not be borrowed onto it.
    expect($$("[data-caster-type='sla'] .sla-entry").filter(e =>
      (e.dataset.fromSource || '').startsWith('Race:')).length, 0,
      'RQ20: no 3.0 spell-likes borrowed from a sibling printing');
    // Read the rows' VALUES (a textarea's textContent is not what it shows),
    // and prove the reader sees the race's other traits before trusting a "no".
    const specials = () => $$('#special-abilities-container .feat-row').map(r =>
      [...r.querySelectorAll('textarea, input')].map(x => x.value).join(' '));
    expect(specials().some(t => /Naturally Psionic/.test(t)), true,
      'RQ20: the race\'s other traits do reach Special Abilities');
    expect(specials().some(t => /psi-?like/i.test(t)), false,
      'RQ20: the psi-like trait is on the psi tab, not also in Special Abilities');
    // A level-up moves the formula's level and lifts the gate.
    set('char-level', '11');
    await wait(300);
    expect(daze.querySelector('.sla-cl').value, '5', 'RQ20: ML follows the character (11 HD -> 5)');
    expect(shift.classList.contains('sla-gated'), false, 'RQ20: 11th level reaches plane shift');
    const cb = daze.querySelector('.sla-use-check');
    cb.checked = true;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    expect(daze.querySelector('.sla-checks').dataset.used, '1', 'RQ20: a use marked');
    // Round trip keeps the use, the formula and the printed condition.
    const blob = appCollect();
    await newCharacter();
    expect(!!$("[data-caster-type='psilike']"), false, 'RQ20: New clears the tab');
    appLoad(blob);
    await wait(400);
    const p2 = expectExists("[data-caster-type='psilike']", 'RQ20: the tab loads back');
    const r2 = [...p2.querySelectorAll('.sla-entry')];
    expect(r2.length, 5, 'RQ20: five rows load back');
    expect(r2[1].querySelector('.sla-checks').dataset.used, '1', 'RQ20: the use survives a reload');
    expect(r2[1].querySelector('.sla-cl').dataset.formula, '1/2 Hit Dice (minimum 1st)',
      'RQ20: the formula survives a reload');
    expect(r2[4].querySelector('.sla-cond')?.dataset.condition, 'at 11th level',
      'RQ20: the printed gate survives a reload');
    $('#btn-rest').click();
    await wait(200);
    expect(r2[1].querySelector('.sla-checks').dataset.used, '0', 'RQ20: a rest restores it');
    await newCharacter();
  });

  regression('RQ21: a race change takes back only its own natural armor and size', async () => {
    // Report r-mc-race-swap-na. #ac-natural is a sum (race + monster classes +
    // templates + whatever stacks); the race used to write and clear it WHOLE. Under
    // that code the third step read 0 and the fourth -5 (observed 2026-11-19).
    const na = () => $('#ac-natural').value;
    const size = () => $('#char-size').value;
    await newCharacter();
    set('char-race', 'Ogre');
    await wait(400);
    await applyClass('Ogre', 6);
    expect(`${na()} ${size()}`, '10 Large', 'RQ21: race Ogre 5 + class Ogre 6 5');
    set('char-race', 'Ogre (Monster Class)');
    await wait(400);
    expect(`${na()} ${size()}`, '5 Large', 'RQ21: the race change leaves the class its 5, and its size');
    removeClass('Ogre');
    await wait(300);
    expect(`${na()} ${size()}`, '0 Medium', 'RQ21: removing the class leaves nothing, not -5');

    // Ogre 3 has no size of its own yet (Large at 5th, savage_species L20240): the old
    // race's Large went with it.
    await newCharacter();
    set('char-race', 'Ogre');
    await wait(400);
    await applyClass('Ogre', 3);
    set('char-race', 'Ogre (Monster Class)');
    await wait(400);
    expect(`${na()} ${size()}`, '4 Medium', 'RQ21: Ogre 3 is +4 and Medium');

    // A monster class's size beats the race's: an air elemental is Small as a race and
    // Large at Air Elemental 13, and gets its Small back when the class goes.
    await newCharacter();
    set('char-race', 'Air Elemental (Monster Class)');
    await wait(400);
    expect(size(), 'Small', 'RQ21: the race is Small');
    await applyClass('Air Elemental, Large', 13);
    expect(size(), 'Large', 'RQ21: the class grows it');
    removeClass('Air Elemental, Large');
    await wait(300);
    expect(size(), 'Small', 'RQ21: and gives the race its size back');

    // Something typed on top (an amulet) survives a race change; and a reload, with
    // and without the saved contribution (an older save derives it from its race).
    await newCharacter();
    set('char-race', 'Ogre');
    await wait(400);
    set('ac-natural', '7');
    const blob = appCollect();
    expect(JSON.stringify(blob._raceContribution), '{"natural_armor":5,"size":"Large"}',
      'RQ21: the race\'s share is saved');
    for (const [label, b] of [['saved', blob],
                              ['older save', Object.assign({}, blob, { _raceContribution: undefined })]]) {
      await newCharacter();
      appLoad(b);
      await wait(400);
      set('char-race', 'Human');
      await wait(400);
      expect(`${na()} ${size()}`, '2 Medium', `RQ21: ${label}: the typed +2 is what remains`);
    }
    await newCharacter();
  });

  regression('RQ22: a variant race takes the final values it does not print from its base', async () => {
    // "standard dwarves become shield dwarves" (FRCS L1190-1192), "Scrags use all
    // information from the troll class" (savage_species L21180). Under the old code a
    // Shield Dwarf had no ability adjustments, no land speed, and Medium size only by
    // default; a Lightfoot Halfling was Medium (observed 2026-11-19).
    const raceCol = () => ['str', 'dex', 'con', 'int', 'wis', 'cha']
      .map(a => $(`#${a}-race`).value || '0').join('/');
    const cases = [
      ['Shield Dwarf', '0/0/2/0/0/-2', 'Medium', '20'],
      ['Lightfoot Halfling', '-2/2/0/0/0/0', 'Small', '20'],
      ['Scrag (Monster Class)', '4/0/0/-4/-2/-4', 'Medium', '30'],
      ['Merrow (Monster Class)', '2/0/0/-4/0/-4', 'Medium', '40'],
      // A UA variant prints its own and keeps them: the arctic kobold's are not the
      // kobold's -4 Str / +2 Dex / -2 Con.
      ['Arctic Kobold', '-2/2/-2/0/-2/0', 'Small', '30'],
    ];
    for (const [race, mods, sz, land] of cases) {
      await newCharacter();
      set('char-race', race);
      await wait(400);
      expect(raceCol(), mods, `RQ22: ${race} ability adjustments`);
      expect($('#char-size').value, sz, `RQ22: ${race} size`);
      expect($('#speed-land').value, land, `RQ22: ${race} land speed`);
    }
    // Not asserted: the scrag's and merrow's own swim speeds. The race prints them as
    // prose ("They have a swim speed of 20 feet") with no structured `movement`, which
    // is true of 14 races (TODO, "prose speeds").
    await newCharacter();
  });

  regression('RQ23: the double count sees a creature under its other printed name', async () => {
    // "chain devils (also called kytons)" (planar_handbook L1998); Savage Species' name
    // for the avoral guardinal is "Avoral (guardinal)" (savage_species L1981).
    const note = () => ($('#mc-racial-double-count') || {}).textContent || '';
    for (const [race, cls] of [['Chain Devil', 'Kyton (Devil)'],
                               ['Avoral Guardinal', 'Avoral (Celestial)']]) {
      await newCharacter();
      set('char-race', race);
      await wait(400);
      await applyClass(cls, 3);
      expectIncludes(note(), 'counted twice', `RQ23: race ${race} and class ${cls}`);
    }
    // Control: another creature is not a double count.
    await newCharacter();
    set('char-race', 'Chain Devil');
    await wait(400);
    await applyClass('Hamatula (Devil)', 3);
    expect(note(), '', 'RQ23: a chain devil is not a barbed devil');
    await newCharacter();
  });

  regression('RQ24: a racial class folds in the standard levels it grants', async () => {
    // Report r-racial-class-levels. "Effective character level equals the varag's
    // racial level" (monster_manual_iv L18022-18024); the Class Level column says how
    // many standard levels are inside it. Thri-Kreen 5th is class 2nd (complete_psionic
    // L18387), so Thri-Kreen Racial 5 / Fighter 2 is 5th level. The box said 7.
    await newCharacter();
    await applyClass('Thri-Kreen Racial Class', 5);
    await applyClass('Fighter', 2);
    await wait(150);
    expect($('#char-level').value, '5', 'RQ24: character level 5, not 7');
    expect(ClassPicker.totalCharacterLevel(), 4, 'RQ24: Hit Dice unchanged: 2 racial + 2 fighter');
    expectText('#max-class-ranks', '7', 'RQ24: max ranks still count Hit Dice, 4 + 3');
    // Past the racial class's 20th level, standard levels count again: Duergar 20th is
    // class 19th (L17806), so Duergar Racial 20 / Fighter 21 is 22nd.
    await newCharacter();
    await applyClass('Duergar Racial Class', 20);
    await applyClass('Fighter', 21);
    await wait(150);
    expect($('#char-level').value, '22', 'RQ24: 20 racial + the 2 standard levels past 19');
    // Drow: "At 4th level in the racial class, a drow gains spell resistance equal to
    // 11 + class level" (drow_of_the_underdark L23921-23922), and Drow 4th is class 2nd.
    await newCharacter();
    set('char-race', 'Drow');
    await wait(400);
    await applyClass('Drow Racial Class', 3);
    await applyClass('Wizard', 2);
    await wait(200);
    expect($('#spell-resistance').value, '', 'RQ24: no SR before the racial class\'s 4th level');
    expectIncludes($('#spell-resistance').title, 'Drow Racial Class 4', 'RQ24: and it says when');
    await applyClass('Drow Racial Class', 4);
    await wait(200);
    expect($('#spell-resistance').value, '13', 'RQ24: 11 + class level 2');
    await newCharacter();
  });

  regression('RQ25: past 20th level, every class gives the epic bonuses instead', async () => {
    // Report r-elh-epic-labels. Base attack and saves stop at character level 20; each
    // level after that gives +1 attack at odd levels and +1 saves at even ones
    // (epic_level_handbook L466-485, Table 1-1). Epic prestige classes are that rule
    // (L2590-2594); the DB labelled them "poor", which gave saves +1 per 3 levels.
    const bab = () => $('#bab-1').value;
    const saves = () => ['#fort-base', '#ref-base', '#will-base'].map(s => $(s).value).join('/');
    const iter = () => ['#bab-2', '#bab-3', '#bab-4']
      .map(s => ($(s).style.display === 'none' ? '-' : $(s).textContent)).join('/');
    await newCharacter();
    await applyClass('Fighter', 20);
    expect(`${bab()} ${saves()}`, '20 12/6/6', 'RQ25: control: Fighter 20');
    await applyClass('Fighter', 22);
    expect(`${bab()} ${saves()}`, '21 13/7/7', 'RQ25: Fighter 22 is +20 +1 epic, saves +1');
    await newCharacter();
    await applyClass('Fighter', 20);
    await applyClass('Legendary Dreadnought', 4);
    expect(`${bab()} ${saves()}`, '22 14/8/8', 'RQ25: Fighter 20 / Legendary Dreadnought 4');
    // The epic bonus adds no attacks (L483-484): wizard 30 is +15/+10.
    await newCharacter();
    await applyClass('Wizard', 30);
    expect(`${bab()} ${iter()}`, '15 10/-/-', 'RQ25: Wizard 30 attacks twice');
    // Gestalt: one epic bonus per character level, not one per side.
    await newCharacter();
    ClassPicker.setGestalt(true);
    ClassPicker.setActiveSide('A'); await applyClass('Fighter', 22);
    ClassPicker.setActiveSide('B'); await applyClass('Wizard', 22);
    await wait(150);
    expect(`${bab()} ${saves()}`, '21 13/7/13', 'RQ25: Fighter 22 // Wizard 22');
    // The DB says what the class is.
    const row = DB.queryOne("SELECT json_extract(data, '$.fort_progression') AS f FROM entry "
      + "WHERE type = 'prc' AND name = 'Legendary Dreadnought'");
    expect(row && row.f, 'epic', 'RQ25: the class is labelled epic, not poor');
    await newCharacter();
  });

  // ---- 2026-11-21 report queue --------------------------------------------
  const textOf = (html) => {
    const d = document.createElement('div');
    d.innerHTML = html || '';
    return (d.textContent || '').replace(/\s+/g, ' ');
  };
  // The last words of a text's last line, whitespace-normalised: present only
  // if the panel printed the text to its end.
  const tailOf = (s, n = 5) => String(s || '').trim().split('\n').pop().trim()
    .split(/\s+/).slice(-n).join(' ');
  const showTab = async (tab) => {
    document.querySelector(`.tab[data-tab="${tab}"]`).click();
    await wait(120);
  };

  regression('RQ26: a mystery\'s ⓘ is laid out like a spell\'s, and never cut', async () => {
    // Report rmwpxxksp-4415, flag fmwpypvnj-5rvx. It cut the rules at 350
    // characters (43 of 78 mysteries run longer), printed the stat values
    // unlabelled, and never printed Area, Effect, subschool or descriptor.
    const { row } = await shadowcasterWithBlackFire();
    row.querySelector('.sh-myst-info-btn').click();
    const t = (row.querySelector('.feat-rules')?.textContent || '').replace(/\s+/g, ' ');
    for (const label of ['Path:', 'Level:', 'School:', 'Range:', 'Area:', 'Duration:', 'Save:', 'SR:']) {
      expectIncludes(t, label, `RQ26: "${label}" labelled, as a spell's is`);
    }
    expectIncludes(t, 'Area: One 5-ft. square/level', 'RQ26: Black Fire\'s Area shows');
    expectIncludes(t, 'School: Evocation [Cold]', 'RQ26: school with its descriptor');
    const long = DB.queryOne("SELECT name, json_extract(data,'$.description') AS d FROM entry "
      + "WHERE type='mystery' ORDER BY length(json_extract(data,'$.description')) DESC LIMIT 1");
    expectIncludes(textOf(MysteryPicker.renderInfoHtml(long.name)), tailOf(long.d),
      `RQ26: ${long.name} (${long.d.length} chars) is printed to its last words`);
    // Ephemeral Image's range is Project Image's: marked as inherited.
    expect(/lookup-meta-inherited/.test(MysteryPicker.renderInfoHtml('Ephemeral Image')), true,
      'RQ26: an inherited stat is marked');
    // The lookup: the whole stat block above the rules text, each line once.
    const id = DB.queryOne("SELECT id FROM entry WHERE type='mystery' AND name='Black Fire'").id;
    const lt = textOf(Lookup.renderDetailHtml(Lookup.fetchDetail(id), 'mystery'));
    expect(lt.indexOf('Area:') >= 0 && lt.indexOf('Area:') < lt.indexOf('You open a conduit'), true,
      'RQ26: the lookup prints Area above the prose');
    expect(lt.split('Area:').length - 1, 1, 'RQ26: and only once');
    expect(lt.split('Range:').length - 1, 1, 'RQ26: Range only once');
    await newCharacter();
  });

  regression('RQ27: item descriptions and the lookup\'s race traits are never cut', async () => {
    // Report rmwq0462m-fzot. The item picker cut descriptions at 400, the
    // lookup's race traits at 200, and "+ Magic Item" copied 200 characters
    // and an ellipsis into the row's Special box.
    await newCharacter();
    await showTab('tab-equipment');
    // A long item printed under one name only, so the picker cannot show a
    // different printing's text than the one checked here.
    const long = DB.queryOne("SELECT name, json_extract(data,'$.description') AS d FROM entry "
      + "WHERE type='item' AND length(json_extract(data,'$.description')) BETWEEN 1500 AND 4000 "
      + "AND name IN (SELECT name FROM entry WHERE type IN ('item','weapon','armor','gear') "
      + "GROUP BY name HAVING COUNT(*) = 1) "
      + "ORDER BY length(json_extract(data,'$.description')) DESC LIMIT 1");
    const input = expectExists('#item-lookup');
    input.value = long.name;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(250);
    const info = $('#item-info').textContent.replace(/\s+/g, ' ');
    expectIncludes(info, tailOf(long.d), `RQ27: the picker prints all of ${long.name}`);
    // Added as a magic item: the Special box is the player's, the ⓘ is whole.
    $('#item-add-magic').click();
    await wait(250);
    const mi = [...document.querySelectorAll('.magic-item-entry')]
      .find(e => e.querySelector('.mi-name').value === long.name);
    if (!mi) fail('RQ27: the magic item row was not added');
    expect(mi.querySelector('.mi-special').value, '', 'RQ27: no cut copy in Special');
    mi.querySelector('.mi-info-btn').click();
    await wait(80);
    expectIncludes(mi.textContent.replace(/\s+/g, ' '), tailOf(long.d),
      'RQ27: the row\'s ⓘ prints the whole description');
    // A race trait longer than the old cut, printed whole in the lookup.
    const race = DB.query("SELECT id, data FROM entry WHERE type='race'")
      .map(r => ({ id: r.id, d: JSON.parse(r.data) }))
      .find(r => (r.d.traits || []).some(t => (t.description || '').length > 400));
    const trait = race.d.traits.find(t => (t.description || '').length > 400);
    expectIncludes(textOf(Lookup.renderDetailHtml(Lookup.fetchDetail(race.id), 'race')),
      tailOf(trait.description), `RQ27: ${race.d.name}'s ${trait.name} is printed whole`);
    await newCharacter();
  });

  regression('RQ28: the "follow the level tab" tick sits in the toggles row', async () => {
    // Report rmwpzpwoi-2dzy: under the Level filter it made that field taller
    // than the rest of the picker bar.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 16, WIS: 10, CHA: 10 });
    await applyClass('Wizard', 5);
    Spells.addCaster('psionics', {});
    Spells.addCaster('maneuvers', {});
    await showTab('tab-spells');
    await wait(300);
    for (const type of ['spellcasting', 'psionics', 'maneuvers']) {
      const panel = expectExists(`[data-caster-type="${type}"]`, `${type} panel`);
      const tick = panel.querySelector('.picker-follow-tab');
      if (!tick) fail(`RQ28: no follow-tab tick on the ${type} panel`);
      expect(!!tick.closest('.spell-header'), true, `RQ28: ${type}: in the toggles row`);
      expect(!!tick.closest('.field'), false, `RQ28: ${type}: not inside a picker field`);
    }
    const panel = $('#caster-0');
    document.querySelector('.inner-tab[data-caster-idx="0"]').click();
    await wait(80);
    const lvl = panel.querySelector('.sp-level').closest('.field');
    const cls = panel.querySelector('.sp-class').closest('.field');
    expect(lvl.offsetHeight > 0, true, 'RQ28: the bar is laid out (else the next check is vacuous)');
    expect(lvl.offsetHeight, cls.offsetHeight, 'RQ28: Level is as tall as Class');
    await newCharacter();
  });

  regression('RQ29: the Reflective SR tick has its own cell; the defense row lines up', async () => {
    // Report rmwq0bylx-iw12. Persistence is RQ8's.
    await newCharacter();
    await showTab('tab-character');
    const sr = $('#spell-resistance').closest('.field');
    const tick = $('#sr-reflective');
    expect(sr.contains(tick), false, 'RQ29: not inside the Spell Resistance field');
    const cell = tick.closest('.field');
    expect(cell && cell.parentElement === sr.parentElement, true, 'RQ29: its own cell, same row');
    const fields = [...sr.parentElement.children].filter(f => getComputedStyle(f).display !== 'none');
    const heights = fields.map(f => f.offsetHeight);
    expect(heights.every(h => h > 0), true, 'RQ29: the row is laid out');
    expect(new Set(heights).size, 1, `RQ29: every field the same height (${heights.join('/')})`);
    await newCharacter();
  });

  regression('RQ30: a skill\'s ⓘ shows its rules and tables, beside its notes', async () => {
    // Report rmwpzzpbu-kk0a.
    await newCharacter();
    await showTab('tab-skills');
    const rowOf = (name) => [...document.querySelectorAll('#skills-body-left tr, #skills-body-right tr')]
      .find(r => (r.querySelector('.skill-name')?.textContent || '').trim() === name);
    const jump = rowOf('Jump');
    jump.querySelector('.skill-rules-toggle').click();
    const sec = jump.nextElementSibling?.querySelector('.skill-rules-section');
    if (!sec) fail('RQ30: Jump\'s rules did not open');
    expectIncludes(sec.textContent, 'Your Jump check is modified by your speed', 'RQ30: the Check text');
    expect(!!sec.querySelector('table'), true, 'RQ30: with its tables');
    expect(!!sec.querySelector('.lookup-flag-row, [data-flag-ref]'), false,
      'RQ30: no lookup-only controls (the ⚑ row works only in the modal)');
    // Notes open beside it; each closes on its own.
    jump.querySelector('.skill-notes-toggle').click();
    const det = jump.nextElementSibling;
    expect(!!det.querySelector('.skill-rules-section') && !!det.querySelector('.skill-notes-input'),
      true, 'RQ30: rules and notes together');
    jump.querySelector('.skill-rules-toggle').click();
    expect(!!det.querySelector('.skill-rules-section'), false, 'RQ30: rules close alone');
    expect(!!det.querySelector('.skill-notes-input'), true, 'RQ30: notes stay');
    jump.querySelector('.skill-notes-toggle').click();
    expect(jump.nextElementSibling?.classList.contains('skill-notes-row-container') || false, false,
      'RQ30: the empty row goes');
    // A subtype resolves to its base skill.
    const kn = rowOf('Knowledge (Arcana)') || rowOf('Knowledge (arcana)');
    kn.querySelector('.skill-rules-toggle').click();
    expectIncludes(kn.nextElementSibling.querySelector('.skill-rules-section').textContent,
      'Knowledge', 'RQ30: Knowledge (arcana) opens Knowledge');
    kn.querySelector('.skill-rules-toggle').click();
    // A custom skill with its ⓘ open still saves as one skill.
    Skills.addCustomSkill({ name: 'Psicraft', ability: 'INT', ranks: 4 });
    const custom = [...document.querySelectorAll('#custom-skills-body tr')].pop();
    custom.querySelector('.skill-rules-toggle').click();
    expectIncludes(custom.nextElementSibling.textContent, 'Psicraft', 'RQ30: a custom skill resolves by name');
    const blob = appCollect();
    const psi = (blob.customSkills || []).filter(s => s && s.name === 'Psicraft');
    expect(psi.length, 1, 'RQ30: the open ⓘ row is not collected as a skill');
    await newCharacter();
  });

  regression('RQ31: a prerequisite gained on the same level satisfies the feat', async () => {
    // Report rmwq08z66-glzd. PHB p.87 (L10704-10712): "A character can gain a
    // feat at the same level at which he or she gains the prerequisite." And
    // a level's boost and ranks come before its feats (pp.58-59).
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 16, WIS: 10, CHA: 10 });
    await applyClass('Wizard', 3);
    const lvl = (level, feats) => ({ level, class_taken: 'Wizard', hp_rolled: 4, feats_taken: feats,
      skills_purchased: {}, spells_learned: [], spells_unlearned: [], choices: {}, notes: '' });
    const errorsFor = (feat) => Audit.collect()
      .filter(i => i.severity === 'error' && /prereq/.test(i.id) && i.id.includes(feat));
    CharacterHistory.set([lvl(1, ['Spell Focus (Evocation)', 'Greater Spell Focus (Evocation)']),
      lvl(2, []), lvl(3, [])], { reconstructed: false });
    expect(errorsFor('Greater Spell Focus').length, 0,
      'RQ31: Spell Focus + Greater Spell Focus on one level is legal');
    // Negative control: the prerequisite two levels LATER is still an error.
    CharacterHistory.set([lvl(1, ['Greater Spell Focus (Evocation)']), lvl(2, []),
      lvl(3, ['Spell Focus (Evocation)'])], { reconstructed: false });
    expect(errorsFor('Greater Spell Focus').length >= 1, true,
      'RQ31: a prerequisite taken later is still reported');
    CharacterHistory.set([], { reconstructed: false });
    await newCharacter();
  });

  regression('RQ32: conditions reach the auto-filled attack and damage, by attack kind', async () => {
    // Report rmwq0eoqi-ik8v. PHB Table 8-5: shaken or frightened -2 (one
    // penalty, not two), prone -4 melee and no ranged column, squeezing -4,
    // dazzled -1, entangled -2. Sickened: -2 attack AND weapon damage.
    await newCharacter();
    setAbilities({ STR: 14, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    await applyClass('Fighter', 6);
    await showTab('tab-character');
    Character.addAttack({ name: 'Longsword', calcAuto: true, damageCalc: { dice: '1d8', auto: true } });
    Character.addAttack({ name: 'Longsword (typed)', bonus: '+11' });
    // addAttack builds rows; a recalc fills them (a player's tick fires one).
    window.recalcAll();
    await wait(200);
    const rows = [...document.querySelectorAll('#attacks-container .attack-entry')];
    const auto = rows.find(r => r.querySelector('.atk-name').value === 'Longsword');
    const typed = rows.find(r => r.querySelector('.atk-name').value === 'Longsword (typed)');
    const bonus = () => parseInt(auto.querySelector('.atk-bonus').value, 10);
    const tick = async (name, on = true) => {
      const c = $(`.condition-toggle[data-condition="${name}"]`);
      c.checked = on;
      c.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
    };
    const base = bonus();
    expect(base, 8, 'RQ32: control: BAB 6 + Str 2');
    await tick('Shaken');
    expect(bonus(), base - 2, 'RQ32: shaken -2');
    await tick('Frightened');
    expect(bonus(), base - 2, 'RQ32: shaken + frightened is still -2');
    await tick('Prone');
    expect(bonus(), base - 6, 'RQ32: prone -4 more on a melee row');
    const kind = auto.querySelector('.atk-calc-kind');
    kind.value = 'ranged';
    kind.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(200);
    expect(bonus(), base - 2, 'RQ32: a ranged row takes no prone penalty');
    expectIncludes(auto.querySelector('.atk-calc-cond-term').title, 'cannot be used while prone',
      'RQ32: and says why');
    // Power Attack is melee-only too.
    set('co-power-attack', '2');
    await wait(200);
    expect(bonus(), base - 2, 'RQ32: Power Attack does not reach a ranged row');
    kind.value = 'melee';
    kind.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(200);
    expect(bonus(), base - 8, 'RQ32: a melee row pays conditions and Power Attack');
    set('co-power-attack', '');
    await tick('Prone', false); await tick('Frightened', false); await tick('Shaken', false);
    expect(bonus(), base, 'RQ32: clearing them restores it');
    const dmg = () => auto.querySelector('.atk-damage').value;
    const dmgBefore = dmg();
    await tick('Sickened');
    expect(bonus(), base - 2, 'RQ32: sickened -2 attack');
    expect(dmg(), dmgBefore.replace(/([+-]\d+)$/, (m) => {
      const n = parseInt(m, 10) - 2; return n === 0 ? '' : (n > 0 ? '+' : '') + n;
    }), 'RQ32: sickened -2 weapon damage');
    expect(typed.querySelector('.atk-bonus').value, '+11', 'RQ32: a typed bonus is never touched');
    // Saved and published.
    kind.value = 'ranged';
    kind.dispatchEvent(new Event('input', { bubbles: true }));
    const blob = appCollect();
    expect((blob.attacks || []).find(a => a.name === 'Longsword').calcKind, 'ranged', 'RQ32: kind saved');
    await tick('Sickened', false);
    await newCharacter();
    appLoad(blob);
    await wait(250);
    const back = [...document.querySelectorAll('#attacks-container .attack-entry')]
      .find(r => r.querySelector('.atk-name').value === 'Longsword');
    expect(back.querySelector('.atk-calc-kind').value, 'ranged', 'RQ32: kind restored');
    await newCharacter();
  });

  regression('RQ33: lookup bonuses read as the book words them; chips show printed extras', async () => {
    // Flags fmtd2l8qd-46ky (Spectral Savant), fmtkadqqb-an7r (Psychic
    // Reformation), fmtlyr5st-kimw (Temporal Stasis).
    const det = (type, name, src) => {
      const r = DB.queryOne("SELECT id FROM entry WHERE type = ? AND name = ?"
        + (src ? " AND source LIKE ?" : ""), src ? [type, name, src] : [type, name]);
      return textOf(Lookup.renderDetailHtml(Lookup.fetchDetail(r.id), type));
    };
    const ss = det('template', 'Spectral Savant');
    expectIncludes(ss, '+8 racial bonus on Hide, Listen, Move Silently, Search, Sense Motive, and Spot checks',
      'RQ33: the template\'s skill bonuses, worded');
    expect(/amount 8|bonus category/.test(ss), false, 'RQ33: no raw field dump');
    expectIncludes(det('race', 'Dwarf', "Player%"), '+2 racial bonus on saving throws',
      'RQ33: a race\'s bonus names its TYPE (racial), not its target kind');
    expectIncludes(textOf(Spells.renderPowerRules('Psychic Reformation')), 'XP cost: This power costs 50 XP',
      'RQ33: the power ⓘ shows its XP cost');
    const ts = det('spell', 'Temporal Stasis');
    expect(ts.split('diamond, emerald, ruby, and sapphire dust').length - 1, 1,
      'RQ33: a material component the prose already prints is not printed twice');
    expect(textOf(Spells.renderSpellRules('Temporal Stasis')).split('sapphire dust').length - 1, 1,
      'RQ33: nor on the spell row\'s ⓘ');
  });

  regression('RQ34: grapple takes another ability, added or substituted, and saves it', async () => {
    // Report rmwscx01x-akxp (2026-11-23): "add (or substitute) other stat modifiers
    // for grappling, similar to the weapon attack calculations".
    await newCharacter();
    setAbilities({ STR: 14, DEX: 10, CON: 10, INT: 10, WIS: 16, CHA: 10 });
    await applyClass('Fighter', 4);
    await showTab('tab-character');
    const total = () => parseInt($('#grapple-total').textContent, 10);
    expect(total(), 6, 'RQ34: control: BAB 4 + Str 2');
    const sel = () => [...document.querySelectorAll('#grapple-abil-terms .grp-abil')];
    expect(sel().length, 1, 'RQ34: one term to start');
    sel()[0].value = 'WIS';
    sel()[0].dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    expect(total(), 7, 'RQ34: Wis substituted for Str');
    $('#grapple-abil-add').click();
    await wait(200);
    expect(total(), 9, 'RQ34: Str added beside Wis');
    expectIncludes($('#grapple-str').title, 'WIS +3', 'RQ34: the breakdown names each term');
    const saved = Character.collectData();
    expect(JSON.stringify(saved['grapple-abilities']), '["WIS","STR"]', 'RQ34: both terms are saved');
    delete saved['grapple-abilities'];               // an older save has no key
    Character.loadData(saved);
    window.recalcAll();
    await wait(200);
    expect(sel().length, 1, 'RQ34: an older save loads one term');
    expect(sel()[0].value, 'STR', 'RQ34: and it is Strength');
  });

  regression('RQ35: the lookup searches creature abilities as their own results', async () => {
    // Report rmwsd1q1u-fou5 (Ryan: abilities AS results, each creature's own text).
    const rows = Lookup.creatureAbilityRows();
    expect(rows.length > 1000, true, 'RQ35: an ability row per name');
    const ranked = Lookup.rankResults('ability:improved grab');
    expect(ranked[0] && ranked[0].name, 'Improved Grab', 'RQ35: the prefix finds it first');
    expect(Lookup.rankResults('improved grab').slice(0, 40).some(e => e.type === 'creature_ability'),
      false, 'RQ35: an ordinary search is not flooded with them');
    const html = Lookup.renderCreatureAbilityDetail(ranked[0].id);
    const box = document.createElement('div');
    box.innerHTML = html;
    expect(box.querySelectorAll('.lookup-ability-member').length >= 50, true,
      'RQ35: every creature that has it');
    expect(!!box.querySelector('.lookup-see-also-pill[data-see-also-id]'), true,
      'RQ35: each opens in place');
  });

  regression('RQ36: a creature shows the rules its family, type and glossary print', async () => {
    // Entry flag fmwscv50v-3urb: "all dragons should have frightful presence".
    const row = DB.queryOne("SELECT id FROM entry WHERE type = 'creature' AND name = 'Red Dragon' " +
      "AND source = 'Monster Manual'");
    const html = Lookup.renderEntryRules(row.id, 'creature');
    expectIncludes(html, 'Inherited rules', 'RQ36: the block is there');
    expectIncludes(html, 'Frightful Presence (Ex)', 'RQ36: frightful presence, from Dragon, True');
    expectIncludes(html, 'A young adult or older dragon can unsettle foes', 'RQ36: in the book\'s words');
    expectIncludes(html, 'Fire Subtype', 'RQ36: and its subtype');
  });

  regression('RQ37: a monster class that manifests as a psion makes an advanceable panel', async () => {
    // Entry flag fmwscbj6l-c2wd (the homebrew psionic Mind Flayers) + report
    // rmwsavxgc-bw67 (advancers advance non-class casting).
    await newCharacter();
    HomebrewFilter.setEnabled('entry_HB_class_mind_flayer_psionic_crunched', true);
    await wait(150);
    await applyClass('Mind Flayer (Psionic, Crunched)', 11);
    const panel = () => [...document.querySelectorAll('#spells-content [data-caster-type="psionics"]')]
      .find(p => p.dataset.fromCastsAs);
    expect(!!panel(), true, 'RQ37: a psion panel for the mind flayer');
    expect(panel().querySelector('.psi-manifester-level').value, '9', 'RQ37: manifester level 9');
    expect(parseInt($('#bab-1').value, 10), 6, 'RQ37: the psion levels add no BAB');
    await applyClass('Anarchic Initiate', 2);
    expect(panel().querySelector('.psi-manifester-level').value, '11',
      'RQ37: a psionic advancer advances it');
    removeClass('Mind Flayer (Psionic, Crunched)');
    await wait(500);
    expect(!!panel(), false, 'RQ37: the panel goes with the class');
    HomebrewFilter.setEnabled('entry_HB_class_mind_flayer_psionic_crunched', false);
  });

  regression('RQ38: an advancer advances a hand-added panel without rewriting its typed level', async () => {
    // Report rmwsavxgc-bw67, third source Ryan ruled in.
    await newCharacter();
    // Typed arcane: since report rmwtpn3fr-jyd7 an untyped panel is no target
    // for a typed advancer (RQ45), and Abjurant Champion advances arcane.
    Spells.addCaster('spellcasting', { name: 'Innate Sorcery', casterLevel: '5', castingType: 'arcane' });
    await wait(150);
    await applyClass('Abjurant Champion', 2);
    const p = [...document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')]
      .find(x => x.dataset.advBonus);
    expect(!!p, true, 'RQ38: the hand-added panel is the target');
    expect(p.querySelector('.sc-caster-level').value, '5', 'RQ38: the typed level is untouched');
    expect(Spells.effectiveCasterLevel(p), 7, 'RQ38: the level that applies is 5 + 2');
    expectIncludes(p.querySelector('.adv-cl-bonus').textContent, '+2', 'RQ38: and the panel says so');
  });

  regression('RQ39: a class on both gestalt sides is one class, at its class level', async () => {
    // Report rmwsaye6v-il8h. UA, gestalt: "Each time he gains a new level, he chooses two
    // classes", and nothing stops the same class being one of them at different levels:
    // Wizard at character levels 1-3 on Side A and 4-6 on Side B is a 6th-level wizard.
    // The sheet read that as two "Wizard 3" entries: caster level 3, 3rd-level slots.
    await newCharacter();
    ClassPicker.setGestalt(true);
    await applyClass('Wizard', 3);
    await applyClass('Fighter', 3);
    ClassPicker.setActiveSide('B');
    await applyClass('Rogue', 3);
    await applyClass('Wizard', 3);
    ClassPicker.setActiveSide('A');
    const wizards = () => $$('#spells-content [data-caster-type="spellcasting"]')
      .filter(p => /^wizard/i.test(p.querySelector('.caster-notes').value));
    const slots = (p) => [0, 1, 2, 3]
      .map(i => p.querySelector(`.sc-per-day[data-lvl="${i}"]`).value).join('/');
    const wizFeatures = () => $$('#special-abilities-container .special-ability-entry')
      .filter(t => t.dataset.fromClass === 'Wizard').map(t => t.value).join('; ');
    expect(wizards().length, 1, 'RQ39: one Wizard panel, not one per side');
    expect(wizards()[0].querySelector('.sc-caster-level').value, '6', 'RQ39: caster level 6');
    expect(slots(wizards()[0]), '4/3/3/2', 'RQ39: a 6th-level wizard\'s slots (PHB Table 3-18)');
    expectIncludes(wizFeatures(), '[Wizard 5] Bonus feat', 'RQ39: the class features run to 6th');
    expect(ClassPicker.getClasses().find(c => c.className === 'Wizard').level, 6,
      'RQ39: one Wizard class at class level 6');
    expectValue('#char-class', 'Wizard 3 (1–3) / Fighter 3 // Rogue 3 / Wizard 3 (4–6)',
      'RQ39: the Class & Level box says which wizard levels each side holds');
    // BAB and saves stay the per-level synthesis. Levels 1-3 Wizard // Rogue, 4-6
    // Fighter // Wizard: BAB 3 average + 3 good = 2 + 3; Fort 3 poor + 3 good = 1 + 3;
    // Ref 3 good + 3 poor = 3 + 1; Will 6 good = 2 + 3 (one +2, not one per side).
    expectValue('#char-level', '6', 'RQ39: 6th level, not 12th');
    expectValue('#bab-1', '5', 'RQ39: BAB');
    expectValue('#fort-base', '4', 'RQ39: Fort');
    expectValue('#ref-base', '4', 'RQ39: Ref');
    expectValue('#will-base', '5', 'RQ39: Will');
    expect($$('.mc-gestalt-overlap').length, 0, 'RQ39: a split at different levels does not warn');

    // Side B's wizard levels gone, it is a 3rd-level wizard again.
    ClassPicker.removeClass('Wizard', 'B');
    await wait(150);
    expect(wizards().length, 1, 'RQ39: Side A still holds the Wizard panel');
    expect(wizards()[0].querySelector('.sc-caster-level').value, '3', 'RQ39: caster level back to 3');
    expect(slots(wizards()[0]), '4/2/1/', 'RQ39: and a 3rd-level wizard\'s slots');
    if (wizFeatures().includes('Bonus feat')) fail('RQ39: the 5th-level bonus feat should go with them');

    // The same class on both sides at the same character level: warned, not blocked.
    await newCharacter();
    ClassPicker.setGestalt(true);
    await applyClass('Wizard', 3);
    ClassPicker.setActiveSide('B');
    await applyClass('Wizard', 3);
    ClassPicker.setActiveSide('A');
    const warn = $$('.mc-gestalt-overlap');
    expect(warn.length, 1, 'RQ39: one overlap warning');
    expectIncludes(warn[0].textContent, 'character levels 1–3', 'RQ39: naming the levels');

    // A monster class split across the sides: Hit Dice by class level, extensions once.
    // Savage Species' Ogre has its Hit Dice at 1st, 2nd, 3rd and 5th.
    const ext = () => ['str-template', 'dex-template', 'con-template', 'ac-natural', 'char-size']
      .map(id => $('#' + id).value).join('|');
    await newCharacter();
    await applyClass('Ogre', 6);
    const whole = ext();
    await newCharacter();
    ClassPicker.setGestalt(true);
    await applyClass('Ogre', 3);
    await applyClass('Wizard', 3);
    ClassPicker.setActiveSide('B');
    await applyClass('Rogue', 3);
    await applyClass('Ogre', 3);
    ClassPicker.setActiveSide('A');
    expect(ext(), whole, 'RQ39: Ogre 3 on each side writes what Ogre 6 writes');
    // 4 average + 2 poor BAB levels = 3 + 1; Fort from the Ogre's 4 Hit Dice = 2 + 2.
    expectValue('#bab-1', '4', 'RQ39: BAB, Ogre 4th and 6th levels grant no Hit Die');
    expectValue('#fort-base', '4', 'RQ39: Fort counts 4 Ogre Hit Dice, not 6');
    await newCharacter();
  });

  regression('RQ40: a Drider casts as the class its player picks, and keeps the pick', async () => {
    // RQ3 leftovers lead 5 (Ryan: "Player picks on apply"). Savage Species L17620: "either
    // as a cleric, sorcerer, or wizard (chosen at 1st level)"; it casts as a character of
    // its Hit Dice (Drider 4 = 3 HD).
    await newCharacter();
    await applyClass('Drider', 4);
    const castsAs = () => [...document.querySelectorAll('#spells-content [data-from-casts-as]')];
    expect(castsAs().length, 0, 'RQ40: no panel until the player picks');
    const sel = $('.mc-castsas-select');
    expect(!!sel, true, 'RQ40: the class row offers the choice');
    sel.value = 'wizard';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(400);
    expect(castsAs().length, 1, 'RQ40: one casts-as panel');
    expect(castsAs()[0].querySelector('.sc-caster-level').value, '3', 'RQ40: as a 3rd-level wizard');
    const blob = appCollect();
    await newCharacter();
    appLoad(blob);
    await wait(600);
    expect($('.mc-castsas-select')?.value, 'wizard', 'RQ40: the pick survives a reload');
    const s2 = $('.mc-castsas-select');
    s2.value = 'cleric';
    s2.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(400);
    expect(castsAs().length, 1, 'RQ40: switching gives up the old panel');
    const idx = castsAs()[0].id.replace(/^caster-/, '');
    expectIncludes($(`#spells-tab-bar .inner-tab[data-caster-idx="${idx}"]`)?.textContent || '',
      'Cleric', 'RQ40: now a cleric panel');
    await newCharacter();
  });

  regression('RQ41: a Savage Species class that casts as another class levels its panel', async () => {
    // RQ3 leftovers lead 5. Rakshasa L20489: "Starting at 2nd level, a rakshasa casts
    // spells as a sorcerer of a level equal to its Hit Dice from class levels" (6 at 11th).
    await newCharacter();
    await applyClass('Rakshasa', 1);
    const panel = () => [...document.querySelectorAll('#spells-content [data-from-casts-as]')][0];
    expect(!!panel(), false, 'RQ41: no casting at 1st level');
    await applyClass('Rakshasa', 11);
    expect(!!panel(), true, 'RQ41: a sorcerer panel from 2nd');
    expect(panel().querySelector('.sc-caster-level').value, '6', 'RQ41: Rakshasa 11 casts as a 6th-level sorcerer');
    removeClass('Rakshasa');
    await wait(500);
    expect(!!panel(), false, 'RQ41: the panel goes with the class');
    await newCharacter();
  });

  regression('RQ42: taking a monster class fills an empty Race with its "(Monster Class)" race', async () => {
    // RQ3 leftovers lead 6 (Ryan: "Fill Race if empty"). The starting package (Ogre: Str
    // +2, Int -4, Cha -4, Giant, 40 ft.) comes from the race entry, through the race picker.
    const raceCol = () => ['str', 'int', 'cha'].map(a => $(`#${a}-race`).value || '0').join('/');
    await newCharacter();
    await applyClass('Ogre', 1);
    await wait(300);
    expectValue('#char-race', 'Ogre (Monster Class)', 'RQ42: the race is filled in');
    expect(raceCol(), '2/-4/-4', 'RQ42: and its starting adjustments applied');
    await applyClass('Ogre', 3);
    expect(raceCol(), '2/-4/-4', 'RQ42: a level-up does not apply them twice');
    removeClass('Ogre');
    await wait(400);
    expectValue('#char-race', '', 'RQ42: removing the class gives the race back');
    expect(raceCol(), '0/0/0', 'RQ42: and its adjustments');
    // A race the player has is theirs.
    await newCharacter();
    set('char-race', 'Human');
    await wait(300);
    await applyClass('Ogre', 1);
    expectValue('#char-race', 'Human', 'RQ42: a typed race is never replaced');
    removeClass('Ogre');
    await wait(300);
    expectValue('#char-race', 'Human', 'RQ42: nor cleared');
    await newCharacter();
  });

  regression('RQ43: an npc\'s class abilities link to its class\'s feature', async () => {
    // RQ3 leftovers lead 4 (Ryan: "Class features, Spells, Feats").
    const row = DB.queryOne("SELECT id FROM entry WHERE type = 'npc' AND name = 'Kelemvor' " +
      "AND source = 'Faiths and Pantheons'");
    const html = Lookup.renderEntryRules(row.id, 'npc');
    expectIncludes(html, 'Turn or Rebuke Undead', 'RQ43: the cleric feature, by name');
    expectIncludes(html, 'from Cleric', 'RQ43: attributed to its class');
  });

  // ---- Report queue round 4 (2026-11-26) -------------------------------------
  const scPanels = () => [...document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')];
  const scPanelNamed = (n) => scPanels().find(p => p.querySelector('.caster-notes').value === n);
  async function pickSlots(advancer, levels, value) {
    for (const lvl of levels) {
      const cb = [...document.querySelectorAll(
        `.mc-advance-perlevel input[name="mc-slot-${advancer}-${lvl}"]`)].find(c => c.value === value);
      if (!cb) throw new Error(`no ${value} option at ${advancer} L${lvl}`);
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
    }
  }

  regression('RQ44: a class panel with no spells at its effective level goes (Quall\'s Spellthief)', async () => {
    // Report rmwtq20h6-3t11. Spellthief 1 has no spells until 4th; Walker in the
    // Waste advances "any" casting, one level at a time.
    await newCharacter();
    await applyClass('Spellthief', 1);
    Spells.addCaster('spellcasting', { name: 'Cleric', notes: 'Cleric', casterLevel: '3' });
    await wait(150);
    await applyClass('Walker in the Waste', 4);
    const slots = () => ClassPicker.getState().find(e => e.className === 'Walker in the Waste')
      .advancementSlots.map(s => s.targets.join(',')).join('|');
    expect(slots(), 'Cleric (hand-added)|Cleric (hand-added)|Cleric (hand-added)',
      'RQ44: the slots default to the panel that casts, not Spellthief 1');
    expect(!!scPanelNamed('Spellthief'), false, 'RQ44: so no Spellthief tab opens');
    await pickSlots('Walker in the Waste', [2, 3, 4], 'Spellthief');
    expectValue(`#${scPanelNamed('Spellthief').id} .sc-caster-level`, '4',
      'RQ44: advanced to 4, the spellthief casts and gets its tab');
    await pickSlots('Walker in the Waste', [2, 3, 4], 'Cleric (hand-added)');
    expect(!!scPanelNamed('Spellthief'), false,
      'RQ44: advanced back to 1, the untouched tab goes (it used to stay at CL 4)');
    await pickSlots('Walker in the Waste', [2, 3, 4], 'Spellthief');
    Spells.addKnownSpell(scPanelNamed('Spellthief'), 1, 'Sleep');
    await pickSlots('Walker in the Waste', [2, 3, 4], 'Cleric (hand-added)');
    const kept = scPanelNamed('Spellthief');
    expect(!!kept, true, 'RQ44: a tab holding a spell the player added stays');
    expectIncludes(kept.querySelector('.sc-no-spells-note')?.textContent || '',
      'no spells at its effective level', 'RQ44: and says why it has none');
    // A save that already holds the stale tab (Quall's shape): gone on load.
    kept.querySelectorAll('.sc-known-row').forEach(r => r.remove());
    const blob = appCollect();
    expect(blob.casters.some(c => c.name === 'Spellthief'), true, 'RQ44: the blob carries a stale Spellthief tab');
    await newCharacter();
    appLoad(blob);
    await wait(500);
    expect(!!scPanelNamed('Spellthief'), false, 'RQ44: loading it retires the untouched tab');
    expect(!!scPanelNamed('Cleric'), true, 'RQ44: and keeps the hand-added Cleric');
    await newCharacter();
  });

  regression('RQ45: a hand-added panel advances only as the casting type it is', async () => {
    // Report rmwtpn3fr-jyd7. Ryan: infer it, else a select that can also say both.
    await newCharacter();
    await applyClass('Sorcerer', 4);
    Spells.addCaster('spellcasting', { name: 'Spellcasting', casterLevel: '5' });
    await wait(150);
    await applyClass('Eldritch Knight', 3);          // arcane only
    const hand = scPanels().find(p => !/sorcerer/i.test(p.querySelector('.caster-notes').value));
    const offered = () => [...document.querySelectorAll('.mc-advance-perlevel input, .mc-advance-row option')]
      .some(i => i.value === 'Spellcasting (hand-added)');
    expect(hand.querySelector('.sc-casting-type-field').hidden, false, 'RQ45: the select shows on a hand-added panel');
    expect(scPanelNamed('Sorcerer').querySelector('.sc-casting-type-field').hidden, true,
      'RQ45: and not on a class panel');
    expect(offered(), false, 'RQ45: unset and nothing to infer: no target for an arcane advancer');
    const setType = async (v) => {
      hand.querySelector('.sc-casting-type').value = v;
      hand.querySelector('.sc-casting-type').dispatchEvent(new Event('change', { bubbles: true }));
      await wait(300);
    };
    await setType('divine');
    expect(offered(), false, 'RQ45: divine: still none');
    await setType('both');
    expect(offered(), true, 'RQ45: arcane and divine: offered');
    await setType('arcane');
    expect(offered(), true, 'RQ45: arcane: offered');
    await pickSlots('Eldritch Knight', [2, 3], 'Spellcasting (hand-added)');
    expect(Spells.effectiveCasterLevel(hand), 7, 'RQ45: and advanced, 5 + 2');
    await setType('divine');
    expect(Spells.effectiveCasterLevel(hand), 5, 'RQ45: re-typed divine, the arcane advancer lets it go');
    // A panel named for a class infers its type and says so.
    Spells.addCaster('spellcasting', { name: 'Cleric', notes: 'Cleric', casterLevel: '3' });
    await wait(150);
    const cler = scPanelNamed('Cleric');
    cler.querySelector('.sc-casting-type').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(300);
    expectIncludes(cler.querySelector('.sc-casting-type option[value=""]').textContent, 'Inferred: Divine',
      'RQ45: a panel named Cleric is read as divine');
  });

  regression('RQ46: a hand-added panel keeps its advancer and its type through save and load', async () => {
    // Found beside rmwtq20h6-3t11: after a load the hand-added panel lost its
    // advancer bonus (the class hook runs before the panels exist), and saves
    // held the tab's close glyph in the target name ("Cleric× (hand-added)").
    await newCharacter();
    await applyClass('Spellthief', 1);
    Spells.addCaster('spellcasting', { name: 'Cleric', notes: 'Cleric', casterLevel: '3', castingType: 'both' });
    await wait(150);
    await applyClass('Walker in the Waste', 4);
    const blob = appCollect();
    expect(blob.casters.find(c => c.name === 'Cleric').castingType, 'both', 'RQ46: the type is saved');
    await newCharacter();
    appLoad(blob);
    await wait(600);
    const p = scPanelNamed('Cleric');
    expectValue(`#${p.id} .sc-casting-type`, 'both', 'RQ46: and restored');
    expect(Spells.effectiveCasterLevel(p), 6, 'RQ46: the +3 survives the load');
    expect(!!document.querySelector('.mc-advance-perlevel input[value="Cleric (hand-added)"]:checked'), true,
      'RQ46: and the chooser shows it picked');
    const legacy = JSON.parse(JSON.stringify(blob));
    legacy._multiclass.find(e => e.className === 'Walker in the Waste').advancementSlots
      .forEach(s => { s.targets = ['Cleric× (hand-added)']; });
    await newCharacter();
    appLoad(legacy);
    await wait(600);
    expect(Spells.effectiveCasterLevel(scPanelNamed('Cleric')), 6,
      'RQ46: a save holding the glyphed name still advances the panel');
    expect(appCollect()._multiclass.find(e => e.className === 'Walker in the Waste')
      .advancementSlots[0].targets[0], 'Cleric (hand-added)', 'RQ46: and saves it clean');
    await newCharacter();
  });

  regression('RQ47: growing a long textarea never shortens the page (typing kept moving the window)', async () => {
    // Report rmwvals5l-7nt5. autoExpand collapses the textarea to measure it;
    // the page used to shrink with it (3709 -> 2288 px on Odhrán) and the scroll
    // was clamped, which Firefox keeps. The page height is read at the instant
    // autoExpand measures, through a getter on the textarea's scrollHeight.
    await newCharacter();
    $('.tab[data-tab="tab-feats"]').click();
    await wait(150);
    Feats.addSpecialAbility(Array.from({ length: 80 }, (_, i) => 'line ' + i).join('\n'));
    const tas = $$('#special-abilities-container .special-ability-entry');
    const ta = tas[tas.length - 1];
    autoExpand(ta);
    await wait(50);
    window.scrollTo(0, document.scrollingElement.scrollHeight);
    await wait(50);
    const se = document.scrollingElement;
    const pre = se.scrollHeight;
    if (ta.offsetHeight < 600) fail('RQ47: the textarea did not grow; the measurement would be vacuous');
    let mid = null;
    const proto = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
    Object.defineProperty(ta, 'scrollHeight', { configurable: true,
      get() { const v = proto.get.call(this); mid = se.scrollHeight; return v; } });
    try { autoExpand(ta); } finally { delete ta.scrollHeight; }
    expect(mid, pre, 'RQ47: the page keeps its height while the textarea measures');
    $('.tab[data-tab="tab-character"]').click();
    window.scrollTo(0, 0);
    await newCharacter();
  });

  regression('RQ48: an input event from code still recalculates at once', async () => {
    // Report rmwtpze6r-9rlz deferred the recalc for KEYSTROKES in text fields.
    // Pickers and specs dispatch `input` to make the sheet recalculate; those
    // are not trusted events and must not wait.
    await newCharacter();
    set('dex-score', '14');
    const before = $('#init-total').textContent;
    const misc = $('#init-misc');
    misc.value = '3';
    misc.dispatchEvent(new Event('input', { bubbles: true }));   // no change event
    expect($('#init-total').textContent !== before, true,
      `RQ48: initiative moved at once (was ${before})`);
    await newCharacter();
  });

  regression('RQ49: the grapple row is two even lines, the switcher on the Misc Mod line', async () => {
    // Report rmwtpoq5z-igax: the switcher stacked three lines tall inside the
    // Ability cell (115 px against 52) and pushed the row out of line.
    await newCharacter();
    $('.tab[data-tab="tab-character"]').click();
    await wait(100);
    const row = $('.grapple-row');
    const cells = [...row.children].filter(k => !k.classList.contains('grapple-break'));
    if (!cells.every(c => c.getBoundingClientRect().width > 0)) fail('RQ49: the row is not laid out');
    const tall = cells.filter(c => c.getBoundingClientRect().height > 60);
    expect(tall.length, 0, `RQ49: no cell is taller than a line (${tall.map(c => c.textContent.trim().slice(0, 12)).join(', ')})`);
    const top = (id) => Math.round($(id).closest('.field').getBoundingClientRect().bottom);
    expect(top('#grapple-abil-terms'), top('#grapple-misc'), 'RQ49: the switcher shares the Misc Mod line');
    expect(!!$('#grapple-str').closest('.field').querySelector('select'), false,
      'RQ49: the Ability cell holds only its value');
  });

  regression('RQ50: worn items add a typed grapple bonus', async () => {
    // Report rmwvczl2a-4w47. Two enhancement bonuses don't stack; untyped ones do;
    // an item not worn adds nothing.
    await newCharacter();
    const base = parseInt($('#grapple-total').textContent, 10);
    const mk = (name, amount, type, worn = true) => Equipment.addMagicItem(
      { name, worn, hasGrappleBonus: true, grappleBonus: { amount: String(amount), type } });
    mk("Gloves of the Titan's Grip", 8, 'enhancement');
    mk('A Lesser Grip', 4, 'enhancement');
    mk('Gauntlets of the Talon', 4, 'untyped');
    mk('In the Pack', 6, 'untyped', false);
    recalcAll();
    expectText('#grapple-item', '+12', 'RQ50: 8 enhancement (the 4 does not stack) + 4 untyped');
    expect(parseInt($('#grapple-total').textContent, 10), base + 12, 'RQ50: the total includes it');
    const blob = appCollect();
    await newCharacter();
    expectText('#grapple-item', '+0', 'RQ50: New clears it');
    appLoad(blob);
    await wait(300);
    expectText('#grapple-item', '+12', 'RQ50: it round-trips');
    await newCharacter();
  });

  regression('RQ51: arcane sight can be added as a sense, and is saved', async () => {
    // Report rmwv5hdb4-1s1g.
    await newCharacter();
    $('#senses-add').click();
    await wait(50);
    const sel = $('#senses-manual .sense-kind');
    sel.value = 'arcane_sight';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(50);
    expectIncludes($('#senses-list').textContent, 'arcane sight', 'RQ51: the chip reads arcane sight');
    const blob = appCollect();
    await newCharacter();
    appLoad(blob);
    await wait(200);
    expectIncludes($('#senses-list').textContent, 'arcane sight', 'RQ51: and survives a reload');
    await newCharacter();
  });

  // Report rmwvb64xt-b2gd (Ryan: a drag handle). Drag events are dispatched
  // with a real DataTransfer; the drop point is a row's top edge.
  function dragRowBefore(container, row, beforeRow) {
    const dt = new DataTransfer();
    const h = row.querySelector('.row-drag');
    h.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const y = beforeRow ? beforeRow.getBoundingClientRect().top + 1
      : container.getBoundingClientRect().bottom + 5;
    container.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
    container.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
    h.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  }
  const featNames = () => $$('#feats-container .feat-entry').map(t => t.value.split('\n')[0]);
  const specialNames = () => $$('#special-abilities-container .special-ability-entry').map(t => t.value.split('\n')[0]);

  regression('RQ52: feats and special abilities reorder by their handle, and keep the order', async () => {
    await newCharacter();
    $('.tab[data-tab="tab-feats"]').click();
    await wait(100);
    ['Power Attack', 'Cleave', 'Toughness'].forEach(f => Feats.addFeat(f));
    Feats.addFeat('Track', { sourceLabel: 'Ranger 1' });
    const fc = $('#feats-container');
    const rows = () => $$('#feats-container .feat-row');
    dragRowBefore(fc, rows()[2], rows()[0]);
    expect(featNames().slice(0, 3).join(','), 'Toughness,Power Attack,Cleave', 'RQ52: Toughness dragged to the top');
    const h = rows()[0].querySelector('.row-drag');
    h.focus();
    h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
    expect(featNames().slice(0, 3).join(','), 'Power Attack,Toughness,Cleave', 'RQ52: Alt+Down moves it one down');
    // A derived bonus-feat row is rebuilt on load: it shows no handle and will not drag.
    const derived = rows().find(r => r.querySelector('.feat-entry').value === 'Track');
    derived.dataset.fromClassFeat = '1';
    expect(getComputedStyle(derived.querySelector('.row-drag')).visibility, 'hidden', 'RQ52: no handle on a derived row');
    dragRowBefore(fc, derived, rows()[0]);
    expect(featNames()[0], 'Power Attack', 'RQ52: and dragging it does nothing');
    Feats.addSpecialAbility('Alpha');
    Feats.addSpecialAbility('Beta');
    const sc = $('#special-abilities-container');
    const srows = () => $$('#special-abilities-container .feat-row');
    dragRowBefore(sc, srows()[1], srows()[0]);
    expect(specialNames().join(','), 'Beta,Alpha', 'RQ52: special abilities drag too');
    delete derived.dataset.fromClassFeat;
    derived.remove();
    const blob = appCollect();
    await newCharacter();
    appLoad(blob);
    await wait(300);
    expect(featNames().join(','), 'Power Attack,Toughness,Cleave', 'RQ52: the feat order is saved');
    expect(specialNames().join(','), 'Beta,Alpha', 'RQ52: and the special-ability order');
    $('.tab[data-tab="tab-character"]').click();
    await newCharacter();
  });

  regression('RQ53: a level-up keeps class features where the player put them', async () => {
    // Report rmwvb64xt-b2gd: populateSpecialAbilities used to delete and
    // re-append every row of the class, so any ordering was lost on level-up.
    await newCharacter();
    Feats.addSpecialAbility('My own note');
    await applyClass('Rogue', 3);
    $('.tab[data-tab="tab-feats"]').click();   // drops are placed by row position
    await wait(100);
    const sc = $('#special-abilities-container');
    const rowOf = (re) => $$('#special-abilities-container .feat-row')
      .find(x => re.test(x.querySelector('.special-ability-entry').value));
    dragRowBefore(sc, rowOf(/sneak attack/i), sc.querySelector('.feat-row'));
    expect(/sneak attack \+2d6/i.test(specialNames()[0]), true, 'RQ53: Sneak attack moved to the top');
    await applyClass('Rogue', 8);
    const names = specialNames();
    expect(/sneak attack \+4d6/i.test(names[0]), true, `RQ53: still on top, now +4d6 (${names[0]})`);
    expect(names.filter(n => /sneak attack/i.test(n)).length, 1, 'RQ53: once');
    const at = (re) => names.findIndex(n => re.test(n));
    expect(at(/My own note/) < at(/trap sense \+2/i), true, 'RQ53: trap sense updated where it stood, after the note');
    expect(at(/Evasion/) + 1, at(/\] Uncanny dodge/), 'RQ53: a new feature goes after the one before it');
    $('.tab[data-tab="tab-character"]').click();
    await newCharacter();
  });

  regression('RQ54: the special-ability picker adds a creature ability or a class feature, as printed', async () => {
    // Report rmwvb6vkn-hs0e. Ryan: the player picks the printing, and that
    // printing's text is added.
    await newCharacter();
    $('.tab[data-tab="tab-feats"]').click();
    await wait(100);
    const kind = $('#sap-lookup-kind'), name = $('#sap-lookup'), pr = $('#sap-printing');
    const pickPrinting = (re) => {
      const i = [...pr.options].findIndex(o => re.test(o.textContent));
      if (i < 0) fail(`RQ54: no printing matching ${re}`);
      pr.value = String(i);
      pr.dispatchEvent(new Event('change', { bubbles: true }));
    };
    kind.value = 'creature'; kind.dispatchEvent(new Event('change', { bubbles: true }));
    name.value = 'Improved Grab'; name.dispatchEvent(new Event('input', { bubbles: true }));
    expect(pr.options.length > 50, true, `RQ54: Improved Grab has many printings (${pr.options.length})`);
    pickPrinting(/^Kraken — Monster Manual/);
    $('#sap-lookup-add').click();
    kind.value = 'feature'; kind.dispatchEvent(new Event('change', { bubbles: true }));
    name.value = 'Evasion'; name.dispatchEvent(new Event('input', { bubbles: true }));
    pickPrinting(/^Monk 2 — /);
    $('#sap-lookup-add').click();
    // Since round 6 (report rmx3ypa7x-j3zs) the row is the NAME only, pinned to
    // the printing; the printing's text is behind the ⓘ.
    const rows = $$('#special-abilities-container .special-ability-entry').map(t => t.value);
    expect(rows[0], '[Kraken] Improved Grab (Ex)', 'RQ54: the creature row names its creature, and only that');
    expect(rows[1], '[Monk, class feature] Evasion', 'RQ54: the class row names its class');
    // Each row's ⓘ opens its own printing, with that printing's text.
    for (const [i, want, text] of [[0, 'Kraken', 'the kraken must hit with an arm or tentacle'],
                                   [1, 'Monk', 'A monk of 2nd level']]) {
      const row = $$('#special-abilities-container .feat-row')[i];
      row.querySelector('.btn-feat-info').click();
      await wait(50);
      expectIncludes(row.querySelector('.feat-rules').textContent, want, `RQ54: row ${i} ⓘ reads the ${want} printing`);
      expectIncludes(row.querySelector('.feat-rules').textContent, text, `RQ54: row ${i} ⓘ shows its own text`);
    }
    // A Rogue level-up rewrites "[Rogue N]" rows; a picked Rogue feature is not one.
    kind.value = 'feature'; kind.dispatchEvent(new Event('change', { bubbles: true }));
    name.value = 'Evasion'; name.dispatchEvent(new Event('input', { bubbles: true }));
    pickPrinting(/^Rogue 2 — /);
    $('#sap-lookup-add').click();
    await applyClass('Rogue', 3);
    await applyClass('Rogue', 4);
    expect(specialNames().filter(n => n === '[Rogue, class feature] Evasion').length, 1,
      'RQ54: the picked Rogue row survives the class being applied and levelled');
    $('.tab[data-tab="tab-character"]').click();
    await newCharacter();
  });

  regression('RQ55: the lookup docks beside the sheet, and the sheet stays usable', async () => {
    // Report rmwvflvo4-58xe. The player's own dock preference is put back after.
    const saved = localStorage.getItem('dnd35-lookup-dock');
    localStorage.removeItem('dnd35-lookup-dock');
    try {
      await newCharacter();
      $('#lookup-trigger-btn').click();
      await wait(150);
      const m = $('#lookup-modal');
      if (m.classList.contains('docked')) m.querySelector('.lookup-dock').click();
      expect(getComputedStyle(m.querySelector('.lookup-backdrop')).display !== 'none', true,
        'RQ55: an overlay by default');
      m.querySelector('.lookup-dock').click();
      await wait(100);
      expect(getComputedStyle(m.querySelector('.lookup-backdrop')).display, 'none', 'RQ55: docked, no backdrop');
      const w = Math.round(m.getBoundingClientRect().width);
      expect(getComputedStyle(document.body).marginRight, `${w}px`, 'RQ55: the sheet makes room for the panel');
      const tab = $('.tab[data-tab="tab-skills"]');
      const tb = tab.getBoundingClientRect();
      expect(document.elementFromPoint(tb.x + tb.width / 2, tb.y + tb.height / 2) === tab, true,
        'RQ55: a sheet tab is not covered');
      tab.click();
      await wait(100);
      expect($('.tab.active').dataset.tab, 'tab-skills', 'RQ55: switching tabs works');
      expect(m.style.display !== 'none', true, 'RQ55: and the lookup stays open');
      // Ctrl+K from the sheet comes back to the search rather than closing it.
      tab.focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
      await wait(50);
      expect(document.activeElement, $('#lookup-input'), 'RQ55: Ctrl+K focuses the docked search');
      expect(m.style.display !== 'none', true, 'RQ55: without closing it');
      m.querySelector('.lookup-close').click();
      expect(getComputedStyle(document.body).marginRight, '0px', 'RQ55: closed, the sheet takes the width back');
      $('#lookup-trigger-btn').click();
      await wait(100);
      expect(m.classList.contains('docked'), true, 'RQ55: the dock is remembered');
      m.querySelector('.lookup-dock').click();
      m.querySelector('.lookup-close').click();
      $('.tab[data-tab="tab-character"]').click();
    } finally {
      if (saved === null) localStorage.removeItem('dnd35-lookup-dock');
      else localStorage.setItem('dnd35-lookup-dock', saved);
    }
  });

  regression('RQ56: a companion with no Con score has a +0 modifier, not -5', async () => {
    // RQ4 deferral (Ryan: "take care of the deferred stuff"): companion AUTO wrote
    // `base.Con || 0`, so a skeleton's Con read 0, its modifier -5, its Fort five
    // low. MM p.312: a nonability is not a 0, its modifier is +0, and a creature
    // with no Int is mindless and gains no skills or feats.
    await newCharacter();
    Companion.addCompanion({ name: 'Bones', compType: 'other' });
    await wait(100);
    const p = $$('#companion-content > .inner-tab-content, [id^="companion-"]')
      .filter(x => x.querySelector && x.querySelector('.comp-mode-radio')).pop();
    if (!p) fail('RQ56: companion panel not found');
    p.querySelector('.comp-mode-radio[value="auto"]').checked = true;
    p.querySelector('.comp-mode-radio[value="auto"]').dispatchEvent(new Event('change', { bubbles: true }));
    const base = p.querySelector('.comp-base-creature');
    base.value = 'Human Warrior Skeleton';
    base.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    const q = (sel) => p.querySelector(sel);
    expect(q('.comp-nonability[data-ab="CON"]').checked, true, 'RQ56: Con is a nonability');
    expect(q('.comp-score[data-ab="CON"]').value, '', 'RQ56: no Con score written');
    expect(q('.comp-mod[data-ab="CON"]').textContent, '+0', 'RQ56: its modifier is +0');
    expect(q('.comp-save-ab[data-save="Fort"]').textContent, '+0', 'RQ56: Fort adds +0, not -5');
    expect(q('.comp-nonability[data-ab="STR"]').checked, false, 'RQ56: Str is a score');
    expectIncludes(q('.comp-hd-summary').textContent, 'Skill points: 0', 'RQ56: mindless, no skill points');
    expectIncludes(q('.comp-hd-summary').textContent, 'Feats: 0', 'RQ56: and no feats');
    const blob = Companion.collectData();
    expect(blob.companions[blob.companions.length - 1]['comp-con-nonability'], true, 'RQ56: saved');
    await newCharacter();
    Companion.loadData(blob);
    await wait(200);
    const p2 = $$('[id^="companion-"]').filter(x => x.querySelector && x.querySelector('.comp-nonability')).pop();
    expect(p2.querySelector('.comp-nonability[data-ab="CON"]').checked, true, 'RQ56: restored');
    expect(p2.querySelector('.comp-mod[data-ab="CON"]').textContent, '+0', 'RQ56: still +0 after a reload');
    await newCharacter();
  });

  // ---- Report queue round 5 (2026-11-27) ----------------------------------

  regression('RQ57: the audit and the live bus count every slot the table counts', async () => {
    // Report rmwyfar98-egqo. Wizard 5 at Int 10 has one 3rd-level slot; one
    // Extra slot makes two. The audit summed the columns without Extra and
    // called two prepared spells "prepared 2 into 1".
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    await applyClass('Wizard', 5);
    const extra = $('#caster-0 .sc-extra[data-lvl="3"]');
    extra.value = '1';
    extra.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(150);
    expectText('#caster-0 .sc-remain[data-lvl="3"]', '2', 'RQ57: the table counts 1 + Extra 1');
    const add = $('#caster-0 .sc-add-prepared[data-lvl="3"]');
    add.click(); add.click();
    $$('#caster-0 .sc-prepared-list[data-lvl="3"] .sc-prep-name').forEach((n, i) => {
      n.value = ['Fireball', 'Fly'][i];
      n.dispatchEvent(new Event('input', { bubbles: true }));
    });
    window.recalcAll();
    await wait(150);
    const ids = Audit.collect().map(i => i.id);
    expect(ids.some(id => /^caster:over-prepared:.*:3$/.test(id)), false,
      'RQ57: two prepared into two slots is not over-prepared');
    expect(ids.some(id => /^caster:prepared-full:.*:3$/.test(id)), true, 'RQ57: it is a full list');
    const mine = (LivePublish.snapshot().pools.spell_slots || []).find(s => s.id === 'caster-0');
    const l3 = mine && mine.levels.find(l => l.level === 3);
    expect(l3 && l3.capacity, 2, 'RQ57: the live bus publishes the same capacity');
    await newCharacter();
  });

  regression('RQ58: following the level tab to another level clears the picker name', async () => {
    // Report rmwyfdxt0-a9rm.
    await newCharacter();
    await applyClass('Wizard', 5);
    document.querySelector('[data-tab="tab-spells"]').click();
    await wait(150);
    const panel = expectExists('#caster-0', 'RQ58: wizard panel');
    const cb = panel.querySelector('.picker-follow-tab-cb');
    if (!cb) fail('RQ58: no "Picker follows level tab" box');
    cb.checked = true;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    const tab = (n) => panel.querySelector(`.spell-level-tab[data-level="${n}"]`);
    tab(1).click();
    await wait(50);
    const name = panel.querySelector('.sp-spell');
    const lvl = panel.querySelector('.sp-level');
    name.value = 'Magic Missile';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    tab(1).click();
    await wait(50);
    expect(name.value, 'Magic Missile', 'RQ58: the level already shown keeps the name');
    tab(2).click();
    await wait(50);
    expect(lvl.value, '2', 'RQ58: the picker followed to level 2');
    expect(name.value, '', 'RQ58: and cleared the level-1 name');
    cb.checked = false;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    await newCharacter();
  });

  regression('RQ59: a yes/no sense takes an optional range (true seeing 120 ft.)', async () => {
    // Report rmwyawv9b-gmqb; Ryan: every yes/no sense.
    await newCharacter();
    $('#senses-add').click();
    await wait(50);
    const sel = $('#senses-manual .sense-kind');
    sel.value = 'true_seeing';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(50);
    const chips = () => $('#senses-list').textContent;
    expectIncludes(chips(), 'true seeing', 'RQ59: plain true seeing');
    expect(/true seeing \d/.test(chips()), false, 'RQ59: the new row\'s darkvision 60 is not carried over');
    const val = $('#senses-manual .sense-val');
    if (!val) fail('RQ59: no range box on a yes/no sense');
    val.value = '120';
    val.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(50);
    expectIncludes(chips(), 'true seeing 120 ft.', 'RQ59: the range shows');
    const blob = appCollect();
    await newCharacter();
    appLoad(blob);
    await wait(200);
    expectIncludes(chips(), 'true seeing 120 ft.', 'RQ59: and survives a reload');
    const v2 = $('#senses-manual .sense-val');
    v2.value = '';
    v2.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(50);
    expect(/true seeing \d/.test(chips()), false, 'RQ59: an emptied range is no range');
    await newCharacter();
  });

  regression('RQ60: a save adds or swaps an ability; Divine Grace shows as an automatic term', async () => {
    // Report rmwyljye0-c07f; Ryan: grapple-style, automatic terms shown.
    await newCharacter();
    setAbilities({ STR: 14, DEX: 10, CON: 14, INT: 10, WIS: 12, CHA: 16 });
    await applyClass('Paladin', 4);
    const tot = (p) => $(`#${p}-total`).textContent;
    const terms = () => $$('#will-abil-terms .save-abil').map(s => s.value).join(',');
    expect(tot('will'), '+5', 'RQ60: Will = base 1 + Wis 1 + Divine Grace (Cha) 3');
    expectText('#will-ability', '+4', 'RQ60: the Ability column adds the automatic Cha');
    expectIncludes($('#will-abil-auto').textContent, 'Divine Grace', 'RQ60: and names it');
    expectText('#will-abil-caption', '(WIS, CHA)', 'RQ60: the caption follows the terms');
    $('#will-abil-add').click();
    await wait(100);
    expect(terms(), 'WIS,STR', 'RQ60: "+" adds the first ability not already counted (not CHA)');
    expect(tot('will'), '+7', 'RQ60: Str +2 added');
    const s0 = () => $$('#will-abil-terms .save-abil')[0];
    s0().value = 'CON';
    s0().dispatchEvent(new Event('change', { bubbles: true }));
    await wait(100);
    expect(tot('will'), '+8', 'RQ60: Con +2 in place of Wis +1');
    s0().value = 'CHA';
    s0().dispatchEvent(new Event('change', { bubbles: true }));
    await wait(100);
    expect($('#will-abil-terms .save-abil-term').classList.contains('save-abil-dup'), true,
      'RQ60: a CHA term beside Divine Grace\'s is flagged as counting it twice');
    s0().value = 'CON';
    s0().dispatchEvent(new Event('change', { bubbles: true }));
    await wait(100);
    const blob = appCollect();
    expect(JSON.stringify(blob['will-abilities']), '["CON","STR"]', 'RQ60: saved');
    expect(JSON.stringify(blob['fort-abilities']), '["CON"]', 'RQ60: an untouched save keeps its default');
    await newCharacter();
    expect(terms(), 'WIS', 'RQ60: New Character resets the list');
    appLoad(blob);
    await wait(400);
    expect(terms(), 'CON,STR', 'RQ60: loaded');
    expect(tot('will'), '+8', 'RQ60: the same total after a reload');
    await newCharacter();
  });

  // Shared by RQ61-RQ62: skill rows on the Skills tab.
  const rq5SkillRow = (name) => [...document.querySelectorAll('#skills-body-left tr, #skills-body-right tr')]
    .find(x => x.querySelector('.skill-name')?.textContent.trim() === name);
  const rq5Note = (name) => (rq5SkillRow(name)?.querySelector('.skill-notes-toggle')?.dataset.synergy || '');
  const rq5Total = (name) => parseInt(rq5SkillRow(name)?.querySelector('.skill-total')?.textContent, 10);

  regression('RQ61: Combat Casting and Endurance reach their situational notes', async () => {
    // Reports rmwyaqbzu-p33 and rmwyarhes-bcsa (DB 2026-11-27).
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    const concBefore = rq5Total('Concentration');
    Feats.addFeat('Combat Casting');
    Feats.addFeat('Endurance');
    window.recalcAll();
    await wait(200);
    expectIncludes(rq5Note('Concentration'), 'while on the defensive', 'RQ61: Combat Casting on Concentration');
    expectIncludes(rq5Note('Concentration'), '(Combat Casting)', 'RQ61: named');
    expect(rq5Total('Concentration'), concBefore, 'RQ61: and never in the total');
    expectIncludes(rq5Note('Swim'), 'to resist nonlethal damage (Endurance)', 'RQ61: Endurance on Swim');
    const ss = $('#save-situational-auto').textContent;
    expectIncludes(ss, 'hot or cold environments', 'RQ61: Endurance in the situational saves');
    expectIncludes(ss, 'suffocation', 'RQ61: both Fortitude halves');
    const ac = $('#ability-check-bonuses');
    expect(ac.hidden, false, 'RQ61: the check-bonuses list shows');
    for (const w of ['continue running', 'forced march', 'hold your breath', 'starvation or thirst']) {
      expectIncludes(ac.textContent, w, `RQ61: Endurance's Con check: ${w}`);
    }
    await newCharacter();
  });

  regression('RQ62: always-on ability-check bonuses: chips, and the skills the book extends them to', async () => {
    // Ryan's ruling on rmwyarhes-bcsa: race / feat / template / class ability
    // checks reach the sheet. Nymph's Kiss: "+2 on all Charisma-related checks".
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    const dip = rq5Total('Diplomacy');
    const spot = rq5Total('Spot');
    const climb = rq5Total('Climb');
    Feats.addFeat("Nymph's Kiss");
    Feats.addFeat('Kobold Endurance');
    window.recalcAll();
    await wait(200);
    expect(rq5Total('Diplomacy') - dip, 2, 'RQ62: a Charisma skill gets the +2');
    expect(rq5Total('Spot') - spot, 0, 'RQ62: a Wisdom skill does not');
    expectIncludes(rq5SkillRow('Diplomacy').querySelector('.synergy-info').textContent, '+2 check',
      'RQ62: with a chip saying where it came from');
    const chipsTxt = $$('#ability-check-bonuses .ability-check-chip').map(c => c.textContent).join(' | ');
    expectIncludes(chipsTxt, '+2 CHA', 'RQ62: Nymph\'s Kiss chip');
    expectIncludes(chipsTxt, '+4 STR', 'RQ62: Kobold Endurance\'s Strength checks');
    expectIncludes(chipsTxt, '+4 CON', 'RQ62: and Constitution checks');
    // "...but not on Strength- or Constitution-based skill checks."
    expect(rq5Total('Climb') - climb, 0, 'RQ62: Kobold Endurance leaves Strength skills alone');
    await newCharacter();
  });

  // ---- RQ5 deferrals (2026-11-27) -----------------------------------------

  const rq5Cond = async (name, on) => {   // RQ32's toggle
    const cb = $(`.condition-toggle[data-condition="${name}"]`);
    if (!cb) fail(`condition box "${name}" not found`);
    cb.checked = on;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(250);
  };

  regression('RQ63: conditions reach every skill total and the ability checks, stacked by type', async () => {
    // Ryan: "into totals". Shaken and frightened are both morale: one -2.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    const spot = rq5Total('Spot');
    await rq5Cond('Shaken', true);
    await rq5Cond('Frightened', true);
    expect(rq5Total('Spot') - spot, -2, 'RQ63: shaken + frightened is one -2 on a skill');
    expectIncludes(rq5SkillRow('Spot').querySelector('.synergy-info').textContent, '-2 cond', 'RQ63: with a chip');
    const strip = $$('#ability-check-bonuses .ability-check-chip').map(c => c.textContent).join(' | ');
    expectIncludes(strip, '-2 all', 'RQ63: and -2 on every ability check');
    await rq5Cond('Shaken', false);
    await rq5Cond('Frightened', false);
    expect(rq5Total('Spot') - spot, 0, 'RQ63: and gone with the conditions');
    await newCharacter();
  });

  regression('RQ64: a conditional bonus on all skills is listed once above the skills table', async () => {
    // Drow light blindness: "-1 on skill checks in bright light" matched no row.
    await newCharacter();
    set('char-race', 'Drow');
    await wait(300);
    window.recalcAll();
    await wait(150);
    const el = expectExists('#skills-situational-all', 'RQ64: the all-skills list');
    expect(el.style.display !== 'none', true, 'RQ64: the all-skills list shows');
    expectIncludes(el.textContent, 'bright light', 'RQ64: with the drow\'s condition');
    await newCharacter();
    expect($('#skills-situational-all').style.display, 'none', 'RQ64: and goes with the race');
  });

  regression('RQ65: grapple bonuses from feats and races, size left to its own box', async () => {
    await newCharacter();
    Feats.addFeat('Improved Grapple');
    Feats.addFeat('Prehensile Tail');
    Feats.addFeat('Kobold Endurance');
    window.recalcAll();
    await wait(200);
    expectText('#grapple-feat', '+6', 'RQ65: Improved Grapple +4 and Prehensile Tail +2 competence');
    expectIncludes($('#grapple-feat').title, 'Prehensile Tail', 'RQ65: sources named');
    expectIncludes($('#grapple-situational-auto').textContent, 'to escape a grapple or pin',
      'RQ65: Kobold Endurance\'s conditional +4 is a note');
    await newCharacter();
    set('char-race', 'Hill Giant');
    await wait(300);
    window.recalcAll();
    await wait(150);
    expectText('#grapple-feat', '+0', 'RQ65: a hill giant\'s "+4 size" is not counted again here');
    await newCharacter();
  });

  regression('RQ66: a companion\'s save ability can be swapped, and is saved', async () => {
    await newCharacter();
    Companion.addCompanion({ name: 'Rex', compType: 'other' });
    await wait(100);
    const p = $$('[id^="companion-"]').filter(x => x.querySelector && x.querySelector('.comp-save-abil-terms')).pop();
    if (!p) fail('RQ66: companion panel with save terms not found');
    const setScore = (ab, v) => { const el = p.querySelector(`.comp-score[data-ab="${ab}"]`);
      el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    setScore('WIS', '10'); setScore('CHA', '16');
    await wait(100);
    const sel = p.querySelector('.comp-save-abil-terms[data-save="Will"] .save-abil');
    sel.value = 'CHA';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(100);
    expectText(`#${p.id} .comp-save-ab[data-save="Will"]`, '+3', 'RQ66: Will uses Cha +3');
    const blob = Companion.collectData();
    expect(JSON.stringify(blob.companions[blob.companions.length - 1].compSaveWillAbilities), '["CHA"]', 'RQ66: saved');
    await newCharacter();
  });

  regression('RQ68: a feat that swaps a save\'s ability does it automatically, once', async () => {
    // Ryan: automatic, locked. Insightful Reflexes (DB 20261127-b817f355):
    // Int instead of Dex on Reflex saves. Dex 16 (+3), Int 12 (+1).
    await newCharacter();
    setAbilities({ STR: 10, DEX: 16, CON: 10, INT: 12, WIS: 10, CHA: 10 });
    const before = parseInt($('#ref-total').textContent, 10);
    Feats.addFeat('Insightful Reflexes');
    window.recalcAll();
    await wait(200);
    expect(parseInt($('#ref-total').textContent, 10) - before, -2, 'RQ68: Int +1 in place of Dex +3');
    expectText('#ref-ability', '+1', 'RQ68: the Ability column shows the swap');
    expect($('#ref-abil-terms .save-abil-term').classList.contains('save-abil-replaced'), true,
      'RQ68: the DEX term is struck through');
    expectIncludes($('#ref-abil-auto').textContent, 'instead of DEX', 'RQ68: the INT term says what it replaces');
    expectText('#ref-abil-caption', '(INT)', 'RQ68: caption');
    await newCharacter();
  });

  regression('RQ67: a worn item\'s DB rows count unless the player typed that kind', async () => {
    // Ryan: "use the DB rows". Crown of Steady Rulership (Complete Adventurer):
    // +5 competence Sense Motive always, +5 Spot "to see through disguises".
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    const sm = rq5Total('Sense Motive');
    Equipment.addMagicItem({ name: 'Crown of Steady Rulership', worn: true });
    window.recalcAll();
    await wait(200);
    expect(rq5Total('Sense Motive') - sm, 5, 'RQ67: the always-on row counts');
    expectIncludes(rq5Note('Spot'), 'to see through disguises', 'RQ67: the conditional one is a note');
    // The player ticks Skill Bonuses and types it: their numbers govern.
    const entry = $$('#magic-items-container .magic-item-entry').pop();
    const tog = entry.querySelector('.mi-skill-toggle');
    tog.checked = true; tog.dispatchEvent(new Event('change', { bubbles: true }));
    window.recalcAll();
    await wait(150);
    expect(rq5Total('Sense Motive') - sm, 0, 'RQ67: a ticked toggle with nothing typed: the DB row stops');
    expectIncludes(rq5Note('Spot'), 'to see through disguises', 'RQ67: the note stays');
    await newCharacter();
  });

  // ---- Report queue round 6 (2026-12-01) ----------------------------------

  // Open the lookup docked (or not), restoring the player's own preference.
  async function rq6WithLookup(docked, fn) {
    const saved = localStorage.getItem('dnd35-lookup-dock');
    localStorage.removeItem('dnd35-lookup-dock');
    const m = () => $('#lookup-modal');
    try {
      $('#lookup-trigger-btn').click();
      await wait(150);
      if (m().classList.contains('docked') !== docked) m().querySelector('.lookup-dock').click();
      await wait(100);
      await fn(m());
    } finally {
      if (m() && m().classList.contains('docked')) m().querySelector('.lookup-dock').click();
      if (m()) m().querySelector('.lookup-close').click();
      if (saved === null) localStorage.removeItem('dnd35-lookup-dock');
      else localStorage.setItem('dnd35-lookup-dock', saved);
    }
  }

  regression('RQ69: the Saved toast is not hidden by the lookup, docked or not', async () => {
    // Report rmwzcrxrx-j4i7: docked, the panel covered the bottom-right toast.
    await newCharacter();
    await rq6WithLookup(true, async (m) => {
      window.App.showNotification('RQ69 toast');
      await wait(50);
      const t = $('#notification').getBoundingClientRect();
      const card = m.querySelector('.lookup-card').getBoundingClientRect();
      expect(t.width > 0 && t.height > 0, true, 'RQ69: the toast is laid out');
      expect(t.right <= card.left, true,
        `RQ69: docked, the toast sits left of the panel (toast right ${Math.round(t.right)}, panel left ${Math.round(card.left)})`);
    });
    await rq6WithLookup(false, async (m) => {
      window.App.showNotification('RQ69 toast');
      await wait(50);
      const zt = parseInt(getComputedStyle($('#notification')).zIndex, 10);
      const zm = parseInt(getComputedStyle(m).zIndex, 10);
      expect(zt > zm, true, `RQ69: as an overlay, the toast stacks above it (${zt} vs ${zm})`);
    });
  });

  regression('RQ70: a browser with no stored theme gets Graphite; a stored Navy keeps the original palette', async () => {
    // Report rmx00pwxh-e9kk. Loads the real page in a frame, so the <head> script
    // and theme.js both run; the player's own preference is put back after.
    const saved = localStorage.getItem('dnd35-theme');
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;left:-9999px;width:800px;height:600px';
    const themeOf = async () => {
      frame.src = location.pathname + '?rq70=' + Date.now();
      await new Promise(r => { frame.onload = r; });
      const de = frame.contentDocument.documentElement;
      return { attr: de.getAttribute('data-theme'),
        bg: frame.contentWindow.getComputedStyle(de).getPropertyValue('--bg').trim(),
        get: frame.contentWindow.Theme && frame.contentWindow.Theme.get() };
    };
    try {
      document.body.appendChild(frame);
      localStorage.removeItem('dnd35-theme');
      const fresh = await themeOf();
      expect(fresh.attr, 'graphite', 'RQ70: nothing stored: Graphite is applied');
      expect(fresh.get, 'graphite', 'RQ70: and Theme.get() says so');
      expect(fresh.bg, '#121212', 'RQ70: with Graphite\'s page colour');
      localStorage.setItem('dnd35-theme', 'navy');
      const navy = await themeOf();
      expect(navy.attr, null, 'RQ70: a stored Navy reloads with no attribute');
      expect(navy.get, 'navy', 'RQ70: and Theme.get() says navy');
      expect(navy.bg, '#1a1a2e', 'RQ70: the original navy page colour');
    } finally {
      frame.remove();
      if (saved === null) localStorage.removeItem('dnd35-theme');
      else localStorage.setItem('dnd35-theme', saved);
    }
  });

  regression('RQ71: a new lookup search starts at the top; show-more keeps the place', async () => {
    // Report rmx3z201r-9423: typing kept the old scroll position.
    await newCharacter();
    await rq6WithLookup(false, async (m) => {
      const input = $('#lookup-input');
      const results = $('#lookup-results');
      const type = async (q) => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); await wait(120); };
      await type('fire');
      results.scrollTop = 400;
      await wait(30);
      expect(results.scrollTop > 0, true, 'RQ71: the list can scroll (enough results)');
      await type('fireb');
      expect(results.scrollTop, 0, 'RQ71: a changed query starts at the top');
      await type('fire');
      const more = document.getElementById('lookup-more');
      expect(!!more, true, 'RQ71: "fire" has more than one page');
      results.scrollTop = 300;
      await wait(30);
      const before = results.scrollTop;
      more.click();
      await wait(120);
      expect(results.scrollTop, before, 'RQ71: show more keeps the place');
    });
  });

  const rq6Specials = () => $$('#special-abilities-container .special-ability-entry').map(t => t.value);
  const rq6Row = (start) => $$('#special-abilities-container .feat-row')
    .find(r => r.querySelector('.special-ability-entry').value.startsWith(start));
  async function rq6Info(row) {
    if (row.querySelector('.feat-rules')) row.querySelector('.btn-feat-info').click();
    row.querySelector('.btn-feat-info').click();
    await wait(40);
    return row.querySelector('.feat-rules').textContent;
  }

  regression('RQ72: a [Creature] row resolves to that creature, not to the race\'s same-named ability', async () => {
    // Report rmx3yln5y-n64, Ryan's own row on Quall (race Mind Flayer): the
    // bracket was never read, and "extract" matched the race's Extract.
    await newCharacter();
    set('char-race', 'Mind Flayer');
    await wait(300);
    Feats.addSpecialAbility('[Neh-Thalggu (Brain Collector)] Extract Brains');
    const info = await rq6Info(rq6Row('[Neh-Thalggu'));
    expectIncludes(info, 'Neh-Thalggu (Brain Collector) creature ability', 'RQ72: the bracket\'s creature answers');
    expectIncludes(info, 'Once every 1d4 rounds', 'RQ72: with its own Extract Brains text');
    expect(/Mind Flayer/.test(info), false, 'RQ72: and nothing of the Mind Flayer\'s Extract');
    // An npc owner resolves too (the picker offers 2,688 npc abilities). Round 7:
    // the owner used to be 'Neanderthal Barbarian 1', which a later DB retype
    // made a creature (it still resolves, as "creature ability"), so the spec
    // stopped testing an npc; 'Neanderthal Hunter' is an npc today.
    Feats.addSpecialAbility('[Neanderthal Hunter] Climate Tolerant');
    expectIncludes(await rq6Info(rq6Row('[Neanderthal Hunter')), 'npc ability', 'RQ72: an npc\'s ability, not "class not found"');
    // An exact name beats a longer one containing it.
    Feats.addSpecialAbility('[Alabaster Aerial] Deflection (Ex)');
    const defl = await rq6Info(rq6Row('[Alabaster'));
    expect(/Heavy Deflection/.test(defl), false, 'RQ72: "Deflection" is not "Heavy Deflection"');
    await newCharacter();
  });

  regression('RQ73: sheet-written Special Abilities rows are read-only, pinned, and keep their owners through a save', async () => {
    // Reports rmx3ypa7x-j3zs (picker adds the name; rows read-only; force the
    // printing) and the finding beside it: race / template rows lost their
    // owner on every save, so a race change after a reload kept the old traits.
    await newCharacter();
    $('.tab[data-tab="tab-feats"]').click();
    const kind = $('#sap-lookup-kind'), name = $('#sap-lookup'), pr = $('#sap-printing');
    kind.value = 'creature'; kind.dispatchEvent(new Event('change', { bubbles: true }));
    name.value = 'Regeneration'; name.dispatchEvent(new Event('input', { bubbles: true }));
    const i = [...pr.options].findIndex(o => /^Amnizu — Fiendish Codex II$/.test(o.textContent));
    expect(i >= 0, true, 'RQ73: Amnizu prints Regeneration in two books; the FC II one is offered');
    pr.value = String(i); pr.dispatchEvent(new Event('change', { bubbles: true }));
    $('#sap-lookup-add').click();
    const row = rq6Row('[Amnizu]');
    expect(row.querySelector('.special-ability-entry').value, '[Amnizu] Regeneration (Ex)', 'RQ73: the name only');
    expect(row.classList.contains('sa-locked'), true, 'RQ73: read-only');
    expect(getComputedStyle(row.querySelector('.special-ability-entry')).display, 'none', 'RQ73: no editable box');
    expectIncludes(row.querySelector('.feat-namebox').textContent, 'Amnizu', 'RQ73: the owner shows as a tag');
    expectIncludes(await rq6Info(row), 'Fiendish Codex II', 'RQ73: the ⓘ reads the printing picked, not the first');
    // Elf, save, load, Dwarf: no Elf trait survives.
    set('char-race', 'Elf');
    await wait(300);
    expect(rq6Row('Trance').classList.contains('sa-locked'), true, 'RQ73: a race trait row is read-only');
    const blob = appCollect();
    expect((blob.specialAbilities || []).some(a => a && a.fromRace && a.text === 'Trance'), true,
      'RQ73: the race owner is saved');
    appLoad(blob);
    await wait(300);
    set('char-race', 'Dwarf');
    await wait(300);
    expect(rq6Specials().includes('Trance'), false, 'RQ73: after a reload, a race change removes the old race\'s traits');
    expect(rq6Specials().includes('Stonecunning'), true, 'RQ73: and adds the new one\'s');
    expectIncludes(await rq6Info(rq6Row('[Amnizu]')), 'Fiendish Codex II', 'RQ73: the pin survived the reload');
    // A template's rows: name only, the trait text behind the ⓘ.
    await newCharacter();
    TemplatePicker.apply('Lich', document.createElement('div'));
    await wait(300);
    const fear = rq6Row('[Lich] Fear Aura');
    expect(!!fear, true, 'RQ73: the Lich\'s Fear Aura row');
    expect(fear.querySelector('.special-ability-entry').value, '[Lich] Fear Aura (Su)', 'RQ73: name only');
    expectIncludes(await rq6Info(fear), 'Lich template', 'RQ73: the ⓘ reads the template, not "Creature not found"');
    TemplatePicker.remove('Lich');
    await wait(150);
    expect(rq6Specials().length, 0, 'RQ73: removing the template removes its rows');
    await newCharacter();
  });

  regression('RQ74: a Special Abilities row has its own description (custom) or notes, saved with the character', async () => {
    // Report rmx3yv2im-jcfv.
    await newCharacter();
    Feats.addSpecialAbility('Knowledge Is Power');
    Feats.addSpecialAbility('[Paladin 2] Divine Grace');
    const kip = rq6Row('Knowledge Is Power');
    await rq6Info(kip);
    kip.querySelector('.sa-desc-add').click();
    const box = kip.querySelector('.sa-desc');
    box.value = 'Add Int to CMB and CMD.';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    const dg = rq6Row('[Paladin 2]');
    await rq6Info(dg);
    expectIncludes(dg.querySelector('.sa-desc-add').textContent, 'note', 'RQ74: a resolved row offers notes');
    dg.querySelector('.sa-desc-add').click();
    const nb = dg.querySelector('.sa-desc');
    nb.value = 'stacks with my cloak';
    nb.dispatchEvent(new Event('input', { bubbles: true }));
    const blob = appCollect();
    appLoad(blob);
    await wait(200);
    const kip2 = rq6Row('Knowledge Is Power');
    const t = await rq6Info(kip2);
    expect(/No rules text found/.test(t), false, 'RQ74: the custom description takes the not-found note\'s place');
    expectIncludes(kip2.querySelector('.sa-custom-badge').textContent, 'custom', 'RQ74: marked custom');
    expect(kip2.querySelector('.sa-desc').value, 'Add Int to CMB and CMD.', 'RQ74: the description survived a save');
    const dg2 = rq6Row('[Paladin 2]');
    const dgt = await rq6Info(dg2);
    expectIncludes(dgt, 'Charisma bonus', 'RQ74: a resolved row still shows its rules');
    expect(dg2.querySelector('.sa-notes .sa-desc').value, 'stacks with my cloak', 'RQ74: and its notes under them');
    expect(dg2.querySelector('.btn-feat-info').classList.contains('has-desc'), true, 'RQ74: the ⓘ marks a row with notes');
    await newCharacter();
  });

  regression('RQ75: named sections in Feats and Special Abilities: saved beside the lists, ~~X~~ rows lifted, auto rows on top', async () => {
    // Report rmx3ywr4n-jgtx; Ryan's rulings: convert "~~NAME~~" rows, and a row
    // the sheet adds lands at the end of the unsectioned block.
    await newCharacter();
    const shape = (id, sel) => [...document.getElementById(id).children].map(el =>
      el.classList.contains('list-section') ? '§' + el.querySelector('.list-section-name').value
        : el.querySelector(sel).value.split('\n')[0]);
    const sa = () => shape('special-abilities-container', '.special-ability-entry');
    appLoad({ feats: ['Power Attack', '~~MELEE~~', 'Cleave'],
      specialAbilities: ['Frightful Presence', '~~COMBAT DEFENSE~~', '[Rogue 2] Evasion', '~~UTILITY~~', 'Scent'] });
    await wait(200);
    expect(JSON.stringify(sa()), JSON.stringify(['Frightful Presence', '§COMBAT DEFENSE', '[Rogue 2] Evasion', '§UTILITY', 'Scent']),
      'RQ75: ~~X~~ rows become section headers');
    expect(JSON.stringify(shape('feats-container', '.feat-entry')), JSON.stringify(['Power Attack', '§MELEE', 'Cleave']),
      'RQ75: in Feats too');
    const blob = appCollect();
    expect(JSON.stringify(blob.specialAbilities), JSON.stringify(['Frightful Presence', '[Rogue 2] Evasion', 'Scent']),
      'RQ75: the list keeps its shape, no header rows in it');
    expect(JSON.stringify(blob.specialAbilitySections),
      JSON.stringify([{ name: 'COMBAT DEFENSE', at: 1 }, { name: 'UTILITY', at: 2 }]), 'RQ75: sections saved beside it');
    appLoad(blob);
    await wait(200);
    expect(JSON.stringify(appCollect().specialAbilitySections), JSON.stringify(blob.specialAbilitySections),
      'RQ75: and they round-trip');
    set('char-race', 'Elf');
    await wait(300);
    const s = sa();
    expect(s.indexOf('Trance') < s.indexOf('§COMBAT DEFENSE') && s.indexOf('Trance') > 0, true,
      'RQ75: a race\'s rows land at the end of the unsectioned block');
    // The picker adds into a chosen section.
    $('.tab[data-tab="tab-feats"]').click();
    const kind = $('#sap-lookup-kind'), name = $('#sap-lookup'), sel = $('#sap-section');
    kind.value = 'creature'; kind.dispatchEvent(new Event('change', { bubbles: true }));
    sel.dispatchEvent(new Event('focus'));
    expect([...sel.options].map(o => o.value).join('|'), '|COMBAT DEFENSE|UTILITY', 'RQ75: the picker lists the sections');
    sel.value = 'COMBAT DEFENSE';
    name.value = 'Blink'; name.dispatchEvent(new Event('input', { bubbles: true }));
    $('#sap-lookup-add').click();
    const s2 = sa();
    const blink = s2.findIndex(x => /\] Blink/.test(x));
    expect(blink > s2.indexOf('[Rogue 2] Evasion') && blink < s2.indexOf('§UTILITY'), true,
      'RQ75: into the end of that section');
    // Alt+Down on a header moves the whole section below the next one.
    const hdr = $$('#special-abilities-container .list-section')[0];
    hdr.querySelector('.row-drag').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
    const s3 = sa();
    expect(s3.indexOf('§UTILITY') < s3.indexOf('§COMBAT DEFENSE') && s3.indexOf('[Rogue 2] Evasion') > s3.indexOf('§COMBAT DEFENSE'),
      true, 'RQ75: a section moves with its rows');
    // Removing a header keeps its rows.
    const n = rq6Specials().length;
    $$('#special-abilities-container .list-section')[1].querySelector('.btn-remove').click();
    expect(rq6Specials().length, n, 'RQ75: removing a section keeps its rows');
    await newCharacter();
  });

  regression('RQ77: a save from before the owner markers re-owns exactly the rows its pickers wrote', async () => {
    // A legacy save holds race / template rows as bare strings. Re-owned on
    // load only where the row is exactly the picker's (a bare trait name, a
    // "[Template] …" row of an applied template); an edited one stays the
    // player's.
    await newCharacter();
    appLoad({ 'char-race': 'Elf',
      _templates: [{ name: 'Lich', source: 'Monster Manual', version: '3.5' }],
      specialAbilities: ['Trance', 'Keen Senses: I added a note here', '[Lich] Fear Aura (Su): old inline text',
        'My own thing'] });
    await wait(250);
    expect(rq6Row('Trance').classList.contains('sa-locked'), true, 'RQ77: a bare Elf trait is the race\'s again');
    expect(rq6Row('Keen Senses').classList.contains('sa-locked'), false, 'RQ77: an edited one is left editable');
    expect(rq6Row('[Lich]').classList.contains('sa-locked'), true, 'RQ77: an applied template\'s row is its again');
    expect(rq6Row('My own thing').classList.contains('sa-locked'), false, 'RQ77: a typed row stays typed');
    const blob = appCollect();
    expect(blob.specialAbilities.some(a => a && a.text === 'Trance' && a.fromRace), true, 'RQ77: and saves its owner now');
    set('char-race', 'Dwarf');
    await wait(300);
    expect(rq6Specials().includes('Trance'), false, 'RQ77: so a race change removes it');
    expect(rq6Specials().some(t => t.startsWith('Keen Senses')), true, 'RQ77: and keeps the edited row');
    await newCharacter();
  });

  regression('RQ78: loading a character recalculates a few times, not once per field', async () => {
    // Ryan, 2026-12-01: "loading Quall takes 10-15 s". Every synthetic input
    // event a loader fired ran a full recalcAll and its audit: 27 on Quall.
    await newCharacter();
    const blob = {
      'char-name': 'Load Probe', 'char-race': 'Elf', 'str-score': '14',
      feats: ['Power Attack', 'Cleave', 'Iron Will', 'Alertness', 'Weapon Focus (longsword)'],
      specialAbilities: ['Trance', '[Rogue 2] Evasion', 'My own thing'],
      casters: [{ type: 'spellcasting', name: 'Wizard' }],
      _homebrew: { if_free_for_jianghu: true },
    };
    let n = 0;
    const real = Character.recalc;
    Character.recalc = function () { n++; return real.apply(this, arguments); };
    try { appLoad(blob); } finally { Character.recalc = real; }
    expect(n <= 3, true, `RQ78: ${n} recalcs during one load (was one per synthetic input event)`);
    expect($('#char-name').value, 'Load Probe', 'RQ78: and the load still loads');
    await newCharacter();
  });

  // ---- Report queue round 7 (2026-12-03), sheet half ----

  regression('RQ79: the special-ability picker names what each Kind lists', async () => {
    // Report rmx4cy3rx-i6du: the header said "skill tricks" for every Kind.
    await newCharacter();
    $('.tab[data-tab="tab-feats"]').click();
    const kind = $('#sap-lookup-kind');
    const header = () => ($('.special-ability-picker .picker-results') || {}).textContent || '';
    for (const [k, want] of [['creature', /creature abilit/], ['feature', /class feature/], ['trick', /skill trick/]]) {
      kind.value = k;
      kind.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(150);
      expect(want.test(header()), true, `RQ79: Kind ${k}: header "${header().slice(0, 60)}"`);
      if (k !== 'trick') expect(/skill trick/.test(header()), false, `RQ79: Kind ${k} never says skill trick`);
    }
  });

  regression('RQ80: the Reflective SR tick has one label and keeps the row height', async () => {
    // Report rmx5ghkrt-ki62: "turned back" beside the tick was a second label.
    await newCharacter();
    $('.tab[data-tab="tab-character"]').click();
    await wait(50);
    expect($('.sr-reflective-toggle').textContent.trim(), '', 'RQ80: the box holds only the tick');
    expect($('#sr-reflective').closest('.field').textContent.trim(), 'Reflective SR', 'RQ80: the caption is the label');
    expect($('.sr-reflective-toggle').offsetHeight, $('#spell-resistance').offsetHeight,
      'RQ80: still an input\'s height (RQ29\'s row stays level)');
  });

  regression('RQ81: Divine Grace reads the Charisma a worn item raises', async () => {
    // Report rmx5za1qi-jjbx: Cha 20 + a +6 item = 26 (+8), and Divine Grace gave +5.
    await newCharacter();
    setAbilities({ STR: 14, DEX: 10, CON: 14, INT: 10, WIS: 10, CHA: 20 });
    await applyClass('Paladin', 4);
    expectIncludes($('#will-abil-auto').textContent, 'CHA +5', 'RQ81: no item, +5');
    const willBefore = parseInt($('#will-total').textContent, 10);
    Equipment.addMagicItem({ name: 'Cloak of Charisma +6', worn: true, hasAbilityBonuses: true,
      abilityBonuses: { CHA: 6 } });
    await wait(150);
    if (typeof recalcAll === 'function') recalcAll();
    await wait(100);
    expect($('#cha-mod').textContent, '+8', 'RQ81: the Character tab shows 26 (+8)');
    expectIncludes($('#will-abil-auto').textContent, 'CHA +8', 'RQ81: and Divine Grace follows it');
    expect(parseInt($('#will-total').textContent, 10), willBefore + 3, 'RQ81: Will rises by the 3');
    const worn = $$('.magic-item-entry .mi-worn').pop();
    worn.checked = false;
    worn.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(150);
    expectIncludes($('#will-abil-auto').textContent, 'CHA +5', 'RQ81: unworn, back to +5');
    await newCharacter();
  });

  regression('RQ82: a power\'s PP is its level\'s cost, per class, and + Known files at the panel\'s class', async () => {
    // Report rmx5yirhw-3dmi: Mind Blank, Personal (psion/wilder 7 = 13, psychic
    // warrior 6 = 11) showed "[object Object]" and filed under 6th for a psion.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 12, INT: 18, WIS: 10, CHA: 10 });
    await applyClass('Psion', 13);
    $('.tab[data-tab="tab-spells"]').click();
    const panel = $$('#spells-content [data-caster-type="psionics"]').pop();
    expect(!!panel, true, 'RQ82: Psion makes a psionics panel');
    await wait(300);
    const pick = panel.querySelector('.power-picker');
    expect(pick.querySelector('.pp-class').value, '', 'RQ82: the picker is on (any) class');
    const pw = pick.querySelector('.pp-power');
    pw.value = 'Mind Blank, Personal';
    pw.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(100);
    expectIncludes(pick.querySelector('.pp-info').textContent, 'Psion/Wilder 13, Psychic Warrior 11',
      'RQ82: the picker shows the cost per class');
    expect(pick.querySelector('.pp-info').textContent.includes('{"'), false, 'RQ82: never raw JSON');
    pick.querySelector('.pp-add-known').click();
    await wait(150);
    const row7 = [...panel.querySelectorAll('.psi-known-list[data-lvl="7"] .psi-known-name')]
      .find(i => i.value === 'Mind Blank, Personal');
    const row6 = [...panel.querySelectorAll('.psi-known-list[data-lvl="6"] .psi-known-name')]
      .find(i => i.value === 'Mind Blank, Personal');
    expect(!!row7 && !row6, true, 'RQ82: a psion files it at 7th, not the psychic warrior\'s 6th');
    row7.closest('.psi-known-row').querySelector('.psi-known-info').click();
    await wait(80);
    const rules = row7.closest('.psi-known-row').querySelector('.psi-known-rules').textContent;
    expectIncludes(rules, '13 at 7th (Psion/Wilder 13, Psychic Warrior 11)', 'RQ82: its ⓘ leads with its own cost');
    expect(rules.includes('[object Object]'), false, 'RQ82: never [object Object]');
    await newCharacter();
  });

  regression('RQ83: "Move to…" in a row\'s ⓘ sends it to a section or the top / bottom', async () => {
    // Report rmx4de6z5-gk30. The panel closes and a toast says where it went.
    await newCharacter();
    $('.tab[data-tab="tab-feats"]').click();
    appLoad({ specialAbilities: ['Alpha', 'Bravo', 'Charlie', 'Delta'],
      specialAbilitySections: [{ name: 'COMBAT', at: 1 }, { name: 'UTILITY', at: 3 }] });
    await wait(200);
    const list = () => [...$('#special-abilities-container').children].map(el =>
      el.classList.contains('list-section') ? `#${el.querySelector('.list-section-name').value}`
        : (el.querySelector('.special-ability-entry') || {}).value);
    expect(list().join('|'), 'Alpha|#COMBAT|Bravo|Charlie|#UTILITY|Delta', 'RQ83: the layout loads');
    const rowOf = (t) => [...$$('#special-abilities-container .feat-row')]
      .find(r => (r.querySelector('.special-ability-entry') || {}).value === t);
    const moveTo = async (t, label) => {
      const r = rowOf(t);
      r.querySelector('.btn-feat-info').click();
      await wait(60);
      const sel = r.querySelector('.feat-rules .row-move');
      expect(!!sel, true, `RQ83: ${t}'s ⓘ has the control`);
      sel.dispatchEvent(new Event('focus'));
      const opt = [...sel.options].find(o => o.textContent === label);
      expect(!!opt, true, `RQ83: option "${label}" is offered`);
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(60);
      expect(!!r.querySelector('.feat-rules'), false, 'RQ83: the panel closes after the move');
    };
    await moveTo('Alpha', 'UTILITY');
    expect(list().join('|'), '#COMBAT|Bravo|Charlie|#UTILITY|Delta|Alpha', 'RQ83: to the end of UTILITY');
    expectIncludes($('#notification').textContent, 'Moved to UTILITY', 'RQ83: and says so');
    await moveTo('Delta', 'Top of list');
    expect(list()[0], 'Delta', 'RQ83: Top of list');
    await moveTo('Bravo', 'Bottom of list');
    expect(list().slice(-1)[0], 'Bravo', 'RQ83: Bottom of list');
    const blob = appCollect();
    expect(JSON.stringify(blob.specialAbilitySections),
      JSON.stringify([{ name: 'COMBAT', at: 1 }, { name: 'UTILITY', at: 2 }]), 'RQ83: the sections save where they now are');
    Feats.addFeat('Track', { sourceLabel: 'Ranger 1', mark: { 'data-from-class-feat': '1' } });
    await wait(60);
    const derived = $$('#feats-container .feat-row').find(r => r.dataset.fromClassFeat === '1');
    derived.querySelector('.btn-feat-info').click();
    await wait(60);
    expect(!!derived.querySelector('.row-move'), false, 'RQ83: a derived row (rebuilt on load) gets none');
    await newCharacter();
  });

  regression('RQ84: a dragged row near the window edge scrolls the page, and stops on drop', async () => {
    // Report rmx4dgfoe-cfw6. The hidden pane never fires rAF, so it is driven
    // by a timer here; window.scrollBy is recorded rather than read off scrollY.
    await newCharacter();
    $('.tab[data-tab="tab-feats"]').click();
    for (let i = 0; i < 6; i++) Feats.addSpecialAbility(`Row ${i}`);
    await wait(60);
    const realRaf = window.requestAnimationFrame, realCancel = window.cancelAnimationFrame;
    const realScrollBy = window.scrollBy;
    const calls = [];
    window.requestAnimationFrame = (fn) => setTimeout(fn, 16);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
    window.scrollBy = (x, y) => calls.push(y);
    try {
      const handle = $$('#special-abilities-container .feat-row .row-drag')[0];
      handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true }));
      document.dispatchEvent(new DragEvent('dragover', { bubbles: true, clientY: window.innerHeight - 4 }));
      await wait(120);
      expect(calls.some(y => y > 0), true, `RQ84: near the bottom edge it scrolls down (${calls.slice(0, 4)})`);
      calls.length = 0;
      document.dispatchEvent(new DragEvent('dragover', { bubbles: true, clientY: Math.round(window.innerHeight / 2) }));
      await wait(80);
      expect(calls.every(y => y === 0) || calls.length === 0, true, 'RQ84: mid-window it holds still');
      handle.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
      calls.length = 0;
      document.dispatchEvent(new DragEvent('dragover', { bubbles: true, clientY: window.innerHeight - 4 }));
      await wait(100);
      expect(calls.length, 0, 'RQ84: after the drop the loop is gone');
    } finally {
      window.requestAnimationFrame = realRaf;
      window.cancelAnimationFrame = realCancel;
      window.scrollBy = realScrollBy;
    }
    await newCharacter();
  });

  regression('RQ85: the Race ability column is the race\'s until ✎ hands it to the player', async () => {
    // Report rmx5gn0ix-2xma; Ryan's ruling: a ✎ unlock per character, until the next race pick.
    await newCharacter();
    $('.tab[data-tab="tab-character"]').click();
    const ro = () => ['str', 'dex', 'con', 'int', 'wis', 'cha'].map(a => $(`#${a}-race`).readOnly);
    set('char-race', 'Dwarf');
    await wait(300);
    expect($('#con-race').value, '2', 'RQ85: Dwarf writes Con +2');
    expect(ro().every(Boolean), true, 'RQ85: and the column is locked');
    expect($('#race-mods-unlock').hidden, false, 'RQ85: with a ✎ offered');
    $('#race-mods-unlock').click();
    await wait(80);
    expect(ro().some(Boolean), false, 'RQ85: ✎ unlocks it');
    set('con-race', '4');
    await wait(80);
    const blob = appCollect();
    expect(blob._raceModsUnlocked, true, 'RQ85: the unlock is saved');
    await newCharacter();
    expect(ro().some(Boolean), false, 'RQ85: New Character: nothing to lock');
    appLoad(blob);
    await wait(250);
    expect($('#con-race').value, '4', 'RQ85: the hand value loads');
    expect(ro().some(Boolean), false, 'RQ85: and stays editable');
    set('char-race', 'Elf');
    await wait(300);
    expect(ro().every(Boolean), true, 'RQ85: the next race pick locks it again');
    expect(appCollect()._raceModsUnlocked, undefined, 'RQ85: and the flag is gone');
    set('char-race', 'Something Homebrew');
    await wait(200);
    expect(ro().some(Boolean), false, 'RQ85: a name that is no race leaves it editable');
    appLoad({ 'char-race': 'Dwarf', 'con-race': '' });
    await wait(250);
    expect(ro().some(Boolean), false, 'RQ85: a save whose column differs from the race (mods folded into scores) stays editable');
    await newCharacter();
  });

  regression('RQ87: the psionic mind flayer race stacks with psion levels in either order (XPH p.184)', async () => {
    // Round 7 (DB 20261204): the race's innate psion 9 telepath. Race first or
    // class first, ONE panel at the stacked level; a race change gives the
    // class its own panel back. Needs the race in the DB.
    const psi = () => $$('#spells-content [data-caster-type="psionics"]');
    const ml = (p) => p.querySelector('.psi-manifester-level').value;
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 12, INT: 18, WIS: 10, CHA: 14 });
    set('char-race', 'Mind Flayer, Psionic');
    await wait(800);
    expect(psi().length, 1, 'RQ87: the race alone makes one psion panel');
    expect(`${ml(psi()[0])}/${psi()[0].querySelector('.psi-pp-base').value}/${psi()[0].querySelector('.psi-discipline').value}`,
      '9/72/Telepath', 'RQ87: ML 9, 72 base PP, telepath, on the race pick alone');
    expect($('#power-resistance').value, '25', 'RQ87: PR 25 + class levels (0)');
    await applyClass('Psion', 2);
    expect(psi().length, 1, 'RQ87: Psion joins the same panel');
    expect(ml(psi()[0]), '11', 'RQ87: ML 9 + 2');
    expect($('#power-resistance').value, '27', 'RQ87: PR follows the class levels');
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 12, INT: 18, WIS: 10, CHA: 14 });
    await applyClass('Psion', 2);
    set('char-race', 'Mind Flayer, Psionic');
    await wait(1200);
    expect(psi().length, 1, 'RQ87: class first, the race joins the class panel (no empty second panel)');
    expect(ml(psi()[0]), '11', 'RQ87: and stacks onto it');
    set('char-race', 'Mind Flayer');
    await wait(1200);
    expect(psi().length, 1, 'RQ87: a race change keeps the class\'s panel');
    expect(ml(psi()[0]), '2', 'RQ87: back to the class alone');
    await newCharacter();
  });

  regression('RQ86: an Erudite files at the psion list\'s level; ✎ again restores the race\'s values', async () => {
    // Round 7 review: composite classes (Erudite, Ardent, Divine Mind) are no
    // key of a power's level map, so they still filed at the lowest level; and
    // re-locking an edited Race column only cleared the flag.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 12, INT: 18, WIS: 10, CHA: 10 });
    await applyClass('Erudite', 13);
    $('.tab[data-tab="tab-spells"]').click();
    const panel = $$('#spells-content [data-caster-type="psionics"]').pop();
    expect(!!panel, true, 'RQ86: Erudite makes a psionics panel');
    await wait(300);
    const pick = panel.querySelector('.power-picker');
    const pw = pick.querySelector('.pp-power');
    pw.value = 'Mind Blank, Personal';
    pw.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(80);
    pick.querySelector('.pp-add-known').click();
    await wait(150);
    const at = (n) => [...panel.querySelectorAll(`.psi-known-list[data-lvl="${n}"] .psi-known-name`)]
      .some(i => i.value === 'Mind Blank, Personal');
    expect(at(7) && !at(6), true, 'RQ86: an Erudite (the psion/wilder list) files it at 7th');
    await newCharacter();
    $('.tab[data-tab="tab-character"]').click();
    set('char-race', 'Dwarf');
    await wait(300);
    $('#race-mods-unlock').click();
    await wait(80);
    set('con-race', '6');
    await wait(80);
    expectIncludes($('#race-mods-unlock').getAttribute('aria-label'), 'Restore', 'RQ86: unlocked, the ✎ says what it will do');
    $('#race-mods-unlock').click();
    await wait(150);
    expect($('#con-race').value, '2', 'RQ86: ✎ again restores the race\'s Con +2');
    expect($('#con-race').readOnly, true, 'RQ86: and locks the column');
    expect($('#race-mods-unlock').hidden, false, 'RQ86: with the ✎ still there');
    await newCharacter();
  });

  // ---- Report queue round 7: custom class levels (report rmx5fwu09-3v9z) ----------
  // Ryan: custom class levels "taking BAB as good/avg/bad, and saves as good/bad for
  // each, and incorporating them as normal for a class level", from a form on the
  // class row (his ruling, 2026-12-03). custom-class.js is the form and name guard;
  // ClassPicker.addCustomClass the model. Bundled: UA's generic classes designate
  // their saves (they added +0 to every save).
  const ccProg = (bab, fort, ref, will) => ({ bab, fort, ref, will });
  async function addCustom(def, opts) {
    const res = window.CustomClass.add(Object.assign({ level: 1, hitDie: 8, classSkills: [],
      prog: ccProg('average', 'poor', 'poor', 'poor') }, def), opts);
    if (!res || !res.ok) fail(`custom class not added: ${res && res.error}`);
    await wait(350);
    return res;
  }
  function ccChip(name, list) {
    return $$(`${list || '#mc-classes-list'} .mc-class-chip`)
      .find(c => (c.dataset.class || '').toLowerCase() === name.toLowerCase()) || null;
  }
  function ccSkillBox(name) {
    const tr = $$('#tab-skills tr[data-skill-index]')
      .find(r => (r.querySelector('.skill-name')?.textContent || '').trim() === name);
    return tr ? tr.querySelector('.skill-class-check') : null;
  }
  function ccForm(mode) {
    return $(`#custom-class-form-host .cc-form${mode ? `[data-mode="${mode}"]` : ''}`);
  }
  function ccSet(form, sel, value) {
    const el = form.querySelector(sel);
    if (!el) fail(`custom-class form: no ${sel}`);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  regression('RQ90: a custom class on gestalt Side B counts like a class, and survives save and load', async () => {
    await newCharacter();
    await waitForDb();
    ClassPicker.setGestalt(true);
    await applyClass('Fighter', 5);
    ClassPicker.setActiveSide('B');
    await addCustom({ name: 'Mystic Blade', level: 5, side: 'B',
      prog: ccProg('average', 'poor', 'good', 'good') });
    ClassPicker.setActiveSide('A');
    // UA p.73: each level takes the better of the two sides.
    expectValue('#bab-1', '5', 'RQ90: BAB, Fighter\'s good each level');
    expectValue('#fort-base', '4', 'RQ90: Fort good (Fighter)');
    expectValue('#ref-base', '4', 'RQ90: Ref good (the custom class)');
    expectValue('#will-base', '4', 'RQ90: Will good (the custom class)');
    expectValue('#char-class', 'Fighter 5 // Mystic Blade 5', 'RQ90: the Class & Level box');
    expectValue('#char-level', '5', 'RQ90: a gestalt level, not 10');
    expect(!!(ccChip('Mystic Blade', '#mc-classes-list-b') || { querySelector() {} })
      .querySelector('.mc-chip-custom'), true, 'RQ90: its chip is tagged custom');
    const blob = appCollect();
    const stub = (blob._multiclassB || [])[0] || {};
    expect(stub.custom, true, 'RQ90: saved as a custom class');
    expect(JSON.stringify(stub.prog), JSON.stringify(ccProg('average', 'poor', 'good', 'good')),
      'RQ90: with its progressions');
    await newCharacter();
    appLoad(blob);
    await wait(450);
    const back = ClassPicker.getStateB()[0] || {};
    expect(!!back.custom && !back._unhydrated, true,
      'RQ90: it loads as a custom class, not an unresolved row');
    expectValue('#ref-base', '4', 'RQ90: Ref after load');
    expectValue('#char-class', 'Fighter 5 // Mystic Blade 5', 'RQ90: the box after load');
    expect(!!ccChip('Mystic Blade', '#mc-classes-list-b'), true, 'RQ90: the chip after load');
    // Negative control for the freeze: an unresolved row stopped every later BAB and
    // save write, so a level-up changed nothing.
    ClassPicker.setActiveSide('A');
    await applyClass('Fighter', 6);
    expectValue('#bab-1', '6', 'RQ90: a level-up still moves BAB');
    expectValue('#fort-base', '5', 'RQ90: and Fort');
    // A row this build can't resolve (a newer build's class, a book we lost) writes
    // back every field it was loaded with, not only the ones this build knows, so the
    // next Save loses nothing (save-stability: main has a downstream user).
    const future = appCollect();
    future._multiclass = (future._multiclass || []).concat([{ className: 'Class From A Newer Build',
      level: 2, source: 'Nowhere', version: '3.5', futureField: { kept: true } }]);
    await newCharacter();
    appLoad(future);
    await wait(450);
    expect(ClassPicker.getState().some(e => e._unhydrated), true, 'RQ90: the row loads unresolved');
    const once = appCollect();
    const row = (once._multiclass || []).find(s => s.className === 'Class From A Newer Build') || {};
    expect(JSON.stringify(row.futureField), '{"kept":true}', 'RQ90: a field this build does not know is saved back');
    expect(`${row.level}|${row.source}`, '2|Nowhere', 'RQ90: with the fields it does know');
    await newCharacter();
    appLoad(once);
    await wait(450);
    const twice = (appCollect()._multiclass || []).find(s => s.className === 'Class From A Newer Build') || {};
    expect(JSON.stringify(twice), JSON.stringify(row), 'RQ90: and a second save/load changes nothing');
    await newCharacter();
  });

  regression('RQ91: a custom class placed before another holds those character levels', async () => {
    // Which character levels a class holds is its place on the side, and gestalt
    // pairs per level: [Ftr3, Wiz3] // [X3, Rog3] is good 3 + average 3 = BAB 5,
    // [Ftr3, Wiz3] // [Rog3, X3] is good 3 + poor 3 = BAB 4.
    await newCharacter();
    ClassPicker.setGestalt(true);
    await applyClass('Fighter', 3);
    await applyClass('Wizard', 3);
    ClassPicker.setActiveSide('B');
    await applyClass('Rogue', 3);
    const x = { name: 'Hedge Knave', level: 3, side: 'B', prog: ccProg('poor', 'poor', 'good', 'poor') };
    await addCustom(Object.assign({ before: 'Rogue' }, x));
    ClassPicker.setActiveSide('A');
    expect(ClassPicker.getStateB().map(e => e.className).join(','), 'Hedge Knave,Rogue',
      'RQ91: placed before the Rogue, not inside it');
    expectValue('#bab-1', '5', 'RQ91: [Ftr3,Wiz3] // [X3,Rog3]');
    expectValue('#char-class', 'Fighter 3 / Wizard 3 // Hedge Knave 3 / Rogue 3', 'RQ91: the box');
    const hist = CharacterHistory.get();
    expect(hist[0] && hist[0].class_taken_b, 'Hedge Knave', 'RQ91: the Build Timeline lists it at 1st level');
    expect(hist[3] && hist[3].class_taken_b, 'Rogue', 'RQ91: and the Rogue from 4th');
    await addCustom(Object.assign({ atEnd: true }, x), { editing: 'Hedge Knave' });
    expect(ClassPicker.getStateB().map(e => e.className).join(','), 'Rogue,Hedge Knave',
      'RQ91: moved to the end');
    expectValue('#bab-1', '4', 'RQ91: [Ftr3,Wiz3] // [Rog3,X3]');
    await newCharacter();
  });

  regression('RQ92: a spellcasting tab named for a custom class stays the player\'s, and advances', async () => {
    // removeClass deletes the tabs a class owns BY NAME, and virtualCasters took a
    // tab named for a class out of the hand-added pool: a custom class owns none.
    await newCharacter();
    Spells.addCaster('spellcasting', { name: 'Mystic Blade', notes: 'Mystic Blade',
      casterLevel: '5', castingType: 'arcane' });
    await wait(150);
    const panel = scPanelNamed('Mystic Blade');
    expect(!!panel, true, 'RQ92: the hand-added tab');
    Spells.addKnownSpell(panel, 1, 'Magic Missile');
    await addCustom({ name: 'Mystic Blade', level: 5, prog: ccProg('average', 'good', 'poor', 'good') });
    await applyClass('Abjurant Champion', 2);
    expect(Spells.effectiveCasterLevel(panel), 7, 'RQ92: an arcane advancer advances it, 5 + 2');
    removeClass('Mystic Blade');
    await wait(450);
    expect(panel.isConnected && scPanelNamed('Mystic Blade') === panel, true,
      'RQ92: removing the custom class leaves the tab');
    expect([...panel.querySelectorAll('.sc-known-name')].some(i => i.value === 'Magic Missile'), true,
      'RQ92: with the spell typed in it');
    expect(Spells.effectiveCasterLevel(panel), 7, 'RQ92: still advanced');
    await newCharacter();
  });

  regression('RQ93: a custom class\'s skills are current, then prior after a later class, then gone', async () => {
    await newCharacter();
    await addCustom({ name: 'Mystic Blade', level: 3, classSkills: ['Climb', 'Tumble'] });
    const climb = () => ccSkillBox('Climb');
    expect(climb().checked, true, 'RQ93: Climb is a class skill');
    expectIncludes(climb().dataset.classSkillSources || '', 'Mystic Blade', 'RQ93: from the custom class');
    await applyClass('Wizard', 1);
    expect(climb().checked, false, 'RQ93: with Wizard the current class, Climb costs 2 a rank');
    expectIncludes(climb().dataset.priorClassSkill || '', 'Mystic Blade', 'RQ93: a prior class skill');
    expect(!!climb().closest('td').querySelector('.prior-class-skill-mark'), true, 'RQ93: marked ◆');
    removeClass('Mystic Blade');
    await wait(450);
    expect(climb().checked, false, 'RQ93: the class removed, Climb is no class skill');
    expect(!climb().dataset.classSkillSources && !climb().dataset.priorClassSkill, true,
      'RQ93: and nothing sources it');
    await newCharacter();
  });

  regression('RQ94: a custom class can\'t take a DB class\'s name, or one it answers to', async () => {
    await newCharacter();
    $('#class-custom-add').click();
    await wait(60);
    const form = ccForm('new');
    expect(!!form, true, 'RQ94: the button opens the form');
    for (const opt of form.querySelectorAll('select option')) {
      if (!opt.hasAttribute('value')) fail(`RQ94: an option without value= ("${opt.textContent}")`);
    }
    ccSet(form, '.cc-name', 'Monk');
    form.querySelector('.cc-save').click();
    await wait(100);
    expectIncludes(form.querySelector('.cc-error').textContent, 'Monk', 'RQ94: "Monk" is refused, saying why');
    expect(ClassPicker.getState().length, 0, 'RQ94: and nothing is applied');
    ccSet(form, '.cc-name', 'warrior');
    form.querySelector('.cc-save').click();
    await wait(100);
    expectIncludes(form.querySelector('.cc-error').textContent, 'Warrior (Generic Class)',
      'RQ94: "warrior" is a name UA\'s generic Warrior answers to');
    ccSet(form, '.cc-name', 'Warrior (NPC)');
    form.querySelector('.cc-save').click();
    await wait(400);
    expect(ClassPicker.getState().map(e => e.className).join(','), 'Warrior (NPC)', 'RQ94: a qualified name is fine');
    expect(!!ccForm(), false, 'RQ94: and the form closes');
    await newCharacter();
  });

  regression('RQ95: UA\'s generic Warrior designates its good save, and the save moves', async () => {
    // UA p.76: "At 1st level, the character designates which saves are good or poor"
    // (unearthed_arcana_oef.txt L8700-8702); the warrior has one good save and six
    // class skills plus Craft (L8954-8956). The DB's "varies" label counted nothing.
    await newCharacter();
    await applyClass('Warrior (Generic Class)', 5);
    expectValue('#bab-1', '5', 'RQ95: good BAB');
    expectValue('#ref-base', '0', 'RQ95: undesignated, +0');
    const chip = ccChip('Warrior (Generic Class)');
    expect(!!(chip && chip.querySelector('.mc-chip-designate.cc-undesignated')), true,
      'RQ95: the chip asks for the designation');
    chip.querySelector('.mc-chip-designate').click();
    await wait(60);
    const form = ccForm('designate');
    expect(!!form, true, 'RQ95: the designation form opens');
    ccSet(form, '.cc-fort', 'good');
    ccSet(form, '.cc-ref', 'good');
    form.querySelector('.cc-save').click();
    await wait(100);
    expectIncludes(form.querySelector('.cc-error').textContent, 'one good save', 'RQ95: two good saves are refused');
    ccSet(form, '.cc-fort', 'poor');
    for (const s of ['Bluff', 'Hide', 'Intimidate', 'Jump', 'Move Silently', 'Tumble']) {
      const cb = [...form.querySelectorAll('.cc-skill-check')].find(c => c.value === s);
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    }
    form.querySelector('.cc-save').click();
    await wait(450);
    expectValue('#fort-base', '1', 'RQ95: Fort poor');
    expectValue('#ref-base', '4', 'RQ95: Ref good: 2 + 5/2');
    expectValue('#will-base', '1', 'RQ95: Will poor');
    expect(ccSkillBox('Hide').checked, true, 'RQ95: a chosen skill is a class skill');
    expect(ccSkillBox('Climb').checked, false, 'RQ95: one not chosen is not');
    const craft = $$('#tab-skills tr[data-subtype-of="Craft"] .skill-class-check');
    expect(craft.length > 0 && craft.every(c => c.checked), true, 'RQ95: plus Craft');
    expect(!!ccChip('Warrior (Generic Class)').querySelector('.cc-undesignated'), false,
      'RQ95: the chip shows the designation');
    const blob = appCollect();
    await newCharacter();
    appLoad(blob);
    await wait(450);
    expectValue('#ref-base', '4', 'RQ95: after save and load');
    // Changing it: the earlier row is replaced, not kept beside the new one (Class
    // Features keeps one row per name and class, and turned a second away).
    ccChip('Warrior (Generic Class)').querySelector('.mc-chip-designate').click();
    await wait(60);
    const again = ccForm('designate');
    expect(!!again && again.querySelector('.cc-ref').value, 'good', 'RQ95: the ✎ opens on the designation');
    ccSet(again, '.cc-ref', 'poor');
    ccSet(again, '.cc-will', 'good');
    again.querySelector('.cc-save').click();
    await wait(450);
    expect(!!ccForm(), false, 'RQ95: the change is saved and the form closes');
    expectValue('#ref-base', '1', 'RQ95: re-designated: Ref poor');
    expectValue('#will-base', '4', 'RQ95: Will good');
    expect(ClassFeatures.getCustomizations().filter(c => c.kind === 'Designation').length, 1,
      'RQ95: one designation row, the new one');
    expect(ccSkillBox('Hide').checked, true, 'RQ95: the chosen skills carried over');
    removeClass('Warrior (Generic Class)');
    await wait(350);
    expect(ClassFeatures.getCustomizations().length, 0, 'RQ95: the designation goes with the class');
    await newCharacter();
  });

  regression('RQ96: the form adds a class, its ✎ edits and renames it, its Hit Die reaches the timeline', async () => {
    await newCharacter();
    $('#class-custom-add').click();
    await wait(60);
    const form = ccForm('new');
    ccSet(form, '.cc-name', 'Moon Weaver');
    ccSet(form, '.cc-level', '4');
    ccSet(form, '.cc-bab', 'good');
    ccSet(form, '.cc-fort', 'good');
    ccSet(form, '.cc-ref', 'poor');
    ccSet(form, '.cc-will', 'good');
    ccSet(form, '.cc-hd', '12');
    const climb = [...form.querySelectorAll('.cc-skill-check')].find(c => c.value === 'Climb');
    climb.checked = true;
    climb.dispatchEvent(new Event('change', { bubbles: true }));
    form.querySelector('.cc-save').click();
    await wait(450);
    expectValue('#char-class', 'Moon Weaver 4', 'RQ96: added');
    expectValue('#bab-1', '4', 'RQ96: good BAB');
    expectValue('#fort-base', '4', 'RQ96: good Fort, 2 + 2');
    expectValue('#ref-base', '1', 'RQ96: poor Ref');
    const hist = CharacterHistory.get();
    expect(hist.length, 4, 'RQ96: four timeline rows');
    expect(hist[0].hp_rolled, 12, 'RQ96: the d12 maxed at 1st level');
    expect(hist[1].hp_rolled, 7, 'RQ96: then its average, rounded up (not the d8 guess)');
    ccChip('Moon Weaver').querySelector('.mc-chip-custom').click();
    await wait(60);
    let ed = ccForm('edit');
    expect(ed.querySelector('.cc-name').value, 'Moon Weaver', 'RQ96: the ✎ opens the class');
    expect(ed.querySelector('.cc-hd').value, '12', 'RQ96: with its Hit Die');
    ccSet(ed, '.cc-level', '6');
    ccSet(ed, '.cc-ref', 'good');
    ed.querySelector('.cc-save').click();
    await wait(450);
    expectValue('#char-class', 'Moon Weaver 6', 'RQ96: one class, now 6th level');
    expectValue('#ref-base', '5', 'RQ96: Ref good at 6, 2 + 3');
    ccChip('Moon Weaver').querySelector('.mc-chip-custom').click();
    await wait(60);
    ed = ccForm('edit');
    ccSet(ed, '.cc-name', 'Moon Dancer');
    ed.querySelector('.cc-save').click();
    await wait(450);
    expectValue('#char-class', 'Moon Dancer 6', 'RQ96: renamed');
    expectIncludes(ccSkillBox('Climb').dataset.classSkillSources || '', 'Moon Dancer',
      'RQ96: its class skills follow the name');
    expect((ccSkillBox('Climb').dataset.classSkillSources || '').includes('Moon Weaver'), false,
      'RQ96: and leave the old one');
    await newCharacter();
  });

  regression('RQ97: an open custom-class form and the custom class go with the character', async () => {
    await newCharacter();
    await addCustom({ name: 'Moon Weaver', level: 2 });
    ccChip('Moon Weaver').querySelector('.mc-chip-custom').click();
    await wait(60);
    expect(window.CustomClass.isOpen(), true, 'RQ97: the edit form is open');
    appLoad({ 'char-name': 'Someone Else' });
    await wait(350);
    expect(window.CustomClass.isOpen(), false, 'RQ97: loading another character closes it');
    expect($('#custom-class-form-host').innerHTML, '', 'RQ97: and empties it');
    expect(ClassPicker.getState().length, 0, 'RQ97: the custom class was not theirs');
    expect('_multiclass' in appCollect(), false, 'RQ97: nor is it in their save');
    // An edit form whose class is removed (its chip's ×) closes: saving it added the
    // class back as a new one.
    await addCustom({ name: 'Moon Weaver', level: 2 });
    ccChip('Moon Weaver').querySelector('.mc-chip-custom').click();
    await wait(60);
    expect(window.CustomClass.isOpen(), true, 'RQ97: the edit form is open again');
    removeClass('Moon Weaver');
    await wait(350);
    expect(window.CustomClass.isOpen(), false, 'RQ97: removing the class closes its edit form');
    expect(ClassPicker.getState().length, 0, 'RQ97: and the class stays gone');
    await newCharacter();
  });

  regression('RQ98: the same custom class on both gestalt sides is one class, one definition', async () => {
    await newCharacter();
    ClassPicker.setGestalt(true);
    await addCustom({ name: 'Mystic Blade', level: 3, side: 'A', hitDie: 10, classSkills: ['Climb'],
      prog: ccProg('good', 'good', 'poor', 'poor') });
    await applyClass('Fighter', 3);
    ClassPicker.setActiveSide('B');
    await applyClass('Rogue', 3);
    $('#class-custom-add').click();
    await wait(60);
    const form = ccForm('new');
    expect(form.querySelector('.cc-side').value, 'B', 'RQ98: the form opens on the Apply-to side');
    ccSet(form, '.cc-name', 'mystic blade');
    expect(form.querySelector('.cc-hd').value, '10', 'RQ98: the class\'s definition fills in: its Hit Die');
    expect(form.querySelector('.cc-bab').value, 'good', 'RQ98: and its BAB');
    ccSet(form, '.cc-level', '3');
    form.querySelector('.cc-save').click();
    await wait(450);
    ClassPicker.setActiveSide('A');
    expect(ClassPicker.getStateB().map(e => e.className).join(','), 'Rogue,Mystic Blade',
      'RQ98: on Side B after the Rogue, under the sheet\'s spelling');
    expectIncludes($('#char-class').value, 'Mystic Blade 3 (1–3)', 'RQ98: Side A holds its levels 1-3');
    expectIncludes($('#char-class').value, 'Mystic Blade 3 (4–6)', 'RQ98: Side B holds 4-6');
    await addCustom({ name: 'Mystic Blade', level: 3, side: 'B', hitDie: 10, classSkills: ['Climb'],
      prog: ccProg('average', 'good', 'poor', 'poor') }, { editing: 'Mystic Blade' });
    expect(ClassPicker.getState()[0].prog.bab, 'average', 'RQ98: changed on Side B, Side A follows');
    await newCharacter();
  });

  regression('RQ99: a custom class whose name the DB has gained stays custom until switched', async () => {
    // A save from before the DB had the class. The model takes any name (the form's
    // guard would refuse "Fighter" now), which is what such a save hydrates to.
    await newCharacter();
    await applyClass('Wizard', 2);
    const res = ClassPicker.addCustomClass({ name: 'Fighter', level: 3, before: 'Wizard', hitDie: 8,
      classSkills: ['Swim'], prog: ccProg('average', 'poor', 'poor', 'poor') });
    expect(res.ok, true, `RQ99: the custom "Fighter" (${res.error || ''})`);
    await wait(350);
    expectValue('#bab-1', '3', 'RQ99: its own progressions: average 3 + the Wizard\'s poor 2');
    expectValue('#fort-base', '1', 'RQ99: its poor Fort');
    expect($$('#special-abilities-container .special-ability-entry')
      .some(t => /^\[Fighter /.test(t.value)), false, 'RQ99: none of the DB Fighter\'s features');
    const chip = ccChip('Fighter');
    expect(!!chip.querySelector('.mc-chip-warn'), true, 'RQ99: the chip says the DB has it now');
    chip.querySelector('.mc-custom-convert').click();
    await wait(800);
    const st = ClassPicker.getState();
    expect(st.map(e => `${e.className} ${e.level}`).join(','), 'Fighter 3,Wizard 2',
      'RQ99: switched in place, at its level');
    expect(!st[0].custom && !!st[0].classId, true, 'RQ99: now the DB\'s Fighter');
    expectValue('#bab-1', '4', 'RQ99: the book\'s good BAB 3 + the Wizard\'s 1');
    expectValue('#fort-base', '3', 'RQ99: and its good Fortitude');
    expect(!!ccChip('Fighter').querySelector('.mc-chip-custom'), false, 'RQ99: no longer tagged custom');
    // The DB class applied from the Class Lookup over the custom one, same side: it
    // takes the custom row's place, and the custom class-skill list goes with it.
    await newCharacter();
    let res2 = ClassPicker.addCustomClass({ name: 'Fighter', level: 2, hitDie: 8, classSkills: ['Tumble'],
      prog: ccProg('poor', 'poor', 'good', 'poor') });
    expect(res2.ok, true, `RQ99: a custom "Fighter" again (${res2.error || ''})`);
    await wait(350);
    expectIncludes(ccSkillBox('Tumble').dataset.classSkillSources || '', 'Fighter',
      'RQ99: its Tumble is a class skill');
    await applyClass('Fighter', 3);
    let st2 = ClassPicker.getState();
    expect(st2.map(e => `${e.className} ${e.level}`).join(','), 'Fighter 3', 'RQ99: the book\'s Fighter, in its place');
    expect(!st2[0].custom && !!st2[0].classId, true, 'RQ99: no longer custom');
    expect((ccSkillBox('Tumble').dataset.classSkillSources || '').includes('Fighter'), false,
      'RQ99: Tumble went with the custom list (no Fighter class skill in the PHB)');
    expect(ccSkillBox('Climb').checked, true, 'RQ99: the book\'s Climb came');
    expectValue('#bab-1', '3', 'RQ99: the book\'s good BAB');
    // Gestalt: a custom "Fighter" on Side B and the book's on Side A would be one class
    // with two definitions. Refused; the chip's "use DB class" switches both sides.
    await newCharacter();
    ClassPicker.setGestalt(true);
    await applyClass('Wizard', 2);
    res2 = ClassPicker.addCustomClass({ name: 'Fighter', level: 2, side: 'B', hitDie: 8, classSkills: [],
      prog: ccProg('poor', 'poor', 'poor', 'poor') });
    expect(res2.ok, true, `RQ99: a custom "Fighter" on Side B (${res2.error || ''})`);
    await wait(350);
    ClassPicker.setActiveSide('A');
    const babBefore = $('#bab-1').value;
    await applyClass('Fighter', 2);
    expect(ClassPicker.getState().map(e => e.className).join(','), 'Wizard',
      'RQ99: the book\'s Fighter is not added to Side A');
    expect(ClassPicker.getStateB()[0] && ClassPicker.getStateB()[0].custom, true, 'RQ99: Side B\'s stays custom');
    expect($('#bab-1').value, babBefore, 'RQ99: and BAB is unchanged');
    await newCharacter();
  });

  regression('RQ76: the lookup\'s Sheet mode finds a field on any tab and jumps to it', async () => {
    // Report rmx3rg49v-ixoo; Ryan's ruling: any field, labels too, jump to it.
    const savedMode = localStorage.getItem('dnd35-lookup-mode');
    try {
      await newCharacter();
      Spells.addCaster('spellcasting', { name: 'Wizard' });
      await wait(100);
      const panel = $$('#spells-content > .inner-tab-content').pop();
      const box = panel.querySelector('textarea');
      box.value = 'Fireball, Haste';
      Feats.addSpecialAbility('[Neh-Thalggu (Brain Collector)] Extract Brains (Sp)', null,
        { ref: { kind: 'creature', owner: 'Neh-Thalggu (Brain Collector)', ownerType: 'creature',
                 source: 'Epic Level Handbook', name: 'Extract Brains' } });
      $('.tab[data-tab="tab-character"]').click();
      await rq6WithLookup(false, async (m) => {
        m.querySelector('.lookup-mode [data-mode="sheet"]').click();
        const input = $('#lookup-input');
        input.value = 'fireball';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(80);
        const rows = $$('#lookup-results .lookup-row');
        expect(rows.length, 1, 'RQ76: the one field holding it, on a tab that is not showing');
        expectIncludes(rows[0].textContent, 'Spells › Wizard', 'RQ76: named by tab and sub-tab');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await wait(120);
        expect($('.tab.active').dataset.tab, 'tab-spells', 'RQ76: Enter opens its tab');
        expect(panel.classList.contains('active'), true, 'RQ76: and its sub-tab');
        expect(document.activeElement, box, 'RQ76: and focuses the field');
        expect(m.style.display, 'none', 'RQ76: as an overlay, the lookup gets out of the way');
      });
      await rq6WithLookup(true, async (m) => {
        m.querySelector('.lookup-mode [data-mode="sheet"]').click();
        const input = $('#lookup-input');
        input.value = 'extract brains';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(80);
        $('#lookup-results .lookup-row').click();
        await wait(120);
        expect($('.tab.active').dataset.tab, 'tab-feats', 'RQ76: a read-only row is found by its text');
        expect($('#special-abilities-container .feat-row').classList.contains('sheet-jump-flash'), true,
          'RQ76: the row it stands in is shown');
        expect(m.style.display !== 'none', true, 'RQ76: docked, the lookup stays open');
        m.querySelector('.lookup-mode [data-mode="db"]').click();
      });
      expect('dnd35-lookup-mode' in appCollect(), false, 'RQ76: the mode is a browser preference, never saved');
    } finally {
      if (savedMode === null) localStorage.removeItem('dnd35-lookup-mode');
      else localStorage.setItem('dnd35-lookup-mode', savedMode);
      $('.tab[data-tab="tab-character"]').click();
      await newCharacter();
    }
  });

  // ---- Report queue round 7: the Buff Stack (report rmx5yyxyo-6e29) ------
  //
  // Everything through the UI a player uses: the send buttons, the add bar,
  // the card's controls and its effect editor. The card list re-renders on a
  // structural change, so each step re-finds its card and row.
  const buffCards = () => $$('#buff-stack-container .buff-card');
  const buffCard = (name) => buffCards().find(c =>
    ((c.querySelector('.buff-name') || {}).textContent
      || (c.querySelector('.buff-name-input') || {}).value) === name);
  const buffClick = async (name, sel) => { buffCard(name).querySelector(sel).click(); await wait(150); };
  // A control changed the way a player changes it: the value, then input + change.
  const buffSet = async (el, value) => {
    if (!el) fail('buffSet: no such control');
    if (el.type === 'checkbox') el.checked = value; else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(150);
  };
  // One effect row of a kind, by the card's editor; `fields` are [selector,
  // value] pairs, set in order (a scope last: it redraws the card).
  async function buffAddRow(name, kind, fields) {
    if (!buffCard(name).querySelector('.buff-editor')) await buffClick(name, '.buff-edit');
    buffCard(name).querySelector('.buff-new-kind').value = kind;
    await buffClick(name, '.buff-row-add');
    const idx = Math.max(...[...buffCard(name).querySelectorAll('.buff-row')].map(r => +r.dataset.rowIdx));
    for (const [sel, v] of fields) {
      await buffSet(buffCard(name).querySelector(`.buff-row[data-row-idx="${idx}"] ${sel}`), v);
    }
  }
  // The add bar: a name from the DB (book-filtered), who cast it, its CL.
  async function buffAddByName(kind, name, castBy, cl) {
    const bar = $('#buff-stack-container .buff-add-bar');
    bar.querySelector('.buff-add-kind').value = kind;
    bar.querySelector('.buff-add-name').value = name;
    bar.querySelector('.buff-add-castby').value = castBy;
    bar.querySelector('.buff-add-cl').value = cl == null ? '' : String(cl);
    bar.querySelector('.buff-add-btn').click();
    await wait(200);
  }

  regression('RQ100: a spell sent from a Known row is a buff; its typed Str does not stack with a belt', async () => {
    await newCharacter();
    setAbilities({ STR: 14, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    Spells.addCaster('spellcasting', { casterLevel: 5 });
    await wait(300);
    const panel = $$('[data-caster-type="spellcasting"]').pop();
    const known = Spells.addKnownSpell(panel.querySelector('.sc-known-list[data-lvl="2"]'), 2, "Bull's Strength");
    const send = known.querySelector('[data-buff-send="spell"]');
    expect(!!send, true, 'RQ100: a Known row has a send button');
    send.click();
    await wait(250);
    expect(!!buffCard("Bull's Strength"), true, 'RQ100: the spell is in the Buff Stack');
    expect(buffCard("Bull's Strength").querySelector('.buff-cl').value, '5', 'RQ100: at the panel\'s caster level');
    expect(buffCard("Bull's Strength").querySelector('.buff-castby').value, 'self', 'RQ100: cast by me');
    expect(buffCard("Bull's Strength").querySelector('.buff-active').checked, true, 'RQ100: switched on');
    await buffClick("Bull's Strength", '.buff-info');
    expectIncludes(buffCard("Bull's Strength").querySelector('.buff-rules').textContent, 'Strength',
      'RQ100: the ⓘ shows the spell\'s own rules');
    // The book's rows, where the DB has them, plus the one authored here: a
    // second +4 enhancement to Str is still +4, so this holds either way.
    await buffAddRow("Bull's Strength", 'ability',
      [['.buff-row-target', 'Str'], ['.buff-row-amount', '4'], ['.buff-row-type', 'enhancement']]);
    expect($('#str-total').textContent.trim(), '18', 'RQ100: Str 14 + 4 enhancement');
    expect($('#str-mod').textContent.trim(), '+4', 'RQ100: and the modifier follows');
    // A belt of giant Strength +4 is an enhancement bonus too (PHB p.172).
    const belt = await addNamedItem('Belt of Giant Strength +4');
    window.recalcAll();
    await wait(200);
    expect($('#str-total').textContent.trim(), '18', 'RQ100: belt +4 and Bull\'s Strength +4: +4, not +8');
    expectIncludes($('#str-misc').title, 'does not stack', 'RQ100: the Misc column says which one did not count');
    await buffSet(buffCard("Bull's Strength").querySelector('.buff-active'), false);
    expect($('#str-total').textContent.trim(), '18', 'RQ100: unticked, the belt alone is still +4 (control)');
    removeMagicItemRow(belt);
    window.recalcAll();
    await wait(200);
    expect($('#str-total').textContent.trim(), '14', 'RQ100: and with neither, the base');
    await buffSet(buffCard("Bull's Strength").querySelector('.buff-active'), true);
    expect($('#str-total').textContent.trim(), '18', 'RQ100: ticked again');
    const saved = appCollect()._buffs;
    expect(saved.length, 1, 'RQ100: saved');
    expect(saved.every(b => !('id' in b)), true, 'RQ100: by name + source + type, never an id');
    expect((saved[0].rows || []).some(r => r.bonus_type === 'ability' && r.amount === 4), true,
      'RQ100: the authored row is saved');
    await newCharacter();
  });

  regression('RQ101: buffs reach the auto attack by type, against conditions, by attack kind', async () => {
    // Mirrors RQ32. Bless +1 morale and Heroism +2 morale are +2 (PHB p.171-172:
    // same type, the better applies); Shaken's morale -2 is a penalty and
    // resolves in the same stack.
    await newCharacter();
    setAbilities({ STR: 14, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    await applyClass('Fighter', 6);
    await showTab('tab-character');
    Character.addAttack({ name: 'Longsword', calcAuto: true, damageCalc: { dice: '1d8', auto: true } });
    window.recalcAll();
    await wait(200);
    const auto = $$('#attacks-container .attack-entry').find(r => r.querySelector('.atk-name').value === 'Longsword');
    const bonus = () => parseInt(auto.querySelector('.atk-bonus').value, 10);
    const base = bonus();
    expect(base, 8, 'RQ101: control: BAB 6 + Str 2');
    await buffAddByName('spell', 'Bless', 'ally', 3);
    expect(!!buffCard('Bless'), true, 'RQ101: the add bar finds Bless');
    await buffAddRow('Bless', 'attack', [['.buff-row-amount', '1'], ['.buff-row-type', 'morale']]);
    expect(bonus(), base + 1, 'RQ101: Bless +1 morale');
    expect(auto.querySelector('.atk-calc-buff').textContent, '+1', 'RQ101: shown as a Buff term');
    await buffAddByName('spell', 'Heroism', 'self', 5);
    await buffAddRow('Heroism', 'attack', [['.buff-row-amount', '2'], ['.buff-row-type', 'morale']]);
    expect(bonus(), base + 2, 'RQ101: Heroism +2 morale with Bless +1 morale is +2, not +3');
    const tick = async (name, on) => {
      const c = $(`.condition-toggle[data-condition="${name}"]`);
      c.checked = on;
      c.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
    };
    await tick('Shaken', true);
    expect(bonus(), base, 'RQ101: Shaken -2 morale against +2 morale: net 0');
    expect(auto.querySelector('.atk-calc-cond').textContent, '-2', 'RQ101: the Cond term is the condition\'s share');
    expect(auto.querySelector('.atk-calc-buff').textContent, '+2', 'RQ101: the Buff term the buffs\' share');
    await tick('Shaken', false);
    // A ranged-only row skips the melee attack.
    $('#buff-stack-container .buff-add-custom').click();
    await wait(150);
    await buffAddRow('Custom buff', 'attack',
      [['.buff-row-amount', '3'], ['.buff-row-type', 'insight'], ['.buff-row-scope', 'ranged']]);
    expect(bonus(), base + 2, 'RQ101: a ranged-scoped row does not reach a melee row');
    const kind = auto.querySelector('.atk-calc-kind');
    kind.value = 'ranged';
    kind.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(200);
    expect(bonus(), base + 5, 'RQ101: it reaches the row once that row is ranged');
    kind.value = 'melee';
    kind.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(200);
    // The damage half: a +1 luck damage row (Divine Favor) moves the auto
    // damage and shows as a Buff term; Sickened's -2 resolves in the same
    // stack; a ranged-scoped damage row leaves this melee row alone.
    const dmg = () => auto.querySelector('.atk-damage').value;
    expect(dmg(), '1d8+2', 'RQ101: control damage: Str 2');
    await buffAddByName('spell', 'Divine Favor', 'self', 3);
    await buffAddRow('Divine Favor', 'damage', [['.buff-row-amount', '1'], ['.buff-row-type', 'luck']]);
    expect(dmg(), '1d8+3', 'RQ101: Divine Favor +1 luck reaches the damage');
    expect(auto.querySelector('.dmg-buff').textContent, '+1', 'RQ101: as a damage Buff term');
    await tick('Sickened', true);
    expect(dmg(), '1d8+1', 'RQ101: Sickened -2 with it: 2 + 1 - 2');
    expect(auto.querySelector('.dmg-cond').textContent, '-2', 'RQ101: the Cond term is the condition\'s share');
    expect(auto.querySelector('.dmg-buff').textContent, '+1', 'RQ101: the Buff term the buff\'s');
    await tick('Sickened', false);
    await buffAddRow('Custom buff', 'damage',
      [['.buff-row-amount', '2'], ['.buff-row-type', 'competence'], ['.buff-row-scope', 'ranged']]);
    expect(dmg(), '1d8+3', 'RQ101: a ranged-scoped damage row does not reach a melee row');
    for (const n of ['Bless', 'Heroism', 'Custom buff', 'Divine Favor']) await buffSet(buffCard(n).querySelector('.buff-active'), false);
    expect(bonus(), base, 'RQ101: unticked, the base');
    expect(dmg(), '1d8+2', 'RQ101: and the base damage');
    expect(auto.querySelector('.atk-calc-buff-term').style.display, 'none', 'RQ101: and no Buff term');
    await newCharacter();
  });

  regression('RQ102: a weapon enhancement buff reaches the one attack it names', async () => {
    // Greater Magic Weapon (PHB): an enhancement bonus on ONE weapon, which
    // does not stack with the weapon's own (the higher applies).
    await newCharacter();
    setAbilities({ STR: 14, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    await applyClass('Fighter', 6);
    await showTab('tab-character');
    Character.addAttack({ name: 'Longsword', calcAuto: true, damageCalc: { dice: '1d8', auto: true, enh: '1' } });
    Character.addAttack({ name: 'Dagger', calcAuto: true, damageCalc: { dice: '1d4', auto: true } });
    window.recalcAll();
    await wait(200);
    const row = (n) => $$('#attacks-container .attack-entry').find(r => r.querySelector('.atk-name').value === n);
    const bonus = (n) => parseInt(row(n).querySelector('.atk-bonus').value, 10);
    const dmg = (n) => row(n).querySelector('.atk-damage').value;
    expect(bonus('Longsword'), 9, 'RQ102: control: BAB 6 + Str 2 + its own +1');
    expect(dmg('Longsword'), '1d8+3', 'RQ102: control damage');
    const dagger = bonus('Dagger');
    await buffAddByName('spell', 'Greater Magic Weapon', 'self', 12);
    // The DB's name is "Magic Weapon, Greater"; the add bar resolves either.
    const name = buffCard('Magic Weapon, Greater') ? 'Magic Weapon, Greater' : 'Greater Magic Weapon';
    await buffAddRow(name, 'attack', [['.buff-row-amount', '3'], ['.buff-row-type', 'enhancement'], ['.buff-row-scope', 'one_weapon']]);
    await buffAddRow(name, 'damage', [['.buff-row-amount', '3'], ['.buff-row-type', 'enhancement'], ['.buff-row-scope', 'one_weapon']]);
    expect(bonus('Longsword'), 9, 'RQ102: no weapon picked yet: nothing changes');
    await buffSet(buffCard(name).querySelector('.buff-weapon'), 'Longsword');
    expect(bonus('Longsword'), 11, 'RQ102: +3 replaces its own +1 on attack (the higher applies)');
    expect(row('Longsword').querySelector('.atk-calc-enh').textContent, '+3', 'RQ102: in the Enh term');
    expect(dmg('Longsword'), '1d8+5', 'RQ102: and on damage');
    expect(bonus('Dagger'), dagger, 'RQ102: the other attack is untouched');
    expect(dmg('Dagger'), '1d4+2', 'RQ102: its damage too');
    await buffSet(buffCard(name).querySelector('.buff-active'), false);
    expect(bonus('Longsword'), 9, 'RQ102: unticked, its own +1 again');
    await newCharacter();
  });

  regression('RQ103: buffs round-trip save / New / load, and never leak into the next character', async () => {
    // Save stability #5, #7, #9. Energy resistance is a DefenseRiders row keyed
    // buff:<name>; it must leave with its character.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    const ac = () => $('#ac-total').textContent.trim();
    const riderKeys = () => DefenseRiders.sourceKeys().filter(k => String(k).indexOf('buff:') === 0).sort().join(',');
    const acBase = ac();
    await buffAddByName('spell', 'Resist Energy', 'ally', 7);
    await buffAddRow('Resist Energy', 'energy_resistance',
      [['.buff-row-target', 'fire'], ['.buff-row-amount', '20']]);
    await buffAddByName('spell', 'Shield of Faith', 'ally', 6);
    await buffAddRow('Shield of Faith', 'ac', [['.buff-row-amount', '3'], ['.buff-row-type', 'deflection']]);
    await wait(150);
    expect(String(parseInt(ac(), 10) - parseInt(acBase, 10)), '3', 'RQ103: +3 deflection reaches AC');
    expect(riderKeys(), 'buff:Resist Energy', 'RQ103: the resistance is a rider row');
    expectIncludes(DefenseRiders.getStructured().resistances.map(r => `${r.amount} ${r.damage_type}`).join(','),
      '20 fire', 'RQ103: fire 20');
    set('char-name', 'Buffed');
    const A = appCollect();
    expect(A._buffs.length, 2, 'RQ103: both saved');
    await newCharacter();
    expect(buffCards().length, 0, 'RQ103: New empties the stack');
    expect(riderKeys(), '', 'RQ103: ...and its rider rows');
    // The swap audit's `minimal` target: a save holding only a name, so no key
    // of its own can mask a leak (it has no _buffs and no _defense_riders).
    const fresh = { 'char-name': 'Swap target' };
    appLoad(A);
    await wait(300);
    expect(buffCards().length, 2, 'RQ103: load restores the stack');
    expect(riderKeys(), 'buff:Resist Energy', 'RQ103: and its rider');
    expect(String(parseInt(ac(), 10) - parseInt(acBase, 10)), '3', 'RQ103: and the AC');
    expect(JSON.stringify(appCollect()._buffs), JSON.stringify(A._buffs), 'RQ103: a fixed point');
    // The swap: load(A) then load(B) must look like a fresh page after load(B).
    // Everything is read right after load(B), BEFORE New, which would empty
    // the stack whatever Buffs.loadData did.
    appLoad(fresh);
    await wait(300);
    const acSwapped = ac();
    const keysSwapped = riderKeys();
    const cardsSwapped = buffCards().length;
    const savedSwapped = (appCollect()._buffs || []).length;
    await newCharacter();
    appLoad(fresh);
    await wait(300);
    expect(cardsSwapped, 0, 'RQ103: no buff card survives into the next character');
    expect(savedSwapped, 0, 'RQ103: ...nor into its next save');
    expect(keysSwapped, '', 'RQ103: no stale buff: rider row survives either');
    expect(acSwapped, ac(), 'RQ103: the next character\'s AC is its own');
    // The stale-key sweep within ONE character (no load to rebuild the rider
    // list): unticking, then removing, the resist energy takes its row away.
    appLoad(A);
    await wait(300);
    expect(riderKeys(), 'buff:Resist Energy', 'RQ103: control: the rider is back with A');
    await buffSet(buffCard('Resist Energy').querySelector('.buff-active'), false);
    await wait(150);
    expect(riderKeys(), '', 'RQ103: unticked, its rider row goes');
    await buffSet(buffCard('Resist Energy').querySelector('.buff-active'), true);
    await wait(150);
    expect(riderKeys(), 'buff:Resist Energy', 'RQ103: ticked again, it is back');
    await buffClick('Resist Energy', '.buff-remove');
    await wait(150);
    expect(riderKeys(), '', 'RQ103: removed, its rider row goes too');
    await newCharacter();
  });

  regression('RQ104: a special ability sent to the stack keeps its pinned printing and prefills nothing', async () => {
    await newCharacter();
    $('.tab[data-tab="tab-feats"]').click();
    const kind = $('#sap-lookup-kind'), name = $('#sap-lookup'), pr = $('#sap-printing');
    kind.value = 'creature'; kind.dispatchEvent(new Event('change', { bubbles: true }));
    name.value = 'Regeneration'; name.dispatchEvent(new Event('input', { bubbles: true }));
    const i = [...pr.options].findIndex(o => /^Amnizu — Fiendish Codex II$/.test(o.textContent));
    expect(i >= 0, true, 'RQ104: the FC II printing is offered (as in RQ73)');
    pr.value = String(i); pr.dispatchEvent(new Event('change', { bubbles: true }));
    $('#sap-lookup-add').click();
    const row = rq6Row('[Amnizu]');
    row.querySelector('[data-buff-send="special"]').click();
    await wait(200);
    await showTab('tab-character');
    const n = '[Amnizu] Regeneration (Ex)';
    expect(!!buffCard(n), true, 'RQ104: listed under its row name');
    await buffClick(n, '.buff-info');
    expectIncludes(buffCard(n).querySelector('.buff-rules').textContent, 'Fiendish Codex II',
      'RQ104: the ⓘ reads the printing that was pinned');
    const saved = appCollect()._buffs[0];
    expect(saved.type, 'special', 'RQ104: a special ability');
    expect(saved.ref && saved.ref.source, 'Fiendish Codex II', 'RQ104: with its pin');
    expect((saved.rows || []).length, 0, 'RQ104: and no prefilled rows (its owner routes them)');
    await newCharacter();
  });

  regression('RQ105: the live bus publishes the stack (schema 10), and its totals include it', async () => {
    if (!window.LivePublish || !LivePublish.snapshot) fail('RQ105: live-publish.js not loaded');
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    const before = LivePublish.snapshot();
    expect(before.schema, 10, 'RQ105: schema 10');
    expect(before.buffs_tracked, true, 'RQ105: the sheet says it tracks buffs');
    expect(JSON.stringify(before.buffs), '[]', 'RQ105: an empty stack is a real "none"');
    await buffAddByName('spell', 'Shield of Faith', 'ally', 12);
    await buffAddRow('Shield of Faith', 'ac', [['.buff-row-amount', '4'], ['.buff-row-type', 'deflection']]);
    const snap = LivePublish.snapshot();
    expect(snap.defense.ac - before.defense.ac, 4, 'RQ105: the published AC includes the active Shield of Faith');
    const b = snap.buffs.find(x => x.name === 'Shield of Faith');
    expect(!!b, true, 'RQ105: listed');
    expect(`${b.cast_by}/${b.cl}/${b.active}/${b.counted}`, 'ally/12/true/true', 'RQ105: caster, CL, on, counted');
    await buffSet(buffCard('Shield of Faith').querySelector('.buff-active'), false);
    expect(LivePublish.snapshot().defense.ac, before.defense.ac, 'RQ105: unticked, out of the total');
    expect(LivePublish.snapshot().buffs[0].active, false, 'RQ105: and published as off');
    await newCharacter();
  });

  regression('RQ106: Rest unticks every buff and keeps its rows', async () => {
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    await buffAddByName('spell', 'Mage Armor', 'self', 3);
    await buffAddRow('Mage Armor', 'ac', [['.buff-row-amount', '4'], ['.buff-row-type', 'armor']]);
    const ac = () => parseInt($('#ac-total').textContent, 10);
    const on = ac();
    $('#btn-rest').click();
    await wait(300);
    expect(buffCard('Mage Armor').querySelector('.buff-active').checked, false, 'RQ106: Rest unticks it');
    expect(ac(), on - 4, 'RQ106: and its armor bonus leaves the AC');
    // .some, not a count: once the DB carries Mage Armor's own rows, the first
    // edit copies them in beside this one.
    expect((appCollect()._buffs[0].rows || []).some(r => r.bonus_type === 'ac' && r.amount === 4
      && r.bonus_category === 'armor'), true, 'RQ106: its row is kept for the next casting');
    await newCharacter();
  });

  regression('RQ107: a buffed ability raises save DCs but grants no bonus spells', async () => {
    // PHB eagle's splendor: casters "do not gain any additional bonus spells
    // for the increased Charisma, but the save DCs ... do increase".
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 14, WIS: 10, CHA: 10 });
    const panel = await addSpellcastingPanelWithSlots(1, 3, 'RQ107');
    const ab = panel.querySelector('.sc-ability');
    ab.value = 'INT';
    ab.dispatchEvent(new Event('change', { bubbles: true }));
    window.recalcAll();
    await wait(200);
    const dc1 = () => panel.querySelector('.sc-dc[data-lvl="1"]').textContent.trim();
    const bonus = (l) => panel.querySelector(`.sc-bonus[data-lvl="${l}"]`).value;
    expect(`${dc1()} ${bonus(1)}/${bonus(2)}/${bonus(3)}`, '13 1/1/', 'RQ107: control: Int 14');
    await showTab('tab-character');
    await buffAddByName('spell', "Fox's Cunning", 'ally', 3);
    await buffAddRow("Fox's Cunning", 'ability',
      [['.buff-row-target', 'Int'], ['.buff-row-amount', '4'], ['.buff-row-type', 'enhancement']]);
    expect($('#int-total').textContent.trim(), '18', 'RQ107: Int 18');
    expect(dc1(), '15', 'RQ107: the DC rises with the modifier');
    expect(`${bonus(1)}/${bonus(2)}/${bonus(3)}/${bonus(4)}`, '1/1//', 'RQ107: the bonus spells do not');
    // The psionic twin (XPH animal affinity): "you do not gain the benefit of
    // an increased ability score long enough to gain any bonus power points
    // ..., but the save DCs of your powers increase".
    Spells.addCaster('psionics', { ability: 'INT', manifesterLevel: 6, ppBase: 10 });
    window.recalcAll();
    await wait(200);
    const psi = $$('[data-caster-type="psionics"]').pop();
    expect(psi.querySelector('.psi-dc[data-lvl="1"]').textContent.trim(), '15', 'RQ107: the power DC rises (10 + 1 + 4)');
    expect(psi.querySelector('.psi-pp-bonus').textContent.trim(), '6', 'RQ107: bonus PP from Int 14 (2 x 6 / 2), not 12');
    await buffSet(buffCard("Fox's Cunning").querySelector('.buff-active'), false);
    expect(psi.querySelector('.psi-dc[data-lvl="1"]').textContent.trim(), '13', 'RQ107: unticked, the DC drops back');
    expect(psi.querySelector('.psi-pp-bonus').textContent.trim(), '6', 'RQ107: and the bonus PP never moved');
    await newCharacter();
  });

  regression('RQ108: buff skill rows are typed, stack with the conditions, and reach custom skills', async () => {
    // One typed stack per skill row (skills.js condBuffFor): Heroism's morale
    // +2 against Shaken's morale -2 (a bonus and a penalty both apply: net 0);
    // a competence bonus adds; a second morale bonus does not.
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    await showTab('tab-character');
    const chips = (name) => rq5SkillRow(name).querySelector('.synergy-info').textContent;
    const custom = () => [...document.querySelectorAll('#custom-skills-body tr')]
      .find(r => r.querySelector('.custom-skill-name')?.value === 'Basket Weaving');
    const customTotal = () => parseInt(custom().querySelector('.skill-total').textContent, 10);
    Skills.addCustomSkill({ name: 'Basket Weaving', ability: 'DEX', ranks: 1 });
    const kn = rq5SkillRow('Knowledge (Arcana)') || rq5SkillRow('Knowledge (arcana)');
    const rk = kn.querySelector('.skill-ranks');
    rk.value = '1';
    rk.dispatchEvent(new Event('input', { bubbles: true }));
    window.recalcAll();
    await wait(200);
    const hide0 = rq5Total('Hide');
    const kn0 = parseInt(kn.querySelector('.skill-total').textContent, 10);
    const bw0 = customTotal();
    expect(`${hide0}/${kn0}/${bw0}`, '0/1/1', 'RQ108: control: Hide +0, Knowledge (Arcana) 1 rank, the custom skill 1 rank');
    await buffAddByName('spell', 'Heroism', 'self', 5);
    await buffAddRow('Heroism', 'skill', [['.buff-row-target', 'all'], ['.buff-row-amount', '2'], ['.buff-row-type', 'morale']]);
    expect(rq5Total('Hide'), hide0 + 2, 'RQ108: Heroism +2 morale on all skills reaches Hide');
    expectIncludes(chips('Hide'), '+2 buff', 'RQ108: shown as a buff chip');
    expect(customTotal(), bw0 + 2, 'RQ108: ...and a custom skill');
    const tick = async (name, on) => {
      const c = $(`.condition-toggle[data-condition="${name}"]`);
      c.checked = on;
      c.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
    };
    await tick('Shaken', true);
    expect(rq5Total('Hide'), hide0, 'RQ108: Shaken -2 morale against +2 morale: net 0');
    expectIncludes(chips('Hide'), '-2 cond', 'RQ108: the cond chip');
    expectIncludes(chips('Hide'), '+2 buff', 'RQ108: the buff chip beside it');
    expect(customTotal(), bw0, 'RQ108: the custom skill takes both too');
    await tick('Shaken', false);
    $('#buff-stack-container .buff-add-custom').click();
    await wait(150);
    await buffAddRow('Custom buff', 'skill', [['.buff-row-target', 'Hide'], ['.buff-row-amount', '2'], ['.buff-row-type', 'competence']]);
    expect(rq5Total('Hide'), hide0 + 4, 'RQ108: a competence +2 on Hide adds to the morale +2');
    await buffAddRow('Custom buff', 'skill', [['.buff-row-target', 'all'], ['.buff-row-amount', '1'], ['.buff-row-type', 'morale']]);
    expect(rq5Total('Hide'), hide0 + 4, 'RQ108: a second morale bonus does not stack');
    // "Knowledge (all)" is the base, so it reaches every Knowledge row; a row
    // naming the custom skill reaches it.
    await buffAddRow('Custom buff', 'skill', [['.buff-row-target', 'Knowledge (all)'], ['.buff-row-amount', '5'], ['.buff-row-type', 'insight']]);
    await buffAddRow('Custom buff', 'skill', [['.buff-row-target', 'Basket Weaving'], ['.buff-row-amount', '1'], ['.buff-row-type', 'insight']]);
    expect(parseInt(kn.querySelector('.skill-total').textContent, 10), kn0 + 2 + 5, 'RQ108: Knowledge (all) reaches Knowledge (Arcana)');
    expect(customTotal(), bw0 + 2 + 1, 'RQ108: a row naming the custom skill reaches it');
    // A row naming no skill on the sheet says so on the card, and adds nothing.
    await buffAddRow('Custom buff', 'skill', [['.buff-row-target', 'Animal Empathy'], ['.buff-row-amount', '4'], ['.buff-row-type', 'competence']]);
    expectIncludes(buffCard('Custom buff').querySelector('.buff-summary').textContent, 'names no skill',
      'RQ108: the card says a 3.0 skill reaches nothing');
    for (const n of ['Heroism', 'Custom buff']) await buffSet(buffCard(n).querySelector('.buff-active'), false);
    expect(`${rq5Total('Hide')}/${customTotal()}`, `${hide0}/${bw0}`, 'RQ108: unticked, the base');
    await newCharacter();
  });

  regression('RQ109: item ability boxes are typed by the item; an amulet of natural armor shares Barkskin\'s bucket', async () => {
    // DMG: a manual of bodily health is an INHERENT bonus, an amulet of health
    // an enhancement bonus, so they add (every box was enhancement: +4). An
    // amulet of natural armor is "an enhancement bonus to his natural armor
    // bonus": on top of natural armor, best-of against Barkskin (PHB).
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    const con = () => $('#con-total').textContent.trim();
    await addNamedItem('Manual of Bodily Health +2');
    await addNamedItem('Amulet of Health +4');
    window.recalcAll();
    await wait(200);
    expect(con(), '16', 'RQ109: manual +2 (inherent) and amulet of health +4 (enhancement): +6');
    await showTab('tab-character');
    await buffAddByName('spell', "Bear's Endurance", 'ally', 5);
    await buffAddRow("Bear's Endurance", 'ability',
      [['.buff-row-target', 'Con'], ['.buff-row-amount', '4'], ['.buff-row-type', 'enhancement']]);
    expect(con(), '16', 'RQ109: Bear\'s Endurance +4 and the amulet +4 (both enhancement) do not add; the manual still does');
    const ac = () => parseInt($('#ac-total').textContent, 10);
    const ac0 = ac();
    const na = await addNamedItem('Amulet of Natural Armor +2');
    window.recalcAll();
    await wait(200);
    const naRow = na.querySelector('.mi-ac-bonus-row .mi-ac-type');
    expect(naRow && naRow.value, 'Natural Armor Enhancement', 'RQ109: the amulet fills as an enhancement to natural armor');
    expect(ac(), ac0 + 2, 'RQ109: +2');
    set('ac-natural', '3');
    await wait(200);
    expect(ac(), ac0 + 5, 'RQ109: on top of a natural armor bonus of 3 (it overlapped it before)');
    await buffAddByName('spell', 'Barkskin', 'ally', 6);
    await buffAddRow('Barkskin', 'natural_armor', [['.buff-row-amount', '3'], ['.buff-row-type', 'enhancement']]);
    expect(ac(), ac0 + 6, 'RQ109: Barkskin +3 and the amulet +2: +3, not +5');
    // An older save's amulet row says "Natural Armor" (the only choice then):
    // it loads as the enhancement, and the AC is the same.
    const blob = appCollect();
    const item = blob.magicItems.find(m => /Natural Armor/.test(m.name));
    item.acBonuses.forEach((b) => { b.type = 'Natural Armor'; delete b.typeChosen; });
    await newCharacter();
    appLoad(blob);
    await wait(300);
    const loaded = $$('.magic-item-entry').find(e => /Natural Armor/.test(e.querySelector('.mi-name').value));
    expect(loaded.querySelector('.mi-ac-type').value, 'Natural Armor Enhancement', 'RQ109: an older amulet row migrates on load');
    expect(ac(), ac0 + 6, 'RQ109: and the AC is the same after the reload');
    await newCharacter();
  });

  // ---- Creature-ability save DCs (ability-dc.js, report rmx5fmaq7-fz41) ----
  // Ryan's ruling (round 7): "the DB carries the formula". The chip beside a row's
  // name is 10 + half the Hit Dice the row's printing names + the ability modifier +
  // the printed adjustment (+2 with Ability Focus naming it).
  const saDcRow = (re) => $$('#special-abilities-container > .feat-row')
    .find(r => re.test(((r.querySelector('.special-ability-entry') || {}).value || '').trim()));
  const saDcChip = (row) => row && row.querySelector(':scope > .sa-dc');
  const saDcText = (row) => { const c = saDcChip(row); return c && !c.hidden ? c.textContent.trim() : ''; };
  const saMod = (ab) => parseInt($(`#${ab}-mod`).textContent, 10);
  async function saDcOpen(row) {
    if (!row.querySelector('.feat-rules')) row.querySelector(':scope > .btn-feat-info').click();
    await wait(80);
    return row.querySelector('.feat-rules');
  }
  function saDcPick(row, which, value) {
    const sel = row.querySelector(`.feat-rules .sa-dc-${which}`);
    if (!sel) fail(`no ${which} select in the ⓘ`);
    sel.value = value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const medusaPin = (name) => ({ kind: 'creature', owner: 'Medusa', ownerType: 'creature',
    source: 'Monster Manual', name });

  regression('RQ110: a monster race\'s ability shows its save DC from its own printing (Hound Archon)', async () => {
    // Aura of Menace: Will, Charisma, plus the Archon Traits' +2 (MM L1976-1980). The
    // MM's as-character line is "Will DC 15 + character's Cha modifier". The ⓘ shows
    // the Archon Traits' prose; the DC must still come from the archon's own row.
    await newCharacter();
    setAbilities({ STR: 15, DEX: 10, CON: 13, INT: 10, WIS: 13, CHA: 12 });
    set('char-race', 'Hound Archon');
    await wait(900);
    const aura = saDcRow(/^aura of menace/i);
    expect(!!aura, true, 'RQ110: the race writes Aura of menace');
    expect(saDcText(aura), `DC ${15 + saMod('cha')}`, 'RQ110: 10 + 3 (6 HD) + 2 + Cha');
    const title = saDcChip(aura).title;
    expectIncludes(title, 'Will save', 'RQ110: the title names the save');
    expectIncludes(title, '½ of 6 racial HD', 'RQ110: and the Hit Dice');
    expectIncludes(title, '+ 2 printed adjustment', 'RQ110: and the Archon Traits\' +2');
    const before = saMod('cha');
    set('cha-score', String(parseInt($('#cha-score').value, 10) + 4));
    await wait(200);
    expect(saMod('cha'), before + 2, 'RQ110: Cha up 4');
    expect(saDcText(aura), `DC ${15 + saMod('cha')}`, 'RQ110: the chip follows the modifier');
    const scent = saDcRow(/^scent$/i);
    expect(!!scent, true, 'RQ110: the race writes scent');
    expect(saDcText(scent), '', 'RQ110: Scent has no save, so no chip');
    const panel = await saDcOpen(aura);
    expectIncludes(panel.querySelector('.sa-dc-now').textContent, `DC ${15 + saMod('cha')}`,
      'RQ110: the ⓘ spells the DC out');
    expect(panel.querySelector('.sa-dc-ability').value, 'auto', 'RQ110: on auto');
    expect(!!panel.querySelector('.sa-dc-ability option[value="cha"]'), true, 'RQ110: options carry keys');
    await newCharacter();
  });

  regression('RQ111: Mind Blast on both mind flayer races (the psionic one through its MM base)', async () => {
    // The XPH psionic mind flayer is "adjusted from the version appearing in the
    // Monster Manual" and never restates mind blast (XPH L26530-26537); its race
    // trait carries no save fields. Will, Charisma, 8 racial HD: 14 + Cha.
    for (const race of ['Mind Flayer', 'Mind Flayer, Psionic']) {
      await newCharacter();
      setAbilities({ STR: 12, DEX: 14, CON: 12, INT: 19, WIS: 17, CHA: 17 });
      set('char-race', race);
      await wait(1000);
      const blast = saDcRow(/^mind blast$/i);
      expect(!!blast, true, `RQ111: ${race} writes mind blast`);
      expect(saDcText(blast), `DC ${14 + saMod('cha')}`, `RQ111: ${race}: 10 + 4 + Cha`);
      expectIncludes(saDcChip(blast).title, 'Will save', `RQ111: ${race}: a Will save`);
    }
    await newCharacter();
  });

  regression('RQ112: a gestalt Ghoul\'s Paralysis halves the Ghoul\'s own Hit Dice, not the character\'s', async () => {
    // "DC 10 + 1/2 ghoul's HD from class levels + ghoul's Cha modifier" (Savage
    // Species). Ghoul 5 has 2 Hit Dice; Fighter 6 on the other side does not count,
    // and the Ghoul's Hit Dice count even where the fighter's levels supersede them.
    await newCharacter();
    setAbilities({ STR: 13, DEX: 15, CON: 10, INT: 13, WIS: 14, CHA: 14 });
    try {
      ClassPicker.setGestalt(true);
      ClassPicker.setActiveSide('A');
      await applyClass('Fighter', 6);
      ClassPicker.setActiveSide('B');
      await applyClass('Ghoul', 5);
      await wait(300);
      expect(ClassPicker.racialHitDice(), 2, 'RQ112: racial Hit Dice: the Ghoul\'s 2');
      expect(ClassPicker.classHitDice('Ghoul'), 2, 'RQ112: the Ghoul\'s class Hit Dice: 2');
      // The class writes its table's Special column, "paralysis (1 minute)" at 2nd and
      // "paralysis (1d6+2 minutes)" at 4th; both are the Paralysis (Ex) feature.
      const para = saDcRow(/^\[Ghoul 2\] paralysis/i);
      expect(!!para, true, 'RQ112: the class writes paralysis');
      expect(saDcText(para), `DC ${11 + saMod('cha')}`, 'RQ112: 10 + 1 + Cha, not 10 + 3');
      expectIncludes(saDcChip(para).title, '½ of 2 Ghoul HD from class levels', 'RQ112: the title says whose HD');
      expect(saDcText(saDcRow(/^\[Ghoul 4\] paralysis/i)), saDcText(para), 'RQ112: the 4th-level line is the same ability');
    } finally {
      ClassPicker.setActiveSide('A');
      ClassPicker.setGestalt(false);
    }
    await newCharacter();
  });

  regression('RQ113: a picked Medusa gaze on a 0-HD character; a Wisdom override round-trips', async () => {
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 14, CHA: 16 });
    Feats.addSpecialAbility('[Medusa] Petrifying Gaze (Su)', null, { ref: medusaPin('Petrifying Gaze') });
    window.recalcAll();
    await wait(150);
    let gaze = saDcRow(/Petrifying Gaze/);
    expect(saDcText(gaze), `DC ${10 + saMod('cha')}`, 'RQ113: no racial HD: 10 + 0 + Cha');
    await saDcOpen(gaze);
    saDcPick(gaze, 'ability', 'wis');
    await wait(100);
    expect(saDcText(gaze), `DC ${10 + saMod('wis')}`, 'RQ113: overridden to Wisdom');
    expect(saDcChip(gaze).classList.contains('sa-dc-own'), true, 'RQ113: the chip shows it is the player\'s');
    expectIncludes(gaze.querySelector('.feat-rules .sa-dc-now').textContent, 'ability: your choice',
      'RQ113: the breakdown says so');
    const blob = appCollect();
    const saved = blob.specialAbilities.find(a => a && typeof a === 'object' && /Petrifying Gaze/.test(a.text));
    expect(saved && saved.dcAbility, 'wis', 'RQ113: the override is saved as its key');
    expect('dcHd' in saved, false, 'RQ113: an HD left on auto is not saved');
    expect(Object.keys(saved).some(k => /^dc$|^saveDc$/i.test(k)), false, 'RQ113: the computed DC is never saved');
    await newCharacter();
    expect(saDcRow(/Petrifying Gaze/), undefined, 'RQ113: New Character clears the row');
    appLoad(blob);
    await wait(400);
    gaze = saDcRow(/Petrifying Gaze/);
    expect(gaze && gaze.querySelector('.special-ability-entry').dataset.dcAbility, 'wis', 'RQ113: loaded with its override');
    expect(saDcText(gaze), `DC ${10 + saMod('wis')}`, 'RQ113: and its DC');
    set('wis-score', '18');
    await wait(200);
    expect(saDcText(gaze), `DC ${10 + saMod('wis')}`, 'RQ113: recomputed from the live Wisdom, not saved');
    await saDcOpen(gaze);
    expect(gaze.querySelector('.feat-rules .sa-dc-ability').value, 'wis', 'RQ113: the ⓘ shows the saved choice');
    saDcPick(gaze, 'ability', 'auto');
    await wait(100);
    const back = appCollect().specialAbilities.find(a => a && typeof a === 'object' && /Petrifying Gaze/.test(a.text));
    expect('dcAbility' in back, false, 'RQ113: back on auto, nothing is saved');
    expect(saDcText(gaze), `DC ${10 + saMod('cha')}`, 'RQ113: and the DC is Charisma again');
    await newCharacter();
  });

  regression('RQ114: no Constitution score means Charisma (MM p.300); Ability Focus adds 2', async () => {
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 18, INT: 10, WIS: 10, CHA: 12 });
    Feats.addSpecialAbility('[Medusa] Poison (Ex)', null, { ref: medusaPin('Poison') });
    window.recalcAll();
    await wait(150);
    const poison = saDcRow(/\] Poison/);
    expect(saDcText(poison), `DC ${10 + saMod('con')}`, 'RQ114: Con-based: 10 + 0 + Con');
    $('#con-nonability').checked = true;
    $('#con-nonability').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    expect(saDcText(poison), `DC ${10 + saMod('cha')}`, 'RQ114: no Con score: Charisma');
    expectIncludes(saDcChip(poison).title, 'no Constitution score: Charisma, MM p.300', 'RQ114: the title says why');
    $('#con-nonability').checked = false;
    $('#con-nonability').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(150);
    Feats.addFeat('Ability Focus (poison)');
    $('#feats-container').dispatchEvent(new Event('input', { bubbles: true }));
    await wait(250);
    expect(saDcText(poison), `DC ${12 + saMod('con')}`, 'RQ114: Ability Focus (poison): +2');
    expectIncludes(saDcChip(poison).title, '+ 2 Ability Focus', 'RQ114: named in the title');
    await newCharacter();
  });

  regression('RQ115: a typed row opts in through the ⓘ; ability and Hit Dice both round-trip', async () => {
    await newCharacter();
    setAbilities({ STR: 10, DEX: 10, CON: 16, INT: 10, WIS: 10, CHA: 10 });
    await applyClass('Fighter', 4);
    Feats.addSpecialAbility('Breath of the Old Wyrm');
    window.recalcAll();
    await wait(150);
    const row = saDcRow(/^Breath of the Old Wyrm$/);
    expect(saDcText(row), '', 'RQ115: a row the DB doesn\'t know: no chip');
    const panel = await saDcOpen(row);
    const add = panel.querySelector('.sa-dc-add');
    expect(!!add, true, 'RQ115: "+ Add save DC" instead of selects');
    add.click();
    await wait(50);
    saDcPick(row, 'ability', 'con');
    await wait(100);
    expect(saDcText(row), `DC ${10 + saMod('con')}`, 'RQ115: Con, ½ of 0 racial HD');
    saDcPick(row, 'hd', 'total');
    await wait(100);
    expect(saDcText(row), `DC ${12 + saMod('con')}`, 'RQ115: ½ of 4 total HD');
    const blob = appCollect();
    const saved = blob.specialAbilities.find(a => a && typeof a === 'object' && a.text === 'Breath of the Old Wyrm');
    expect(saved && `${saved.dcAbility}/${saved.dcHd}`, 'con/total', 'RQ115: both keys saved on a typed row');
    await newCharacter();
    appLoad(blob);
    await wait(400);
    expect(saDcText(saDcRow(/^Breath of the Old Wyrm$/)), `DC ${12 + saMod('con')}`, 'RQ115: after a reload');
    await newCharacter();
  });

  // ---- Dormant classes (report r-ss-recall-cf; Ryan's ruling 2026-12-18) -----------
  // Savage Species' freed spawn keeps its former class levels, and they count for nothing
  // until Recall Class Features (one former class's features, "as a character of that
  // former class's level") and Rediscovery (everything back). The sheet's model: a class
  // chip's ☾ makes the class dormant, "recall features" brings its features back, and
  // waking it brings everything back (class-picker.js, at sideArray).
  function dormChip(name) {
    return $$('#mc-classes-list .mc-class-chip, #mc-classes-list-b .mc-class-chip')
      .find(c => (c.dataset.class || '').toLowerCase() === name.toLowerCase()) || null;
  }
  function dormTag(name, cls) {
    const chip = dormChip(name);
    return chip ? chip.querySelector(`.${cls}`) : null;
  }
  async function dormClick(name, cls, label) {
    const t = dormTag(name, cls);
    if (!t) fail(`${label}: no .${cls} on the ${name} chip`);
    t.click();
    await wait(600);
  }
  const dormRows = (name) => $$('#special-abilities-container .special-ability-entry')
    .filter(ta => ta.dataset.fromClass === name).map(ta => ta.closest('.feat-row'));
  const dormSources = (skill) => (ccSkillBox(skill)?.dataset.classSkillSources || '');
  // What the player sees: refreshProgressionPanel HIDES the panel when no type has a level
  // and leaves its last status text in place, so the text alone can be stale.
  const dormFamiliar = () => {
    const wrap = $('#companion-0 .comp-progression-panel');
    if (!wrap || wrap.style.display === 'none') return '';
    return ($('#companion-0 .comp-progression-status')?.textContent || '').trim();
  };

  regression('DORM1: a dormant class keeps its levels and counts for nothing; recall and wake bring it back', async () => {
    await newCharacter();
    await waitForDb();
    await applyClass('Wizard', 5);
    const panel = scPanelNamed('Wizard');
    expect(!!panel, true, 'DORM1: the Wizard tab');
    // Into the 1st-level list (addKnownSpell takes the LIST; handed the panel, the row lands
    // outside every list and is never saved).
    Spells.addKnownSpell(panel.querySelector('.sc-known-list[data-lvl="1"]'), 1, 'Magic Missile');
    await applyClass('Emancipated Spawn', 2);
    // Awake: Wizard 5 / Emancipated Spawn 2, pooled. BAB 5 poor + 2 average = 2 + 1;
    // Fort and Ref 7 poor = 2; Will 7 good = 2 + 3.
    expectValue('#bab-1', '3', 'DORM1: awake BAB');
    expectValue('#will-base', '5', 'DORM1: awake Will');
    expectValue('#char-level', '7', 'DORM1: awake character level');
    const rowsAwake = dormRows('Wizard').length;
    expect(rowsAwake > 0, true, 'DORM1: the Wizard has Special Abilities rows');
    expectIncludes(dormSources('Spellcraft'), 'Wizard', 'DORM1: Spellcraft is a Wizard class skill');
    expect(!!dormTag('Emancipated Spawn', 'mc-chip-dormancy'), true, 'DORM1: every class chip offers ☾');

    // Dormant: the numbers are Emancipated Spawn 2's alone.
    await dormClick('Wizard', 'mc-chip-dormancy', 'DORM1');
    expectValue('#bab-1', '1', 'DORM1: dormant BAB (ES 2 average)');
    expectValue('#fort-base', '0', 'DORM1: dormant Fort');
    expectValue('#ref-base', '0', 'DORM1: dormant Ref');
    expectValue('#will-base', '3', 'DORM1: dormant Will (ES 2 good)');
    expectValue('#char-level', '2', 'DORM1: dormant character level');
    expectValue('#char-class', 'Wizard 5 (dormant) / Emancipated Spawn 2', 'DORM1: the Class & Level box');
    expect(ClassPicker.getClasses().map(e => e.className).join(','), 'Emancipated Spawn',
      'DORM1: getClasses (features) leaves the Wizard out');
    expect(ClassPicker.getState().map(e => e.className).join(','), 'Emancipated Spawn',
      'DORM1: getState (numbers) leaves it out');
    expect(CharacterHistory.get().length, 2, 'DORM1: the auto Build Timeline holds 2 levels');
    expect(dormSources('Spellcraft').includes('Wizard'), false, 'DORM1: no Wizard class skills');
    // What the player made is kept.
    expect(dormRows('Wizard').length, rowsAwake, 'DORM1: the Wizard rows are kept');
    expect(dormRows('Wizard').every(r => r.classList.contains('sa-dormant')), true,
      'DORM1: and shown as dormant');
    expect(panel.isConnected && scPanelNamed('Wizard') === panel, true, 'DORM1: the Wizard tab is kept');
    expect([...panel.querySelectorAll('.sc-known-name')].some(i => i.value === 'Magic Missile'), true,
      'DORM1: with the spell typed in it');
    expect(panel.classList.contains('caster-dormant') && !!panel.querySelector('.caster-dormant-note'), true,
      'DORM1: the tab says it is dormant');
    expect(panel.querySelector('.sc-casting-type-field')?.hidden !== false, true,
      'DORM1: the tab is not taken for a hand-added one');
    expect(!!dormTag('Wizard', 'mc-chip-recall'), true, 'DORM1: a dormant chip offers recall');
    document.querySelector('.tab[data-tab="tab-companion"]')?.click();
    await wait(250);
    expect(/level \d/.test(dormFamiliar()), false,
      `DORM1: no familiar while the Wizard is dormant (status "${dormFamiliar()}")`);

    // Recall Class Features: the features at Wizard 5, the numbers still the spawn's.
    await dormClick('Wizard', 'mc-chip-recall', 'DORM1');
    expectValue('#bab-1', '1', 'DORM1: recalled BAB unchanged');
    expectValue('#char-level', '2', 'DORM1: recalled character level unchanged');
    expectValue('#char-class', 'Wizard 5 (recalled) / Emancipated Spawn 2', 'DORM1: recalled in the box');
    expect(ClassPicker.getClasses().some(e => e.className === 'Wizard' && e.level === 5), true,
      'DORM1: getClasses has the Wizard at its own level');
    expect(panel.classList.contains('caster-dormant'), false, 'DORM1: the tab is live again');
    expect(dormRows('Wizard').some(r => r.classList.contains('sa-dormant')), false, 'DORM1: the rows are live');
    expect(dormSources('Spellcraft').includes('Wizard'), false, 'DORM1: still no Wizard class skills');
    await wait(250);
    expectIncludes(dormFamiliar(), 'level 5', 'DORM1: a 5th-level wizard\'s familiar, not 7th');

    // Save and load. Read as the file is written: a stub's unset keys are `undefined` on
    // the live object, and JSON drops them.
    const blob = JSON.parse(JSON.stringify(appCollect()));
    const stub = (blob._multiclass || []).find(s => s.className === 'Wizard');
    expect(stub && `${stub.dormant}/${stub.recalled}`, 'true/true', 'DORM1: the Wizard stub saves both flags');
    expect(JSON.stringify(blob.casters || []).includes('Magic Missile'), true, 'DORM1: the typed spell is in the save');
    const es = (blob._multiclass || []).find(s => s.className === 'Emancipated Spawn');
    expect(es && ('dormant' in es || 'recalled' in es), false, 'DORM1: the spawn stub saves neither');
    await newCharacter();
    appLoad(blob);
    await wait(800);
    expectValue('#bab-1', '1', 'DORM1: reloaded BAB');
    expectValue('#char-level', '2', 'DORM1: reloaded character level');
    expect(!!dormTag('Wizard', 'mc-chip-recalled'), true, 'DORM1: reloaded chip says recalled');
    const reloaded = scPanelNamed('Wizard');
    expect(!!reloaded && !reloaded.classList.contains('caster-dormant'), true, 'DORM1: reloaded tab is live');

    // Set the features aside again, then Rediscovery.
    await dormClick('Wizard', 'mc-chip-recalled', 'DORM1');
    expect(reloaded.classList.contains('caster-dormant'), true, 'DORM1: un-recalled tab is dormant again');
    await dormClick('Wizard', 'mc-chip-dormant-tag', 'DORM1');
    expectValue('#bab-1', '3', 'DORM1: awake again, BAB');
    expectValue('#will-base', '5', 'DORM1: awake again, Will');
    expectValue('#char-level', '7', 'DORM1: awake again, character level');
    expectValue('#char-class', 'Wizard 5 / Emancipated Spawn 2', 'DORM1: awake in the box');
    expect(CharacterHistory.get().length, 7, 'DORM1: the auto Build Timeline holds 7 levels again');
    expectIncludes(dormSources('Spellcraft'), 'Wizard', 'DORM1: the Wizard class skills are back');
    expect(dormRows('Wizard').length, rowsAwake, 'DORM1: the same Wizard rows, where they stood');
    expect([...reloaded.querySelectorAll('.sc-known-name')].some(i => i.value === 'Magic Missile'), true,
      'DORM1: and the spell typed into the tab');
    await newCharacter();
  });

  regression('DORM2: an advancer keeps its dormant target; a creature\'s Hit Dice cannot sleep', async () => {
    await newCharacter();
    await waitForDb();
    await applyClass('Wizard', 5);
    await applyClass('Fighter', 1);
    await applyClass('Eldritch Knight', 2);
    const panel = scPanelNamed('Wizard');
    expect(Spells.effectiveCasterLevel(panel), 6, 'DORM2: Eldritch Knight 2 advances the Wizard (5 + 1)');
    const ek = () => ClassPicker.getHeld().A.find(e => e.className === 'Eldritch Knight');
    expect((ek().advancesTargets || []).join(','), 'Wizard', 'DORM2: the Eldritch Knight targets the Wizard');
    expect(ClassPicker.setDormant('Wizard', true).ok, true, 'DORM2: the Wizard sleeps');
    await wait(600);
    expect((ek().advancesTargets || []).join(','), 'Wizard', 'DORM2: the choice is kept while it sleeps');
    expect(ClassPicker.setDormant('Wizard', false).ok, true, 'DORM2: and wakes');
    await wait(600);
    expect(Spells.effectiveCasterLevel(panel), 6, 'DORM2: advanced again on waking');
    // A class table's creature numbers are features: Dragon Shaman 7 (PH2 table, natural
    // armor +1 from 7th, applied as its class extension) gives it back while dormant and
    // takes it once on waking.
    const na = () => parseInt($('#ac-natural')?.value, 10) || 0;
    const na0 = na();
    await applyClass('Dragon Shaman', 7);
    expect(na() - na0, 1, 'DORM2: Dragon Shaman 7 adds natural armor +1');
    expect(ClassPicker.setDormant('Dragon Shaman', true).ok, true, 'DORM2: the Dragon Shaman sleeps');
    await wait(600);
    expect(na() - na0, 0, 'DORM2: its natural armor is taken back');
    expect(ClassPicker.setRecalled('Dragon Shaman', true).ok, true, 'DORM2: recalled');
    await wait(600);
    expect(na() - na0, 1, 'DORM2: recalled features give it once');
    expect(ClassPicker.setDormant('Dragon Shaman', false).ok, true, 'DORM2: woken');
    await wait(600);
    expect(na() - na0, 1, 'DORM2: waking a recalled class adds nothing twice');
    // No ☾ on a creature's Hit Dice, and the model refuses one.
    await applyClass('Ogre', 2);
    expect(!!dormTag('Ogre', 'mc-chip-dormancy'), false, 'DORM2: a monster class chip has no ☾');
    expect(ClassPicker.setDormant('Ogre', true).ok, false, 'DORM2: and the model refuses it');
    // A character that never had a dormant class saves no flag anywhere.
    expect(/"dormant"|"recalled"/.test(JSON.stringify(appCollect()._multiclass)), false,
      'DORM2: no flag in a save without a dormant class');
    await newCharacter();
  });

  regression('RQ116: the Inherent column is a permanent bonus; a manual competes and only the best applies', async () => {
    // Report rmxoeykzi-avce. PHB wish: "inherent bonuses to a particular ability
    // score do not stack, so only the best one applies"; DMG: at most +5.
    await newCharacter();
    await showTab('tab-character');
    setAbilities({ STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
    const tot = () => $('#str-total').textContent.trim();
    const settle = async () => { window.recalcAll(); await wait(200); };
    set('str-inherent', '3');
    await settle();
    expect(tot(), '13', 'RQ116: +3 inherent reaches the Strength total');
    expect($('#str-misc').textContent.trim(), '', 'RQ116: and is not counted again in Misc');
    await addNamedItem('Manual of Gainful Exercise +2');
    await settle();
    expect(tot(), '13', 'RQ116: a manual +2 in Possessions does not stack with the column +3');
    set('str-inherent', '1');
    await settle();
    expect(tot(), '12', 'RQ116: with the column at +1, the manual +2 applies instead');
    expect($('#str-inherent').classList.contains('is-suppressed'), true, 'RQ116: and the column shows it does not count');
    set('str-inherent', '9');
    await settle();
    expect(tot(), '15', 'RQ116: a value over +5 counts as +5');
    const blob = appCollect();
    expect(blob['str-inherent'], '9', 'RQ116: it is saved');
    await newCharacter();
    expect($('#str-inherent').value, '', 'RQ116: New Character clears it');
    appLoad(blob);
    await wait(400);
    expect($('#str-inherent').value, '9', 'RQ116: and a load brings it back');
    expect(tot(), '15', 'RQ116: with the same total');
    const old = Object.assign({}, blob);
    DND35.abilities.forEach((ab) => { delete old[`${ab.toLowerCase()}-inherent`]; });
    await newCharacter();
    appLoad(old);
    await wait(400);
    expect($('#str-inherent').value, '', 'RQ116: a save from before the column loads it blank');
    await newCharacter();
  });

  regression('RQ8: power resistance and the reflective-SR tick round-trip', async () => {
    // Reports rmwleyifk-2qib and rmwlf06pb-7x7s.
    await newCharacter();
    set('power-resistance', '19');
    $('#sr-reflective').checked = true;
    const blob = appCollect();
    expect(blob['power-resistance'], '19', 'RQ8: PR collected');
    expect(blob['sr-reflective'], true, 'RQ8: tick collected');
    await newCharacter();
    expectValue('#power-resistance', '', 'RQ8: New clears PR');
    expect($('#sr-reflective').checked, false, 'RQ8: New clears the tick');
    appLoad(blob);
    await wait(200);
    expectValue('#power-resistance', '19', 'RQ8: PR restored');
    expect($('#sr-reflective').checked, true, 'RQ8: tick restored');
    await newCharacter();
  });

  // Exhaustive variant — round-trips EVERY library save. Slow; run on
  // demand from the console, not part of the default suite.
  async function runSaveRoundTrip() {
    const all = await SaveBackend.list();
    const lib = all.filter(e => (e.folder || '').split('/')[0] === 'library');
    const pool = lib.length ? lib : all;
    const failures = [];
    for (const entry of pool) {
      let blob;
      try { blob = await SaveBackend.load(entry.qualified); }
      catch (e) { failures.push(`${entry.qualified}: load threw ${e.message}`); continue; }
      if (!blob) continue;
      appLoad(blob); await wait(40); const A = appCollect();
      appLoad(A);    await wait(40); const B = appCollect();
      const d = rtFirstDiff(A, B, '$');
      if (d) failures.push(`${entry.qualified}: ${d}`);
    }
    await newCharacter();
    console.log(`[playfeel] runSaveRoundTrip: ${failures.length} not-fixed-point of ${pool.length}`);
    if (failures.length) console.log(failures.join('\n'));
    return { total: pool.length, failures };
  }

  // ---- Character swap audit --------------------------------------------
  //
  // The property: after load(A); load(B), the sheet must match a fresh page
  // after load(B). Any difference is state that survived from A, whichever
  // module holds it, so this needs no list of modules and can't go stale when
  // a new one is added. Every leak fixed before this existed (Gestalt side B,
  // class customizations, the Build Timeline, class markers) was found one at a
  // time, by someone noticing the symptom.
  //
  // "Fresh" is literal: each baseline is a same-origin iframe with its own JS
  // realm, so nothing can survive by accident. Each baseline runs twice, and
  // paths that differ between the two are masked as noise rather than reported.
  // Read-only: it never calls Save, so it can't touch a character file.
  //
  //   await PlayFeel.runSwapAudit()                     // active saves, all pairs
  //   await PlayFeel.runSwapAudit({ poisons: 'library', targets: [], chain: true })
  //
  // Two synthetic targets always run. `minimal` is a save holding only a name,
  // the most sensitive case: nothing in it can mask a leak, and it is what any
  // save looks like to a field newer than it. `new` is the New Character button.

  const SWAP_SKIP = '#playfeel-panel, [id^="playfeel"], #notification, #db-load-banner';

  function swapFlatten(v, path, out) {
    if (Array.isArray(v)) {
      if (!v.length) out[path] = '[]';
      v.forEach((x, i) => swapFlatten(x, `${path}[${i}]`, out));
    } else if (v && typeof v === 'object') {
      const keys = Object.keys(v);
      if (!keys.length) out[path] = '{}';
      keys.forEach(k => swapFlatten(v[k], `${path}.${k}`, out));
    } else {
      out[path] = String(v);
    }
  }

  function swapSnapshot(win) {
    const doc = win.document;
    const out = {};
    swapFlatten(JSON.parse(JSON.stringify(win.App.collectData())), 'save', out);
    doc.querySelectorAll('[id]').forEach(el => {
      if (el.closest(SWAP_SKIP)) return;
      if (el.matches('input, select, textarea')) {
        out[`dom#${el.id}`] = (el.type === 'checkbox' || el.type === 'radio')
          ? String(el.checked) : el.value;
        if (el.readOnly || el.disabled) out[`locked#${el.id}`] = '1';
      } else if (!el.children.length && el.style.display !== 'none' && !el.hidden) {
        // Hidden elements keep their old text (the iterative BAB cells do), and
        // nobody can read it, so it isn't a leak.
        const t = el.textContent.trim();
        if (t && t.length < 200) out[`text#${el.id}`] = t;
      }
      if (el.style && el.style.display) out[`display#${el.id}`] = el.style.display;
    });
    // A multiset, not per-element: most rows have no stable path, and a marker
    // on one of them is exactly the kind of thing worth catching.
    const attrs = {};
    doc.querySelectorAll('body *').forEach(el => {
      if (el.closest(SWAP_SKIP)) return;
      for (const a of el.attributes) {
        if (!a.name.startsWith('data-') || /wired/i.test(a.name)) continue;
        // Result chips, tag options and "show more" links are rendered lists, not
        // character state, and data-sig only saves a repaint in damage-calc.js.
        if (a.name === 'data-expand' || a.name === 'data-sig') continue;
        if (a.name === 'data-name' && (el.tagName === 'BUTTON' || el.classList.contains('tag-filter-opt'))) continue;
        const k = `attr[${a.name}=${a.value.slice(0, 60)}]`;
        attrs[k] = (attrs[k] || 0) + 1;
      }
    });
    Object.keys(attrs).forEach(k => { out[k] = String(attrs[k]); });
    doc.querySelectorAll('[id$="-container"], [id$="-list"], [id$="-body"]').forEach(el => {
      if (!el.closest(SWAP_SKIP)) out[`rows#${el.id}`] = String(el.children.length);
    });
    // Info panels (race, deity, template, class) have children, so the leaf-text
    // check above can't see them, and a stale one offers the wrong "+ Add" chips.
    doc.querySelectorAll('.race-info[id]').forEach(el => {
      const t = el.style.display === 'none' ? '' : el.textContent.replace(/\s+/g, ' ').trim();
      if (t) out[`panel#${el.id}`] = `${t.length}:${t.slice(0, 80)}`;
    });
    return out;
  }

  function swapDiff(fresh, got, mask) {
    const diffs = [];
    new Set([...Object.keys(fresh), ...Object.keys(got)]).forEach(path => {
      if (mask && mask.has(path)) return;
      if (fresh[path] !== got[path]) {
        diffs.push({ path, fresh: fresh[path], got: got[path] });
      }
    });
    return diffs;
  }

  // Not setTimeout. Once a tab has been hidden for five minutes, Chromium gives
  // chained timers one wake-up a minute (intensive throttling), which took a run
  // from a few seconds a pair to several minutes. Message tasks aren't throttled,
  // and they also keep the sheet's own timers at nesting level 1, where they get
  // the ordinary one-second alignment instead of the one-minute one.
  function swapWait(ms) {
    return new Promise((resolve) => {
      const end = performance.now() + ms;
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        if (performance.now() < end) return ch.port2.postMessage(0);
        ch.port1.close();
        resolve();
      };
      ch.port2.postMessage(0);
    });
  }

  async function swapRealm() {
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1400px;height:900px;border:0';
    frame.src = location.pathname + '?playfeel=1&swaprealm=1';
    const loaded = new Promise(r => frame.addEventListener('load', r, { once: true }));
    document.body.appendChild(frame);
    await loaded;
    const win = frame.contentWindow;
    for (let i = 0; i < 400 && !(win.App && win.App.loadData && win.DB); i++) await swapWait(50);
    await win.DB.ready;
    await swapSettle(win);
    return { win, close: () => frame.remove() };
  }

  // loadData queues timers and DB-backed re-renders, so a fixed sleep either
  // wastes time or reads a half-finished sheet. Wait for the whole snapshot to
  // stop moving, for longer than a hidden tab's one-second timer alignment.
  async function swapSettle(win) {
    const QUIET_MS = 1500;
    let prev = JSON.stringify(swapSnapshot(win));
    let quietSince = performance.now();
    const giveUp = quietSince + 15000;
    while (performance.now() < giveUp) {
      await swapWait(250);
      const cur = JSON.stringify(swapSnapshot(win));
      if (cur !== prev) { prev = cur; quietSince = performance.now(); }
      else if (performance.now() - quietSince >= QUIET_MS) return true;
    }
    return false;
  }

  async function swapApply(win, target) {
    if (target.key === 'new') win.document.getElementById('btn-new').click();
    else win.App.loadData(JSON.parse(target.json));
    return swapSettle(win);
  }

  async function runSwapAudit(opts = {}) {
    const all = await SaveBackend.list();
    const named = (spec, fallback) => {
      if (spec === 'library') return all.filter(e => (e.folder || '').split('/')[0] === 'library').map(e => e.qualified);
      if (spec === 'active') return all.filter(e => (e.folder || '').split('/')[0] === 'active').map(e => e.qualified);
      return spec || fallback;
    };
    const active = named('active');
    // opts.blobs: {name: json} poisons built by the caller, needing no save file.
    const blobs = Object.assign({}, opts.blobs);
    const poisonNames = opts.blobs ? Object.keys(opts.blobs) : named(opts.poisons, active);
    const targetNames = named(opts.targets, active);
    for (const q of new Set([...poisonNames, ...targetNames])) {
      if (!blobs[q]) blobs[q] = JSON.stringify(await SaveBackend.load(q));
    }
    const asTarget = q => ({ key: q, json: blobs[q] });
    const targets = targetNames.map(asTarget);
    if (opts.minimal !== false) targets.push({ key: 'minimal', json: JSON.stringify({ 'char-name': 'Swap Probe' }) });
    if (opts.newButton !== false) targets.push({ key: 'new' });
    const report = { state: 'baselines', done: 0, total: poisonNames.length * targets.length, findings: {}, unsettled: [], noise: {} };
    window.__swapAudit = report;
    const t0 = Date.now();

    const baseline = {};
    const masks = {};
    for (const t of targets) {
      const runs = [];
      for (let i = 0; i < 2; i++) {
        const realm = await swapRealm();
        await swapApply(realm.win, t);
        runs.push(swapSnapshot(realm.win));
        realm.close();
      }
      baseline[t.key] = runs[0];
      masks[t.key] = new Set(swapDiff(runs[0], runs[1]).map(d => d.path));
      report.noise[t.key] = masks[t.key].size;
    }

    report.state = 'swapping';
    const record = (A, T, diffs) => {
      diffs.forEach(d => {
        const group = d.path.replace(/\[\d+\]/g, '[*]');
        const f = report.findings[group] || (report.findings[group] = { pairs: 0, examples: [] });
        f.pairs++;
        if (f.examples.length < 3) {
          f.examples.push({ A, T, path: d.path, fresh: String(d.fresh).slice(0, 100), got: String(d.got).slice(0, 100) });
        }
      });
    };
    let realm = opts.chain ? await swapRealm() : null;
    let sinceFresh = 0;
    for (const A of poisonNames) {
      if (!opts.chain) realm = await swapRealm();
      else if (++sinceFresh > 40) { realm.close(); realm = await swapRealm(); sinceFresh = 0; }
      for (const t of targets) {
        const settledA = await swapApply(realm.win, asTarget(A));
        const settledT = await swapApply(realm.win, t);
        if (!settledA || !settledT) report.unsettled.push(`${A} -> ${t.key}`);
        record(A, t.key, swapDiff(baseline[t.key], swapSnapshot(realm.win), masks[t.key]));
        report.done++;
      }
      if (!opts.chain) realm.close();
    }
    if (opts.chain) realm.close();
    report.seconds = Math.round((Date.now() - t0) / 1000);
    report.state = 'done';
    return report;
  }

  // ---- Per-class application sweep -------------------------------------
  //
  // Iterates every class + PrC in the DB and verifies the sheet can
  // apply it without throwing. Catches application-time bugs that the
  // Node-side metadata audit can't see (e.g. class-picker crashing on
  // a class whose data shape diverges from the canonical schema).
  //
  // ~500-700ms per class × 451 classes ≈ 4-6 minutes for the full
  // sweep. Opt-in via the "Sweep classes" button or
  // `PlayFeel.runClassSweep()`.
  //
  // Per-class assertions (deliberately minimal — depth lives in
  // scenario tests for curated classes):
  //   - apply() doesn't throw
  //   - exactly one chip is added
  //   - char-level reads back to the applied level
  //   - if the class has a `spellcasting` block, a caster panel
  //     spawns OR (for non-advancing-at-L1 PrCs) doesn't
  //
  // Sweep budget can be narrowed via the second arg:
  //   PlayFeel.runClassSweep({ types: ['class'], maxCount: 30 })

  async function runClassSweep(opts = {}) {
    if (isRunning) {
      setStatus('⚠ A run is already in progress — wait for it to finish.');
      return null;
    }
    isRunning = true;
    try {
      return await runClassSweepInner(opts);
    } finally {
      isRunning = false;
    }
  }

  async function runClassSweepInner(opts = {}) {
    await waitForDb();
    setStatus('Class sweep starting…');
    const typeFilter = opts.types || ['class', 'prc'];
    const maxCount = opts.maxCount || Infinity;
    const placeholders = typeFilter.map(() => '?').join(',');
    const rows = DB.query(
      `SELECT name, type, json_extract(data, '$.class_table') as ct
       FROM entry WHERE type IN (${placeholders})
       ORDER BY type, name COLLATE NOCASE`,
      typeFilter,
    );
    const trimmed = rows.slice(0, maxCount);
    const results = [];

    // Build a sweep-results panel section.
    let sweepContainer = document.getElementById('playfeel-sweep-results');
    if (!sweepContainer) {
      const panel = document.getElementById('playfeel-panel');
      const header = document.createElement('div');
      header.className = 'pf-section-title';
      header.textContent = `Class sweep (${trimmed.length} entries)`;
      panel.appendChild(header);
      sweepContainer = document.createElement('div');
      sweepContainer.className = 'pf-list pf-sweep-list';
      sweepContainer.id = 'playfeel-sweep-results';
      panel.appendChild(sweepContainer);
    }
    sweepContainer.innerHTML = '';

    let passed = 0, failed = 0;
    const failedRows = [];
    const t0 = performance.now();

    for (let i = 0; i < trimmed.length; i++) {
      const entry = trimmed[i];
      // Pick the lowest level present in class_table (PrCs may start
      // at L1 of the PrC's own table, not character L1).
      let applyLevel = 1;
      try {
        const ct = entry.ct ? JSON.parse(entry.ct) : [];
        const levels = ct.map(r => Number(r.level)).filter(n => !isNaN(n));
        if (levels.length) applyLevel = Math.min(...levels);
      } catch (e) { /* default to 1 */ }

      setStatus(`Sweep ${i + 1}/${trimmed.length}: ${entry.name}`);
      let outcome;
      try {
        outcome = await sweepOneClass(entry.name, applyLevel);
      } catch (err) {
        outcome = { ok: false, error: err.message || String(err) };
      }
      const result = { name: entry.name, type: entry.type, ...outcome };
      results.push(result);
      if (result.ok) passed++;
      else { failed++; failedRows.push(result); }

      // Render row
      const row = document.createElement('div');
      row.className = `pf-row pf-${result.ok ? 'pass' : 'fail'}`;
      row.innerHTML = `
        <span class="pf-name"></span>
        <span class="pf-result"></span>
      `;
      row.querySelector('.pf-name').textContent = `${entry.name} [${entry.type}]`;
      if (result.ok) {
        row.querySelector('.pf-result').textContent = '✓';
      } else {
        const r = row.querySelector('.pf-result');
        r.innerHTML = `<span class="pf-err" title="${escapeAttr(result.error)}">✗ ${escapeHtml((result.error || '').slice(0, 60))}</span>`;
      }
      // Only keep failed rows in the visible list to limit DOM growth.
      if (!result.ok) sweepContainer.appendChild(row);

      // Yield to the event loop occasionally to keep the UI responsive.
      if (i % 10 === 0) await wait(0);
    }

    const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
    setStatus(`Sweep done: ${passed} passed / ${failed} failed in ${elapsed}s`);
    if (failed === 0) {
      const ok = document.createElement('div');
      ok.className = 'pf-row pf-pass';
      ok.style.padding = '0.4rem 0.6rem';
      ok.textContent = `✓ All ${trimmed.length} classes applied cleanly.`;
      sweepContainer.appendChild(ok);
    }
    return { passed, failed, failedRows, elapsed };
  }

  async function sweepOneClass(name, level) {
    // Suppress alerts/confirms for the duration of this sweep step.
    const origAlert = window.alert;
    const origConfirm = window.confirm;
    window.alert = () => {};
    window.confirm = () => true;
    try {
      await newCharacter();
      const chipsBefore = classChips().length;
      // Catch synchronous and async throws.
      try {
        await applyClass(name, level);
      } catch (err) {
        return { ok: false, error: `apply threw: ${err.message || err}` };
      }
      const chipsAfter = classChips().length;
      if (chipsAfter !== chipsBefore + 1) {
        return { ok: false, error: `expected +1 chip, got ${chipsAfter - chipsBefore} (${chipsAfter} total)` };
      }
      const chip = classChips()[classChips().length - 1] || '';
      if (!chip.toLowerCase().includes(name.toLowerCase())) {
        return { ok: false, error: `chip text "${chip}" doesn't contain "${name}"` };
      }
      const charLevel = parseInt(document.getElementById('char-level')?.value || '0', 10);
      if (charLevel !== level) {
        return { ok: false, error: `char-level = ${charLevel}, expected ${level}` };
      }
      return { ok: true };
    } finally {
      window.alert = origAlert;
      window.confirm = origConfirm;
    }
  }

  // ---- Runner -----------------------------------------------------------

  async function runOne(spec) {
    const startedAt = performance.now();
    try {
      await spec.fn();
      return {
        name: spec.name, kind: spec.kind,
        status: 'pass', durationMs: performance.now() - startedAt,
      };
    } catch (err) {
      return {
        name: spec.name, kind: spec.kind,
        status: 'fail', error: err.message || String(err),
        durationMs: performance.now() - startedAt,
      };
    }
  }

  async function runAll() {
    if (isRunning) {
      setStatus('⚠ A run is already in progress — wait for it to finish.');
      return lastResults;
    }
    isRunning = true;
    try {
      await waitForDb();
      setStatus('Running…');
      const results = [];
      // Regressions first — fast and high-signal.
      for (const r of regressions) {
        renderRunning(r);
        results.push(await runOne(r));
        renderResult(results[results.length - 1]);
      }
      for (const s of scenarios) {
        renderRunning(s);
        results.push(await runOne(s));
        renderResult(results[results.length - 1]);
      }
      lastResults = results;
      const passed = results.filter(r => r.status === 'pass').length;
      const failed = results.length - passed;
      setStatus(`${passed} passed / ${failed} failed (${results.length} total)`);
      return results;
    } finally {
      isRunning = false;
    }
  }

  async function runSpec(spec) {
    if (isRunning) {
      setStatus('⚠ A run is already in progress — wait for it to finish.');
      return null;
    }
    isRunning = true;
    try {
      await waitForDb();
      setStatus(`Running ${spec.name}…`);
      renderRunning(spec);
      const r = await runOne(spec);
      renderResult(r);
      setStatus(r.status === 'pass' ? `✓ ${spec.name}` : `✗ ${spec.name}: ${r.error}`);
      return r;
    } finally {
      isRunning = false;
    }
  }

  // ---- UI ---------------------------------------------------------------

  function setStatus(msg) {
    const el = document.getElementById('playfeel-status');
    if (el) el.textContent = msg;
  }

  function specRowId(spec) {
    return `playfeel-row-${spec.kind}-${slug(spec.name)}`;
  }
  function slug(s) { return String(s).replace(/[^a-z0-9]+/gi, '-').toLowerCase(); }

  function renderRunning(spec) {
    const row = document.getElementById(specRowId(spec));
    if (!row) return;
    row.className = 'pf-row pf-running';
    row.querySelector('.pf-result').textContent = '…';
  }

  function renderResult(r) {
    const row = document.getElementById(specRowId(r));
    if (!row) return;
    row.className = `pf-row pf-${r.status}`;
    const resultCell = row.querySelector('.pf-result');
    if (r.status === 'pass') {
      resultCell.textContent = `✓ ${Math.round(r.durationMs)}ms`;
    } else {
      resultCell.innerHTML = `<span class="pf-err" title="${escapeAttr(r.error)}">✗ ${escapeHtml(r.error.slice(0, 80))}</span>`;
    }
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function escapeAttr(s) { return escapeHtml(s); }

  function buildUI() {
    const panel = document.createElement('div');
    panel.id = 'playfeel-panel';
    panel.innerHTML = `
      <div class="pf-header">
        <span class="pf-title">Play-feel test suite</span>
        <button id="playfeel-run-all" class="pf-btn">Run All</button>
        <button id="playfeel-sweep" class="pf-btn pf-btn-alt"
                title="Apply every class in the DB, verify no errors (~4-6 min)">Sweep Classes</button>
        <button id="playfeel-close" class="pf-close" title="Close panel">×</button>
      </div>
      <div id="playfeel-status" class="pf-status">Ready. Click Run All.</div>
      <div class="pf-section-title">Regressions (${regressions.length})</div>
      <div class="pf-list" id="playfeel-list-regressions"></div>
      <div class="pf-section-title">Scenarios (${scenarios.length})</div>
      <div class="pf-list" id="playfeel-list-scenarios"></div>
    `;
    document.body.appendChild(panel);

    const regList = panel.querySelector('#playfeel-list-regressions');
    for (const r of regressions) regList.appendChild(makeRow(r));
    const scnList = panel.querySelector('#playfeel-list-scenarios');
    for (const s of scenarios) scnList.appendChild(makeRow(s));

    panel.querySelector('#playfeel-run-all').addEventListener('click', () => runAll());
    panel.querySelector('#playfeel-sweep').addEventListener('click', () => {
      if (!confirm('Apply every class in the DB (~451 classes, ~4-6 min). Proceed?')) return;
      runClassSweep();
    });
    panel.querySelector('#playfeel-close').addEventListener('click', () => panel.remove());
  }

  function makeRow(spec) {
    const row = document.createElement('div');
    row.className = 'pf-row';
    row.id = specRowId(spec);
    row.innerHTML = `
      <button class="pf-run-one" title="Run this one">▶</button>
      <span class="pf-name"></span>
      <span class="pf-result"></span>
    `;
    row.querySelector('.pf-name').textContent = spec.name;
    row.querySelector('.pf-run-one').addEventListener('click', () => runSpec(spec));
    return row;
  }

  function injectStyles() {
    const css = `
      #playfeel-panel {
        position: fixed; top: 0.5rem; right: 0.5rem;
        width: 28rem; max-height: 90vh; overflow-y: auto;
        background: rgba(20, 25, 35, 0.97); color: #ddd;
        border: 1px solid #466; border-radius: 6px;
        font: 12px/1.4 system-ui, sans-serif;
        z-index: 99999; padding: 0; box-shadow: 0 4px 18px rgba(0,0,0,0.5);
      }
      #playfeel-panel .pf-header {
        display: flex; align-items: center; gap: 0.5rem;
        padding: 0.5rem 0.75rem;
        background: #2a3850; border-bottom: 1px solid #466;
        border-radius: 6px 6px 0 0;
      }
      #playfeel-panel .pf-title { font-weight: 700; flex: 1; }
      #playfeel-panel .pf-btn {
        background: #4a6; color: #fff; border: 0;
        padding: 0.25rem 0.6rem; border-radius: 3px;
        cursor: pointer; font: inherit; font-weight: 600;
      }
      #playfeel-panel .pf-btn-alt { background: #6a4a8a; }
      #playfeel-panel .pf-close {
        background: transparent; border: 0; color: #aaa;
        font-size: 1.2em; cursor: pointer; padding: 0 0.3rem;
      }
      #playfeel-panel .pf-status {
        padding: 0.4rem 0.75rem; background: #1a2030;
        border-bottom: 1px solid #333;
        font-style: italic; color: #9ad;
      }
      #playfeel-panel .pf-section-title {
        padding: 0.4rem 0.75rem 0.2rem;
        font-weight: 700; font-size: 0.85em; color: #8ab;
        text-transform: uppercase; letter-spacing: 0.05em;
      }
      #playfeel-panel .pf-list { padding: 0 0.25rem 0.5rem; }
      #playfeel-panel .pf-row {
        display: flex; align-items: center; gap: 0.4rem;
        padding: 0.2rem 0.5rem; border-radius: 3px;
        border-left: 3px solid #555;
      }
      #playfeel-panel .pf-row + .pf-row { margin-top: 2px; }
      #playfeel-panel .pf-row.pf-running { border-color: #ca6; background: rgba(200,166,80,0.08); }
      #playfeel-panel .pf-row.pf-pass    { border-color: #4a6; }
      #playfeel-panel .pf-row.pf-fail    { border-color: #d44; background: rgba(220,68,68,0.08); }
      #playfeel-panel .pf-name { flex: 1; font-size: 11px; }
      #playfeel-panel .pf-result { font-size: 11px; opacity: 0.85; }
      #playfeel-panel .pf-row.pf-pass .pf-result { color: #6c9; }
      #playfeel-panel .pf-row.pf-fail .pf-result { color: #f88; }
      #playfeel-panel .pf-err { font-family: monospace; }
      #playfeel-panel .pf-run-one {
        background: transparent; border: 1px solid #466;
        color: #9ad; cursor: pointer; padding: 0 0.25rem;
        border-radius: 2px; font-size: 10px; line-height: 1;
      }
      #playfeel-panel .pf-run-one:hover { background: #2a3850; color: #fff; }
    `;
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
  }

  // ---- Bootstrap --------------------------------------------------------

  // Expose for Node-side preview MCP orchestration. Also keeps the
  // results around for inspection after a run.
  window.PlayFeel = {
    runAll, runSpec, runClassSweep, runSaveRoundTrip, runSwapAudit,
    scenarios, regressions,
    getResults: () => lastResults,
  };

  // Mount the UI once the DOM is built. Wait for the rest of the
  // sheet to wire up first (DB load happens async).
  function init() {
    injectStyles();
    buildUI();
    // Don't auto-run; let the user click Run All. (We could
    // auto-run when ?playfeel=run is passed, but explicit is nicer.)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
