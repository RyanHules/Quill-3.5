// D&D 3.5 Edition Rules Data

const DND35 = {
  // Safe math expression evaluator for misc modifier boxes
  // Supports: +, -, *, / and parentheses. Returns integer result or 0.
  evalExpr(str) {
    if (!str || typeof str !== 'string') return parseInt(str) || 0;
    const s = str.replace(/\s/g, '');
    if (/^-?\d+$/.test(s)) return parseInt(s);
    // Only allow digits, operators, parens, decimal points
    if (!/^[\d+\-*/().]+$/.test(s)) return 0;
    try {
      const result = Function('"use strict"; return (' + s + ')')();
      return isFinite(result) ? Math.floor(result) : 0;
    } catch { return 0; }
  },

  // Ability score modifier calculation
  abilityModifier(score) {
    if (score === null || score === undefined || score === '') return 0;
    return Math.floor((parseInt(score) - 10) / 2);
  },

  // Standard D&D 3.5 skills with key ability and whether they can be
  // used untrained. Kept ALPHABETICAL by display name (Knowledge
  // subtypes grouped, "The Planes" filed under P). IMPORTANT: skills.js
  // now saves/loads BY NAME (with a LEGACY_SKILL_ORDER index fallback for
  // pre-2026-07-01 saves), so this array may be reordered freely WITHOUT
  // breaking existing saves — but if you reorder, DO NOT edit
  // LEGACY_SKILL_ORDER in skills.js (it is a frozen snapshot of the old
  // index order that nameless saves depend on).
  skills: [
    { name: "Appraise", ability: "INT", untrained: true, armorPenalty: false },
    { name: "Autohypnosis", ability: "WIS", untrained: false, armorPenalty: false },
    { name: "Balance", ability: "DEX", untrained: true, armorPenalty: true },
    { name: "Bluff", ability: "CHA", untrained: true, armorPenalty: false },
    { name: "Climb", ability: "STR", untrained: true, armorPenalty: true },
    { name: "Concentration", ability: "CON", untrained: true, armorPenalty: false },
    { name: "Control Shape", ability: "WIS", untrained: false, armorPenalty: false },
    { name: "Craft", ability: "INT", untrained: true, armorPenalty: false, hasSubtype: true, editableSubtype: true },
    { name: "Decipher Script", ability: "INT", untrained: false, armorPenalty: false },
    { name: "Diplomacy", ability: "CHA", untrained: true, armorPenalty: false },
    { name: "Disable Device", ability: "INT", untrained: false, armorPenalty: false },
    { name: "Disguise", ability: "CHA", untrained: true, armorPenalty: false },
    { name: "Escape Artist", ability: "DEX", untrained: true, armorPenalty: true },
    { name: "Forgery", ability: "INT", untrained: true, armorPenalty: false },
    { name: "Gather Information", ability: "CHA", untrained: true, armorPenalty: false },
    { name: "Handle Animal", ability: "CHA", untrained: false, armorPenalty: false },
    { name: "Heal", ability: "WIS", untrained: true, armorPenalty: false },
    { name: "Hide", ability: "DEX", untrained: true, armorPenalty: true },
    { name: "Iaijutsu Focus", ability: "CHA", untrained: false, armorPenalty: false },
    { name: "Intimidate", ability: "CHA", untrained: true, armorPenalty: false },
    { name: "Jump", ability: "STR", untrained: true, armorPenalty: true },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "Arcana" },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "Arch. & Eng." },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "Dungeoneering" },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "Geography" },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "History" },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "Local" },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "Nature" },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "Nobility" },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "The Planes" },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "Psionics" },
    { name: "Knowledge", ability: "INT", untrained: false, armorPenalty: false, hasSubtype: true, subtypeLabel: "Religion" },
    { name: "Listen", ability: "WIS", untrained: true, armorPenalty: false },
    { name: "Lucid Dreaming", ability: "WIS", untrained: false, armorPenalty: false },
    { name: "Martial Lore", ability: "INT", untrained: false, armorPenalty: false },
    { name: "Move Silently", ability: "DEX", untrained: true, armorPenalty: true },
    { name: "Open Lock", ability: "DEX", untrained: false, armorPenalty: false },
    { name: "Perform", ability: "CHA", untrained: true, armorPenalty: false, hasSubtype: true, editableSubtype: true },
    { name: "Profession", ability: "WIS", untrained: false, armorPenalty: false, hasSubtype: true, editableSubtype: true },
    { name: "Psicraft", ability: "INT", untrained: false, armorPenalty: false },
    { name: "Ride", ability: "DEX", untrained: true, armorPenalty: false },
    { name: "Search", ability: "INT", untrained: true, armorPenalty: false },
    { name: "Sense Motive", ability: "WIS", untrained: true, armorPenalty: false },
    { name: "Sleight of Hand", ability: "DEX", untrained: false, armorPenalty: true },
    { name: "Speak Language", ability: "NONE", untrained: false, armorPenalty: false },
    { name: "Spellcraft", ability: "INT", untrained: false, armorPenalty: false },
    { name: "Spot", ability: "WIS", untrained: true, armorPenalty: false },
    { name: "Survival", ability: "WIS", untrained: true, armorPenalty: false },
    { name: "Swim", ability: "STR", untrained: true, armorPenalty: true, doubleArmorPenalty: true },
    { name: "Truespeak", ability: "INT", untrained: false, armorPenalty: false },
    { name: "Tumble", ability: "DEX", untrained: false, armorPenalty: true },
    { name: "Use Magic Device", ability: "CHA", untrained: false, armorPenalty: false },
    { name: "Use Psionic Device", ability: "CHA", untrained: false, armorPenalty: false },
    { name: "Use Rope", ability: "DEX", untrained: true, armorPenalty: false },
  ],

  // Table 9-2: Carrying Loads (PHB p.162)
  // Light load = no penalties; use worse of armor or load penalties (don't stack)
  carryingLoads: {
    light:  { maxDex: Infinity, checkPenalty: 0 },
    medium: { maxDex: 3, checkPenalty: -3 },
    heavy:  { maxDex: 1, checkPenalty: -6 },
  },

  // Determine load category from total weight and STR-based capacity
  getLoadCategory(totalWeight, capacity) {
    if (totalWeight <= capacity[0]) return "light";
    if (totalWeight <= capacity[1]) return "medium";
    return "heavy";
  },

  // ---- Companion progression tables --------------------------------
  //
  // Canonical level-based stat adjustments for the four companion
  // types. Indexed by effective master level (1-20). Each entry is
  // the cumulative bonus AT THAT LEVEL (so consult once with the
  // effective level — no need to sum across rows).
  //
  // Used by companion.js's auto-computed "Progression" info panel
  // and (Phase 2) by the auto-fill of stat fields.
  //
  // Sources: PHB Table 5-1 (p.36 Animal Companion), p.53 sidebar
  // (Wizard/Sorcerer Familiar), Table 3-9 (p.45 Paladin Mount).

  // Returns null when level is outside the valid range for that
  // companion type (e.g. paladin mount before level 5).
  companionProgressions: {
    animal_companion: [
      // level, bonusHD, naAdj, abilityAdj (Str AND Dex), bonusTricks, specials
      { lvlMin: 1,  lvlMax: 2,  bonusHD:  0, naAdj:  0, abilityAdj: 0, bonusTricks: 1,
        specials: ['Link', 'Share Spells'] },
      { lvlMin: 3,  lvlMax: 5,  bonusHD:  2, naAdj:  2, abilityAdj: 1, bonusTricks: 2,
        specials: ['Evasion'] },
      { lvlMin: 6,  lvlMax: 8,  bonusHD:  4, naAdj:  4, abilityAdj: 2, bonusTricks: 3,
        specials: ['Devotion'] },
      { lvlMin: 9,  lvlMax: 11, bonusHD:  6, naAdj:  6, abilityAdj: 3, bonusTricks: 4,
        specials: ['Multiattack'] },
      { lvlMin: 12, lvlMax: 14, bonusHD:  8, naAdj:  8, abilityAdj: 4, bonusTricks: 5,
        specials: [] },
      { lvlMin: 15, lvlMax: 17, bonusHD: 10, naAdj: 10, abilityAdj: 5, bonusTricks: 6,
        specials: ['Improved Evasion'] },
      { lvlMin: 18, lvlMax: 20, bonusHD: 12, naAdj: 12, abilityAdj: 6, bonusTricks: 7,
        specials: [] },
    ],
    familiar: [
      // level, naAdj, intMin, specials (cumulative; abilities are gained
      // at the listed level, persist thereafter)
      { lvlMin: 1,  lvlMax: 2,  naAdj:  1, intMin: 6,
        specials: ['Alertness', 'Improved Evasion', 'Share Spells', 'Empathic Link'] },
      { lvlMin: 3,  lvlMax: 4,  naAdj:  2, intMin: 7,
        specials: ['Deliver Touch Spells'] },
      { lvlMin: 5,  lvlMax: 6,  naAdj:  3, intMin: 8,
        specials: ['Speak with Master'] },
      { lvlMin: 7,  lvlMax: 8,  naAdj:  4, intMin: 9,
        specials: ['Speak with Animals of Its Kind'] },
      { lvlMin: 9,  lvlMax: 10, naAdj:  5, intMin: 10, specials: [] },
      { lvlMin: 11, lvlMax: 12, naAdj:  6, intMin: 11,
        specials: ['Spell Resistance (5 + master level)'] },
      { lvlMin: 13, lvlMax: 14, naAdj:  7, intMin: 12,
        specials: ['Scry on Familiar'] },
      { lvlMin: 15, lvlMax: 16, naAdj:  8, intMin: 13, specials: [] },
      { lvlMin: 17, lvlMax: 18, naAdj:  9, intMin: 14, specials: [] },
      { lvlMin: 19, lvlMax: 20, naAdj: 10, intMin: 15, specials: [] },
    ],
    special_mount: [
      // Paladin mount only kicks in at L5+. Returns null below L5.
      { lvlMin: 5,  lvlMax: 7,  bonusHD: 2, naAdj:  4, strAdj: 1, intMin: 6,
        specials: ['Empathic Link', 'Improved Evasion', 'Share Spells',
                   'Share Saving Throws'] },
      { lvlMin: 8,  lvlMax: 10, bonusHD: 4, naAdj:  6, strAdj: 2, intMin: 7,
        specials: ['Improved Speed'] },
      { lvlMin: 11, lvlMax: 14, bonusHD: 6, naAdj:  8, strAdj: 3, intMin: 8,
        specials: ['Command Creatures of Its Kind'] },
      { lvlMin: 15, lvlMax: 20, bonusHD: 8, naAdj: 10, strAdj: 4, intMin: 9,
        specials: ['Spell Resistance (5 + master level)'] },
    ],
    // Cohort progression isn't a stat block — Leadership (PHB p.97)
    // grants a cohort whose max level is the leader's level - 2.
    // We expose only the cap rule; the cohort is itself a character
    // and its sheet is built separately.
    cohort: null,
  },

  // Look up the progression row for a given type + effective level.
  // Returns null when the level is below the type's threshold.
  getCompanionProgression(type, effectiveLevel) {
    const table = this.companionProgressions[type];
    if (!Array.isArray(table)) return null;
    for (const row of table) {
      if (effectiveLevel >= row.lvlMin && effectiveLevel <= row.lvlMax) {
        return row;
      }
    }
    // Above L20: clamp to the last row (epic rules vary).
    if (effectiveLevel > 20) return table[table.length - 1];
    return null;
  },

  // ============================================================
  // Creature type → BAB / save / hit-die / skill table
  // ============================================================
  //
  // Per the SRD's "Creature Types" section: each type has a fixed BAB
  // progression (full / 3/4 / 1/2), a set of good saves (those without
  // are "poor"), a hit die size, and a per-HD skill point base. Used
  // by companion.js's AUTO mode to recompute BAB / saves / skills
  // when bonus HD are stacked onto a base creature (animal companion
  // / paladin mount).
  //
  // The `parseCreatureType` helper strips parenthesized subtype lists
  // ("Animal (Aquatic)" → "Animal") so the table only needs one row
  // per primary type.

  creatureTypes: {
    // Format: [babPerHd, [goodSaves], hitDieSize, skillBase]
    // babPerHd: 1 (full), 0.75 (3/4), 0.5 (1/2)
    // skillBase: per-HD addition; the FIRST HD also gets ×4 multiplier
    //   per MM ("a creature with racial hit dice gains skill points as
    //   if it were a 1st-level character...").
    Aberration:         { bab: 0.75, goodSaves: ['Will'],        hd: 8,  skillBase: 2 },
    Animal:             { bab: 0.75, goodSaves: ['Fort', 'Ref'], hd: 8,  skillBase: 2 },
    Construct:          { bab: 0.75, goodSaves: [],              hd: 10, skillBase: 2 },
    Deathless:          { bab: 0.5,  goodSaves: ['Will'],        hd: 12, skillBase: 4 },
    Dragon:             { bab: 1,    goodSaves: ['Fort','Ref','Will'], hd: 12, skillBase: 6 },
    Elemental:          { bab: 0.75, goodSaves: ['Fort'],        hd: 8,  skillBase: 2 },
    Fey:                { bab: 0.5,  goodSaves: ['Ref', 'Will'], hd: 6,  skillBase: 6 },
    Giant:              { bab: 0.75, goodSaves: ['Fort'],        hd: 8,  skillBase: 2 },
    Humanoid:           { bab: 0.75, goodSaves: ['Ref'],         hd: 8,  skillBase: 2 },
    'Magical Beast':    { bab: 1,    goodSaves: ['Fort', 'Ref'], hd: 10, skillBase: 2 },
    'Monstrous Humanoid': { bab: 1,  goodSaves: ['Ref', 'Will'], hd: 8,  skillBase: 2 },
    Ooze:               { bab: 0.75, goodSaves: [],              hd: 10, skillBase: 2 },
    Outsider:           { bab: 1,    goodSaves: ['Fort','Ref','Will'], hd: 8,  skillBase: 8 },
    Plant:              { bab: 0.75, goodSaves: ['Fort'],        hd: 8,  skillBase: 2 },
    Shapechanger:       { bab: 0.75, goodSaves: ['Fort', 'Ref'], hd: 8,  skillBase: 2 },
    Undead:             { bab: 0.5,  goodSaves: ['Will'],        hd: 12, skillBase: 4 },
    Vermin:             { bab: 0.75, goodSaves: ['Fort'],        hd: 8,  skillBase: 2 },
  },

  // Strip parenthesized subtype list ("Animal (Aquatic)" → "Animal"),
  // titlecase the result, and return the primary type. Returns null
  // for unrecognized types (e.g. the one Outsider variant typed as
  // "Construct, Outsider (Lawful)" — caller falls back to no recomputation).
  parseCreatureType(raw) {
    if (!raw) return null;
    const primary = String(raw).split(/[,(]/)[0].trim().toLowerCase();
    // Case-insensitive: some races store "outsider", and missing here silently
    // dropped their racial Hit Dice (Frost Folk, Domovoi: BAB 0 and no racial row).
    return Object.keys(this.creatureTypes).find(t => t.toLowerCase() === primary) || null;
  },

  // BAB at the given total HD for the type's progression. Floor as
  // per SRD (a 3/4-BAB creature with 4 HD has BAB +3, not +3.5).
  creatureBABAtHD(type, hd) {
    const info = this.creatureTypes[type];
    if (!info || !hd) return 0;
    return Math.floor(info.bab * hd);
  },

  // Base save at the given HD for the type. Good save = floor(HD/2)+2;
  // poor save = floor(HD/3). Per SRD Table 3-1 ("Base Save and Base
  // Attack Bonus" — applies to all creature racial HD as well as
  // class levels).
  creatureSaveAtHD(type, hd, which /* 'Fort' | 'Ref' | 'Will' */) {
    const info = this.creatureTypes[type];
    if (!info || !hd) return 0;
    const isGood = info.goodSaves.includes(which);
    return isGood ? Math.floor(hd / 2) + 2 : Math.floor(hd / 3);
  },

  // Map a creature type to the BAB / save PROGRESSION LABELS that
  // class-picker's multiclass aggregate consumes ('good' / 'average' /
  // 'poor'). Lets a creature's racial Hit Dice be injected as a synthetic
  // class row that pools with class levels through the SAME BAB/save math
  // (so the +2 good-save base is granted once per save type, etc.). BAB
  // factor 1 → good (full), 0.75 → average (3/4), 0.5 → poor (1/2); each
  // of Fort/Ref/Will is 'good' when listed in the type's goodSaves, else
  // 'poor'. Accepts a raw type ("Humanoid (Goblinoid)") or a clean one
  // ("Monstrous Humanoid"); returns null for unrecognized types. The
  // single-block BAB/save this produces matches creatureBABAtHD /
  // creatureSaveAtHD for the same HD count.
  creatureTypeToProg(rawType) {
    const type = this.parseCreatureType(rawType);
    if (!type) return null;
    const info = this.creatureTypes[type];
    const bab = info.bab >= 1 ? 'good' : info.bab >= 0.75 ? 'average' : 'poor';
    const sv = (w) => info.goodSaves.includes(w) ? 'good' : 'poor';
    return { bab, fort: sv('Fort'), ref: sv('Ref'), will: sv('Will') };
  },

  // The BAB and base save formulas, counted in levels or in Hit Dice.
  progressionFormulas: {
    bab: {
      good: n => n,
      average: n => Math.floor(n * 3 / 4),
      poor: n => Math.floor(n / 2),
    },
    save: { good: n => 2 + Math.floor(n / 2), poor: n => Math.floor(n / 3) },
  },

  // A number as a table prints it. "+6/+1" is +6; the iteratives follow from it.
  printedCell(v) {
    const m = String(v == null ? '' : v).replace(/[–−]/g, '-').match(/-?\d+/);
    return m ? parseInt(m[0], 10) : null;
  },

  // What an ordinary class's table row prints beyond its progressions, per stat. Zero
  // on nearly every row. A few classes really print a cell off the formula (Illithid
  // Savant's Fort +4 at 10th), and the printed number wins (Ryan, 2026-10-31).
  printedOffset(row, level, prog) {
    const out = { bab: 0, fort: 0, ref: 0, will: 0 };
    const { bab, save } = this.progressionFormulas;
    for (const stat of Object.keys(out)) {
      const value = this.printedCell(row && row[stat]);
      const f = (stat === 'bab' ? bab : save)[(prog && prog[stat]) || ''];
      if (value != null && f) out[stat] = value - f(Number(level));
    }
    return out;
  },

  // A MONSTER CLASS prints a Hit Dice column because its levels are not Hit
  // Dice: Mind Flayer 15 is 8d8 (Savage Species Table A-35). That column is the
  // marker. A natural armor or ability row is not: Dragon Shaman and the racial
  // classes have those, and no Hit Dice of their own to count.
  //
  // Every printed BAB and base save on these tables is the ordinary formula
  // counted in Hit Dice (67 of 67 classes at final level, 3,063 of 3,068 cells at
  // any level, checked against the books). So the TABLE says which progression
  // each one is, and the progression labels do not: Mind Flayer's say poor for
  // all four, where its table is average / poor / poor / good. The five cells
  // off the formula really are printed that way (Minotaur 2-3 Fort, Ghoul/Ghast
  // 6-7 BAB, Mohrg 11 BAB), so a row carries `offset`, the printed number minus
  // the formula, which keeps the book's number exact.
  //
  // Returns null for any other class, else:
  //   prog       { bab, fort, ref, will } as 'good' / 'average' / 'poor'
  //   fractional true when the class never reaches a whole Hit Die (Grig)
  //   at(level)  { hd, gained, printed: {bab, ...}, offset: {bab, ...} }
  //              `gained` is true when that level grants a Hit Die.
  // `hints` only settles BAB at 1-2 HD, where average and poor print the same
  // number: creature type first, then the label. Type never decides anything the
  // table can, because it is wrong for some tables: `creatureTypes` lists Fort
  // as the Elemental good save, and the air and fire elementals print Ref.
  //
  // A RACIAL CLASS (Complete Psionic, Drow of the Underdark, Monster Manual IV) prints
  // no numbers at all. Its BAB and saves come from the standard class levels it grants,
  // and it adds its own only at the levels that grant a racial Hit Die (Ryan,
  // 2026-10-31), which its Special column names: "Racial Hit Die (2d8)". Those use the
  // race's creature type, passed as `hints.creatureType`. Most never grant one, so they
  // add nothing. `hints.name` is what marks them: there is no other signal in the rows.
  monsterClassPool(classTable, hints) {
    const table = (Array.isArray(classTable) ? classTable : [])
      .filter(r => r && typeof r === 'object');
    if (!table.length) return null;
    const racial = /\bracial class\b/i.test((hints && hints.name) || '');
    if (!racial && !table.some(r => r.hit_dice != null)) return null;
    const hdOf = (r) => {
      if (r.hit_dice != null) return this.parseHitDieCount(r.hit_dice);
      const m = String(r.special || '').match(/racial hit die \((\d+)d\d+\)/i);
      return m ? parseInt(m[1], 10) : null;
    };
    const { bab: BAB, save: SAVE } = this.progressionFormulas;
    const FORMULAS = { bab: BAB, fort: SAVE, ref: SAVE, will: SAVE };
    const STATS = Object.keys(FORMULAS);
    const cell = (v) => this.printedCell(v);

    const last = table[table.length - 1];
    const lastHD = table.reduce((n, r) => Math.max(n, hdOf(r) || 0), 0);
    const typeProg = hints && hints.creatureType
      ? this.creatureTypeToProg(hints.creatureType) : null;
    const prog = {};
    for (const stat of STATS) {
      const printed = cell(last[stat]);
      if (racial) {
        prog[stat] = lastHD && typeProg ? typeProg[stat] : null;
        continue;
      }
      const fits = Object.keys(FORMULAS[stat])
        .filter(c => FORMULAS[stat][c](lastHD) === printed);
      prog[stat] = fits.length > 1
        ? [typeProg && typeProg.bab, hints && hints.babLabel]
            .find(c => fits.includes(c)) || fits[fits.length - 1]
        : (fits[0] || null);
    }

    const rows = new Map();
    let prevHD = 0;
    for (const r of table) {
      const hd = hdOf(r) || prevHD;
      const printed = {}, offset = {};
      for (const stat of STATS) {
        const formula = prog[stat] && hd > 0 ? FORMULAS[stat][prog[stat]](hd) : 0;
        const value = cell(r[stat]);
        printed[stat] = value == null ? formula : value;
        offset[stat] = value == null ? 0 : value - formula;
      }
      rows.set(Number(r.level), { hd, gained: hd > prevHD, printed, offset });
      prevHD = hd;
    }
    const NONE = {
      hd: 0, gained: false,
      printed: { bab: 0, fort: 0, ref: 0, will: 0 },
      offset: { bab: 0, fort: 0, ref: 0, will: 0 },
    };
    const finalLevel = Math.max(...rows.keys());
    return {
      prog,
      racial,
      fractional: /^\s*1\s*\/\s*\d+/.test(String(last.hit_dice)),
      // A level past the table keeps the final numbers and grants nothing new.
      at(level) {
        const l = Number(level);
        if (rows.has(l)) return rows.get(l);
        if (l > finalLevel) return Object.assign({}, rows.get(finalLevel), { gained: false });
        return NONE;
      },
    };
  },

  // What a printed line says about spell resistance: { base, per }, where per is
  // 'level' (N + class level), 'hd' (N + Hit Dice) or null (a flat N). Null when the
  // line names the ability without a number ("+2 Str, spell resistance"), which is what
  // sends a caller on to the class feature's text.
  //
  // The wording is the book's, in all its variety: "equal to 7 + class level", "equal to
  // its class level +8", "is equal to 5 + class level", "11 + its HD from class levels",
  // "SR 13", "spell resistance 17". test_pickers runs this over every monster class,
  // because the last time the wording moved this returned nothing on all 22, silently.
  parseSpellResistance(text) { return this.parseResistance(text, 'spell'); },
  // Power resistance reads the same way ("power resistance equal to 10 + its
  // class level", the homebrew psionic Mind Flayer), so it is the same parser
  // keyed on its own words (2026-11-23).
  parseResistance(text, kind) {
    const s = String(text == null ? '' : text).replace(/\s+/g, ' ');
    const phrase = kind === 'power'
      ? /(?:[Pp]ower [Rr]esistance|\bPR\b) ?(?:is )?(?:equal to )?/g
      : /(?:[Ss]pell [Rr]esistance|\bSR\b) ?(?:is )?(?:equal to )?/g;
    while (phrase.exec(s)) {
      const rest = s.slice(phrase.lastIndex);
      let m;
      // "class levels" too: the MM's yuan-ti pureblood and gith print "class
      // levels + 14" / "class levels +5" (round 7: the plural parsed as nothing).
      if ((m = rest.match(/^(\d+) ?\+ ?(?:its )?class levels?/i))) return { base: +m[1], per: 'level' };
      if ((m = rest.match(/^(?:its )?class levels? ?\+ ?(\d+)/i))) return { base: +m[1], per: 'level' };
      if ((m = rest.match(/^(\d+) ?\+ ?(?:its )?(?:HD|Hit Dice)\b/i))) return { base: +m[1], per: 'hd' };
      if ((m = rest.match(/^(?:its )?(?:HD|Hit Dice)\b[^+.]*\+ ?(\d+)/i))) return { base: +m[1], per: 'hd' };
      // Race fields print it as "11 + character level" (FRCS Drow, Deep
      // Gnome, UE Hagspawn) and "5 + 1 per character level" (MotP gith).
      if ((m = rest.match(/^(\d+) ?\+ ?(?:1 per )?(?:its )?character levels?/i))) return { base: +m[1], per: 'character' };
      if ((m = rest.match(/^(?:its )?character levels? ?\+ ?(\d+)/i))) return { base: +m[1], per: 'character' };
      if ((m = rest.match(/^(\d+)\b(?! ?\+)/))) return { base: +m[1], per: null };
    }
    return null;
  },

  // Skill points per the MM advancement rules:
  //   ×4 multiplier on the FIRST HD, plain on subsequent HD.
  //   Per HD = max(1, skillBase + INT mod) (min 1 from the SRD rule
  //   "characters always get at least 1 skill point per HD").
  creatureSkillPoints(type, hd, intMod) {
    const info = this.creatureTypes[type];
    if (!info || !hd || hd <= 0) return 0;
    const perHd = Math.max(1, info.skillBase + (intMod || 0));
    if (hd === 1) return perHd * 4;
    return perHd * 4 + perHd * (hd - 1);
  },

  // Bonus feat count from racial HD per PHB Table 3-2: 1 feat at HD 1
  // and +1 at every HD divisible by 3 (L3 / 6 / 9 / 12 / ...).
  // Formula: 1 + floor(HD / 3).
  creatureFeatCount(hd) {
    if (!hd || hd < 1) return 0;
    return 1 + Math.floor(hd / 3);
  },

  // User-allocatable ability boosts the COMPANION earns above the
  // base creature's stat block. Per PHB p.59 Table 3-3 (and MM
  // advancement rules): +1 to one ability of choice at HD 4, 8, 12,
  // 16, 20. The base creature's published stat block already reflects
  // any boosts it earned for ITS base HD (a 4-HD base creature has
  // already had its first boost rolled in), so we subtract those out
  // to return only the boosts the player should still be allocating
  // for THIS character's companion. Returns 0 when bonus HD doesn't
  // cross another boost threshold (most common case for low-mid
  // companions).
  //
  // Examples:
  //   base 2 HD, total 3 HD → 0 (no boosts earned at HD 3)
  //   base 2 HD, total 4 HD → 1 (first boost at HD 4, none baked in)
  //   base 4 HD, total 4 HD → 0 (boost already in the stat block)
  //   base 4 HD, total 8 HD → 1 (HD 8 boost is new)
  //   base 6 HD, total 12 HD → 2 (HD 8 + HD 12 are new)
  creatureAbilityBoostsEarned(baseHD, totalHD) {
    const total = Math.floor((totalHD || 0) / 4);
    const baked = Math.floor((baseHD || 0) / 4);
    return Math.max(0, total - baked);
  },

  // Parse a creature's free-text `skills` string into structured
  // rows. Format examples:
  //   "Hide +2, Listen +3, Spot +3"
  //   "Disguise +2 (+4 acting), Listen +5"
  //   "Survival +1*"  (asterisk = situational; preserved in notes)
  //
  // Returns array of {name, modifier, notes} objects. Caller handles
  // the modifier-vs-ranks split (ranks aren't directly stored on
  // creature entries; the modifier IS the total bonus from the
  // statblock).
  parseCreatureSkills(raw) {
    if (!raw || typeof raw !== 'string') return [];
    // Split on commas NOT inside parentheses. Regex would be cleaner
    // with a lookahead; here we walk the string instead.
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(raw.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(raw.slice(start));
    const rows = [];
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      // Match "<name> +<N>" or "<name> -<N>", capturing any trailing
      // text (e.g. "(+4 acting)", "*", or extra modifier clauses).
      const m = trimmed.match(/^(.+?)\s+([+\-]\d+)(.*)$/);
      if (!m) {
        // Some statblocks have skills without a numeric modifier
        // (e.g. "Listen" with no bonus). Treat as a 0-modifier row.
        rows.push({ name: trimmed, modifier: '+0', notes: '' });
        continue;
      }
      rows.push({
        name: m[1].trim(),
        modifier: m[2],
        notes: m[3].trim(),
      });
    }
    return rows;
  },

  // Parse a creature's free-text `feats` string into structured rows.
  //   "Track(B), Weapon Focus (bite)"  → 2 rows, Track marked bonus
  //   "Improved Initiative (B), Weapon Finesse (B)" → both bonus
  //   "Dodge, Flyby Attack, Great Fortitude" → 3 plain feats
  //
  // The "(B)" suffix marks a bonus feat granted by the creature's
  // type (vs. one selected via the regular HD-based progression).
  // Returns {name, bonus} objects.
  parseCreatureFeats(raw) {
    if (!raw || typeof raw !== 'string') return [];
    // Same paren-aware split as skills — feats often have weapon
    // names in parens that contain commas (rare but possible).
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(raw.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(raw.slice(start));
    const rows = [];
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      // Bonus marker can be "(B)" appended or " (B)" with space.
      const bonus = /\(B\)\s*$/.test(trimmed);
      const name = trimmed.replace(/\s*\(B\)\s*$/, '').trim();
      if (!name) continue;
      rows.push({ name, bonus });
    }
    return rows;
  },

  // Parse a creature's free-text `advancement` string into structured
  // size bands. Format examples:
  //   "9-16 HD (Huge); 17-24 HD (Gargantuan)"  → 2 bands
  //   "5 HD (Small); 6-8 HD (Medium)"          → 2 bands (first single-step)
  //   "By character class"                     → null (no size escalation)
  //   "5-8 HD (Large)"                         → 1 band
  //
  // Returns array of {minHD, maxHD, size} OR null when the string is
  // not a parseable advancement table (e.g. "By character class").
  parseCreatureAdvancement(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || /character class/i.test(trimmed)) return null;
    const bands = [];
    for (const seg of trimmed.split(/\s*;\s*/)) {
      // "<lo>(-<hi>)? HD (<size>)"
      const m = seg.match(/^(\d+)(?:\s*[-–]\s*(\d+))?\s*HD\s*\(([^)]+)\)\s*$/);
      if (!m) continue;
      const minHD = parseInt(m[1], 10);
      const maxHD = m[2] ? parseInt(m[2], 10) : minHD;
      const size = m[3].trim();
      bands.push({ minHD, maxHD, size });
    }
    return bands.length ? bands : null;
  },

  // MM Table 4-2: Changes to Statistics by Size, applied per "step"
  // when a creature advances up the size scale. Each row is the
  // delta going FROM the smaller size TO the next larger size; sum
  // step deltas across a multi-size jump (e.g. Medium → Huge =
  // Medium→Large + Large→Huge).
  //
  // The AC/Attack and Grapple/Hide modifiers from size already live
  // in `sizes[].acMod` / `grappleMod` / `hideMod` and are looked up
  // by current size — no need to apply step deltas for those.
  //
  // Format: stepUp[smallerSize] = {str, dex, con, na}
  sizeOrder: ['Fine', 'Diminutive', 'Tiny', 'Small', 'Medium',
              'Large', 'Huge', 'Gargantuan', 'Colossal'],

  // Weapon / natural-attack damage progression (PHB p.114, "if a weapon's
  // damage increases or decreases"). ONE step along a chain, used for both
  // reasons the rules give: an effect that improves a die "one step" (Claws of
  // the Wyrm's hands bind, which names its own Medium case "from 1d6 to 1d8"),
  // and an effect that makes attacks deal damage "as if you were one size
  // category larger" (Totem Avatar's shoulders bind).
  //
  // Two chains, because the d10 line does not merge into the d6 line. Anything
  // not on a chain is returned UNCHANGED rather than guessed at — a die the
  // table does not cover has no defined step, and inventing one would silently
  // hand the player damage the book never granted.
  damageStepChains: [
    ['1d2', '1d3', '1d4', '1d6', '1d8', '2d6', '3d6', '4d6', '6d6', '8d6',
     '12d6'],
    ['1d10', '2d8', '3d8', '4d8', '6d8', '8d8'],
  ],

  // Step `dice` up (or down, for a negative `steps`). Returns
  // {dice, stepped} so a caller can tell "improved to 1d8" from "the table
  // does not cover 1d12, so it is unchanged" — the difference matters, since
  // the second case is a note the player needs to see.
  stepWeaponDamage(dice, steps) {
    const d = String(dice || '').trim().toLowerCase();
    const n = parseInt(steps, 10) || 0;
    if (!d || !n) return { dice: dice, stepped: false };
    for (const chain of this.damageStepChains) {
      const i = chain.indexOf(d);
      if (i === -1) continue;
      const j = Math.max(0, Math.min(chain.length - 1, i + n));
      return { dice: chain[j], stepped: j !== i };
    }
    return { dice: dice, stepped: false };
  },
  sizeStepUp: {
    // From → next-larger size deltas (MM p.291 / SRD)
    'Fine':       { str: +2, dex: -2, con:  0, na: 0 },   // F → D
    'Diminutive': { str: +4, dex: -2, con:  0, na: 0 },   // D → T
    'Tiny':       { str: +4, dex: -2, con:  0, na: 0 },   // T → S
    'Small':      { str: +4, dex: -2, con: +2, na: 0 },   // S → M
    'Medium':     { str: +8, dex: -2, con: +4, na: 2 },   // M → L
    'Large':      { str: +8, dex:  0, con: +4, na: 3 },   // L → H
    'Huge':       { str: +8, dex:  0, con: +4, na: 4 },   // H → G
    'Gargantuan': { str: +8, dex:  0, con: +4, na: 5 },   // G → C
  },

  // Sum per-step deltas from `fromSize` up to `toSize`. Returns
  // {str, dex, con, na} all 0 when sizes are equal. When toSize is
  // SMALLER than fromSize (rare — shrinking via magic etc.) returns
  // the negated cumulative delta. Unknown sizes return null.
  cumulativeSizeDelta(fromSize, toSize) {
    const order = this.sizeOrder;
    const fromIdx = order.indexOf(fromSize);
    const toIdx = order.indexOf(toSize);
    if (fromIdx < 0 || toIdx < 0) return null;
    if (fromIdx === toIdx) return { str: 0, dex: 0, con: 0, na: 0 };
    const out = { str: 0, dex: 0, con: 0, na: 0 };
    const dir = fromIdx < toIdx ? 1 : -1;
    let i = fromIdx;
    while (i !== toIdx) {
      // When going UP: read stepUp at `order[i]` (delta from i to i+1).
      // When going DOWN: read stepUp at `order[i-1]` and negate.
      const stepSize = dir > 0 ? order[i] : order[i - 1];
      const step = this.sizeStepUp[stepSize];
      if (!step) break;
      out.str += dir * step.str;
      out.dex += dir * step.dex;
      out.con += dir * step.con;
      out.na  += dir * step.na;
      i += dir;
    }
    return out;
  },

  // Given parsed advancement bands and a total HD, find the band the
  // creature falls into. Returns the band's size string or null if no
  // band matches (under the lowest band — creature is at base size).
  advancementSizeAtHD(bands, hd) {
    if (!Array.isArray(bands) || !hd) return null;
    for (const b of bands) {
      if (hd >= b.minHD && hd <= b.maxHD) return b.size;
    }
    // Above highest band: clamp to last (per MM rules for advancing
    // beyond the table — DM may continue scaling).
    const last = bands[bands.length - 1];
    if (last && hd > last.maxHD) return last.size;
    return null;
  },

  // Parse hit-die count from a creature's `hit_dice` string
  //   "2d8+4 (13 hp)"  → 2
  //   "1d10"           → 1
  //   "1/2 d8"         → 1 (the half-HD edge case clamps to 1 since
  //                         BAB/skill formulas assume hd >= 1)
  // Returns null if the string doesn't match the expected pattern.
  //   "225 hp (20 HD)"  → 20   (MM IV/V compact stat block — see below)
  //   "13 HD (127 hp)"  → 13
  //   "4 HD"            → 4
  //   "90 (12 HD)"      → 12
  //
  // The "N HD" family is NOT a stylistic variant to tolerate — it is the only
  // form several books print. MM IV and MM V use the compact Dungeon-magazine
  // stat block, which gives "hp 45 (6 HD)" and NEVER dice notation: "Hit Dice"
  // appears 8 times in all of MM V, every one of them prose. Before this
  // fallback existed, `parseHitDieCount` returned null for **130 shipped
  // creatures** across MM IV (30), Drow of the Underdark (14), Dragon Magic
  // (13), Draconomicon (13), Complete Psionic (9), MM (9), MM V (9) and more —
  // and both callers in companion.js do `parseHitDieCount(...) || 0`, so those
  // creatures silently computed BAB, skills and saves off **zero** Hit Dice.
  // A companion or mount is exactly what MM V ships (Blackwing, Deadborn
  // Vulture, Gem Scarab as an improved familiar, Steelwing, Tirbana Eyewing),
  // so this was live and silent.
  //
  // Fixing the READER rather than the data is deliberate: the alternative was
  // deriving "NdN+M" for entries whose books never print it, which means
  // inventing a die type and a Con modifier per creature. One such derivation
  // in MM V had already produced a fabricated "+3" on a Constitution-— undead.
  parseHitDieCount(raw) {
    if (!raw) return null;
    const s = String(raw).trim();
    // Any fractional HD clamps to 1 — BAB/skill formulas assume hd >= 1. The
    // check was `^1/2` only, so 1/4 and 1/8 creatures fell through to null and
    // then to 0 HD in companion.js: Bat, Rat, Raven, Toad, Moonrat, Puppeteer,
    // Soul Tick, Tiny Viper, Tiny Centipede, Neogi Spawn and Hoard Scarab (1/8)
    // — several of them familiars, which is exactly where this is used.
    if (/^1\/\d+\s*d/i.test(s)) return 1;
    const m = s.match(/^(\d+)\s*d/i);
    if (m) return parseInt(m[1], 10);
    // Fallback: an explicit "N HD" anywhere in the string. Runs only after the
    // dice-notation attempt, so "2d8+4 (13 hp)" still resolves via the die
    // expression and this can never override it.
    const hd = s.match(/(\d+)\s*HD\b/i);
    return hd ? parseInt(hd[1], 10) : null;
  },

  // Speed reduction table from PHB p.162 (also used for medium/heavy
  // armor speed reductions, which follow the same numeric pattern):
  // a 1/3 reduction rounded to the nearest 5 ft increment.
  //   30 → 20, 20 → 15, 40 → 30, 15 → 10, etc.
  // Heavy and medium loads apply the same reduction.
  reducedSpeed(baseFt) {
    if (!baseFt || baseFt <= 0) return baseFt || 0;
    if (baseFt === 5)  return 5;
    if (baseFt === 10) return 5;
    if (baseFt === 15) return 10;
    if (baseFt === 20) return 15;
    if (baseFt === 30) return 20;
    if (baseFt === 40) return 30;
    if (baseFt === 50) return 35;
    if (baseFt === 60) return 40;
    // Fallback for unusual speeds: 2/3 rule, rounded down to 5 ft.
    return Math.max(5, Math.floor((baseFt * 2 / 3) / 5) * 5);
  },

  // Fly maneuverability classes (MM/PHB), worst → best. The sheet renders a
  // per-fly-speed dropdown of these.
  maneuverabilityLevels: ["clumsy", "poor", "average", "good", "perfect"],

  // Armor / load categories ranked light → heavy, for threshold comparisons
  // (fast-movement gating, fly-block). "none" is armor-only (0 = no armor).
  armorRank: { none: 0, light: 1, medium: 2, heavy: 3 },
  loadRank: { light: 0, medium: 1, heavy: 2 },

  // Classify the free-text `#armor-type` field ("Heavy Plate", "Chain Shirt
  // (Light)", "Medium", "") into none/light/medium/heavy. The field's
  // placeholder is "Light/Med/Heavy", so a category keyword is the intended
  // input; armor text WITHOUT a keyword (a bare armor name) is treated as
  // "light" — the least-restrictive real category, which still counts as
  // "wearing armor" for a feature that requires NONE (Monk). Type the
  // category to be exact for medium/heavy named armors.
  armorCategory(str) {
    const t = String(str == null ? "" : str).toLowerCase();
    if (!t.trim()) return "none";
    if (/heav/.test(t)) return "heavy";
    if (/medium|\bmed\b/.test(t)) return "medium";
    return "light";   // "light" keyword OR a bare armor name
  },

  // Convert the DB's canonical `movement` list — [{mode, speed_ft,
  // maneuverability}] (build-derived, P3) — into the flat
  // {land, fly, flyManeuver, swim, burrow, climb} shape the per-mode boxes
  // consume. Consumers prefer this over re-parsing the prose `speed` string.
  movementListToModes(list) {
    const out = { land: null, fly: null, flyManeuver: null,
                  swim: null, burrow: null, climb: null };
    if (!Array.isArray(list)) return out;
    for (const r of list) {
      if (!r || !r.mode) continue;
      const m = String(r.mode).toLowerCase();
      const v = (typeof r.speed_ft === "number") ? r.speed_ft : parseInt(r.speed_ft, 10);
      if (isNaN(v)) continue;
      if (m === "fly") { out.fly = v; out.flyManeuver = r.maneuverability || null; }
      else if (m in out) out[m] = v;
    }
    return out;
  },

  // Parse a free-text speed line ("20 ft. (4 squares), fly 60 ft. (good),
  // swim 30 ft.") into structured per-mode feet + fly maneuverability. The
  // FIRST keyword-less "N ft." segment is land; fly/swim/burrow/climb are
  // keyed by their mode word (glide folds into fly). "(N squares)" tactical
  // annotations and trailing caveats ("at 5 HD") are ignored. Returns
  // { land, fly, flyManeuver, swim, burrow, climb } with null for absent modes.
  parseSpeedString(str) {
    const out = { land: null, fly: null, flyManeuver: null,
                  swim: null, burrow: null, climb: null };
    if (!str || typeof str !== "string") return out;
    for (let seg of str.split(/[,;]/)) {
      seg = seg.replace(/\(\s*\d+\s*squares?\s*\)/i, "").trim();
      if (!seg) continue;
      const num = seg.match(/(\d+)\s*ft/i);
      if (!num) continue;
      const val = parseInt(num[1], 10);
      const low = seg.toLowerCase();
      if (/\b(fly|glide)\b/.test(low)) {
        // First fly/glide wins; a real fly speed supersedes a glide.
        if (out.fly == null || /\bfly\b/.test(low)) {
          out.fly = val;
          const man = seg.match(/\b(clumsy|poor|average|good|perfect)\b/i);
          out.flyManeuver = man ? man[1].toLowerCase() : out.flyManeuver;
        }
      } else if (/\bswim\b/.test(low)) out.swim = val;
      else if (/\bburrow\b/.test(low)) out.burrow = val;
      else if (/\bclimb\b/.test(low)) out.climb = val;
      else if (out.land == null) out.land = val;   // first bare "N ft." = land
    }
    return out;
  },

  // Size categories and their modifiers
  // `space` / `reach` / `reachLong` are PHB Table 8-4, added 2026-09-01 for the
  // live bus (the consuming rig needs them for grapple / bull rush / AoO and
  // was deriving them from memory).
  //
  // Reach is TWO numbers for Large and up because the book splits it by body
  // shape — a Large TALL creature (an ogre) threatens 10 ft., a Large LONG one
  // (a horse) threatens 5. The sheet has no tall/long field, so `reach` is the
  // TALL value and `reachLong` is published beside it rather than picked
  // between: guessing a PC's body shape from its size is exactly the kind of
  // plausible default that reads as authoritative and is wrong half the time.
  // Tiny and smaller have no natural reach at all (they must enter your square).
  sizes: {
    "Fine": { acMod: 8, grappleMod: -16, hideMod: 16, carryMult: 1/8, space: 0.5, reach: 0, reachLong: 0 },
    "Diminutive": { acMod: 4, grappleMod: -12, hideMod: 12, carryMult: 1/4, space: 1, reach: 0, reachLong: 0 },
    "Tiny": { acMod: 2, grappleMod: -8, hideMod: 8, carryMult: 1/2, space: 2.5, reach: 0, reachLong: 0 },
    "Small": { acMod: 1, grappleMod: -4, hideMod: 4, carryMult: 3/4, space: 5, reach: 5, reachLong: 5 },
    "Medium": { acMod: 0, grappleMod: 0, hideMod: 0, carryMult: 1, space: 5, reach: 5, reachLong: 5 },
    "Large": { acMod: -1, grappleMod: 4, hideMod: -4, carryMult: 2, space: 10, reach: 10, reachLong: 5 },
    "Huge": { acMod: -2, grappleMod: 8, hideMod: -8, carryMult: 4, space: 15, reach: 15, reachLong: 10 },
    "Gargantuan": { acMod: -4, grappleMod: 12, hideMod: -12, carryMult: 8, space: 20, reach: 20, reachLong: 15 },
    "Colossal": { acMod: -8, grappleMod: 16, hideMod: -16, carryMult: 16, space: 30, reach: 30, reachLong: 20 },
  },

  // Creature-type skill-ability overrides (MM type traits).
  //
  // Undead: "Uses its Charisma modifier for Concentration checks" (MM p.317,
  // the undead type traits). This is not a house rule and not optional — it
  // exists because undead have NO Constitution score, so the printed key
  // ability for Concentration is unusable for them. The two halves belong
  // together: see the nonability flag in app.js's getAbilityMod, which is what
  // stops the Con column reading -5/-6 in the first place.
  //
  // Deliberately UNDEAD-ONLY. Constructs also lack a Constitution score, but
  // the MM construct traits grant no equivalent substitution — so a construct
  // simply cannot make Concentration checks, and inventing a Cha swap for them
  // would be homebrew wearing a rules citation.
  //
  // Keyed by lowercase skill name -> {type-regex, ability}. Resolved at RECALC
  // time rather than when the skill rows are built, so changing the creature
  // type updates the sheet immediately instead of on the next full rebuild.
  skillAbilityOverrides: [
    { skill: 'concentration', type: /\bundead\b/i, ability: 'CHA',
      why: 'Undead use Cha for Concentration (MM undead traits)' },
  ],

  // The key ability a skill actually uses for THIS character. `printed` is the
  // value from the skills table. Returns {ability, why} — `why` is non-null
  // only when an override fired, so the UI can explain a swapped column
  // instead of silently showing a different letter.
  effectiveSkillAbility(skillName, printed) {
    const out = { ability: printed, why: null };
    if (typeof document === 'undefined') return out;
    const name = String(skillName || '').trim().toLowerCase();
    if (!name) return out;
    // Matches "Undead" and "Undead (Augmented Humanoid)" alike.
    const creatureType = document.getElementById('char-type')?.value || '';
    for (const rule of this.skillAbilityOverrides) {
      if (rule.skill !== name) continue;
      if (!rule.type.test(creatureType)) continue;
      return { ability: rule.ability, why: rule.why };
    }
    return out;
  },

  // ---- Power point costs (report rmx5yirhw-3dmi) ----
  // XPH p.63, Table 4-2 (corpus expanded_psionics_handbook_oef.txt ~6880-6894):
  // "A power's cost is determined by its level", 2L - 1. A power on several
  // class lists at different levels costs differently per class (Mind Blank,
  // Personal: psion/wilder 7 = 13, psychic warrior 6 = 11), so the cost is
  // DERIVED per class from `level` (Ryan, 2026-06-24) and the printed
  // power_points (int, {Class: n}, or an older blob's string) is only a
  // cross-check. One table for the whole sheet: spells.js's PP Costs column
  // reads it too.
  POWER_POINT_COSTS: [0, 1, 3, 5, 7, 9, 11, 13, 15, 17],
  powerPointCost(level) {
    const L = parseInt(level, 10);
    if (!(L >= 1)) return null;
    const t = this.POWER_POINT_COSTS;
    return t[L] !== undefined ? t[L] : 2 * L - 1;
  },
  // [{cls, level, cost}] in the level map's own order.
  powerCostsByClass(levelMap) {
    if (!levelMap || typeof levelMap !== 'object') return [];
    return Object.entries(levelMap)
      .map(([cls, lvl]) => ({ cls, level: parseInt(lvl, 10), cost: this.powerPointCost(lvl) }))
      .filter(r => r.cost != null);
  },
  // The PP line for a power's blob, as text (callers escape it).
  //   "13" when every class pays the same; else "Psion/Wilder 13, Psychic Warrior 11".
  //   opts.level: the level the character knows it at (a Powers Known row) leads:
  //     "13 at 7th (Psion/Wilder 13, Psychic Warrior 11)".
  //   opts.psiLike: a psi-like ability pays nothing (XPH p.184).
  // A printed number that differs from the derivation is shown beside it as
  // "(printed: …)": the level is the rule, the print is what the book says.
  formatPowerPoints(d, opts) {
    opts = opts || {};
    if (!d) return '';
    const pp = d.power_points;
    // Only a power's stat line has a cost: the 8 XPH spells the DB still types
    // as powers (Brain Spider…, Cleric/Bard lists) have no display, no
    // manifesting time, no printed points and no augment, and must not be given
    // an invented one (round 7 review).
    const psionic = !!(d.display || d.manifesting_time || d.augment || (pp != null && pp !== ''));
    const costs = psionic ? this.powerCostsByClass(d.level) : [];
    const note = (/see text/i.test(String(d.power_points_note || (typeof pp === 'string' ? pp : '')))
      ? '; see text' : '')
      // The book's Power Points line flags an XP cost (", XP"); the amount is
      // in xp_cost.
      + ((d.xp_cost != null && d.xp_cost !== '') || /\bXP\b/.test(typeof pp === 'string' ? pp : '') ? ', XP' : '');
    if (!costs.length) {
      if (pp == null || pp === '') return '';
      if (typeof pp === 'object') return Object.entries(pp).map(([k, v]) => `${k} ${v}`).join(', ') + note;
      return String(pp);
    }
    const distinct = new Set(costs.map(c => c.cost));
    const byClass = costs.map(c => `${c.cls} ${c.cost}`).join(', ');
    let line = distinct.size === 1 ? String(costs[0].cost) : byClass;
    if (opts.level != null && distinct.size > 1) {
      const own = this.powerPointCost(opts.level);
      const L = parseInt(opts.level, 10);
      const ord = L + ((L % 100 >= 11 && L % 100 <= 13) ? 'th' : (['th', 'st', 'nd', 'rd'][L % 10] || 'th'));
      if (own != null) line = `${own} at ${ord} (${byClass})`;
    }
    // Printed cross-check.
    const differs = [];
    if (pp && typeof pp === 'object') {
      for (const c of costs) {
        const k = Object.keys(pp).find(key => key.toLowerCase() === c.cls.toLowerCase());
        if (k != null && parseInt(pp[k], 10) !== c.cost) differs.push(`${c.cls} ${pp[k]}`);
      }
    } else if (pp != null && pp !== '') {
      // One printed number: a cross-check only when it is NO class's cost. A
      // multi-class power whose per-class print the DB collapsed to one number
      // (Darkvision, Psionic: "5", the psion's) must not read as the book
      // disagreeing with itself (round 7 review).
      const m = /^\s*(\d+)\s*(?:[,;].*)?$/.exec(String(pp));
      if (m && !costs.some(c => c.cost === parseInt(m[1], 10))) differs.push(m[1]);
    }
    if (differs.length) line += ` (printed: ${differs.join(', ')})`;
    line += note;
    if (opts.psiLike) line = `not paid for a psi-like ability (XPH p.184); as a power: ${line}`;
    return line;
  },

  // The active-bonus layer (worn items' ability boxes, rage, conditions,
  // bloodline bumps): app.js collectActiveBonuses sums it each recalc, resets
  // this to {} at its top and sets it once the layer is final, BEFORE any
  // ability-linked row is resolved. Keys are the upper-case codes ('CHA').
  _activeAbilityBonuses: {},
  setActiveAbilityBonuses(map) {
    this._activeAbilityBonuses = Object.assign({}, map || {});
  },

  // Read an ability MOD straight off the Character tab: the same fields
  // app.js's getAbilityMod sums (score + racial + template + the active-bonus
  // layer + temp, with the nonability → +0 guard). Used to resolve
  // ability-LINKED bonus rows (Divine Grace, Exemplar, Insightful Reflexes).
  // It ignored the active-bonus layer until report rmx5za1qi-jjbx (2026-12-03):
  // a +6 Cha item raised the score to 26 (+8) and Divine Grace still gave +5,
  // because worn-item ability bonuses live only in that layer. Returns null
  // outside a browser or when the ability's inputs aren't present.
  readAbilityModFromSheet(ability) {
    if (typeof document === 'undefined') return null;
    const ab = String(ability || '').toLowerCase().slice(0, 3);
    if (!ab) return null;
    const field = (id) => document.getElementById(`${ab}-${id}`);
    const base = field('score')?.value;
    if (base == null) return null;
    // Nonability — mirrors app.js's getAbilityMod. Must stay in step with it:
    // these are the two readers of the same four fields, and the whole reason
    // the dash guard below went unnoticed as dead code for months is that both
    // copies carried it and neither could ever fire.
    if (field('nonability')?.checked) return 0;
    if (base === '—' || base === '–' || base === '-') return 0;
    let score = parseInt(base) || 0;
    score += parseInt(field('race')?.value) || 0;
    score += parseInt(field('template')?.value) || 0;
    score += (this._activeAbilityBonuses || {})[ab.toUpperCase()] || 0;
    score += parseInt(field('temp')?.value) || 0;
    return this.abilityModifier(score);
  },

  // Resolve an ability-LINKED bonus row (scaling {kind:'ability',
  // ability:'Wis'}) into a plain flat row: the amount IS an ability
  // modifier (Ninja adds Wis to AC; Force of Personality substitutes Cha
  // for Wis on some Will saves). Two sub-shapes, told apart by the
  // condition text:
  //   additive     — "adds her X bonus (if any)": clamped at 0, a negative
  //                  mod grants nothing.
  //   substitution — condition contains "substitut…": the raw mod (may be
  //                  negative — the swap is mandatory); these rows always
  //                  carry a condition, so they surface as situational
  //                  notes, never a summed total.
  // Returns the resolved flat row (scaling stripped, so it passes
  // flatBonusRowOk), or null when the row isn't ability-linked or the
  // sheet's ability inputs aren't available.
  resolveAbilityLinkedBonus(b, getAbilityModFn) {
    if (!b || !b.scaling || b.scaling.kind !== 'ability' || !b.scaling.ability) return null;
    const fn = getAbilityModFn || this.readAbilityModFromSheet;
    const mod = fn.call(this, b.scaling.ability);
    if (typeof mod !== 'number' || isNaN(mod)) return null;
    // `scaling.replaces` (DB canon, RQ5 deferral 2): an always-on swap of one
    // ability for another ("Int instead of Dex on Reflex saves"). A swap is
    // mandatory, so it carries the raw (possibly negative) modifier, like the
    // older "substitut..." condition rows.
    const replaces = b.scaling.replaces ? String(b.scaling.replaces).slice(0, 3).toUpperCase() : null;
    const isSubst = !!replaces || /substitut/i.test(String(b.condition || ''));
    const out = Object.assign({}, b, { amount: isSubst ? mod : Math.max(0, mod) });
    delete out.scaling;
    if (replaces) out.replaces_ability = replaces;
    // Which ability the amount came from ("CHA"), so a consumer can SHOW it as
    // an ability term rather than an anonymous +3: the save rows' Ability cell
    // lists a paladin's Divine Grace as "CHA +3 (Divine Grace)" (report
    // rmwyljye0-c07f). Carried, never used to compute.
    out.linked_ability = String(b.scaling.ability).slice(0, 3).toUpperCase();
    return out;
  },

  // Marker guard for NON-FLAT bonus rows (walk emissions, 2026-07-02+).
  // The DB walk tags rows the flat consumers can't evaluate:
  //   `scaling`      — the amount grows with level (amount is null or just
  //                    the starting value); handled by CLASS_FEATURE_SCALING
  //                    today and the Phase 3b marker reader later.
  //   `target_scope` — who the bonus applies to. Pure-other scopes
  //                    ('allies', 'enemies', 'single_ally', …) never belong
  //                    on this character's own totals OR situational notes;
  //                    self-including scopes ('self', 'self_and_allies',
  //                    'self_or_ally') stay.
  // Every categorizer consults this so a marked row can neither corrupt a
  // flat total nor surface a bonus the character doesn't get.
  flatBonusRowOk(b) {
    if (!b) return false;
    if (b.scaling != null) return false;
    if (b.target_scope == null) return true;
    const scope = String(b.target_scope).toLowerCase().trim();
    return scope === '' || scope === 'self' || scope.startsWith('self_');
  },

  // Categorize a list of structured skill-bonus rows (the canonical
  // `bonuses` shape used by races / creatures / — once reshaped —
  // templates) into the form skills.js consumes. A row is
  //   { bonus_type:'skill', target:<skill name>, amount:N,
  //     bonus_category:<'racial'|…>, condition:<text|null> }.
  // Returns { direct:{skill_lower: amount}, global:N, situational:[…] }:
  //   - condition non-null   → SITUATIONAL (rendered as a per-skill note,
  //                            never added to a total).
  //   - target "all skills" / "all skill checks" / "*"  → GLOBAL (applies
  //                            to every skill row — e.g. a Paragon +N).
  //   - otherwise            → DIRECT, keyed by lower-cased target. A
  //                            "Base (subtype)" target (e.g. "Knowledge
  //                            (nature)") keys by its full lower name so
  //                            skills.js lands it on the matching subtype
  //                            row.
  // Same-type racial bonuses to one skill do NOT stack, so duplicates
  // (e.g. a variant inheriting a base bonus it also re-lists) collapse —
  // FIRST occurrence wins (mergeBonuses lists the variant's row first, so
  // a variant override beats the base, mirroring senses / natural armor).
  // Skips rows whose target isn't a real skill only implicitly — an
  // unmatched key simply lands on no row, so non-skill targets like
  // "Bardic Knowledge" degrade gracefully rather than needing a denylist.
  categorizeSkillBonuses(bonuses) {
    const out = { direct: {}, global: 0, situational: [] };
    if (!Array.isArray(bonuses)) return out;
    const GLOBAL = new Set(['all', 'all skills', 'all skill checks', 'skills', '*']);
    // The only skills that take a parenthetical SUBTYPE. On any other skill
    // a parenthetical is a CONDITION baked into the name ("Hide (sandy
    // area)", "Survival (find water)") — promote it to the condition so the
    // bonus becomes a situational note rather than a direct key that matches
    // no row.
    const SUBTYPE_BASES = new Set(['craft', 'knowledge', 'perform', 'profession']);
    for (const b of bonuses) {
      if (!b || b.bonus_type !== 'skill') continue;
      if (!this.flatBonusRowOk(b)) continue;
      const target = String(b.target == null ? '' : b.target).trim();
      const amount = (typeof b.amount === 'number') ? b.amount : parseInt(b.amount, 10);
      if (!target || !amount || isNaN(amount)) continue;
      let cond = (b.condition == null) ? '' : String(b.condition).trim();
      let skill = target;
      const paren = target.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
      if (paren && !SUBTYPE_BASES.has(paren[1].trim().toLowerCase())) {
        skill = paren[1].trim();
        if (!cond) cond = paren[2].trim();   // the paren WAS the condition
      }
      if (cond) {
        out.situational.push({ skill, amount, condition: cond,
          category: b.bonus_category, source: b.source });
        continue;
      }
      const lower = skill.toLowerCase();
      if (GLOBAL.has(lower)) {
        if (!out.global) out.global = amount;     // first-wins (no same-type stack)
        continue;
      }
      if (!(lower in out.direct)) out.direct[lower] = amount;  // first-wins
    }
    return out;
  },

  // ── Typed-bonus stacking engine (3.5 rules) ────────────────────────────
  // The shared core for any onion that sums typed modifiers — saves, AC,
  // attack, checks. 3.5 rule: bonuses (and penalties) of the SAME type
  // don't stack — only the single best bonus and single worst penalty of
  // each type apply — EXCEPT dodge / circumstance / untyped bonuses, which
  // always stack. (natural_armor is aliased to natural so the two spellings
  // are one type.)
  //
  // Input: a list of { amount, bonus_category|category, ...passthrough }.
  // Output: { total, applied:[...], suppressed:[...] } — `applied` are the
  // modifiers that actually count (post-stacking), `suppressed` are the
  // same-type losers, kept for legible "why isn't this counting" display.
  STACKING_BONUS_CATEGORIES: new Set(['dodge', 'circumstance', 'untyped', 'none', '']),
  _BONUS_CATEGORY_ALIAS: { natural_armor: 'natural' },
  stackBonuses(list) {
    const STACKS = this.STACKING_BONUS_CATEGORIES;
    const ALIAS = this._BONUS_CATEGORY_ALIAS;
    const applied = [];
    const suppressed = [];
    const nonStack = new Map();   // category → { bonus, penalty }
    let total = 0;
    for (const b of (Array.isArray(list) ? list : [])) {
      let amt = (typeof b.amount === 'number') ? b.amount : parseInt(b.amount, 10);
      if (!amt || isNaN(amt)) continue;
      let cat = String(b.bonus_category != null ? b.bonus_category
                       : (b.category != null ? b.category : '')).toLowerCase().trim();
      cat = ALIAS[cat] || cat;
      const item = Object.assign({}, b, { amount: amt, category: cat || 'untyped' });
      if (STACKS.has(cat)) {            // always stacks
        total += amt;
        applied.push(item);
        continue;
      }
      const slot = nonStack.get(cat) || {};
      const key = amt > 0 ? 'bonus' : 'penalty';
      const better = amt > 0
        ? (cur) => amt > cur.amount       // higher bonus wins
        : (cur) => amt < cur.amount;      // lower (worse) penalty wins
      if (!slot[key]) {
        slot[key] = item;
      } else if (better(slot[key])) {
        suppressed.push(slot[key]);
        slot[key] = item;
      } else {
        suppressed.push(item);
      }
      nonStack.set(cat, slot);
    }
    for (const slot of nonStack.values()) {
      for (const k of ['bonus', 'penalty']) {
        if (slot[k]) { total += slot[k].amount; applied.push(slot[k]); }
      }
    }
    return { total, applied, suppressed };
  },

  // Infer which save a conditional modifier belongs to, from its effect
  // keywords. Returns 'fort' | 'ref' | 'will' | null (general / can't tell).
  // Used to tag conditional save bonuses to a specific save row for
  // legibility ("+2 vs poison" → Fortitude).
  inferSaveFromCondition(text) {
    // Leading \b only — no trailing boundary, so prefixes match
    // ("enchantment", "poisoned", "paralyzed", "illusions").
    const s = String(text || '').toLowerCase();
    if (/\b(poison|disease|death|energy drain|paralys|nausea|sicken|fatigue|exhaust|petrif|polymorph|stun|ability damage|ability drain)/.test(s)) return 'fort';
    if (/\b(enchant|charm|compulsion|fear|morale|illusion|phantasm|mind-affecting|mind affecting|hypnos|dominat|insanity|confus|emotion|gaze)/.test(s)) return 'will';
    if (/\b(breath|area|trap|reflex|evasion|fireball|burst|cone|line of effect)/.test(s)) return 'ref';
    return null;
  },

  // Categorize an entry's structured `bonuses` (bonus_type='save') the way
  // categorizeSkillBonuses does for skills. Returns
  //   { direct:{fort:[{amount,bonus_category}], ref:[…], will:[…]},
  //     situational:[{save, amount, condition, category, appliesAll}] }
  // `direct` keeps the unconditional bonuses as a TYPED list per save (NOT
  // pre-stacked) so the consumer can stack them across all sources at once
  // (cross-source stacking). `situational` are the conditional ones, each
  // tagged with the save it applies to (explicit target, else inferred).
  categorizeSaveBonuses(bonuses) {
    const SAVE_KEY = { fortitude: 'fort', fort: 'fort', reflex: 'ref',
                       ref: 'ref', will: 'will' };
    const ALL = ['fort', 'ref', 'will'];
    const uncond = { fort: [], ref: [], will: [] };
    const situational = [];
    for (const b of (Array.isArray(bonuses) ? bonuses : [])) {
      if (!b || b.bonus_type !== 'save') continue;
      if (!this.flatBonusRowOk(b)) continue;
      const amt = (typeof b.amount === 'number') ? b.amount : parseInt(b.amount, 10);
      // A swap row is kept at +0: it still takes the replaced ability away.
      if (isNaN(amt) || (!amt && !b.replaces_ability)) continue;
      const target = String(b.target == null ? '' : b.target).trim();
      const tlow = target.toLowerCase();
      const cond = (b.condition == null) ? '' : String(b.condition).trim();
      const cat = b.bonus_category != null ? b.bonus_category : null;
      let saves;
      if (!tlow || tlow === 'all' || tlow === 'saves') saves = ALL;
      else if (SAVE_KEY[tlow]) saves = [SAVE_KEY[tlow]];
      else {
        // Prose target ("Will saves vs spells…") — treat as situational;
        // infer the save from the target text + condition.
        situational.push({ save: this.inferSaveFromCondition(target + ' ' + cond),
                           amount: amt, condition: cond || target, category: cat,
                           source: b.source, appliesAll: false });
        continue;
      }
      if (cond) {
        const save = saves.length === 1 ? saves[0] : this.inferSaveFromCondition(cond);
        situational.push({ save, amount: amt, condition: cond, category: cat,
                           source: b.source, appliesAll: saves.length === 3 });
      } else {
        // `source` and `linked_ability` ride along for DISPLAY: the save row
        // names an automatic ability term (Divine Grace's Cha) in its Ability
        // cell, and the Resistance chip names the item. Stacking reads only
        // amount + bonus_category.
        for (const s of saves) {
          const row = { amount: amt, bonus_category: cat };
          if (b.source != null) row.source = b.source;
          if (b.linked_ability) row.linked_ability = b.linked_ability;
          if (b.replaces_ability) row.replaces_ability = b.replaces_ability;
          uncond[s].push(row);
        }
      }
    }
    return { direct: uncond, situational };
  },

  // Categorize ABILITY-CHECK bonus rows (2026-11-27, report rmwyarhes-bcsa and
  // Ryan's ruling: race, feat, template, class and trait ability-check bonuses
  // reach the sheet). The DB's canon (_ability_check_canon_data.py): `target`
  // is an ability code ("Con") or "all"; `includes_ability_skills` is true when
  // the bonus also covers that ability's skill checks. Returns
  //   { direct: [{ability, amount, bonus_category, source, skills}],
  //     situational: [{ability, amount, category, condition, source, skills}] }
  // with `ability` upper-cased ("CON", or "ALL"). A blob older than the canon
  // still resolves a spelled-out ability ("Constitution"); a prose target it
  // cannot read is left out rather than guessed.
  categorizeAbilityCheckBonuses(bonuses) {
    const ABS = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
    const out = { direct: [], situational: [] };
    for (const b of (Array.isArray(bonuses) ? bonuses : [])) {
      if (!b || b.bonus_type !== 'ability_check') continue;
      if (!this.flatBonusRowOk(b)) continue;
      const amt = (typeof b.amount === 'number') ? b.amount : parseInt(b.amount, 10);
      if (!amt || isNaN(amt)) continue;
      const raw = String(b.target == null ? '' : b.target).trim();
      let ability = null;
      if (raw.toLowerCase() === 'all') ability = 'ALL';
      else if (/^[A-Za-z]{3,12}$/.test(raw) && ABS.includes(raw.slice(0, 3).toUpperCase())) {
        ability = raw.slice(0, 3).toUpperCase();
      }
      if (!ability) continue;
      const cond = (b.condition == null) ? '' : String(b.condition).trim();
      const skills = b.includes_ability_skills === true;
      if (cond) {
        out.situational.push({ ability, amount: amt, category: b.bonus_category || null,
                               condition: cond, source: b.source, skills });
      } else {
        out.direct.push({ ability, amount: amt, bonus_category: b.bonus_category || null,
                          source: b.source, skills });
      }
    }
    return out;
  },

  // Every NON-soulmeld source's ability-check bonuses, merged: race, applied
  // templates, feats, class features, UA traits. One list for the two readers
  // (the Check-bonuses strip under the ability table, and skills.js for the
  // rows that also cover an ability's skills), so they cannot disagree.
  // Soulmelds keep their own path (SoulmeldEffects.flatRows /
  // getAbilitySkillBonuses), which predates this and reads their per-essentia
  // scaling. Each module's getter tags `source`.
  collectAbilityCheckBonuses() {
    const out = { direct: [], situational: [] };
    const mods = [
      typeof RacePicker !== 'undefined' ? RacePicker : null,
      typeof TemplatePicker !== 'undefined' ? TemplatePicker : null,
      typeof Feats !== 'undefined' ? Feats : null,
      typeof ClassPicker !== 'undefined' ? ClassPicker : null,
      typeof TraitPicker !== 'undefined' ? TraitPicker : null,
      // Worn magic items' DB rows (RQ5 deferral 5).
      typeof Equipment !== 'undefined' ? Equipment : null,
      // The Buff Stack (buffs.js).
      typeof Buffs !== 'undefined' ? Buffs : null,
    ];
    for (const m of mods) {
      if (!m || typeof m.getActiveAbilityCheckBonuses !== 'function') continue;
      let got = null;
      try { got = m.getActiveAbilityCheckBonuses(); } catch (e) { got = null; }
      if (!got) continue;
      if (Array.isArray(got.direct)) out.direct.push(...got.direct);
      if (Array.isArray(got.situational)) out.situational.push(...got.situational);
    }
    return out;
  },

  // GRAPPLE-check bonus rows (RQ5 deferral 4): bonus_type 'grapple', target
  // null. Returns { direct: [{amount, bonus_category, source}],
  // situational: [{amount, category, condition, source}] }. SIZE rows are left
  // out: the grapple row derives its size modifier from #char-size (Hill
  // Giant's "+4 size, Large size" would count twice).
  categorizeGrappleBonuses(bonuses) {
    const out = { direct: [], situational: [] };
    for (const b of (Array.isArray(bonuses) ? bonuses : [])) {
      if (!b || b.bonus_type !== 'grapple') continue;
      if (!this.flatBonusRowOk(b)) continue;
      if (String(b.bonus_category || '').toLowerCase() === 'size') continue;
      const amt = (typeof b.amount === 'number') ? b.amount : parseInt(b.amount, 10);
      if (!amt || isNaN(amt)) continue;
      const cond = (b.condition == null) ? '' : String(b.condition).trim();
      if (cond) {
        out.situational.push({ amount: amt, category: b.bonus_category || null,
                               condition: cond, source: b.source });
      } else {
        out.direct.push({ amount: amt, bonus_category: b.bonus_category || 'untyped',
                          source: b.source });
      }
    }
    return out;
  },

  // Every non-soulmeld, non-item source's grapple bonuses, merged (race,
  // templates, feats, class features, traits), like collectAbilityCheckBonuses.
  collectGrappleBonuses() {
    const out = { direct: [], situational: [] };
    const mods = [
      typeof RacePicker !== 'undefined' ? RacePicker : null,
      typeof TemplatePicker !== 'undefined' ? TemplatePicker : null,
      typeof Feats !== 'undefined' ? Feats : null,
      typeof ClassPicker !== 'undefined' ? ClassPicker : null,
      typeof TraitPicker !== 'undefined' ? TraitPicker : null,
      // The Buff Stack (buffs.js).
      typeof Buffs !== 'undefined' ? Buffs : null,
    ];
    for (const m of mods) {
      if (!m || typeof m.getActiveGrappleBonuses !== 'function') continue;
      let got = null;
      try { got = m.getActiveGrappleBonuses(); } catch (e) { got = null; }
      if (!got) continue;
      if (Array.isArray(got.direct)) out.direct.push(...got.direct);
      if (Array.isArray(got.situational)) out.situational.push(...got.situational);
    }
    return out;
  },

  // Categorize an entry's structured AC bonuses (bonus_type='ac') into the
  // shape the character-tab AC onion already consumes (protItems): a list of
  // { type, ac, touch, flatfooted, stacks } plus a `situational` list for the
  // conditional ones. SIZE and NATURAL are deliberately skipped — the sheet
  // already derives size AC from #char-size and routes natural armor through
  // the #ac-natural field, so re-feeding them here would double-count. The
  // onion's own resolver applies 3.5 stacking (best-per-type; dodge sums).
  categorizeACBonuses(bonuses) {
    const TYPE_MAP = { dodge: 'Dodge', deflection: 'Deflection',
                       natural: 'Natural Armor', natural_armor: 'Natural Armor',
                       armor: 'Armor', shield: 'Shield' };
    const items = [];
    const situational = [];
    for (const b of (Array.isArray(bonuses) ? bonuses : [])) {
      if (!b || b.bonus_type !== 'ac') continue;
      if (!this.flatBonusRowOk(b)) continue;
      const amt = (typeof b.amount === 'number') ? b.amount : parseInt(b.amount, 10);
      if (!amt || isNaN(amt)) continue;
      const cat = String(b.bonus_category == null ? '' : b.bonus_category).toLowerCase().trim();
      if (cat === 'size' || cat === 'natural' || cat === 'natural_armor') continue;
      const cond = (b.condition == null) ? '' : String(b.condition).trim();
      const type = TYPE_MAP[cat] || (cat ? cat[0].toUpperCase() + cat.slice(1) : 'Untyped');
      if (cond) { situational.push({ type, ac: amt, condition: cond, category: cat, source: b.source }); continue; }
      items.push({
        type, ac: amt,
        // Touch AC keeps everything except armor / shield / natural.
        touch: !(type === 'Armor' || type === 'Shield' || type === 'Natural Armor'),
        // Only dodge bonuses are lost when flat-footed.
        flatfooted: type !== 'Dodge',
        stacks: false,
      });
    }
    return { items, situational };
  },

  // Categorize an entry's structured initiative bonuses (bonus_type=
  // 'initiative') the way categorizeSaveBonuses does for saves. Returns
  //   { direct:[{amount, bonus_category, source}], situational:[…] }
  // `direct` stays a TYPED list (not pre-stacked) so the consumer can
  // stack across all sources at once; condition-bearing rows become
  // situational notes. Sources today: Quick Reconnoiter (feat, +2),
  // Aggressive / Torpid traits (±2), Unreactive flaw (−6), Streetfighter
  // Always Ready + Scout Battle Fortitude (scaling map), Exemplar
  // Intellectual Agility (ability-linked, resolved upstream).
  categorizeInitiativeBonuses(bonuses) {
    const direct = [];
    const situational = [];
    for (const b of (Array.isArray(bonuses) ? bonuses : [])) {
      if (!b || b.bonus_type !== 'initiative') continue;
      if (!this.flatBonusRowOk(b)) continue;
      const amt = (typeof b.amount === 'number') ? b.amount : parseInt(b.amount, 10);
      if (!amt || isNaN(amt)) continue;
      const cond = (b.condition == null) ? '' : String(b.condition).trim();
      const cat = b.bonus_category != null ? b.bonus_category : null;
      if (cond) situational.push({ amount: amt, condition: cond, category: cat, source: b.source });
      else direct.push({ amount: amt, bonus_category: cat, source: b.source });
    }
    return { direct, situational };
  },

  // Natural-reach bonus aggregator (2026-09-01, rig ask).
  //
  // Reach adders in 3.5 come from feats (Extended Reach +5 ft), spells
  // (longarm), and size changes — and the sheet modelled NONE of them, so the
  // live bus published a Medium character's flat 5 ft. while Kell was actually
  // threatening 10. Mirrors categorizeInitiativeBonuses exactly: `direct` is a
  // TYPED list rather than a pre-stacked number so the consumer can stack
  // across every source at once, and condition-bearing rows become situational
  // instead of being silently added.
  //
  // Measured in FEET. A size change is NOT handled here — that moves the base
  // reach via DND35.sizes and is a different mechanism.
  categorizeReachBonuses(bonuses) {
    const direct = [];
    const situational = [];
    for (const b of (Array.isArray(bonuses) ? bonuses : [])) {
      if (!b || b.bonus_type !== 'reach') continue;
      if (!this.flatBonusRowOk(b)) continue;
      const amt = (typeof b.amount === 'number') ? b.amount : parseInt(b.amount, 10);
      if (!amt || isNaN(amt)) continue;
      const cond = (b.condition == null) ? '' : String(b.condition).trim();
      const cat = b.bonus_category != null ? b.bonus_category : null;
      if (cond) situational.push({ amount: amt, condition: cond, category: cat, source: b.source });
      else direct.push({ amount: amt, bonus_category: cat, source: b.source });
    }
    return { direct, situational };
  },

  // Movement-speed bonus aggregator (effects-aggregator P2). Consumes a flat
  // list of speed bonuses from every source (race / feat / class feature /
  // template / bloodline / condition) and returns per-mode totals the
  // per-mode movement calc layers onto the box values.
  //
  // Shapes handled:
  //   canonical ADD:  {bonus_type:'speed', mode, amount, bonus_category, condition?}
  //   canonical SET:  {bonus_type:'speed', mode, set, maneuver?}   (grants/overrides a mode)
  //   fly-encumbered: {bonus_type:'speed', fly_encumbered_ok:true} (a feature lets you fly loaded)
  //   LEGACY per-mode: {bonus_type:'fly_speed'|'swim_speed'|'burrow_speed'|
  //                     'climb_speed'|'land_speed', condition:'N ft. (maneuver)'}
  //                    — the ad-hoc racial shape (value in `condition`); treated
  //                    as a SET. P3 will canonicalize these into bonus_type:'speed'.
  //
  // Returns { land:{addTotal,set,maneuver}, fly:{…}, swim, burrow, climb,
  //           flyEncumberedOk, situational:[{mode,amount,condition,…}] }.
  // ADDs of the same type don't stack (stackBonuses); SET takes the highest.
  categorizeSpeedBonuses(list) {
    const MODES = ['land', 'fly', 'swim', 'burrow', 'climb'];
    const out = { flyEncumberedOk: false, situational: [] };
    MODES.forEach((m) => { out[m] = { add: [], set: 0, maneuver: null }; });
    const LEGACY = { fly_speed: 'fly', swim_speed: 'swim', burrow_speed: 'burrow',
                     climb_speed: 'climb', land_speed: 'land' };
    const setMode = (mode, val, maneuverStr) => {
      if (val > out[mode].set) {
        out[mode].set = val;
        if (mode === 'fly' && maneuverStr) {
          const mn = String(maneuverStr).match(/\b(clumsy|poor|average|good|perfect)\b/i);
          if (mn) out.fly.maneuver = mn[1].toLowerCase();
        }
      }
    };
    for (const b of (Array.isArray(list) ? list : [])) {
      if (!b) continue;
      if (!this.flatBonusRowOk(b)) continue;
      const bt = String(b.bonus_type || '').toLowerCase();
      if (b.fly_encumbered_ok || bt === 'fly_while_encumbered') { out.flyEncumberedOk = true; continue; }
      if (LEGACY[bt]) {
        const txt = String(b.condition == null ? (b.target || '') : b.condition);
        const num = txt.match(/(\d+)\s*ft/i);
        if (num) setMode(LEGACY[bt], parseInt(num[1], 10), txt);
        continue;
      }
      if (bt !== 'speed') continue;
      const mode = String(b.mode || 'land').toLowerCase();
      if (!out[mode]) continue;
      if (b.set != null) {
        setMode(mode, parseInt(b.set, 10) || 0, b.maneuver);
      } else if (b.amount != null) {
        const amt = parseInt(b.amount, 10) || 0;
        const cond = b.condition ? String(b.condition).trim() : '';
        if (cond) out.situational.push({ mode, amount: amt, condition: cond,
          category: b.bonus_category, source: b.source });
        else out[mode].add.push({ amount: amt, bonus_category: b.bonus_category,
          // Independent load/armor caps (heaviest tolerated), checked in
          // character.js; the add is dropped when either is exceeded. Absent =
          // no restriction on that axis. Monk = {none, light}; Barbarian =
          // {medium, medium}; Scout = {light, light}.
          max_armor: b.max_armor || undefined,
          max_load: b.max_load || undefined,
          source: b.source });
      }
    }
    for (const m of MODES) out[m].addTotal = this.stackBonuses(out[m].add).total;
    return out;
  },

  // Carrying capacity by STR score (light load max, medium load max, heavy load max)
  carryingCapacity: {
    1: [3, 6, 10],
    2: [6, 13, 20],
    3: [10, 20, 30],
    4: [13, 26, 40],
    5: [16, 33, 50],
    6: [20, 40, 60],
    7: [23, 46, 70],
    8: [26, 53, 80],
    9: [30, 60, 90],
    10: [33, 66, 100],
    11: [38, 76, 115],
    12: [43, 86, 130],
    13: [50, 100, 150],
    14: [58, 116, 175],
    15: [66, 133, 200],
    16: [76, 153, 230],
    17: [86, 173, 260],
    18: [100, 200, 300],
    19: [116, 233, 350],
    20: [133, 266, 400],
    21: [153, 306, 460],
    22: [173, 346, 520],
    23: [200, 400, 600],
    24: [233, 466, 700],
    25: [266, 533, 800],
    26: [306, 613, 920],
    27: [346, 693, 1040],
    28: [400, 800, 1200],
    29: [466, 933, 1400],
  },

  // For STR 30+, multiply the 20-lower value by 4 for each +10
  getCarryingCapacity(strScore) {
    if (strScore <= 0) return [0, 0, 0];
    if (strScore <= 29) return this.carryingCapacity[strScore] || [0, 0, 0];
    // For scores above 29
    const remainder = strScore % 10;
    const base = (remainder === 0) ? 10 : remainder;
    const multiplier = Math.pow(4, Math.floor((strScore - base) / 10) - (base <= 10 ? 0 : 0));
    const baseCapacity = this.carryingCapacity[base + 10] || this.carryingCapacity[base + 20] || [0, 0, 0];
    // Simplified: for very high scores, approximate
    if (strScore <= 29) return this.carryingCapacity[strScore];
    const tens = Math.floor((strScore - 10) / 10);
    const ones = strScore - 10 - (tens * 10);
    const baseVal = this.carryingCapacity[10 + ones] || [33, 66, 100];
    const mult = Math.pow(4, tens);
    return baseVal.map(v => v * mult);
  },

  // Magic item body slots
  itemSlots: [
    { id: "head", label: "Head", description: "Headband, Hat, Helmet, or Phylactery" },
    { id: "eyes", label: "Eyes", description: "Eye Lenses or Goggles" },
    { id: "neck", label: "Neck", description: "Amulet, Brooch, Medallion, Periapt, or Scarab" },
    { id: "shoulders", label: "Shoulders", description: "Cloak, Cape, or Mantle" },
    { id: "ring1", label: "Ring #1", description: "Ring" },
    { id: "ring2", label: "Ring #2", description: "Ring" },
    { id: "hands", label: "Hands", description: "Gloves or Gauntlets" },
    { id: "arms", label: "Arms/Wrists", description: "Bracers or Bracelets" },
    { id: "body", label: "Body", description: "Robe or Suit of Armor" },
    { id: "torso", label: "Torso", description: "Vest, Vestment, or Shirt" },
    { id: "waist", label: "Waist", description: "Belt or Girdle" },
    { id: "feet", label: "Feet", description: "Boots, Shoes, or Slippers" },
  ],

  // Spell levels
  spellLevels: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],

  // Alignment options
  alignments: [
    "Lawful Good", "Neutral Good", "Chaotic Good",
    "Lawful Neutral", "True Neutral", "Chaotic Neutral",
    "Lawful Evil", "Neutral Evil", "Chaotic Evil"
  ],

  // Ability names
  abilities: ["STR", "DEX", "CON", "INT", "WIS", "CHA"],
  abilityNames: {
    STR: "Strength",
    DEX: "Dexterity",
    CON: "Constitution",
    INT: "Intelligence",
    WIS: "Wisdom",
    CHA: "Charisma"
  },

  // Table 4-5: Skill Synergies (PHB p.66)
  // Each entry: { from: skillName, to: skillName, note?: string }
  // "from" having 5+ ranks gives +2 to "to"
  synergies: [
    { from: "Bluff", to: "Diplomacy" },
    { from: "Bluff", to: "Disguise", note: "when acting in character" },
    { from: "Bluff", to: "Intimidate" },
    { from: "Bluff", to: "Sleight of Hand" },
    { from: "Craft", to: "Appraise", note: "related items only" },
    { from: "Decipher Script", to: "Use Magic Device", note: "involving scrolls" },
    { from: "Escape Artist", to: "Use Rope", note: "involving bindings" },
    { from: "Handle Animal", to: "Ride" },
    { from: "Handle Animal", to: "Wild Empathy", note: "class feature" },
    { from: "Jump", to: "Tumble" },
    { from: "Knowledge (Arcana)", to: "Spellcraft" },
    { from: "Knowledge (Arch. & Eng.)", to: "Search", note: "secret doors & compartments" },
    { from: "Knowledge (Dungeoneering)", to: "Survival", note: "when underground" },
    { from: "Knowledge (Geography)", to: "Survival", note: "to avoid getting lost/hazards" },
    { from: "Knowledge (History)", to: "Bardic Knowledge", note: "class feature" },
    { from: "Knowledge (Local)", to: "Gather Information" },
    { from: "Knowledge (Nature)", to: "Survival", note: "aboveground natural environments" },
    { from: "Knowledge (Nobility)", to: "Diplomacy" },
    { from: "Knowledge (Religion)", to: "Turn/Rebuke Undead", note: "class feature" },
    { from: "Knowledge (The Planes)", to: "Survival", note: "on other planes" },
    { from: "Search", to: "Survival", note: "when following tracks" },
    { from: "Sense Motive", to: "Diplomacy" },
    { from: "Spellcraft", to: "Use Magic Device", note: "involving scrolls" },
    { from: "Survival", to: "Knowledge (Nature)" },
    { from: "Tumble", to: "Balance" },
    { from: "Tumble", to: "Jump" },
    { from: "Use Magic Device", to: "Spellcraft", note: "to decipher spells on scrolls" },
    { from: "Use Rope", to: "Climb", note: "involving climbing ropes" },
    { from: "Use Rope", to: "Escape Artist", note: "involving ropes" },
    // Expanded Psionics Handbook
    { from: "Autohypnosis", to: "Knowledge (Psionics)" },
    { from: "Concentration", to: "Autohypnosis" },
    { from: "Knowledge (Psionics)", to: "Psicraft" },
    { from: "Psicraft", to: "Use Psionic Device", note: "involving power stones" },
    { from: "Use Psionic Device", to: "Psicraft", note: "to address power stones" },
    // Races of Stone
    { from: "Perform", to: "Appraise", note: "related performances" },
    // Races of Destiny
    { from: "Knowledge (Local)", to: "Survival", note: "in urban areas" },
  ],

  // Get synergy bonus key from skill name + optional subtype
  getSkillKey(name, subtypeLabel) {
    if (subtypeLabel) return `${name} (${subtypeLabel})`;
    return name;
  },
};
